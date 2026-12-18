import assert from "node:assert/strict";
import { basename } from "node:path";
import vm from "node:vm";
import { build } from "esbuild";
import { bundleOptions } from "../bundle-options.mjs";
import { BAIDU_SEARCH_URL, ENTRY_PATH, OAUTH_HOST, PANEL_PATH, SIRI_HOST } from "../src/core/constants.mjs";
import { AGENTS, composeBody, fakeJpeg, fakePng, joinDeltas, parseFrames, siriBody, visionBody } from "./helpers.mjs";
import { createQuantumultX } from "./platform-env.mjs";
import { putSecret } from "./vault-fixtures.mjs";

const { outputFiles } = await build({ ...bundleOptions, write: false, entryPoints: ["request", "account", "web", "image", "oauth"].map(name => bundleOptions.entryPoints["SiriLLM." + name]) });
const scripts = Object.fromEntries(outputFiles.map(file => [basename(file.path, ".entry.js"), new vm.Script(file.text)]));
const sessions = `https://${SIRI_HOST}/v1/sessions/`;
const panel = "https://" + OAUTH_HOST;
const token = "https://auth.openai.com/api/accounts/oauth/token";
const responses = "https://api.openai.com/v1/responses";
const relay = "https://images.example.test/v1";
const generate = relay + "/images/generations";
const png = Buffer.from(fakePng(64, 48));
const jpeg = Buffer.from(fakeJpeg(64, 48)).toString("base64");
const photo = { type: "image_url", image_url: { url: "data:image/jpeg;base64," + jpeg } };
const text = value => ({ type: "text", text: value });
const message = value => ({ type: "message", content: [{ type: "output_text", text: value }] });
const draw = { type: "function_call", name: "generate_image", namespace: "siri", status: "completed", arguments: JSON.stringify({ prompt: "blue cup", caption: "蓝色杯子" }) };
const json = (data, statusCode = 200) => ({ statusCode, headers: {}, body: JSON.stringify(data) });
const stream = (...events) => ({ statusCode: 200, headers: {}, body: events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("") });
const completed = (...output) => stream({ type: "response.completed", response: { status: "completed", output } });
const answer = "蓝色杯子";
const question = siriBody("问千问杯子是什么颜色");
const illustrated = siriBody([photo, text("这是什么")]);
const cases = [
	{ label: "文字对话", body: question },
	{ label: "图文对话", body: illustrated, photo: true },
	{ label: "文字追问", body: siriBody("有多高"), follow: question },
	{ label: "带图追问", body: siriBody("有多高"), follow: illustrated, photo: true },
	{ label: "写作", feature: "compose", body: composeBody([text("写一个标题")]), revise: composeBody([text("改得短一些")]), output: message(answer + "\n@@@\n改成红色\n增加细节\n扩写成段落") },
	{ label: "视觉询问", feature: "vision", body: visionBody([photo]), photo: true, revise: visionBody([text("杯口是什么颜色")]) },
	{ label: "百度视觉搜索", feature: "vision", search: true, photo: true, output: message("名称：蓝色杯子\n特征：圆形手柄\n\n杯口朝上。") },
	{ label: "绘图", body: siriBody("画一只蓝色杯子"), revise: siriBody("把杯子换成红色"), draw: true, output: draw },
];

/** 每次调用在独立 VM 执行，仅通过模拟的 $prefs 共享账号、配置和会话，时钟可模拟令牌和对话过期。 */
export function createDevice() {
	const qx = createQuantumultX();
	const logs = [];
	let now = Date.now();
	qx.globals.Date = class extends Date {
		constructor(...args) { super(...(args.length ? args : [now])); }
		static now() { return now; }
	};
	async function run(name, url, body, headers = {}) {
		qx.done.length = 0;
		const $request = { url, body, headers, method: body ? "POST" : "GET" };
		scripts[name].runInNewContext({ ...qx.globals, $request, console: { log: (...args) => logs.push(args) } });
		const out = await qx.waitDone();
		assert.equal(qx.done.length, 1);
		return out;
	}
	return { qx, logs, run, idle: minutes => { now += minutes * 60_000; } };
}

async function device(task) {
	const { qx, logs, run, idle } = createDevice();
	let reply, owner, model, probe, rotation = 0;
	putSecret(qx.store, "SiriLLMOAuthAccounts", ["a", "b"].map(id => ({
		id: id.repeat(32), secret: id.repeat(64), label: id + "***@example.test", sub: id, clientId: "client_" + id,
		scope: "openid offline_access chatgpt.tokens.use.direct", expiresAt: qx.globals.Date.now() + 3600_000,
		accessToken: id + "-access-0", refreshToken: id + "-refresh-0",
	})));
	qx.globals.$task.fetch = async request => {
		qx.calls.push(request);
		if (request.url === token) {
			assert.equal(new URLSearchParams(request.body).get("refresh_token"), owner + "-refresh-" + rotation);
			rotation++;
			return json({ token_type: "Bearer", expires_in: 3600, access_token: owner + "-access-" + rotation, refresh_token: owner + "-refresh-" + rotation });
		}
		if (request.url === responses) return reply();
		if (request.url === generate) return json({ data: [{ b64_json: png.toString("base64") }] });
		throw new Error("非预期请求");
	};
	const entry = await run("account", panel + ENTRY_PATH);
	const ticket = new URL(entry.headers.Location).searchParams.get("t");
	const post = async (action, values) => JSON.parse((await run("web", panel + PANEL_PATH + "api/" + action, JSON.stringify(values),
		{ "x-siri-token": ticket, "sec-fetch-site": "same-origin" })).body);
	const feature = task.feature ?? "chat";

	const image = task.draw && { ImageProvider: "relay", RelayURL: relay, RelayKey: "images-only", RelayModel: "gpt-image-2" };
	if (image) {
		const tested = await post("draw", { values: { ...image, Timeout: "30" }, editingProvider: "relay" });
		assert.equal(tested.ok, true, tested.error);
		assert.deepEqual(qx.calls.map(call => call.url), [generate]);
	}

	async function assign(account, name) {
		owner = account;
		model = name;
		const values = { OpenAIAuthType: "chatgpt", OpenAIAccountId: owner.repeat(32), OpenAIModel: model, Timeout: "30" };
		reply = () => completed(message("pong"));
		qx.calls.length = 0;
		const checked = await post("test", { values, editingProvider: "openai" });
		assert.equal(checked.ok, true, checked.error);
		assert.equal(checked.model, model);
		probe = qx.calls[0];
		const key = { chat: "Provider", compose: "ComposeProvider", vision: "VisionProvider" }[feature];
		const saved = await post("save", { set: { ...values, [key]: "openai", ...image }, panel: true });
		assert.equal(saved.ok, true, saved.error);
		assert.ok(saved.testedProviders.includes("openai"));
		assert.deepEqual(qx.calls.map(call => call.url), [responses], "测试一次，分配和保存不调用上游");
	}

	async function dispatch({ url, input = task.body, fault, malformed } = {}) {
		reply = fault ?? (() => completed(task.output ?? message(answer)));
		qx.calls.length = 0;
		const endpoint = task.search ? BAIDU_SEARCH_URL : url ?? sessions + "responses";
		const body = task.search ? "image=" + (malformed ? "%ZZ" : encodeURIComponent(jpeg)) : JSON.stringify(malformed ? { ...input, input: [] } : input);
		const headers = task.search ? { "User-Agent": "SearchPartnerInferenceProvider/297.15", "Content-Type": "application/x-www-form-urlencoded" } : { "User-Agent": AGENTS[feature] };
		const out = await run("request", endpoint, body, headers);
		return { out, endpoint, body, last: JSON.parse(qx.store.get("SiriLLM")).history[0] };
	}

	async function invoke({ url, input = task.body, fault, renew = false } = {}) {
		const { out, last } = await dispatch({ url, input, fault });
		assert.equal(last.ok, !fault, last.error);
		assert.equal(last.feature, feature);
		assert.equal(!!last.baidu, !!task.search);
		assert.equal(last.metrics.calls, 1);
		assert.equal(last.metrics.authType, "chatgpt");
		assert.equal(last.metrics.refreshed, renew);
		assert.equal(!!last.metrics.followUp, !!url);
		const expected = renew ? [token, responses] : [responses];
		if (task.draw && !fault) expected.push(generate);
		assert.equal(qx.calls.length, expected.length);
		const req = qx.calls[Number(renew)];
		assert.equal(req.headers.Authorization, "Bearer " + owner + "-access-" + rotation);
		const wire = JSON.parse(req.body);
		const verified = JSON.parse(probe.body);
		for (const name of ["model", "stream", "store", "service_tier", "reasoning", "max_output_tokens"]) {
			assert.deepEqual(wire[name], verified[name], name);
		}
		assert.deepEqual({ ...req.opts }, { ...probe.opts });
		assert.equal(req.headers.Accept, probe.headers.Accept);
		assert.equal(req.timeout, probe.timeout);
		assert.equal(verified.tools, undefined, "普通连接测试不携带工具");
		assert.equal(wire.model, model);
		assert.equal(wire.stream, true);
		assert.equal(wire.store, false);
		assert.equal(wire.tools?.[0].tools[0].name, task.draw ? "generate_image" : undefined);
		const frames = task.search ? [] : parseFrames(out.body);
		if (!fault && task.search) {
			const { result } = JSON.parse(out.body);
			const [item] = result.res_data.res_items;
			assert.equal(item.title, answer);
			assert.equal(result.guessword_res[0].word, "圆形手柄");
			assert.match((await run("account", item.detail_page)).body, /杯口朝上/);
			assert.equal(Buffer.from((await run("image", item.thumburl)).bodyBytes).toString("base64"), jpeg);
		} else if (!fault) {
			const data = joinDeltas(frames).json;
			if (feature === "compose") assert.deepEqual(data, { body: answer, refinements: ["改成红色", "增加细节", "扩写成段落"] });
			else assert.equal(data.content, input === task.revise && task.draw ? "根据描述重新生成。\n" + answer : answer);
			if (task.draw) {
				assert.equal(last.metrics.imageCalls, 1);
				assert.equal(last.model, "gpt-image-2");
				assert.equal(qx.calls.at(-1).headers.Authorization, "Bearer images-only");
				const added = frames.find(frame => frame.event.endsWith("images[].added"));
				const image = await run("image", added.data[added.event].image.url);
				assert.deepEqual(Buffer.from(image.bodyBytes), png);
			}
		}
		assert.deepEqual(qx.calls.map(call => call.url), expected, "读取图片或详情不再访问上游");
		const id = frames.find(frame => frame.event === "session.created")?.data["session.created"].id;
		return { input: wire.input, metrics: last.metrics, url: id ? sessions + id + "/responses" : url };
	}

	let url;
	if (task.follow) {
		await assign("a", "gpt-original");
		url = (await invoke({ input: task.follow })).url;
		assert.ok(url);
	}
	await assign("a", "gpt-first");
	return { qx, assign, invoke, dispatch, url, logs, post, idle, run };
}

export { answer, cases, completed, device, draw, generate, jpeg, json, message, responses, stream, token };
