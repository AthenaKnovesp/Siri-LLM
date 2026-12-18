import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { bytesToBase64 } from "../src/core/bytes.mjs";
import { IMAGE_HOST, IMAGE_PATH } from "../src/core/constants.mjs";
import { MAX_IMAGE_BYTES, buildImageRequest, generateImage, imageBase64, inspectImage, parseImageResponse, publishImage } from "../src/features/image.mjs";
import { loadImage } from "../src/core/state.mjs";
import { fakeJpeg, fakePng, reply, startFakeProvider, startUpstream, stubHttp } from "./helpers.mjs";

const imageCfg = (baseURL, extra = {}) => ({ ok: true, provider: "relay", label: "中转", baseURL, key: "k-img", model: "img-1", extra });
const storedKeys = () => [...surge.store.keys()].filter(key => key.startsWith("SiriLLMImage_"));

const GOOGLE = "https://generativelanguage.googleapis.com";
const geminiCfg = (model = "gemini-nano-banana-3", baseURL = `${GOOGLE}/v1beta/openai`) => ({ ok: true, provider: "gemini", label: "Gemini", baseURL, key: "AIza-1", model, extra: {} });
const geminiReply = (parts, finishReason = "STOP") => JSON.stringify({ candidates: [{ content: { role: "model", parts }, finishReason }] });
const inline = (data, mimeType = "image/jpeg") => ({ inlineData: { mimeType, data } });

test("buildImageRequest：地址、认证头、请求体（附带各家要求的额外参数）；没有密钥时不发认证头", () => {
	const req = buildImageRequest({ baseURL: "https://api.openai.com/v1/", key: "sk-1", model: "gpt-image-1", extra: { output_format: "jpeg" } }, "a baby penguin");
	assert.equal(req.url, "https://api.openai.com/v1/images/generations");
	assert.equal(req.headers.Authorization, "Bearer sk-1");
	assert.deepEqual(JSON.parse(req.body), { model: "gpt-image-1", prompt: "a baby penguin", output_format: "jpeg" });
	assert.ok(!("Authorization" in buildImageRequest({ baseURL: "https://a.com/v1", key: "", model: "m", extra: {} }, "p").headers));
});

test("buildImageRequest：共用完整对话地址时替换接口路径并保留查询参数", () => {
	for (const suffix of ["", "/chat/completions", "/responses", "/messages", "/images/generations"]) {
		const base = "https://relay.test/v1" + suffix + "/?channel=one%2Ftwo";
		assert.equal(buildImageRequest(imageCfg(base), "p").url, "https://relay.test/v1/images/generations?channel=one%2Ftwo");
	}
});

test("buildImageRequest：Google 的地址走 Gemini 原生的 :generateContent，密钥放 x-goog-api-key，只要图片", () => {
	const req = buildImageRequest(geminiCfg(), "a baby penguin");
	assert.equal(req.url, `${GOOGLE}/v1beta/models/gemini-nano-banana-3:generateContent`);
	assert.equal(req.headers["x-goog-api-key"], "AIza-1");
	assert.ok(!("Authorization" in req.headers));
	assert.deepEqual(JSON.parse(req.body), { contents: [{ role: "user", parts: [{ text: "a baby penguin" }] }], generationConfig: { responseModalities: ["IMAGE"] } });

	// 官方 OpenAI 兼容地址、只写域名、模型名带 models/ 前缀，都落到同一个原生地址
	for (const baseURL of [`${GOOGLE}/v1beta/openai/`, GOOGLE, `${GOOGLE}/v1/`]) {
		assert.equal(buildImageRequest(geminiCfg("models/gemini-3-pro-image", baseURL), "p").url, `${GOOGLE}/v1beta/models/gemini-3-pro-image:generateContent`);
	}
	assert.equal(buildImageRequest(geminiCfg("m", `${GOOGLE}/v1beta/openai?channel=1`), "p").url, `${GOOGLE}/v1beta/models/m:generateContent?channel=1`);
	// 没有密钥不带密钥头；自定义请求头照样带上，也能盖掉默认的
	assert.ok(!("x-goog-api-key" in buildImageRequest({ ...geminiCfg(), key: "" }, "p").headers));
	const custom = buildImageRequest({ ...geminiCfg(), userAgent: "UA/1", headers: { "X-Trace": "1", "x-goog-api-key": "other" } }, "p").headers;
	assert.deepEqual([custom["User-Agent"], custom["X-Trace"], custom["x-goog-api-key"]], ["UA/1", "1", "other"]);
});

test("buildImageRequest：只认 https 的 Google 官方域名；相似的域名、普通中转仍走 /images/generations，密钥不会发给别人", () => {
	for (const baseURL of ["https://generativelanguage.googleapis.com.evil.test/v1", "https://evil.test/generativelanguage.googleapis.com/v1", "http://generativelanguage.googleapis.com/v1", "https://api.openai.com/v1"]) {
		const req = buildImageRequest(geminiCfg("gemini-nano-banana-3", baseURL), "p");
		assert.equal(req.url, `${baseURL}/images/generations`, baseURL);
		assert.ok(!("x-goog-api-key" in req.headers));
		assert.equal(JSON.parse(req.body).prompt, "p");
	}
});

test("parseImageResponse：Gemini 原生返回取第一张正式的图，跳过 thought 草图，兼容 inline_data", () => {
	assert.deepEqual(parseImageResponse(200, geminiReply([{ text: "好的" }, inline("QUJD")])), { b64: "QUJD", mime: "image/jpeg" });
	assert.deepEqual(parseImageResponse(200, geminiReply([{ thought: true, ...inline("REVG", "image/png") }, inline("QUJD"), inline("R0hJ")])), { b64: "QUJD", mime: "image/jpeg" });
	assert.deepEqual(parseImageResponse(200, geminiReply([{ inline_data: { mime_type: "image/png", data: "QUJD" } }])), { b64: "QUJD", mime: "image/png" });
});

test("parseImageResponse：Gemini 只展示已知拦截原因和状态，不回显上游文字或未知错误码", () => {
	assert.throws(() => parseImageResponse(200, JSON.stringify({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, usageMetadata: { promptTokenCount: 9 } })), /上游拦截了这个描述（PROHIBITED_CONTENT），换个说法再试。/, "提示词被拦时 Google 不返回 candidates");
	assert.throws(() => parseImageResponse(200, JSON.stringify({ promptFeedback: { blockReason: "SAFETY" }, candidates: [] })), /上游拦截了这个描述（SAFETY）/);
	assert.throws(() => parseImageResponse(200, geminiReply([], "IMAGE_SAFETY")), /上游没有出图（IMAGE_SAFETY）。/);
	assert.throws(() => parseImageResponse(200, geminiReply([{ text: "抱歉，\n这个我画不了" }], "NO_IMAGE")), { message: "上游没有出图（NO_IMAGE）。" });
	assert.throws(() => parseImageResponse(200, geminiReply([{ text: "我来描述一下这张图" }])), { message: "上游只回了文字，没有出图。" });
	assert.throws(() => parseImageResponse(200, geminiReply([inline("QUJD")], "private response")), { message: "上游没有出图。" });
	assert.throws(() => parseImageResponse(200, JSON.stringify({ promptFeedback: { blockReason: "secret" }, candidates: [{ content: { parts: [inline("QUJD")] } }] })), { message: "上游拦截了这个描述，换个说法再试。" });
	assert.throws(() => parseImageResponse(200, geminiReply([{ thought: true, text: "草稿" }])), /上游没有返回图片。/);
	assert.throws(() => parseImageResponse(200, JSON.stringify({ candidates: [] })), /上游没有返回图片。/);
	assert.throws(() => parseImageResponse(200, geminiReply([{ text: "长".repeat(500) }])), error => error.message.length < 160);
	const notFound = { error: { code: 404, message: "models/gemini-nano-banana-3 is not found for API version v1beta, or is not supported for predict.", status: "NOT_FOUND" } };
	assert.throws(() => parseImageResponse(404, JSON.stringify(notFound)), { status: 404, message: "上游返回 404：模型不可用，请重新选择模型。" });
});

test("parseImageResponse：base64、网址、硅基流动的 images[]、另一种 b64 字段", () => {
	assert.deepEqual(parseImageResponse(200, JSON.stringify({ data: [{ b64_json: "QUJD" }] })), { b64: "QUJD" });
	assert.deepEqual(parseImageResponse(200, JSON.stringify({ data: [{ url: "https://x.test/a.png", revised_prompt: "p" }] })), { url: "https://x.test/a.png" });
	assert.deepEqual(parseImageResponse(200, JSON.stringify({ images: [{ url: "https://x.test/b.png" }] })), { url: "https://x.test/b.png" });
	assert.deepEqual(parseImageResponse(200, JSON.stringify({ data: [{ b64: "QUJD" }] })), { b64: "QUJD" });
});

test("parseImageResponse：各种出错情形都给出中文原因", () => {
	assert.throws(() => parseImageResponse(401, JSON.stringify({ error: { message: "invalid key" } })), { status: 401, message: "上游返回 401：密钥无效" });
	assert.throws(() => parseImageResponse(200, JSON.stringify({ error: { message: "内容被拦截" } })), /上游报错：内容被拦截/);
	assert.throws(() => parseImageResponse(200, JSON.stringify({ data: [] })), /上游没有返回图片/);
	assert.throws(() => parseImageResponse(200, JSON.stringify({ data: [{ b64_json: "" }] })), /上游没有返回图片/);
	assert.throws(() => parseImageResponse(200, "<html>"), /上游返回的不是 JSON/);
	assert.throws(() => parseImageResponse(200, "", "application/octet-stream"), /上游返回 200，但内容是空的（Content-Type: application\/octet-stream）/);
	assert.throws(() => parseImageResponse(204, ""), /上游返回 204，但内容是空的。/);
});

test("绘图模型名含 image 时，未知模型提示核对大小写，不回显上游候选列表", () => {
	const message = 'invalid params, unknown model "minimax-h3-image", must be one of MiniMax-H3-Image, MiniMax-H3-Image-Highspeed (2013)';
	for (const error of [
		{ type: "bad_request_error", message },
		{ code: "unknown_model", message: "minimax-h3-image" },
		{ message: "Unknown model: vision-1", param: "model" },
	]) {
		assert.throws(() => parseImageResponse(400, JSON.stringify({ error })), {
			status: 400, message: "上游返回 400：无法识别该模型。请核对模型名称，大小写可能有误。",
		});
	}
	const parameter = { param: "stream", message: "Unknown model parameter: stream" };
	assert.throws(() => parseImageResponse(400, JSON.stringify({ error: parameter })), /不支持或无效的参数 stream/);
	assert.throws(() => parseImageResponse(400, "Invalid image input"), /图片输入不受支持或格式有误/);
});

test("绘图 429：明确余额耗尽才提示充值，限流和未知错误保留脱敏说明", () => {
	for (const error of [
		{ message: "You have no credits remaining. Add credits to continue using the API at https://example.test/billing" },
		{ code: "credit_balance_exhausted", message: "Billing error" },
	]) {
		assert.throws(() => parseImageResponse(429, JSON.stringify({ error })), {
			status: 429, message: "上游返回 429：API 账户余额不足，请充值后重试。",
		});
	}
	assert.throws(() => parseImageResponse(429, "Too many requests"), /429：.*请求频率受限，请稍后再试/);
	assert.throws(() => parseImageResponse(429, '{"error":{"code":"insufficient_quota","message":"Quota exceeded"}}'), { status: 429, message: "上游返回 429：额度不足，请检查可用额度。" });
	assert.throws(() => parseImageResponse(429, "Unexpected private-value"), { status: 429, message: "上游返回 429：请求未通过，请检查服务商设置。" });
});

test("generateImage：上游返回 200 但内容是空的（被防护拦了），报错里带状态码和 Content-Type", async t => {
	const up = await startFakeProvider({ image: () => ({ bytes: new Uint8Array(0), type: "application/octet-stream" }) });
	t.after(() => up.close());
	surge.reset();
	await assert.rejects(generateImage(imageCfg(`${up.url}/v1`), "p", { timeout: 5 }), /上游返回 200，但内容是空的（Content-Type: application\/octet-stream）。可能是这个入口没开放这个接口/);
});

test("generateImage：上游直接给 base64", async t => {
	const png = fakePng(640, 480, 50);
	const up = await startFakeProvider({ image: () => ({ body: { data: [{ b64_json: bytesToBase64(png) }] } }) });
	t.after(() => up.close());
	surge.reset();
	const bytes = await generateImage(imageCfg(`${up.url}/v1`, { b: 1 }), "a penguin", { timeout: 5, policy: "代理组" });
	assert.deepEqual([...bytes], [...png]);
	assert.equal(up.requests[0].url, "/v1/images/generations");
	assert.deepEqual(up.requests[0].body, { model: "img-1", prompt: "a penguin", b: 1 });
	assert.equal(surge.calls[0].policy, "代理组");
});

test("generateImage：Google 地址发原生的 :generateContent（不是 /images/generations），从 inlineData 取出图片字节", async t => {
	const jpeg = fakeJpeg(1024, 1024);
	const up = await startUpstream((_, res) => reply(res, geminiReply([{ text: "给你" }, inline(bytesToBase64(jpeg))])));
	t.after(() => {
		surge.route = url => url;
		return up.close();
	});
	surge.reset();
	surge.route = url => url.replace(GOOGLE, up.url);
	const bytes = await generateImage(geminiCfg(), "a penguin", { timeout: 5, policy: "代理组" });
	assert.deepEqual([...bytes], [...jpeg]);
	const [req] = up.requests;
	assert.deepEqual([req.method, req.url], ["POST", "/v1beta/models/gemini-nano-banana-3:generateContent"]);
	assert.equal(req.headers["x-goog-api-key"], "AIza-1");
	assert.equal(req.headers.authorization, undefined);
	assert.deepEqual(req.body, { contents: [{ role: "user", parts: [{ text: "a penguin" }] }], generationConfig: { responseModalities: ["IMAGE"] } });
	assert.equal(surge.calls[0].policy, "代理组");
	assert.equal(inspectImage(bytes).mime, "image/jpeg");
});

test("generateImage：Google 拒绝或只回文字时，报出能看懂的原因", async t => {
	const up = await startUpstream((req, res) => (req.url.includes("nope") ? reply(res, { error: { code: 404, message: "models/nope is not found", status: "NOT_FOUND" } }, 404) : reply(res, geminiReply([{ text: "我只会聊天" }]))));
	t.after(() => {
		surge.route = url => url;
		return up.close();
	});
	surge.reset();
	surge.route = url => url.replace(GOOGLE, up.url);
	await assert.rejects(generateImage(geminiCfg("nope"), "p", { timeout: 5 }), { status: 404, message: "上游返回 404：模型不可用，请重新选择模型。" });
	await assert.rejects(generateImage(geminiCfg("chat-only"), "p", { timeout: 5 }), { message: "上游只回了文字，没有出图。" });
});

test("generateImage：上游给的是网址，就再下载一次（二进制模式）", async t => {
	const jpeg = fakeJpeg(512, 512);
	const holder = {};
	const up = await startFakeProvider({
		image: () => ({ body: { data: [{ url: `${holder.url}/files/a.jpg` }] } }),
		file: () => ({ bytes: jpeg, type: "image/jpeg" }),
	});
	holder.url = up.url;
	t.after(() => up.close());
	surge.reset();
	const bytes = await generateImage(imageCfg(`${up.url}/v1`), "p", { timeout: 5 });
	assert.deepEqual([...bytes], [...jpeg]);
	const download = surge.calls.at(-1);
	assert.deepEqual([download.method, download["binary-mode"], download.headers.Accept], ["GET", true, "image/*"]);
});

test("generateImage：下载失败、上游报错、连不上、返回空图片都抛出中文信息", async t => {
	const holder = {};
	const up = await startFakeProvider({ image: () => ({ body: { data: [{ url: `${holder.url}/files/missing.png` }] } }), file: () => ({ status: 404, body: {} }) });
	holder.url = up.url;
	const bad = await startFakeProvider({ image: () => ({ status: 401, body: { error: { message: "密钥无效" } } }) });
	const empty = await startFakeProvider({ image: () => ({ body: { data: [{ b64_json: "=" }] } }) });
	t.after(() => Promise.all([up.close(), bad.close(), empty.close()]));
	surge.reset();
	await assert.rejects(generateImage(imageCfg(`${up.url}/v1`), "p", { timeout: 5 }), /下载图片失败：HTTP 404/);
	await assert.rejects(generateImage(imageCfg(`${bad.url}/v1`), "p", { timeout: 5 }), /上游返回 401：密钥无效/);
	await assert.rejects(generateImage(imageCfg(`${empty.url}/v1`), "p", { timeout: 5 }), /上游图片的 Base64 格式无效/);
	await assert.rejects(generateImage(imageCfg("http://127.0.0.1:1/v1"), "p", { timeout: 5 }), /连不上画图服务/);
});

test("publishImage：存进本地存储，地址在千问图片的主机名下，尺寸来自图片本身", () => {
	surge.reset();
	const png = publishImage(fakePng(800, 600));
	assert.match(png.url, new RegExp(`^https://${IMAGE_HOST.replaceAll(".", "\\.")}${IMAGE_PATH}[0-9a-f]{32}\\.png$`));
	assert.deepEqual([png.width, png.height], [800, 600]);
	const id = /([0-9a-f]{32})\.png$/.exec(png.url)[1];
	const saved = JSON.parse(surge.store.get(`SiriLLMImage_${id}`));
	assert.equal(saved.mime, "image/png");
	assert.equal(saved.b64, bytesToBase64(fakePng(800, 600)));

	const jpg = publishImage(fakeJpeg(300, 200));
	assert.match(jpg.url, /\.jpg$/);
	assert.deepEqual([jpg.width, jpg.height], [300, 200]);
});

test("publishImage：认不出的格式、太大的图片都会拒绝，且不留下数据", () => {
	surge.reset();
	assert.throws(() => publishImage(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), /格式不支持/);
	assert.throws(() => publishImage(new Uint8Array(MAX_IMAGE_BYTES + 1)), /图片太大（9\.1 MB），超过了本地能存的 9\.0 MB/);
	assert.deepEqual(storedKeys(), []);
});

test("publishImage：只保留最新的 5 张，旧的被删掉", () => {
	surge.reset();
	const ids = Array.from({ length: 7 }, (_, i) => /([0-9a-f]{32})\.png$/.exec(publishImage(fakePng(100 + i, 100)).url)[1]);
	assert.equal(storedKeys().length, 5);
	assert.deepEqual(storedKeys().sort(), ids.slice(2).map(id => `SiriLLMImage_${id}`).sort());
	assert.deepEqual(JSON.parse(surge.store.get("SiriLLM")).images, ids.slice(2).map(id => ({ id, n: 1 })));
});

test("publishImage：超过一块的大图分块存，上限那么大的图也存得下，取回来一字节不差", () => {
	surge.reset();
	const big = fakePng(4000, 3000, 3_000_000);
	const id = /([0-9a-f]{32})\.png$/.exec(publishImage(big).url)[1];
	assert.deepEqual(storedKeys().sort(), [`SiriLLMImage_${id}`, `SiriLLMImage_${id}_1`], "3 MB 的图以前会被拒绝");
	assert.equal(loadImage(id).b64, bytesToBase64(big));

	surge.reset();
	const overhead = fakePng(8000, 8000, 1).length - 1;
	const max = fakePng(8000, 8000, MAX_IMAGE_BYTES - overhead);
	assert.equal(max.length, MAX_IMAGE_BYTES);
	const maxId = /([0-9a-f]{32})\.png$/.exec(publishImage(max).url)[1];
	assert.equal(storedKeys().length, 4);
	assert.equal(loadImage(maxId).b64, bytesToBase64(max));
});

test("设置面板里写的图片大小上限，和代码里的一致", () => {
	assert.ok(readFileSync(new URL("../src/web/client/app.mjs", import.meta.url), "utf8").includes(`图片要小于 ${MAX_IMAGE_BYTES / 1e6} MB`));
});

test("inspectImage：给出格式和尺寸；太大、认不出格式时抛出和发布图片时一样的说明，而且不存任何东西", () => {
	surge.reset();
	assert.deepEqual(inspectImage(fakePng(640, 480)), { mime: "image/png", ext: "png", width: 640, height: 480, known: true });
	assert.deepEqual(inspectImage(fakeJpeg(800, 600)), { mime: "image/jpeg", ext: "jpg", width: 800, height: 600, known: true });
	assert.throws(() => inspectImage(fakePng(8, 8, MAX_IMAGE_BYTES)), /图片太大（9\.1 MB），超过了本地能存的 9\.0 MB/);
	assert.throws(() => inspectImage(Uint8Array.from([1, 2, 3])), /图片格式不支持/);
	assert.equal(storedKeys().length, 0);
	assert.equal(surge.store.has("SiriLLM"), false);
});

test("generateImage：生成断线、503、网络超时都只 POST 一次，统计独立于对话请求", async t => {
	let failure;
	const posted = stubHttp(t, "post", (_, callback) => failure === 503 ? callback(null, { status: 503 }, "private rejection") : callback(failure));
	for (const [reason, message, category] of [["Read stream EOF", /网络连接中断/, "network"], [503, /上游返回 503：服务繁忙/, "http"], ["timeout", /宿主网络超时/, "network_timeout"]]) {
		failure = reason;
		posted.length = 0;
		const metrics = { calls: 1 };
		await assert.rejects(generateImage(imageCfg("https://example.com/v1"), "p", { timeout: 30, metrics }), message);
		assert.equal(posted.length, 1);
		assert.deepEqual([metrics.calls, metrics.imageCalls, metrics.downloadCalls], [1, 1, undefined]);
		assert.deepEqual([metrics.stage, metrics.category], ["image", category]);
		assert.equal(metrics.status, reason === 503 ? 503 : undefined);
		assert.ok(metrics.imageMs >= 0);
		assert.doesNotMatch(JSON.stringify(metrics), /private rejection/);
	}
});

test("generateImage：下载断线只重发 GET，不重发生成；下载只能用生成剩下的时间", async t => {
	const png = fakePng(64, 64);
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const posted = stubHttp(t, "post", (_, callback) => {
		now += 1100;
		callback(null, { status: 200, headers: { "content-type": "application/json" } }, JSON.stringify({ data: [{ url: `https://${IMAGE_HOST}/a.png` }] }));
	});
	const got = stubHttp(t, "get", (_, callback, count) => (count === 1 ? callback("Read stream EOF") : callback(null, { status: 200, headers: { "content-type": "image/png" } }, png)));
	const metrics = { calls: 1 };
	const bytes = await generateImage(imageCfg("https://example.com/v1"), "p", { timeout: 30, metrics });
	assert.deepEqual([...bytes], [...png]);
	assert.equal(posted.length, 1);
	assert.equal(got.length, 2);
	assert.deepEqual(metrics, { calls: 1, imageCalls: 1, imageMs: 1100, downloadCalls: 2, downloadMs: 0 });
	assert.equal(got[0].timeout, 28);
	assert.ok(got[1].timeout <= got[0].timeout, "重发下载用的是下载剩下的时间");
});

test("generateImage：预算耗尽后不启动生成或下载", async t => {
	const png = fakePng(64, 64);
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const posted = stubHttp(t, "post", (_, callback) => {
		now += 1100;
		callback(null, { status: 200, headers: { "content-type": "application/json" } }, JSON.stringify({ data: [{ url: `https://${IMAGE_HOST}/a.png` }] }));
	});
	const got = stubHttp(t, "get", (_, callback) => callback(null, { status: 200, headers: { "content-type": "image/png" } }, png));
	const image = imageCfg("https://example.com/v1");
	await assert.rejects(generateImage(image, "p", { timeout: 0 }), { category: "script_timeout" });
	assert.equal(posted.length, 0);
	const metrics = {};
	await assert.rejects(generateImage(image, "p", { timeout: 1, metrics }), { category: "script_timeout" });
	assert.deepEqual([posted.length, got.length], [1, 0]);
	assert.deepEqual([metrics.stage, metrics.category, metrics.imageMs], ["download", "script_timeout", 1100]);
});

test("generateImage：拒绝缺描述、多张图片和认证信息回显，非法输入不产生费用", async t => {
	const posted = stubHttp(t, "post", (_, callback) => callback("unexpected"));
	const image = { ...imageCfg("https://example.test/v1"), headers: { "X-Custom": "sensitive-value", Cookie: "session=test-cookie" } };
	for (const prompt of ["", " ", null, 42, {}]) await assert.rejects(generateImage(image, prompt, { timeout: 5 }), /绘图描述/);
	for (const secret of ["k-img", "sensitive-value", "test-cookie"]) {
		await assert.rejects(generateImage(image, "包含 " + secret, { timeout: 5 }), { message: "绘图描述包含认证信息，已拦截。" });
	}
	await assert.rejects(generateImage({ ...image, extra: { n: 2 } }, "狐狸", { timeout: 5 }), /每次只能生成一张/);
	assert.equal(posted.length, 0);
});

test("generateImage：下载请求只带公共头和用户策略，拦截非 HTTP(S)、含认证或畸形地址", async t => {
	let url;
	const image = { ...imageCfg("https://example.test/v1"), headers: { "X-Api-Key": "custom-key-value", Cookie: "session=test-cookie" }, userAgent: "private-agent" };
	const png = fakePng(11, 17);
	stubHttp(t, "post", (_, callback) => callback(null, { status: 200 }, JSON.stringify({ data: [{ url }] })));
	const gets = stubHttp(t, "get", (_, callback) => callback(null, { status: 200, headers: { "content-type": "image/png; charset=binary" } }, png));
	for (url of ["file:///tmp/picture", "javascript:secret", "https://user:pass@x.test/x", "https://x.test/a\nsecret", "https://x.test/%zz", "https://x.test/custom-key-value", "https://x.test/a?q=k%2Dimg", "https://x.test/?q=test-cookie"]) {
		await assert.rejects(generateImage(image, "企鹅", { timeout: 5 }), /图片下载地址/);
	}
	assert.equal(gets.length, 0);
	url = "https://cdn.test/output.png?Expires=42&Signature=xxx";
	const bytes = await generateImage(image, "企鹅", { timeout: 5, policy: "测试策略" });
	assert.equal(imageBase64(bytes), Buffer.from(png).toString("base64"));
	assert.equal(gets.length, 1);
	assert.deepEqual([gets[0].url, gets[0].policy, Object.keys(gets[0].headers).sort()], [url, "测试策略", ["Accept", "User-Agent"]]);
	assert.doesNotMatch(JSON.stringify(gets[0]), /custom-key-value|test-cookie|private-agent|k-img/);
});

test("generateImage：MIME 必须与真实字节一致，超过上限、空图、过期下载均失败", async t => {
	const image = imageCfg("https://example.test/v1");
	const png = fakePng(80, 50);
	const b64 = Buffer.from(png).toString("base64");
	let body = geminiReply([inline(b64, "image/jpeg")]);
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	stubHttp(t, "post", (_, callback) => callback(null, { status: 200 }, body));
	const get = stubHttp(t, "get", (_, callback, count) => {
		if (count === 2) now += 5000;
		callback(null, { status: 200, headers: { "Content-Type": count === 1 ? "image/webp" : "image/png" } }, png);
	});
	await assert.rejects(generateImage(image, "p", { timeout: 5 }), /图片格式与声明的类型不符/);
	body = JSON.stringify({ data: [{ b64_json: b64.slice(0, -4) }] });
	await assert.rejects(generateImage(image, "p", { timeout: 5 }), /数据不完整/);
	body = JSON.stringify({ data: [{ b64_json: "A".repeat(MAX_IMAGE_BYTES * 4 / 3 + 4) }] });
	await assert.rejects(generateImage(image, "p", { timeout: 5 }), /图片太大/);
	assert.equal(get.length, 0);
	body = JSON.stringify({ data: [{ url: "https://cdn.test/img" }] });
	await assert.rejects(generateImage(image, "p", { timeout: 5 }), /图片格式与声明的类型不符/);
	const metrics = {};
	await assert.rejects(generateImage(image, "p", { timeout: 5, metrics }), { category: "script_timeout" });
	assert.deepEqual([metrics.stage, metrics.downloadMs, metrics.downloadCalls, metrics.imageCalls], ["download", 5000, 1, 1]);
});

test("generateImage：只记录有依据的绘图 Token，保留原 Base64，不覆盖模型用量", async t => {
	const image = imageCfg("https://example.test/v1");
	const b64 = Buffer.from(fakeJpeg(24, 20)).toString("base64");
	let body;
	stubHttp(t, "post", (_, callback) => callback(null, { status: 200 }, JSON.stringify(body)));
	for (const native of [false, true]) {
		body = native
			? { ...JSON.parse(geminiReply([inline(b64)])), usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 99, thoughtsTokenCount: 3, cachedContentTokenCount: 1 } }
			: { data: [{ b64_json: b64 }], usage: { input_tokens: 5, output_tokens: 99, output_tokens_details: { reasoning_tokens: 3 }, input_tokens_details: { cached_tokens: 1 } } };
		const metrics = { calls: 1, inputTokens: 51 };
		const bytes = await generateImage(image, "企鹅", { timeout: 5, metrics });
		assert.equal(imageBase64(bytes), b64);
		assert.deepEqual([metrics.calls, metrics.imageCalls, metrics.inputTokens], [1, 1, 51]);
		assert.deepEqual(metrics.imageUsage, { inputTokens: 5, outputTokens: 99, reasoningTokens: 3, cachedTokens: 1 });
		assert.ok(!JSON.stringify(metrics).includes(b64));
	}
	body = { data: [{ b64: b64 }], usage: { input_tokens: -10, output_tokens: "90" } };
	const metrics = {};
	await generateImage(image, "企鹅", { timeout: 5, metrics });
	assert.equal(metrics.imageUsage, undefined);
});

test("parseImageResponse：损坏的返回结构或未完成的响应不可被当成图片", () => {
	for (const value of [null, {}, [], true, { data: { 0: { b64: "payload" } } }, { data: [{ b64: {} }] },
		{ candidates: [{ content: { parts: "text" } }] }, { candidates: [{ content: { parts: [null, { inlineData: { data: 54 } }] } }] },
		{ status: "incomplete", data: [{ b64_json: "QUJD" }] }, { status: "failed", data: [{ b64_json: "QUJD" }] },
	]) {
		assert.throws(() => parseImageResponse(200, JSON.stringify(value)), { name: "UpstreamError" });
	}
});
