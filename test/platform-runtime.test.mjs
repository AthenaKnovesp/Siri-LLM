import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { bundleOptions } from "../bundle-options.mjs";
import { bytesToBase64 } from "../src/core/bytes.mjs";
import { BAIDU_SEARCH_URL, ENTRY_PATH, OAUTH_HOST, PANEL_PATH, PATTERNS, SIRI_HOST } from "../src/core/constants.mjs";
import { AGENTS, argString, composeBody, fakeJpeg, fakePng, joinDeltas, parseFrames, reply, siriBody, startFakeProvider, startUpstream, visionBody } from "./helpers.mjs";
import { createLoon, createQuantumultX, createStash } from "./platform-env.mjs";
import { createSurge } from "./surge-env.mjs";
import { getSecret, putSecret, seedVault } from "./vault-fixtures.mjs";

/**
 * 在四个平台的模拟环境里跑最终打包出来的脚本（和 bundle.test.mjs 一样用发布的文件，不用源码）。
 * 模拟环境只有各自工具的全局变量；只验证脚本和各工具文档里写的接口对得上，不等于真机验证。
 */
const { outputFiles } = await build({ ...bundleOptions, write: false, logLevel: "silent" });
const code = Object.fromEntries(outputFiles.map(file => [basename(file.path), file.text]));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const SIRI_URL = `https://${SIRI_HOST}/v1/sessions/responses`;
const ask = JSON.stringify(siriBody([{ type: "text", text: "嘿Siri你好" }]));
const openaiReply = content => ({ choices: [{ message: { content } }] });
const toolCall = args => ({ choices: [{ message: { content: null, tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify(args) } }] } }] });

/** 在沙盒里跑一个打包文件，返回 $done 收到的参数 */
function run(env, file, { argument, body, url = SIRI_URL, headers = {}, method = "POST", trigger } = {}) {
	env.done.length = 0;
	const sandbox = { ...env.globals, console: { log() {} }, $argument: argument, $trigger: trigger, $request: { url, method, headers, body } };
	vm.createContext(sandbox);
	vm.runInContext(code[file], sandbox, { filename: file });
	return env.waitDone();
}

/** Quantumult X 没有模块参数，Stash 的覆写参数要自己传 $argument：不传时设置只能是设置面板存下来的 */
function saveSettings(env, { RelayKey, GrokKey, ...settings }) {
	const credentials = {};
	if (RelayKey) {
		const source = new URL(settings.RelayURL);
		credentials.RelayKey = { origin: source.origin, value: RelayKey };
	}
	if (GrokKey) credentials.GrokKey = { origin: "https://api.x.ai:443", value: GrokKey };
	env.store.set("SiriLLMSettings", JSON.stringify(settings));
	if (RelayKey || GrokKey) putSecret(env.store, "SiriLLMSettings", credentials);
}
const relaySettings = up => ({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m", RelayKey: "k" });

test("Quantumult X：请求脚本走通一次 Siri 请求，交给 $done 的是 QX 的响应形状，设置和状态都在 $prefs 里", async t => {
	const up = await startUpstream((_, res) => reply(res, openaiReply("来自 QX 的回答")));
	t.after(() => up.close());
	const qx = createQuantumultX();
	saveSettings(qx, relaySettings(up));
	const out = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(qx.done.length, 1);
	assert.equal(out.status, "HTTP/1.1 200 OK", "QX 要状态行，不是 { response }");
	assert.ok(!("response" in out));
	assert.match(out.headers["Content-Type"], /text\/event-stream/);
	assert.equal(joinDeltas(parseFrames(out.body)).json.content, "来自 QX 的回答");
	assert.equal(JSON.parse(qx.store.get("SiriLLM")).ok, 1);
	assert.equal(up.requests[0].headers.authorization, "Bearer k");
	assert.equal(qx.calls[0].opts.redirection, false);
});

test("Quantumult X：配置没填好时，提示去设置面板补（QX 没有模块参数）", async () => {
	const qx = createQuantumultX();
	const out = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(joinDeltas(parseFrames(out.body)).json.content, "还没配置好\n原因：Grok 的密钥（GrokKey）没填。\n处理：请从 iOS 设置 > 千问 > 反馈与申诉打开设置面板，在「模型」页修改并保存。");
});

test("Quantumult X：放行 = 自己把原请求发给原服务器，响应原样交回（去掉长度和编码头），请求头和请求体照原样带上", async t => {
	const up = await startUpstream((_, res) => {
		res.writeHead(200, { "content-type": "text/event-stream", "x-upstream": "1" });
		res.end("data: 原服务器的回答\n\n");
	});
	t.after(() => up.close());
	const qx = createQuantumultX();
	qx.route = url => url.replace(`https://${SIRI_HOST}`, up.url);
	saveSettings(qx, { EnableChat: "0" });
	const headers = { Authorization: "Bearer abc", "User-Agent": "Siri (iPhone - Version 27.3.0)", Host: SIRI_HOST, "Content-Length": "999", "Accept-Encoding": "gzip", ":authority": SIRI_HOST };
	const out = await run(qx, "SiriLLM.request.js", { body: ask, headers });
	assert.equal(out.status, "HTTP/1.1 200 OK");
	assert.equal(out.body, "data: 原服务器的回答\n\n");
	assert.match(out.headers["content-type"], /text\/event-stream/);
	assert.equal(out.headers["x-upstream"], "1");
	for (const name of ["content-length", "content-encoding", "transfer-encoding", "connection"]) assert.ok(!(name in out.headers), `响应里不该带 ${name}`);
	const seen = up.requests[0];
	assert.equal(seen.method, "POST");
	assert.equal(seen.headers.authorization, "Bearer abc");
	assert.equal(seen.headers["user-agent"], "Siri (iPhone - Version 27.3.0)");
	assert.deepEqual(seen.body, JSON.parse(ask));
	assert.ok(seen.headers.host.startsWith("127.0.0.1"), "Host 不照搬");
	const sent = qx.calls[0];
	for (const name of ["Host", "Content-Length", "Accept-Encoding", ":authority"]) assert.ok(!(name in sent.headers), `转发的请求不带 ${name}`);
	assert.deepEqual(qx.calls.map(call => call.url), [SIRI_URL], "只转交千问一次");
	assert.equal(qx.store.has("SiriLLMSessions"), false, "放行的内容不写入追问历史");
	assert.equal(qx.done.length, 1);
});

test("Quantumult X：放行时连不上原服务器，给 502，不会没有响应；看不懂的请求即使关闭接管也不放行，通知走 $notify", async () => {
	const qx = createQuantumultX();
	qx.route = () => "http://127.0.0.1:1/v1/sessions/responses";
	saveSettings(qx, { Provider: "grok", GrokKey: "k", EnableChat: "0" });
	const unknown = await run(qx, "SiriLLM.request.js", { body: JSON.stringify({ hello: 1 }) });
	assert.match(joinDeltas(parseFrames(unknown.body)).json.content, /本机停止/);
	assert.equal(qx.calls.length, 0);
	const out = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(qx.calls.length, 1);
	assert.equal(out.status, "HTTP/1.1 502 Bad Gateway");
	assert.equal(out.body, "Bad Gateway");
	assert.equal(qx.notifications.length, 1);
	assert.equal(qx.notifications[0].title, "Siri 大模型");
	assert.equal(qx.notifications[0].subtitle, "请求格式无法识别，已在本机停止。");
});

test("Quantumult X：大图通过 bodyBytes 下载，分块保存、按原样拼回，缺块时返回 404", async t => {
	const png = fakePng(1600, 1200, 2_300_000);
	const holder = {};
	const up = await startFakeProvider({
		chat: () => ({ body: toolCall({ prompt: "a penguin", caption: "一只企鹅" }) }),
		image: () => ({ body: { data: [{ url: `${holder.url}/files/a.png` }] } }),
		file: () => ({ bytes: png, type: "image/png" }),
	});
	holder.url = up.url;
	t.after(() => up.close());
	const qx = createQuantumultX();
	saveSettings(qx, { ...relaySettings(up), ImageProvider: "relay", ImageModel: "img" });
	const out = await run(qx, "SiriLLM.request.js", { body: JSON.stringify(siriBody([{ type: "text", text: "嘿Siri让千问画一只企鹅" }])) });
	const frames = parseFrames(out.body);
	assert.equal(joinDeltas(frames).json.content, "一只企鹅");
	const url = frames.find(f => f.event.endsWith("images[].added")).data["session.response.choices[].items[].image_generator_call.images[].added"].image.url;
	assert.ok(qx.calls.some(call => call.url.endsWith("/files/a.png")));
	const keys = [...qx.store.keys()].filter(key => key.startsWith("SiriLLMImage_"));
	assert.equal(keys.length, 2);

	const served = await run(qx, "SiriLLM.image.js", { url, method: "GET" });
	assert.equal(served.status, "HTTP/1.1 200 OK");
	assert.equal(served.headers["Content-Type"], "image/png");
	assert.ok(Buffer.from(served.bodyBytes).equals(Buffer.from(png)), "图片字节一个不差");
	assert.equal(served.body, undefined, "二进制内容放在 bodyBytes 里");
	qx.store.delete(keys.find(key => key.endsWith("_1")));
	const missing = await run(qx, "SiriLLM.image.js", { url, method: "GET" });
	assert.equal(missing.status, "HTTP/1.1 404 Not Found");
	assert.equal(qx.calls.length, 3, "两次取图只读本地，未重新下载");
});

async function openQxPanel(qx) {
	const origin = `https://${OAUTH_HOST}`;
	seedVault(qx.store);
	const entry = await run(qx, "SiriLLM.account.js", { url: `${origin}${ENTRY_PATH}`, method: "GET" });
	assert.equal(entry.status, "HTTP/1.1 302 Found");
	const location = new URL(entry.headers.Location);
	const token = location.searchParams.get("t");
	assert.match(token, /^[0-9a-f]{32}$/);

	const page = await run(qx, "SiriLLM.account.js", { url: `${origin}${PANEL_PATH}?t=${token}`, method: "GET" });
	assert.equal(page.status, "HTTP/1.1 200 OK");
	assert.ok(page.body.includes('"app":"Quantumult X"'));

	return async (action, body = {}) => {
		const out = await run(qx, "SiriLLM.web.js", { url: `${origin}${PANEL_PATH}api/${action}`, headers: { "x-siri-token": token, "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
		return JSON.parse(out.body);
	};
}

test("Quantumult X：诊断仅取最近一条请求和账号响应的版本，刷新面板不会从更早记录补齐", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const t = Date.now();
	const old = { t: t - 86_400_000, feature: "chat", ok: true, ms: 20, metrics: { version: "2.0.0" } };
	const original = { name: "旧账号", version: "2.0.0", t: old.t };
	qx.store.set("SiriLLM", JSON.stringify({ last: old, history: [old], lastAccount: original }));
	const previous = await post("state");
	assert.equal(previous.diagnostics.requestVersion, "2.0.0");
	assert.equal(previous.diagnostics.accountVersion, "2.0.0");
	for (const current of [
		{ feature: "chat", ok: true, ms: 30 },
		{ feature: "chat", ok: false, ms: 10, metrics: { version: "unknown" } },
		{ feature: "vision", pass: true, baidu: true },
		{ feature: "chat", pass: true, metrics: { version: "invalid" } },
	]) {
		const lastAccount = { name: "新账号", t };
		qx.store.set("SiriLLM", JSON.stringify({ last: old, history: [{ ...current, t }, old], lastAccount }));
		const refresh = await openQxPanel(qx);
		for (const read of [post, refresh]) {
			const state = await read("state");
			assert.equal(state.history[1].metrics.version, "2.0.0");
			assert.notEqual(state.history[0].when, previous.history[0].when);
			assert.equal(state.diagnostics.requestVersion, undefined);
			assert.equal(state.diagnostics.accountVersion, undefined);
			assert.equal(state.status.lastAccount.name, "新账号");
			assert.notEqual(state.status.lastAccount.when, previous.status.lastAccount.when);
		}
	}
	const pass = { t, feature: "vision", baidu: true, pass: true, metrics: { version: "2.1.0", calls: 3, networkMs: 9 } };
	qx.store.set("SiriLLM", JSON.stringify({ last: old, history: [pass, old], lastAccount: original }));
	const forwarded = await post("state");
	assert.deepEqual(forwarded.history[0].metrics, { version: "2.1.0" });
	assert.equal(forwarded.diagnostics.requestVersion, "2.1.0");
	const current = { ...old, t, metrics: { version: "2.1.0" } };
	qx.store.set("SiriLLM", JSON.stringify({ last: current, history: [current, old], lastAccount: original }));
	const mixed = await post("state");
	assert.equal(mixed.diagnostics.requestVersion, "2.1.0");
	assert.equal(mixed.diagnostics.accountVersion, "2.0.0");
	const account = `https://${OAUTH_HOST}/gateway/oauth2/me`;
	await run(qx, "SiriLLM.account.js", { method: "GET", url: account + "?check=1" });
	assert.equal((await post("state")).diagnostics.accountVersion, "2.0.0", "探测不覆盖真实账号响应");
	await run(qx, "SiriLLM.account.js", { method: "GET", url: account });
	const updated = await post("state");
	assert.equal(updated.diagnostics.accountVersion, version);
	assert.notEqual(updated.status.lastAccount.when, previous.status.lastAccount.when);
	assert.equal(updated.diagnostics.requestVersion, "2.1.0");
	assert.equal(qx.calls.length, 0);
});

test("Quantumult X：设置面板——「反馈与申诉」跳到面板，页面知道自己在 QX 里，接口能读到 POST 的请求体并存进 $prefs", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const state = await post("state");
	assert.equal(state.ok, true);
	assert.equal(state.values.Provider, "grok");
	const saved = await post("save", { set: { Timeout: "45" } });
	assert.equal(saved.ok, true);
	assert.equal(JSON.parse(qx.store.get("SiriLLMSettings")).Timeout, "45");
});

test("Quantumult X：账号记录损坏及 OAuth 离线不改变本机加密状态", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const initial = await post("state");
	assert.equal(initial.diagnostics.encryptionReady, true);
	assert.equal(initial.diagnostics.accountReadFailed, false);
	assert.deepEqual(initial.accounts, []);
	qx.store.set("SiriLLMOAuthAccounts", "damaged-secret");
	const failed = await post("state");
	assert.equal(failed.diagnostics.encryptionReady, true);
	assert.equal(failed.diagnostics.accountReadFailed, true);
	assert.doesNotMatch(JSON.stringify(failed), /damaged-secret/);
	assert.equal(qx.calls.length, 0);
	qx.store.delete("SiriLLMOAuthAccounts");
	qx.route = () => "http://127.0.0.1:1/offline";
	const check = await post("oauth", { diagnostics: true });
	assert.equal(check.backend.ready, false);
	assert.equal(check.accountReadFailed, false);
	assert.equal((await post("state")).diagnostics.encryptionReady, true);
	assert.deepEqual(qx.calls.map(call => call.url), ["http://127.0.0.1:9999/siri-llm/oauth/status"]);
});

const jpegData = Buffer.from(fakeJpeg(64, 48)).toString("base64");
const photo = { type: "image_url", image_url: { url: "data:image/jpeg;base64," + jpegData } };

test("Quantumult X：目录跨脚本保留，任务共用供应商档位，实际降档时保留 Siri 回答并记录回执", async t => {
	const up = await startUpstream((req, res) => {
		if (req.method === "GET") return reply(res, { data: [{ id: "m", reasoning_efforts: ["low", "high"], service_tiers: ["default", "priority"] }] });
		reply(res, { ...openaiReply("已收到"), service_tier: "default", usage: { completion_tokens_details: { reasoning_tokens: 12 } } });
	});
	t.after(() => up.close());
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const values = { ...relaySettings(up), RelayEffort: "low", RelaySpeed: "fast" };
	assert.equal((await post("models", { values })).cache.status, "fresh");
	assert.equal((await post("model-capabilities", { values })).cache.status, "cached");
	assert.equal((await post("save", { set: values })).ok, true);
	const reopen = await openQxPanel(qx);
	assert.equal((await reopen("models")).cache.status, "cached");
	const answer = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(joinDeltas(parseFrames(answer.body)).json.content, "已收到");
	await run(qx, "SiriLLM.request.js", { body: JSON.stringify(visionBody([photo])), headers: { "User-Agent": AGENTS.vision } });
	assert.deepEqual(up.requests.map(({ method, body }) => [method, body?.reasoning_effort, body?.service_tier]), [
		["GET", undefined, undefined], ["POST", "low", "priority"], ["POST", "low", "priority"],
	]);
	const state = await reopen("state");
	assert.equal(state.modes.chat.verification.reportedSpeed, "standard");
	const mode = state.history[1].metrics.mode;
	assert.deepEqual([mode.selectedSpeed, mode.speed, mode.reportedSpeed, mode.reasoningTokens], ["fast", "fast", "standard", 12]);
	assert.equal((await reopen("clear-model-cache")).ok, true);
	assert.equal((await reopen("state")).modes.chat.cache.status, "empty");
	assert.equal((await reopen("models")).cache.status, "fresh");
	assert.equal(up.requests.length, 4);
});

test("Quantumult X：刷新后失效的显式档位保留原值，Siri 和连接测试都在本机提示，恢复支持后照常发送", async t => {
	let tiers = ["default", "priority"];
	const up = await startUpstream((req, res) => req.method === "GET"
		? reply(res, { data: [{ id: "m", service_tiers: tiers }] })
		: reply(res, openaiReply("收到")));
	t.after(() => up.close());
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const values = { ...relaySettings(up), RelaySpeed: "fast" };
	await post("models", { values });
	assert.equal((await post("save", { set: values })).ok, true);
	tiers = ["default"];
	const refreshed = await post("model-capabilities", { force: true });
	assert.match(refreshed.conflict, /不支持速度 fast/);
	assert.equal((await post("test")).metrics.calls, 0);
	const blocked = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.match(joinDeltas(parseFrames(blocked.body)).json.content, /不支持速度 fast/);
	const state = await post("state");
	assert.equal(state.values.RelaySpeed, "fast");
	assert.equal(state.history[0].metrics.calls, 0);
	assert.equal(state.history[0].metrics.mode, undefined, "未发送的请求不应产生实际发送档位");
	assert.deepEqual(up.requests.map(item => item.method), ["GET", "GET"]);
	tiers = ["fast"];
	await post("models", { force: true });
	const ok = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(joinDeltas(parseFrames(ok.body)).json.content, "收到");
	assert.deepEqual(up.requests.map(item => item.method), ["GET", "GET", "GET", "POST"]);
	assert.equal(up.requests.at(-1).body.service_tier, "fast");
});

test("Quantumult X：通过面板为创作和识图指定模型，普通对话保持原配置", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: openaiReply("收到") }) });
	t.after(() => up.close());
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const set = {
		...relaySettings(up), ComposeProvider: "custom:compose", VisionProvider: "custom:camera", CustomIds: "camera,compose",
		Custom_compose_URL: `${up.url}/v1`, Custom_compose_Key: "k", Custom_compose_Model: "writer",
		Custom_camera_URL: `${up.url}/camera`, Custom_camera_Key: "camera-key", Custom_camera_Model: "viewer",
	};
	assert.equal((await post("save", { set })).ok, true);
	await run(qx, "SiriLLM.request.js", { body: ask });
	await run(qx, "SiriLLM.request.js", { body: JSON.stringify(composeBody([{ type: "text", text: "写信" }])), headers: { "User-Agent": AGENTS.compose } });
	await run(qx, "SiriLLM.request.js", { body: JSON.stringify(visionBody([photo])), headers: { "User-Agent": AGENTS.vision } });
	assert.deepEqual(up.requests.map(req => [req.url, req.body.model, req.headers.authorization]), [
		["/v1/chat/completions", "m", "Bearer k"],
		["/v1/chat/completions", "writer", "Bearer k"],
		["/camera/chat/completions", "viewer", "Bearer camera-key"],
	]);
	assert.deepEqual(up.requests[2].body.messages[1].content, [photo]);
});

test("Quantumult X：同一账号带图追问，切换服务商后不再附带，清除会话同时清除文字和照片", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: openaiReply("照片里有只猫") }) });
	t.after(() => up.close());
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	await post("save", { set: relaySettings(up) });
	const start = async () => {
		const first = await run(qx, "SiriLLM.request.js", { body: JSON.stringify(siriBody([photo, { type: "text", text: "看看这张照片" }])) });
		const created = parseFrames(first.body).find(frame => frame.event === "session.created");
		return `https://${SIRI_HOST}/v1/sessions/${created.data["session.created"].id}/responses`;
	};
	const follow = async url => {
		const body = { ...siriBody([{ type: "text", text: "什么颜色" }]), previous_choice_id: "choice_x" };
		await run(qx, "SiriLLM.request.js", { body: JSON.stringify(body), url });
		return up.requests.at(-1).body.messages.slice(1);
	};
	const url = await start();
	const continued = await follow(url);
	assert.deepEqual(continued[0].content[0], photo);
	assert.equal(continued[1].content, "照片里有只猫");
	assert.equal(continued[2].content, "什么颜色");
	const change = { Provider: "custom:alt", CustomIds: "alt", Custom_alt_URL: `${up.url}/v1`, Custom_alt_Key: "k", Custom_alt_Model: "m" };
	assert.equal((await post("save", { set: change })).ok, true);
	const standalone = [{ role: "user", content: "什么颜色" }];
	assert.deepEqual(await follow(url), standalone, "相同地址、密钥和模型，不同服务商");
	const next = await start();
	assert.ok(qx.store.get("SiriLLMPhotos").includes(jpegData));
	assert.equal((await post("clear-conversations")).ok, true);
	for (const key of ["SiriLLMSessions", "SiriLLMPhotos"]) assert.deepEqual(JSON.parse(qx.store.get(key) || "{}"), {});
	assert.equal(JSON.parse(qx.store.get("SiriLLM")).ok, 4, "保留统计");
	assert.deepEqual(await follow(next), standalone);
	assert.equal(JSON.parse(qx.store.get("SiriLLMSettings")).Provider, "custom:alt");
});

test("Quantumult X：自定义余额拒绝改为跨源地址，查询时关闭重定向，刷新失败标出旧余额", async t => {
	let status = 200;
	const up = await startFakeProvider({ other: () => ({ status, body: { data: { balance: 6.5 } } }) });
	t.after(() => up.close());
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const set = {
		Provider: "custom:abc", CustomIds: "abc", Custom_abc_URL: `${up.url}/v1`, Custom_abc_Model: "m", Custom_abc_Key: "key",
		Custom_abc_BalanceURL: `${up.url}/balance`, Custom_abc_BalancePath: "data.balance",
	};
	assert.equal((await post("save", { set })).ok, true);
	assert.equal((await post("save", { set: { Custom_abc_URL: "https://other.test" } })).ok, false);
	const fresh = await post("balance");
	assert.equal(fresh.balance, "6.5");
	assert.equal(fresh.balanceInfo.status, "fresh");
	assert.equal(qx.calls[0].opts.redirection, false);
	assert.equal((await post("balance")).balanceInfo.status, "cached");
	status = 503;
	const stale = await post("balance", { force: true });
	assert.deepEqual([stale.balance, stale.balanceInfo.status, stale.balanceInfo.updatedAt], ["6.5", "stale", fresh.balanceInfo.updatedAt]);
	assert.equal(qx.calls.length, 2);
});

test("Loon：$argument 是对象（值可以是数字），请求走通；本地响应还是 { response }，格式错误本机处理，通知走 $notification", async t => {
	const up = await startUpstream((_, res) => reply(res, openaiReply("来自 Loon 的回答")));
	t.after(() => up.close());
	const loon = createLoon();
	const argument = { ...relaySettings(up), Timeout: 60, EnableChat: "1", LogLevel: "WARN", ImageProvider: "" };
	const out = await run(loon, "SiriLLM.request.js", { body: ask, argument });
	assert.equal(out.response.status, 200);
	assert.equal(joinDeltas(parseFrames(out.response.body)).json.content, "来自 Loon 的回答");

	const passThrough = await run(loon, "SiriLLM.request.js", { body: JSON.stringify({ hello: 1 }), argument });
	assert.match(joinDeltas(parseFrames(passThrough.response.body)).json.content, /本机停止/);
	assert.equal(loon.calls.length, 1);
	assert.equal(loon.notifications.length, 1);
	assert.equal(loon.notifications[0].subtitle, "请求格式无法识别，已在本机停止。");
});

test("Loon：配置没填好时，提示设置面板入口和插件参数优先级", async () => {
	const loon = createLoon();
	const out = await run(loon, "SiriLLM.request.js", { body: ask, argument: { Provider: "claude", ClaudeKey: "" } });
	assert.equal(joinDeltas(parseFrames(out.response.body)).json.content, "还没配置好\n原因：Claude 的密钥（ClaudeKey）没填。\n处理：请从 iOS 设置 > 千问 > 反馈与申诉打开设置面板，在「模型」页修改并保存。面板保存的设置优先于 Loon 的插件参数。");
});

/** 走一遍设置面板：入口 → 保存一项 → 恢复，返回恢复之后的存储和状态 */
async function saveThenReset(env) {
	const origin = `https://${OAUTH_HOST}`;
	seedVault(env.store);
	const entry = await run(env, "SiriLLM.account.js", { url: `${origin}${ENTRY_PATH}`, method: "GET" });
	const token = new URL(entry.response.headers.Location).searchParams.get("t");
	const post = async (action, body) => JSON.parse((await run(env, "SiriLLM.web.js", { url: `${origin}${PANEL_PATH}api/${action}`, headers: { "x-siri-token": token, "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) })).response.body);
	assert.equal((await post("save", { set: { Timeout: "45" } })).ok, true);
	assert.equal(JSON.parse(env.store.get("SiriLLMSettings")).Timeout, "45");
	assert.equal((await post("reset", {})).ok, true);
	return post("state", {});
}

test("Loon：恢复设置真的把存储项删掉（util 的 Storage 在 Loon 上删不掉）", async () => {
	const loon = createLoon();
	const state = await saveThenReset(loon);
	assert.ok(!loon.store.has("SiriLLMSettings"), "写 undefined 就是删除");
	assert.equal(state.values.Timeout, "60");
});

test("Stash：恢复设置写成空串（没有删除接口），读取仍然正常、回到默认值", async () => {
	const stash = createStash();
	const state = await saveThenReset(stash);
	assert.equal(stash.store.get("SiriLLMSettings"), "");
	assert.equal(state.ok, true);
	assert.equal(state.values.Timeout, "60");
});

test("Stash：配置没填好时提示设置面板入口和覆写参数优先级；本地响应还是 { response }", async () => {
	const stash = createStash();
	const out = await run(stash, "SiriLLM.request.js", { body: ask });
	assert.equal(out.response.status, 200);
	assert.equal(joinDeltas(parseFrames(out.response.body)).json.content, "还没配置好\n原因：Grok 的密钥（GrokKey）没填。\n处理：请从 iOS 设置 > 千问 > 反馈与申诉打开设置面板，在「模型」页修改并保存。面板保存的设置优先于 Stash 的覆写参数。");
});

/** 覆写里 argument 的写法被 Stash 代入后的样子：每项参数的 JSON 值，开关是 true / false */
const stashArgument = values => JSON.stringify(values);

const defaults = { Provider: "grok", GrokKey: "" };
for (const [platform, create, argument] of [
	["Quantumult X", createQuantumultX, undefined],
	["Surge", createSurge, argString(defaults)],
	["Loon", createLoon, defaults],
	["Stash", createStash, stashArgument(defaults)],
]) {
	test(`${platform}：首次初始化后保存 GPT，账号响应禁止缓存、名称按平台默认模板生成，Siri 使用新模型`, async t => {
		let reject = false;
		const up = await startFakeProvider({ chat: () => reject
			? { status: 401, body: { error: { message: "invalid key" } } }
			: { body: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] } } });
		t.after(() => up.close());
		const env = create();
		env.route = url => url.replace("https://api.openai.com", up.url);
		const origin = `https://${OAUTH_HOST}`;
		const response = out => platform === "Quantumult X" ? out : out.response;
		const id = "1793813883774883824";
		const jwt = `h.${Buffer.from(JSON.stringify({ sub: id })).toString("base64url")}.s`;
		const headers = { Authorization: `Bearer ${jwt}` };
		const account = async () => response(await run(env, "SiriLLM.account.js", { argument, method: "GET", url: `${origin}/gateway/oauth2/me`, headers }));
		const before = await account();
		assert.equal(JSON.parse(before.body).name, "Grok · 缺少密钥");

		const entry = async () => response(await run(env, "SiriLLM.account.js", { argument, method: "GET", url: origin + ENTRY_PATH }));
		const first = (await entry()).headers.Location;
		const challenge = new URL(first).searchParams.get("t");
		const page = response(await run(env, "SiriLLM.account.js", { argument, method: "GET", url: first }));
		assert.match(page.body, /getRandomValues/);
		const key = randomBytes(64).toString("hex");
		const init = response(await run(env, "SiriLLM.web.js", {
			argument, url: `${origin}${PANEL_PATH}api/init`, body: JSON.stringify({ key }),
			headers: { Origin: origin, "Content-Type": "application/json", "x-siri-token": challenge },
		}));
		assert.deepEqual(JSON.parse(init.body), { ok: true });
		const token = new URL((await entry()).headers.Location).searchParams.get("t");
		assert.notEqual(token, challenge);
		const post = async (action, data) => {
			const out = await run(env, "SiriLLM.web.js", { argument, url: `${origin}${PANEL_PATH}api/${action}`, headers: { "x-siri-token": token, "sec-fetch-site": "same-origin" }, body: JSON.stringify(data) });
			return JSON.parse(response(out).body);
		};
		const initial = await post("state", {});
		assert.equal(initial.diagnostics.encryptionReady, true, "未配置供应商时加密已经启用");
		assert.ok(!JSON.stringify(initial).includes(key));
		const values = { Provider: "openai", OpenAIKey: "test-key", ImageProvider: "openai" };
		assert.equal((await post("test", { values })).ok, true);
		assert.equal(JSON.parse((await account()).body).name, "Grok · 缺少密钥", "测试草稿不会改写账号名");
		const previous = (await post("state", {})).status.lastAccount;
		assert.equal(previous?.name, "Grok · 缺少密钥");
		const saved = await post("save", { set: values });
		assert.equal(saved.diagnostics.encryptionReady, true);
		for (const secret of [values.OpenAIKey, token, key]) assert.ok(!env.store.get("SiriLLMSettings").includes(secret));
		assert.equal(getSecret(env.store, "SiriLLMSettings").OpenAIKey.value, values.OpenAIKey);
		assert.equal(getSecret(env.store, "SiriLLMPanelToken").token, token);
		assert.equal(saved.status.accountName, platform === "Quantumult X" ? "GPT" : "gpt-6-luna");
		assert.deepEqual(saved.status.lastAccount, previous, "保存只更新预览，不改写上次账号响应");
		const check = response(await run(env, "SiriLLM.account.js", { argument, method: "GET", url: `${origin}/gateway/oauth2/me?check=1` }));
		assert.deepEqual(JSON.parse(check.body), { id: "0", name: saved.status.accountName });
		assert.deepEqual((await post("state", {})).status.lastAccount, previous, "Safari 测试不会覆盖账号响应记录");
		const after = await account();
		assert.deepEqual(JSON.parse(after.body), { id, name: saved.status.accountName });
		assert.equal((await account()).body, after.body, "连续两次读取同一个账号应得到相同的名称和 ID");
		assert.equal(up.requests.length, 1, "只有连接测试访问模型");
		for (const res of [before, after]) assert.equal(res.headers["Cache-Control"], "no-store");

		const state = await post("state", {});
		assert.equal(state.version, version);
		assert.equal(state.diagnostics.encryptionReady, true);
		assert.equal(state.diagnostics.accountVersion, version);
		assert.equal(state.diagnostics.requestVersion, undefined, "连接测试不代表正式 Siri 请求");
		const { lastAccount } = state.status;
		assert.deepEqual(Object.keys(lastAccount).sort(), ["name", "when"]);
		assert.equal(lastAccount.name, saved.status.accountName);
		assert.match(lastAccount.when, /^\d\d-\d\d \d\d:\d\d:\d\d$/);
		const data = JSON.stringify([saved, state]);
		const box = JSON.parse(env.store.get("SiriLLMSettings")).credentials;
		for (const secret of [id, jwt, token, key, values.OpenAIKey, box.data]) assert.ok(!data.includes(secret), "面板状态不能包含账号 ID、凭据、安装密钥或密文");
		assert.equal(state.stats.total, 0, "连接测试和账号请求不计入 Siri 请求");
		assert.deepEqual(state.history, []);
		await run(env, "SiriLLM.request.js", { argument, body: ask });
		assert.deepEqual(up.requests.map(r => r.url), ["/v1/responses", "/v1/responses"]);
		assert.equal(up.requests[1].body.model, "gpt-6-luna");
		const success = await post("state", {});
		const latest = success.history[0];
		assert.equal(latest.ok, true);
		assert.equal(latest.model, "gpt-6-luna");
		assert.equal(latest.metrics.version, version);
		assert.equal(success.diagnostics.requestVersion, version);

		reject = true;
		await run(env, "SiriLLM.request.js", { argument, body: ask });
		const failure = await post("state", {});
		assert.equal(failure.history[0].ok, false);
		assert.equal(failure.history[0].metrics.version, version);
		assert.equal(failure.diagnostics.requestVersion, version);
		assert.equal(up.requests.length, 3);

		assert.equal((await post("save", { set: { EnableChat: "0" } })).ok, true);
		env.route = url => url.replace(`https://${SIRI_HOST}`, up.url);
		await run(env, "SiriLLM.request.js", { argument, body: ask });
		const passed = await post("state", {});
		assert.equal(passed.history[0].pass, true);
		assert.deepEqual(passed.history[0].metrics, { version });
		assert.equal(passed.diagnostics.requestVersion, version);
		assert.equal(passed.diagnostics.accountVersion, version);
		const cleared = await post("clear-stats", {});
		assert.deepEqual(cleared.status.lastAccount, lastAccount);
		assert.equal(cleared.diagnostics.requestVersion, undefined);
		assert.equal(cleared.diagnostics.accountVersion, version);
	});
}

test("Stash：覆写参数——$argument 是 JSON 文本、开关是 true / false，请求走通；关掉对话就原样放行", async t => {
	const up = await startUpstream((_, res) => reply(res, openaiReply("来自 Stash 的回答")));
	t.after(() => up.close());
	const stash = createStash();
	const values = { ...relaySettings(up), ImageProvider: "", MaxTokens: "", Timeout: "60", EnableChat: true, EnableCompose: true, EnableVision: true, EnableAccount: true, LogLevel: "WARN" };
	const out = await run(stash, "SiriLLM.request.js", { body: ask, argument: stashArgument(values) });
	assert.equal(out.response.status, 200);
	assert.equal(joinDeltas(parseFrames(out.response.body)).json.content, "来自 Stash 的回答");
	assert.equal(up.requests[0].headers.authorization, "Bearer k");

	const off = await run(stash, "SiriLLM.request.js", { body: ask, argument: stashArgument({ ...values, EnableChat: false }) });
	assert.equal(JSON.stringify(off), "{}", "关掉的原样放行");
	assert.equal(up.requests.length, 1, "放行时不再请求你的模型");
});

test("Stash：设置面板里存下的设置盖过覆写参数，清掉之后回到覆写参数", async t => {
	const up = await startUpstream((_, res) => reply(res, openaiReply("好")));
	t.after(() => up.close());
	const stash = createStash();
	const argument = stashArgument({ ...relaySettings(up), RelayModel: "from-params" });
	await run(stash, "SiriLLM.request.js", { body: ask, argument });
	saveSettings(stash, { RelayModel: "from-panel" });
	await run(stash, "SiriLLM.request.js", { body: ask, argument });
	stash.store.set("SiriLLMSettings", "");
	await run(stash, "SiriLLM.request.js", { body: ask, argument });
	assert.deepEqual(up.requests.map(request => request.body.model), ["from-params", "from-panel", "from-params"]);
});

test("Stash：值里有引号、换行、& = 和 ${args.x} 字样也原样收到", async t => {
	const up = await startUpstream((_, res) => reply(res, openaiReply("好")));
	t.after(() => up.close());
	const stash = createStash();
	const system = '回答要"简短"\n不要用 & = % + 这些字符\\，也别展开 ${args.RelayKey}';
	await run(stash, "SiriLLM.request.js", { body: ask, argument: stashArgument({ ...relaySettings(up), SystemPrompt: system }) });
	assert.ok(up.requests[0].body.messages[0].content.startsWith(`${system}\n`), "系统提示词原样放在最前面（后面会附上当前时间）");
});

test("Stash：首页磁贴和设置面板也读覆写参数，面板里没存过的项显示覆写参数里的值", async () => {
	const stash = createStash();
	const argument = stashArgument({ Provider: "relay", RelayURL: "http://127.0.0.1:9/v1", RelayModel: "m", RelayKey: "k", EnableCompose: false });
	const tile = await run(stash, "SiriLLM.panel.js", { argument });
	assert.match(tile.content, /对话 {2}中转 · m/);

	const origin = `https://${OAUTH_HOST}`;
	seedVault(stash.store);
	const entry = await run(stash, "SiriLLM.account.js", { url: `${origin}${ENTRY_PATH}`, method: "GET", argument });
	const token = new URL(entry.response.headers.Location).searchParams.get("t");
	const state = JSON.parse((await run(stash, "SiriLLM.web.js", { url: `${origin}${PANEL_PATH}api/state`, headers: { "x-siri-token": token, "sec-fetch-site": "same-origin" }, body: "{}", argument })).response.body);
	assert.equal(state.values.RelayModel, "m");
	assert.equal(state.values.EnableCompose, "0", "开关的 false 变成 0");
	assert.deepEqual(state.saved, [], "覆写参数不算面板存下的设置");
});

test("Stash：没被代入的参数模板（Stash 5.0 以前不认覆写参数）当作没有参数，设置面板里的设置照常生效", async t => {
	const up = await startUpstream((_, res) => reply(res, openaiReply("来自面板设置的回答")));
	t.after(() => up.close());
	const template = '{"Provider":${args.Provider|json},"RelayURL":${args.RelayURL|json},"EnableChat":${args.EnableChat|json}}';
	const stash = createStash();
	const broken = await run(stash, "SiriLLM.request.js", { body: ask, argument: template });
	assert.match(joinDeltas(parseFrames(broken.response.body)).json.content, /Grok 的密钥（GrokKey）没填/);
	saveSettings(stash, relaySettings(up));
	const out = await run(stash, "SiriLLM.request.js", { body: ask, argument: template });
	assert.equal(joinDeltas(parseFrames(out.response.body)).json.content, "来自面板设置的回答");
});

test("Stash：首页磁贴拿到的是 title / content / backgroundColor / icon（没有 Surge 的 style），颜色和图标跟着状态", async () => {
	const stash = createStash();
	const broken = await run(stash, "SiriLLM.panel.js", {});
	assert.deepEqual([broken.title, broken.backgroundColor, broken.icon, "style" in broken], ["Siri 大模型", "#FF453A", "xmark.circle", false]);
	assert.match(broken.content, /提示 {2}Grok 的密钥/);

	saveSettings(stash, { Provider: "relay", RelayURL: "http://127.0.0.1:9/v1", RelayModel: "m", RelayKey: "k" });
	const ready = await run(stash, "SiriLLM.panel.js", {});
	assert.deepEqual([ready.backgroundColor, ready.icon, "style" in ready], ["#636366", "waveform", false]);
	assert.match(ready.content, /对话 {2}中转 · m/);
});

test("设置面板页面带着各工具的名字：Loon、Stash 也一样", async () => {
	for (const [name, env] of [["Loon", createLoon()], ["Stash", createStash()]]) {
		const origin = `https://${OAUTH_HOST}`;
		seedVault(env.store);
		const entry = await run(env, "SiriLLM.account.js", { url: `${origin}${ENTRY_PATH}`, method: "GET" });
		const token = new URL(entry.response.headers.Location).searchParams.get("t");
		const page = await run(env, "SiriLLM.account.js", { url: `${origin}${PANEL_PATH}?t=${token}`, method: "GET" });
		assert.ok(page.response.body.includes(`"app":"${name}"`), name);
	}
});

test("画图成功后图片放得进 Loon / Stash 的存储（超过 5 张时旧图被删，Loon 上真删、Stash 上写空串）", async t => {
	const png = fakePng(100, 100, 200);
	const up = await startFakeProvider({
		chat: () => ({ body: toolCall({ prompt: "p", caption: "图" }) }),
		image: () => ({ body: { data: [{ b64_json: bytesToBase64(png) }] } }),
	});
	t.after(() => up.close());
	for (const [name, env] of [["Loon", createLoon()], ["Stash", createStash()]]) {
		const argument = name === "Loon" ? { ...relaySettings(up), ImageProvider: "relay", ImageModel: "img" } : undefined;
		if (!argument) saveSettings(env, { ...relaySettings(up), ImageProvider: "relay", ImageModel: "img" });
		for (let i = 0; i < 7; i++) await run(env, "SiriLLM.request.js", { body: JSON.stringify(siriBody([{ type: "text", text: `嘿Siri让千问画图${i}` }])), argument });
		const keys = [...env.store.keys()].filter(key => key.startsWith("SiriLLMImage_"));
		const live = keys.filter(key => env.store.get(key) !== "");
		assert.equal(live.length, 5, `${name} 只留最新的 5 张`);
		if (name === "Loon") assert.equal(keys.length, 5, "Loon 上旧的真删掉了");
		else assert.equal(keys.length, 7, "Stash 上旧的被写成空串");
	}
});

const chatAccount = {
	scope: "openid offline_access chatgpt.tokens.use.direct",
	id: "a".repeat(32), label: "a***@example.org · aaaaaa", clientId: "oaiapp_test", sub: "private-sub",
	secret: "b".repeat(64), refreshToken: "mock-refresh", accessToken: "mock-access", idToken: "mock-id-token",
};
const chatSettings = { Provider: "openai", OpenAIAuthType: "chatgpt", OpenAIAccountId: chatAccount.id, OpenAIModel: "gpt-example" };
const login = (qx, patch = {}) => putSecret(qx.store, "SiriLLMOAuthAccounts", [{ ...chatAccount, expiresAt: Date.now() + 3600000, ...patch }]);

test("Quantumult X：千问账户和面板预览只显示对话任务绑定的供应商与脱敏邮箱", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const expiresAt = Date.now() + 3600000;
	const other = { ...chatAccount, expiresAt, id: "c".repeat(32), label: "z***@outlook.com · cccccc", sub: "other", clientId: "oaiapp_other" };
	putSecret(qx.store, "SiriLLMOAuthAccounts", [{ ...chatAccount, expiresAt }, other]);
	const set = {
		...chatSettings, Provider: "custom:two", CustomIds: "two", Custom_two_Builtin: "openai",
		Custom_two_AuthType: "chatgpt", Custom_two_AccountId: other.id, Custom_two_Model: "gpt-6-luna",
		ComposeProvider: "openai", VisionProvider: "grok", ImageProvider: "grok", GrokKey: "test-key",
	};
	const check = async (view, name) => {
		assert.equal(view.status.accountName, name);
		const response = await run(qx, "SiriLLM.account.js", { method: "GET", url: `https://${OAUTH_HOST}/gateway/oauth2/me` });
		assert.deepEqual(JSON.parse(response.body), { id: "0", name });
		assert.equal((await post("state")).status.lastAccount.name, name);
	};
	await check(await post("save", { set }), "ChatGPT · z...@outlook.com");
	await check(await post("save", { set: { Provider: "openai" } }), "ChatGPT · a...@example.org");
	await check(await post("save", { set: { AccountText: "{account} · {model}" } }), "a...@example.org · gpt-example");
	login(qx, { label: "ChatGPT · aaaaaa" });
	await check(await post("save", { set: { AccountText: "" } }), "ChatGPT");
	login(qx, { label: "private@example.org · aaaaaa" });
	await check(await post("state"), "ChatGPT");
	login(qx, { accessToken: "" });
	await check(await post("state"), "GPT · 未登录");
	assert.equal(qx.calls.length, 0);
});

test("Quantumult X：模型服务忙时退出账号，不能用旧令牌重发用户请求", async () => {
	const qx = createQuantumultX();
	login(qx);
	saveSettings(qx, { ...chatSettings, Timeout: "30" });
	const timer = qx.globals.setTimeout;
	qx.globals.setTimeout = (fn, ms) => ms === 1000 ? setImmediate(fn) : timer(fn, ms);
	let requests = 0;
	qx.globals.$task.fetch = async () => {
		requests++;
		qx.store.delete("SiriLLMOAuthAccounts");
		return { statusCode: 503, headers: {}, body: "{}" };
	};
	const out = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(requests, 1);
	assert.match(joinDeltas(parseFrames(out.body)).json.content, /503/);
});

test("Quantumult X：断线后不重发，下一次手动请求读取同一登录轮换后的令牌", async () => {
	const qx = createQuantumultX();
	login(qx);
	saveSettings(qx, { ...chatSettings, Timeout: "30" });
	const sent = [];
	qx.globals.$task.fetch = async request => {
		sent.push(request.headers.Authorization);
		if (sent.length === 1) {
			login(qx, { accessToken: "renewed" });
			throw { error: "connection reset" };
		}
		const output = [{ type: "message", content: [{ type: "output_text", text: "再次提问成功" }] }];
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response: { status: "completed", output } }) + "\n\n" };
	};
	const out = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.deepEqual(sent, ["Bearer mock-access"]);
	assert.match(joinDeltas(parseFrames(out.body)).json.content, /网络连接中断/);
	assert.equal(qx.done.length, 1);
	const next = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.deepEqual(sent, ["Bearer mock-access", "Bearer renewed"]);
	assert.equal(joinDeltas(parseFrames(next.body)).json.content, "再次提问成功");
});

test("Quantumult X：管理入口只接受面板票据，账号绑定限定 GPT，不能兼作绘图", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	login(qx, { scope: "openid profile" });
	assert.equal((await post("save", { set: chatSettings })).ok, false);
	login(qx);
	const ticket = "c".repeat(64);
	assert.equal((await post("oauth", { ticket: [] })).ok, false);
	assert.equal((await post("oauth", { ticket: "abc" })).ok, false);
	assert.equal(qx.store.has("SiriLLMOAuthTicket"), false);
	assert.deepEqual(await post("oauth", { ticket }), { ok: true });
	assert.ok(!qx.store.get("SiriLLMOAuthTicket").includes(ticket));
	assert.equal(getSecret(qx.store, "SiriLLMOAuthTicket").ticket, ticket);
	const state = await post("state");
	assert.deepEqual(state.accounts, [{ id: chatAccount.id, label: chatAccount.label, active: true }]);
	assert.deepEqual((await post("oauth")).accounts, state.accounts);
	for (const set of [
		{ ...chatSettings, OpenAIAccountId: "abc" }, { ...chatSettings, OpenAIAccountId: "d".repeat(32) },
		{ ...chatSettings, OpenAIAuthType: "other" }, { ...chatSettings, ImageProvider: "openai" },
		{ ...chatSettings, OpenAIAccountSpeed: "ultrafast" },
		{ CustomIds: "gpt", Custom_gpt_Builtin: "grok", Custom_gpt_AccountSpeed: "fast" },
		{ CustomIds: "gpt", Custom_gpt_Builtin: "grok", Custom_gpt_AuthType: "chatgpt" },
		{ CustomIds: "gpt", Custom_gpt_URL: "https://example.org", Custom_gpt_AccountId: chatAccount.id },
	]) assert.equal((await post("save", { set })).ok, false);
	assert.equal(qx.store.has("SiriLLMSettings"), false);
	const values = { CustomIds: "one", Custom_one_Builtin: "openai", Custom_one_AuthType: "chatgpt", Custom_one_AccountId: chatAccount.id, Custom_one_Model: "gpt-example" };
	assert.equal((await post("save", { set: { ...values, ImageProvider: "custom:one" } })).ok, false);
	assert.equal((await post("save", { set: values })).ok, true);
	assert.equal((await post("draw", { values: { ImageProvider: "custom:one" } })).ok, false);
	assert.equal((await post("models", { target: "image", values: { ImageProvider: "custom:one" } })).ok, false);
	assert.equal(qx.calls.length, 0);
});

test("Quantumult X：ChatGPT 判断绘图意图，只有绘图请求才使用中转密钥和所选型号", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	login(qx);
	const calls = [];
	const relay = "https://relay.example.org/v1";
	const values = { ...chatSettings, OpenAIAccountSpeed: "fast", OpenAIEffort: "low", ImageProvider: "relay", RelayURL: relay, RelayKey: "drawing-secret" };
	let draw = false;
	qx.globals.$task.fetch = async request => {
		calls.push(request);
		const ok = body => ({ statusCode: 200, headers: {}, body });
		if (request.url === relay + "/models") return ok(JSON.stringify({ data: ["gpt-image-1", "gpt-image-2", "chat"] }));
		if (request.url === relay + "/images/generations") return ok(JSON.stringify({ data: [{ b64_json: bytesToBase64(fakePng(48, 48)) }] }));
		const output = [draw
			? { type: "function_call", namespace: "siri", name: "generate_image", status: "completed", arguments: JSON.stringify({ prompt: "a penguin", caption: "一只企鹅" }) }
			: { type: "message", content: [{ type: "output_text", text: "你好" }] }];
		return ok("data: " + JSON.stringify({ type: "response.completed", response: { status: "completed", output } }) + "\n\n");
	};
	const catalog = await post("models", { target: "image", values });
	assert.deepEqual(catalog.models, ["chat", "gpt-image-1", "gpt-image-2"]);
	assert.ok((await post("test", { values })).ok);
	assert.equal(JSON.parse(calls[1].body).tools, undefined);
	const saved = await post("save", { set: { ...values, RelayImageModel: "gpt-image-2" } });
	assert.equal(saved.status.accountName, "ChatGPT · a...@example.org");
	assert.equal(joinDeltas(parseFrames((await run(qx, "SiriLLM.request.js", { body: ask })).body)).json.content, "你好");
	draw = true;
	const body = JSON.stringify(siriBody([{ type: "text", text: "画一只企鹅" }]));
	const frames = parseFrames((await run(qx, "SiriLLM.request.js", { body })).body);
	assert.equal(joinDeltas(frames).json.content, "一只企鹅");
	assert.ok(frames.some(frame => frame.event.endsWith("images[].added")));
	const chat = "https://api.openai.com/v1/responses";
	assert.deepEqual(calls.map(r => r.url), [relay + "/models", chat, chat, chat, relay + "/images/generations"]);
	for (const request of calls) {
		assert.equal(request.headers.Authorization, request.url === chat ? "Bearer mock-access" : "Bearer drawing-secret");
		assert.doesNotMatch(JSON.stringify(request), request.url === chat ? /drawing-secret/ : /mock-access/);
	}
	for (const { body } of calls.slice(2, 4)) {
		const data = JSON.parse(body);
		assert.equal(data.tools[0].tools[0].name, "generate_image");
		assert.equal(data.service_tier, "priority");
		assert.equal(data.reasoning.effort, "low");
	}
	assert.deepEqual(JSON.parse(calls[4].body), { model: "gpt-image-2", prompt: "a penguin" });
});

test("Quantumult X：订阅 Fast 降档且思考回执缺失或不同时，试测通过即可分配，Siri 保留所选档位", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	login(qx);
	let effort;
	const requests = [];
	qx.globals.$task.fetch = async request => {
		requests.push(JSON.parse(request.body));
		const output = [{ type: "message", content: [{ type: "output_text", text: "验证通过" }] }];
		const response = { status: "completed", reasoning: { effort }, service_tier: "default", output };
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" };
	};
	const set = { OpenAIAuthType: "chatgpt", OpenAIAccountId: chatAccount.id, OpenAIModel: "gpt-6-luna", OpenAIEffort: "none", OpenAIAccountSpeed: "fast" };
	const assign = () => post("save", { set: { Provider: "openai" }, panel: true });
	const check = () => post("test", { editingProvider: "openai" });
	assert.equal((await post("save", { set })).ok, true);
	assert.match((await assign()).error, /待验证/);
	assert.equal(requests.length, 0);
	for (effort of [undefined, "none", "low"]) {
		const result = await check();
		assert.equal(result.ok, true);
		assert.equal(result.pending, undefined);
		const saved = await assign();
		assert.deepEqual(saved.testedProviders, ["openai"]);
		assert.equal(saved.modes.chat.verification.reportedEffort, effort);
		assert.equal(saved.modes.chat.verification.reportedSpeed, "standard");
	}
	const askSiri = async () => joinDeltas(parseFrames((await run(qx, "SiriLLM.request.js", { body: ask })).body)).json.content;
	assert.equal(await askSiri(), "验证通过");
	await post("clear-model-cache");
	assert.match(await askSiri(), /待验证/);
	assert.equal((await post("state")).history[0].metrics.calls, 0);
	assert.equal(requests.length, 4);
	assert.ok(requests.every(req => req.reasoning.effort === "none" && req.service_tier === "priority"));
});

test("Quantumult X：账号 Fast 单独启用，记录降档，尊重目录限制和明确拒绝", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	login(qx);
	let tiers = ["priority"];
	let reject = false;
	const speeds = [];
	qx.globals.$task.fetch = async request => {
		if (request.method === "GET") return { statusCode: 200, headers: {}, body: JSON.stringify({ models: [
			{ slug: "gpt-example", visibility: "list", additional_speed_tiers: tiers, capabilities: { image_generation: true } },
		] }) };
		speeds.push(JSON.parse(request.body).service_tier);
		if (reject) return { statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: "unsupported_parameter", param: "service_tier" } }) };
		const output = [{ type: "message", content: [{ type: "output_text", text: "收到" }] }];
		const response = { status: "completed", service_tier: "default", output };
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" };
	};
	const values = { ...chatSettings, OpenAISpeed: "fast" };
	assert.deepEqual((await post("models", { values })).features["gpt-example"], ["fast"]);
	assert.equal((await post("test", { values })).ok, true);
	values.OpenAIAccountSpeed = "fast";
	assert.equal((await post("save", { set: values })).values.OpenAIAccountSpeed, "fast");
	const answer = await run(qx, "SiriLLM.request.js", { body: ask });
	assert.equal(joinDeltas(parseFrames(answer.body)).json.content, "收到");
	assert.equal((await post("state")).modes.chat.verification.reportedSpeed, "standard");
	reject = true;
	assert.equal((await post("test")).metrics.mode.accepted, false);
	const blocked = await post("test");
	assert.equal(blocked.metrics.calls, 0);
	assert.match(blocked.error, /本机已拦截.*刷新模型/);
	reject = false;
	tiers = ["fast"];
	assert.equal((await post("models", { force: true })).cache.status, "fresh");
	assert.equal((await post("test")).ok, true);
	tiers = [];
	assert.match((await post("model-capabilities", { force: true })).conflict, /不支持速度 fast/);
	assert.equal((await post("test")).metrics.calls, 0);
	assert.deepEqual(speeds, [undefined, "priority", "priority", "priority"]);
});

test("Quantumult X：从选模型到 Siri 追问，账号续期保留测试记录和会话，退出不使用保存的 API Key", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	login(qx);
	const calls = [];
	qx.globals.$task.fetch = async request => {
		calls.push(request);
		const respond = data => ({ statusCode: 200, headers: {}, body: JSON.stringify(data) });
		if (request.url.endsWith("/token")) {
			return respond({ access_token: "rotated-access", refresh_token: "rotated-refresh", token_type: "Bearer", expires_in: 3600 });
		}
		if (request.method === "GET") return respond({ models: [{ slug: "gpt-example", display_name: "GPT Example", visibility: "list" }] });
		const output = [{ type: "message", content: [{ type: "output_text", text: "测试成功" }] }];
		return { statusCode: 200, headers: {}, body: 'data: ' + JSON.stringify({ type: "response.completed", response: { status: "completed", output } }) + "\n\n" };
	};
	const values = { ...chatSettings, OpenAIKey: "private-api-key", OpenAIFormat: "openai" };
	const catalog = await post("models", { values: { ...values, OpenAIModel: "" } });
	assert.deepEqual(catalog.models, ["gpt-example"]);
	assert.deepEqual(catalog.labels, { "gpt-example": "GPT Example" });
	assert.equal((await post("test", { values })).ok, true);
	const saved = await post("save", { set: values });
	assert.deepEqual(saved.testedProviders, ["openai"]);
	assert.equal(saved.values.OpenAIAuthType, "chatgpt");
	assert.equal(saved.values.OpenAIAccountId, chatAccount.id);
	const first = await run(qx, "SiriLLM.request.js", { body: ask });
	const created = parseFrames(first.body).find(frame => frame.event === "session.created");
	const url = `https://${SIRI_HOST}/v1/sessions/${created.data["session.created"].id}/responses`;
	login(qx, { expiresAt: Date.now() - 1000 });
	const reply = await run(qx, "SiriLLM.request.js", { body: ask, url });
	assert.equal(joinDeltas(parseFrames(reply.body)).json.content, "测试成功");
	assert.deepEqual(calls.map(r => r.url), ["https://api.openai.com/v1/models", "https://api.openai.com/v1/responses", "https://api.openai.com/v1/responses", "https://auth.openai.com/api/accounts/oauth/token", "https://api.openai.com/v1/responses"]);
	assert.equal(new URLSearchParams(calls[3].body).get("refresh_token"), chatAccount.refreshToken);
	assert.equal(calls[3].opts.redirection, false);
	assert.equal(calls[4].headers.Authorization, "Bearer rotated-access");
	assert.equal(JSON.parse(calls[4].body).input.length, 3);
	assert.deepEqual((await post("oauth")).testedProviders, ["openai"]);
	const panel = JSON.stringify([saved, catalog, await post("state"), await post("oauth")]);
	for (const value of ["private-api-key", chatAccount.secret, chatAccount.sub, chatAccount.accessToken, chatAccount.idToken, chatAccount.refreshToken, "rotated-access"]) assert.equal(panel.includes(value), false);
	login(qx, { secret: undefined, accessToken: undefined, refreshToken: undefined, idToken: undefined });
	assert.deepEqual((await post("oauth")).testedProviders, []);
	assert.equal((await post("test")).ok, false);
	await run(qx, "SiriLLM.request.js", { body: ask, url });
	assert.equal(calls.length, 5);
	login(qx, { secret: "f".repeat(64) });
	assert.deepEqual((await post("oauth")).testedProviders, []);
	await run(qx, "SiriLLM.request.js", { body: ask, url });
	assert.equal(JSON.parse(calls.at(-1).body).input.length, 1);
	assert.equal((await post("save", { set: { OpenAIAuthType: "apikey" } })).ok, true);
	await run(qx, "SiriLLM.request.js", { body: ask, url });
	assert.equal(calls.at(-1).headers.Authorization, "Bearer private-api-key");
	assert.equal(calls.at(-1).url, "https://api.openai.com/v1/chat/completions");
});

const searchPhoto = bytesToBase64(fakeJpeg(300, 400));
const search = {
	url: BAIDU_SEARCH_URL,
	headers: { "User-Agent": "SearchPartnerInferenceProvider/297.15.13.1 Network/6681.62.1 iOS/27.3", "Content-Type": "application/x-www-form-urlencoded", Authorization: "Bearer search-only" },
	body: "image=" + encodeURIComponent(searchPhoto),
};

test("Quantumult X：百度搜图一次调用生成名称、特征和分段详情，询问仍用原提示词", async t => {
	const answer = "名称：银色笔记本电脑\n特征：带独立数字键盘\n\n## 外观\n配备 **触控板**。\n\n- 具体型号未知";
	const up = await startFakeProvider({ chat: () => ({ body: openaiReply(answer) }) });
	t.after(() => up.close());
	const qx = createQuantumultX();
	saveSettings(qx, relaySettings(up));
	const out = await run(qx, "SiriLLM.request.js", search);
	const { result } = JSON.parse(out.body);
	const [item] = result.res_data.res_items;
	assert.equal(item.title, "银色笔记本电脑");
	assert.equal(result.guessword_res[0].word, "带独立数字键盘");
	assert.doesNotMatch(out.body, /触控板|具体型号/);
	const detail = await run(qx, "SiriLLM.account.js", { url: item.detail_page, method: "GET" });
	assert.match(detail.body, /<h1>银色笔记本电脑<\/h1>.*带独立数字键盘.*<h2>外观<\/h2>.*<strong>触控板<\/strong>.*<li>具体型号未知<\/li>/s);
	assert.equal(up.requests.length, 1);
	assert.match(up.requests[0].body.messages[0].content, /名称：.*特征：/s);
	await run(qx, "SiriLLM.request.js", { body: JSON.stringify(visionBody([photo])), headers: { "User-Agent": AGENTS.vision } });
	assert.match(up.requests[1].body.messages[0].content, /先说明图里主要是什么/);
	assert.doesNotMatch(up.requests[1].body.messages[0].content, /特征：/);
});

test("Quantumult X：百度搜图只调用指定识图模型，卡片、缩略图和全文均由本机提供", async t => {
	const answer = "一只橘猫。\n第二行 <script>test()</script> & 详情";
	const up = await startFakeProvider({ chat: () => ({ body: openaiReply(answer) }) });
	t.after(() => up.close());
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const set = {
		...relaySettings(up), EnableChat: "0", VisionProvider: "custom:camera", CustomIds: "camera", VisionPrompt: "请识别动物",
		Custom_camera_URL: up.url + "/camera", Custom_camera_Key: "camera-key", Custom_camera_Model: "viewer",
	};
	assert.equal((await post("save", { set })).ok, true);
	const out = await run(qx, "SiriLLM.request.js", search);
	assert.equal(out.status, "HTTP/1.1 200 OK");
	assert.match(out.headers["Content-Type"], /^text\/plain/);
	assert.equal(qx.done.length, 1);
	const req = up.requests[0];
	assert.equal(req.headers.authorization, "Bearer camera-key");
	assert.equal(req.body.model, "viewer");
	assert.match(req.body.messages[0].content, /请识别动物/);
	assert.doesNotMatch(req.body.messages[0].content, /名称：|特征：/);
	assert.deepEqual(req.body.messages[1].content, [{ type: "image_url", image_url: { url: "data:image/jpeg;base64," + searchPhoto } }]);
	assert.equal(req.body.tools, undefined);
	assert.doesNotMatch(JSON.stringify(req), /search-only/);

	const { error_code, result } = JSON.parse(out.body);
	assert.equal(error_code, 0);
	assert.equal(result.err_code, 0);
	assert.equal(result.res_data.res_items.length, 1);
	const [guess] = result.guessword_res;
	const [item] = result.res_data.res_items;
	assert.deepEqual([guess.word, item.title, item.width, item.height], ["查看完整识别结果", "一只橘猫", 300, 400]);
	assert.equal(item.thumburl, guess.img_url);
	assert.equal(item.objurl, item.thumburl);
	assert.equal(item.detail_page, guess.word_search_url);
	assert.equal(item.fromurl, item.detail_page);
	assert.match(item.detail_page, new RegExp(PATTERNS.account));
	assert.match(item.thumburl, new RegExp(PATTERNS.image));
	assert.doesNotMatch(out.body, /第二行|search-only|camera-key|baidu/);
	assert.ok(!out.body.includes(searchPhoto));
	const page = (url = item.detail_page) => run(qx, "SiriLLM.account.js", { method: "GET", url });
	const thumb = () => run(qx, "SiriLLM.image.js", { method: "GET", url: item.thumburl });
	const preview = await thumb();
	assert.equal(preview.headers["Cache-Control"], "no-store");
	assert.deepEqual(Buffer.from(preview.bodyBytes), Buffer.from(searchPhoto, "base64"));
	const detail = await page();
	assert.equal(detail.headers["Cache-Control"], "no-store");
	assert.match(detail.body, /一只橘猫。\n第二行 &lt;script&gt;test\(\)&lt;\/script&gt; &amp; 详情/);
	assert.doesNotMatch(detail.body, /<script|camera-key|search-only/);
	const previewId = item.thumburl.split("/").at(-1).slice(0, -4);
	assert.equal((await page(item.detail_page.slice(0, -32) + previewId)).status, "HTTP/1.1 404 Not Found");
	assert.equal(qx.store.has("SiriLLMSessions"), false);
	const { history } = await post("state");
	assert.deepEqual(history.map(row => [row.feature, row.baidu, row.model, row.ok]), [["vision", true, "viewer", true]]);
	assert.equal((await post("clear-conversations")).ok, true);
	assert.equal((await page()).status, "HTTP/1.1 404 Not Found");
	assert.equal((await thumb()).status, "HTTP/1.1 404 Not Found");
	assert.deepEqual(qx.calls.map(call => call.url), [up.url + "/camera/chat/completions"]);
});

test("Quantumult X：清除搜图时跳过缺失的预览，拒删时保留待清理的编号并让旧链接失效", async () => {
	const qx = createQuantumultX();
	const post = await openQxPanel(qx);
	const cards = ["a", "b"].map(letter => ({
		id: randomBytes(16).toString("hex"), preview: letter.repeat(32), t: Date.now(), text: "模拟卡片", size: jpegData.length,
	}));
	const [missing, kept] = cards;
	const index = "SiriLLMSearchCards";
	const key = "SiriLLMSearchPhoto_" + kept.preview;
	qx.store.set(index, JSON.stringify(cards));
	qx.store.set(key, JSON.stringify({ id: kept.id, photo: jpegData }));
	const page = card => run(qx, "SiriLLM.account.js", { method: "GET", url: `https://${OAUTH_HOST}${PANEL_PATH}vision/${card.id}` });
	assert.match((await page(missing)).body, /模拟卡片/);
	const prefs = qx.globals.$prefs;
	const remove = prefs.removeValueForKey;
	prefs.removeValueForKey = name => name === key ? false : remove(name);
	const failed = await post("clear-conversations");
	assert.equal(failed.ok, false);
	assert.match(failed.error, /未能清除/);
	assert.deepEqual(JSON.parse(qx.store.get(index)), [{ preview: kept.preview }]);
	for (const card of cards) assert.equal((await page(card)).status, "HTTP/1.1 404 Not Found");
	prefs.removeValueForKey = remove;
	assert.equal((await post("clear-conversations")).ok, true);
	assert.equal(qx.store.has(key), false);
	qx.store.set(index, JSON.stringify([missing]));
	assert.equal((await post("clear-all")).ok, true);
	assert.deepEqual(JSON.parse(qx.store.get(index)), []);
	assert.equal(qx.calls.length, 0);
});

test("Quantumult X：关闭识图时百度按原表单搜索，其他客户端不受接管影响", async () => {
	const qx = createQuantumultX();
	const sent = [];
	qx.globals.$task.fetch = async request => {
		sent.push(request);
		return { statusCode: 200, headers: {}, body: "原站结果" };
	};
	saveSettings(qx, { EnableVision: "0" });
	assert.equal((await run(qx, "SiriLLM.request.js", search)).body, "原站结果");
	saveSettings(qx, { EnableVision: "1" });
	const other = { ...search, headers: { ...search.headers, "User-Agent": "other/1.1" } };
	assert.equal((await run(qx, "SiriLLM.request.js", other)).body, "原站结果");
	assert.equal(sent.length, 2);
	for (const req of sent) {
		assert.equal(req.url, BAIDU_SEARCH_URL);
		assert.equal(req.body, search.body);
		assert.equal(req.headers.Authorization, search.headers.Authorization);
	}
	const { history } = JSON.parse(qx.store.get("SiriLLM"));
	assert.deepEqual(history.map(row => [row.feature, row.baidu, row.pass]), [["vision", true, true]]);
});

test("Quantumult X：百度搜图表单异常、模型拒绝、卡片写入失败都不会把照片发给百度", async t => {
	const qx = createQuantumultX();
	const up = await startFakeProvider({ chat: () => ({ status: 401, body: { error: { message: "无效凭据" } } }) });
	t.after(() => up.close());
	saveSettings(qx, relaySettings(up));
	for (const agent of ["", AGENTS.chat, AGENTS.compose, AGENTS.vision, "SearchPartnerInferenceProvider/"]) {
		const out = await run(qx, "SiriLLM.request.js", { ...search, headers: { "User-Agent": agent }, body: "image=%ZZ" });
		assert.equal(out.status, "HTTP/1.1 400 Bad Request", agent);
	}
	for (const body of [undefined, "image=%ZZ", "image=AAAA", search.body + "&image=x", search.body + "!", "image=" + searchPhoto.slice(0, -4), "image=" + "A".repeat(2_400_004)]) {
		const out = await run(qx, "SiriLLM.request.js", { ...search, body });
		assert.equal(out.status, "HTTP/1.1 400 Bad Request");
	}
	assert.equal(qx.calls.length, 0);
	const result = await run(qx, "SiriLLM.request.js", search);
	const { word_search_url } = JSON.parse(result.body).result.guessword_res[0];
	const error = await run(qx, "SiriLLM.account.js", { url: word_search_url, method: "GET" });
	assert.match(error.body, /请求失败/);
	const { last } = JSON.parse(qx.store.get("SiriLLM"));
	assert.deepEqual([last.ok, last.feature, last.baidu], [false, "vision", true]);
	const write = qx.globals.$prefs.setValueForKey;
	qx.globals.$prefs.setValueForKey = (value, key) => key === "SiriLLMSearchCards" ? false : write(value, key);
	assert.equal((await run(qx, "SiriLLM.request.js", search)).status, "HTTP/1.1 500 Internal Server Error");
	assert.equal(JSON.parse(qx.store.get("SiriLLM")).last.error, "无法生成识图结果");
	assert.deepEqual(qx.calls.map(call => call.url), [up.url + "/v1/chat/completions", up.url + "/v1/chat/completions"]);
});

test("Surge、Loon 和 Stash：百度搜图跟随对话配置，关闭识图后放行", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: openaiReply("一张书桌。桌上有书。") }) });
	t.after(() => up.close());
	for (const env of [createSurge(), createLoon(), createStash()]) {
		saveSettings(env, relaySettings(up));
		const { response } = await run(env, "SiriLLM.request.js", { ...search, url: search.url + "?x=1" });
		const [item] = JSON.parse(response.body).result.res_data.res_items;
		assert.equal(item.title, "一张书桌");
		const page = await run(env, "SiriLLM.account.js", { url: item.detail_page, method: "GET" });
		assert.match(page.response.body, /一张书桌。桌上有书。/);
		const preview = await run(env, "SiriLLM.image.js", { url: item.thumburl, method: "GET" });
		assert.equal(Buffer.from(preview.response.body).toString("base64"), searchPhoto);
		saveSettings(env, { EnableVision: "0" });
		assert.equal(JSON.stringify(await run(env, "SiriLLM.request.js", search)), "{}");
		assert.equal(env.calls.length, 1);
	}
	assert.deepEqual(up.requests.map(req => req.body.model), ["m", "m", "m"]);
});
