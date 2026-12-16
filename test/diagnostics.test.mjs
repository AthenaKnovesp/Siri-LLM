import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { argString, siriBody, stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";
import { run } from "../src/main.mjs";
import { readSettings } from "../src/settings.mjs";
import { readState, recordRequest } from "../src/state.mjs";
import { handleApi } from "../src/web-api.mjs";

const args = { Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "m", ImageProvider: "relay", ImageModel: "img" };
const api = (action, body) => handleApi(action, JSON.stringify(body));

/** 人为延后一次返回，等待期间仍允许面板输入。 */
async function delayed(action) {
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const panel = await openPanel({ args, transport: async (name, init) => {
		const data = name === "draw" ? { ok: false, error: "旧绘图结果" } : await handleApi(name, init.body);
		if (name === action) await gate;
		return { status: 200, json: async () => data };
	} });
	return { panel, release };
}

test("保存中编辑同一字段、改回原值和新增字段都保留，下次只提交差异", async () => {
	const { panel, release } = await delayed("save");
	const type = (field, text) => panel.type(panel.input("对话模型", field), text);
	type("模型", "A");
	type("地址", "https://other.example/v1");
	panel.button("保存").click();
	type("模型", "B");
	assert.equal(panel.button("放弃").disabled, true);
	type("地址", args.RelayURL);
	panel.type(panel.input("通用", "最多等待（秒）"), "80");
	release();
	await panel.settle();
	assert.equal(readSettings().RelayModel, "A");
	assert.equal(panel.barCount(), "3 项未保存");
	assert.equal(panel.input("对话模型", "模型").value, "B");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { RelayModel: "B", RelayURL: args.RelayURL, Timeout: "80" });
	assert.equal(panel.barShown(), false);
});

test("绘图等待中切换模型、修改描述、放弃或保存都不会显示旧结果", async () => {
	for (const change of ["模型", "描述", "放弃", "保存"]) {
		const { panel, release } = await delayed("draw");
		panel.type(panel.input("绘图", "模型"), "first");
		panel.button("画一张试试").click();
		if (change === "模型") panel.type(panel.input("绘图", "模型"), "second");
		else if (change === "描述") panel.type(panel.area("绘图"), "new");
		else panel.button(change).click();
		release();
		await panel.settle();
		assert.equal(panel.section("绘图").querySelector(".result"), null, change);
	}
});

test("按任务配置、列模型和检测使用对应服务商，不会产生真实绘图或写入连接测试", async t => {
	const panel = await openPanel({ args });
	const task = "按任务选模型";
	panel.choose(panel.select(task, "写作服务商"), "openai");
	panel.type(panel.input(task, "写作密钥"), "test-credential");
	panel.type(panel.input(task, "写作模型"), "writer");
	panel.type(panel.input(task, "识图模型"), "eye");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.input(task, "写作模型").value, "writer");
	assert.equal(panel.input(task, "识图模型").value, "eye");
	const models = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"writer"}]}'));
	assert.deepEqual((await api("models", { target: "compose" })).models, ["writer"]);
	assert.match(models[0].url, /api\.openai\.com/);
	const calls = stubHttp(t, "post", (req, done) => {
		const body = JSON.parse(req.body);
		const content = { eye: "红色", writer: "你好\n@@@\n第一\n第二\n第三", m: "7319" }[body.model];
		const message = body.tools ? { tool_calls: [{ function: { name: "generate_image", arguments: '{"prompt":"penguin"}' } }] } : { content };
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message }] }));
	});
	for (const title of ["绘图工具调用", "多轮对话", "写作格式", "图片识别"]) {
		panel.row("能力检测", title).querySelector("button").click();
		await panel.settle();
		assert.equal(panel.row("能力检测", title).querySelector(".badge").textContent, "通过", title);
	}
	assert.deepEqual(calls.map(req => JSON.parse(req.body).model), ["m", "m", "writer", "eye"]);
	assert.ok(calls.every(req => req.url.endsWith("/chat/completions")));
	assert.equal(JSON.parse(calls[1].body).messages.at(-2).role, "assistant");
	assert.match(calls[3].body, /data:image\/png;base64/);
	assert.equal(readState().test, undefined);
	panel.type(panel.input(task, "识图模型"), "changed");
	assert.equal(panel.row("能力检测", "图片识别").querySelector(".badge").textContent, "未检测");
	await assert.rejects(api("test", { capability: "unknown" }), /未知/);
	await assert.rejects(api("models", { target: 123 }), /未知/);
	assert.equal(calls.length, 4);
});

test("上游回显密钥时 Siri、DEBUG 请求结构、历史、模型测试、列表和绘图不泄露明文", async t => {
	surge.reset();
	const secret = "demo-random-credential";
	const privateText = "敏感问题";
	const logs = [];
	t.mock.method(console, "log", (...args) => logs.push(args.join(" ")));
	const reject = (_, done) => done(null, { status: 401 }, JSON.stringify({ error: { message: "invalid " + secret } }));
	stubHttp(t, "post", reject);
	stubHttp(t, "get", reject);
	setInput({ argument: argString({ ...args, RelayKey: secret, LogLevel: "DEBUG" }), body: siriBody([{ type: "text", text: privateText }]) });
	await run();
	assert.equal(readState().last.ok, false);
	assert.match(surge.done[0].response.body, /401/);
	assert.ok(!logs.join("").includes(privateText));
	const outputs = [surge.done, readState(), logs];
	for (const action of ["test", "models", "draw", "state"]) outputs.push(await api(action));
	assert.ok(!JSON.stringify(outputs).includes(secret));
});

test("分组中位数只看成功，调用数包括失败，旧数据不猜次数，清除对话不清统计", async () => {
	const panel = await openPanel({ args, seed: () => {
		for (const ms of [400, 200, 100, 900]) recordRequest({ ok: ms !== 900, feature: "chat", model: "m", ms, metrics: { calls: 2, modelMs: ms - 10, localMs: 10 } });
		for (const ms of [400, 800]) recordRequest({ ok: true, feature: "compose", model: "m", ms });
		recordRequest({ ok: true, kind: "image", model: "img", ms: 1000, metrics: { calls: 3, imageMs: 500, downloadMs: 100 } });
		surge.store.set("SiriLLMSessions", '{"old":{}}');
		surge.store.set("SiriLLMPhotos", '{"old":"data"}');
	} });
	const view = await api("state");
	assert.deepEqual(view.performance.map(x => [x.feature, x.samples, x.medianMs, x.calls, x.counted]), [
		["image", 1, 1000, 3, 1], ["compose", 2, 600, 0, 0], ["chat", 3, 200, 8, 4],
	]);
	assert.match(panel.section("数据").textContent, /中位耗时 0.2 秒/);
	assert.match(panel.section("最近请求").textContent, /下载 100 ms/);
	panel.cardButton("维护", "清除对话记录").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(surge.store.get("SiriLLMSessions"), "{}");
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
	assert.equal(readState().history.length, 7);
});

test("只带写作格式的请求也选写作模型，任务选择优先于自定义通用参数", async t => {
	surge.reset();
	const set = {
		CustomIds: "abc", Custom_abc_Name: "test", Custom_abc_URL: "https://writing.example/v1",
		Custom_abc_Model: "generic", Custom_abc_Body: '{"model":"legacy","temperature":0.3}',
		ComposeProvider: "custom:abc", ComposeModel: "special",
	};
	await api("save", { set });
	const seen = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content: "正文@@@" } }] })));
	setInput({ argument: argString(args), body: { ...siriBody([{ type: "text", text: "写作" }]), response_format: { json_schema: { content_property: "body" } } } });
	await run();
	assert.equal(seen[0].url, "https://writing.example/v1/chat/completions");
	const body = JSON.parse(seen[0].body);
	assert.equal(body.model, "special");
	assert.equal(body.temperature, 0.3);
	assert.equal(readState().last.feature, "compose");
	assert.equal(readState().last.metrics.calls, 1);
	assert.equal((await api("test", { capability: "compose" })).ok, false, "没有真实的建议时不应通过格式检测");
});

test("自定义余额地址和路径须成对、同源。刷新失败保留上次读数和时间", async t => {
	surge.reset();
	const set = {
		Provider: "custom:abc", CustomIds: "abc", Custom_abc_Name: "test", Custom_abc_Model: "model",
		Custom_abc_URL: "https://test.example/v1", Custom_abc_BalanceURL: "https://test.example/balance",
	};
	await assert.rejects(api("save", { set }), /一起/);
	assert.deepEqual(readSettings(), {});
	set.Custom_abc_BalancePath = "result.0.left";
	let fail = false;
	stubHttp(t, "get", (_, done) => done(null, { status: fail ? 502 : 200 }, '{"result":[{"left":15}]}'));
	const panel = await openPanel({ seed: () => { surge.store.set("SiriLLMSettings", JSON.stringify(set)); } });
	assert.equal(panel.heroValue("余额"), "15");
	assert.match(panel.heroValue("余额状态"), /刚刚更新/);
	const when = readState().balance.t;
	fail = true;
	panel.button("刷新").click();
	await panel.settle();
	assert.match(panel.heroValue("余额状态"), /刷新失败/);
	assert.equal(panel.heroValue("余额"), "15");
	assert.equal(readState().balance.t, when);
	await assert.rejects(api("save", { set: { Custom_abc_URL: "https://changed.example" } }), /相同/);
	await assert.rejects(api("save", { remove: ["Custom_abc_BalancePath"] }), /一起/);
	assert.deepEqual(readSettings(), set);
});
