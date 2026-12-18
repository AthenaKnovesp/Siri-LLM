import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePng, stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";
import { readSettings } from "../src/config/settings.mjs";
import { recordRequest } from "../src/core/state.mjs";
import { handleApi } from "../src/web/web-api.mjs";

const args = { Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "alias" };
const card = "模型供应商";
const chatRow = panel => panel.hero().querySelector(".hero").children[0];
const refreshModels = async panel => {
	panel.cardButton(card, "选择").click();
	await panel.settle();
	panel.button("刷新模型").click();
	await panel.settle();
};
const choose = (panel, label, value) => panel.choose(panel.select(card, label), value);
const option = (panel, label, value) => panel.select(card, label).children.find(item => item.value === value);

test("Grok 默认显示预设 Low，手动改档不改变默认项，切换模型不沿用旧预设", async () => {
	const panel = await openPanel({ args: { Provider: "grok", GrokKey: "key", GrokModel: "grok-4.7" } });
	panel.openModel();
	assert.equal(panel.value(card, "思考强度"), "默认（Low）");
	assert.equal(panel.value(card, "响应速度"), "默认");
	assert.equal(panel.hasRow(card, "预计发送"), false);
	choose(panel, "思考强度", "high");
	await panel.settle();
	assert.equal(option(panel, "思考强度", "original").textContent, "默认（Low）");
	assert.equal(panel.value(card, "思考强度"), "High · 官方支持");
	assert.equal(option(panel, "思考强度", "high").textContent, "High · 官方支持");
	assert.equal(option(panel, "响应速度", "fast").textContent, "Fast · 官方文档");
	choose(panel, "思考强度", "original");
	await panel.settle();
	assert.equal(panel.value(card, "思考强度"), "默认（Low）");
	assert.equal(panel.value("任务分配", "对话"), "grok-4.7");
	panel.type(panel.input(card, "模型"), "other-model");
	panel.input(card, "模型").dispatch("change");
	await panel.settle();
	assert.equal(panel.value(card, "思考强度"), "默认");
	assert.equal(option(panel, "思考强度", "original").textContent, "默认");
});

test("自定义参数的默认档位显示预设而非当前覆盖值", async () => {
	const panel = await openPanel({ args: {
		Provider: "custom:ab12cd", CustomIds: "ab12cd", Custom_ab12cd_Key: "key",
		Custom_ab12cd_URL: args.RelayURL, Custom_ab12cd_Model: "demo",
		Custom_ab12cd_Body: JSON.stringify({ reasoning_effort: "medium", service_tier: "priority" }),
		Custom_ab12cd_Speed: "standard",
	} });
	panel.openModel();
	assert.equal(panel.value(card, "思考强度"), "默认（Medium）");
	assert.equal(option(panel, "响应速度", "original").textContent, "默认（Fast）");
	assert.equal(panel.value(card, "响应速度"), "Standard · 待验证");
	choose(panel, "响应速度", "original");
	await panel.settle();
	assert.equal(panel.value(card, "响应速度"), "默认（Fast）");
	assert.equal(panel.value(card, "思考强度"), "默认（Medium）");
});

test("模型、能力共享缓存，手动刷新更新选项，刷新失败保留旧数据，清理不丢草稿", async t => {
	const panel = await openPanel({ args });
	const requests = stubHttp(t, "get", (_, done, n) => {
		if (n === 3) return done(null, { status: 403 }, '{"error":{"message":"无访问权限"}}');
		const model = { id: "alias", reasoning_efforts: n === 1 ? ["high"] : ["low"], service_tiers: ["priority", "default"] };
		done(null, { status: 200 }, JSON.stringify({ data: [model, { id: "other" }] }));
	});
	panel.openModel();
	assert.equal(option(panel, "思考强度", "high").textContent, "High · 待验证");
	assert.equal(option(panel, "响应速度", "fast").textContent, "Fast · 待验证");
	assert.equal(requests.length, 0);
	panel.cardButton(card, "选择").click();
	await panel.settle();
	assert.match(panel.sheet().textContent, /已缓存 2 个模型/);
	panel.button("取消").click();
	assert.match(option(panel, "思考强度", "high").textContent, /上游声明/);
	assert.equal(option(panel, "思考强度", "low").disabled, true);
	choose(panel, "思考强度", "high");
	await panel.settle();
	assert.match(option(panel, "响应速度", "fast").textContent, /上游声明/);
	panel.cardButton(card, "选择").click();
	await panel.settle();
	assert.equal(requests.length, 1);
	panel.button("刷新模型").click();
	await panel.settle();
	panel.button("取消").click();
	assert.equal(requests.length, 2);
	assert.equal(option(panel, "思考强度", "high").disabled, true);
	await refreshModels(panel);
	assert.doesNotMatch(panel.sheet().textContent, /上游返回 403/);
	assert.match(panel.cardButton(card, "测试连接").parent.parent.textContent, /上游返回 403：没有权限/);
	panel.button("取消").click();
	assert.match(option(panel, "思考强度", "low").textContent, /上游声明/);
	assert.match(panel.value(card, "思考强度"), /High.*不支持/);
	assert.doesNotMatch(chatRow(panel).textContent, /不支持思考强度/);
	panel.button("保存").click();
	await panel.settle();
	assert.doesNotMatch(panel.toast().textContent, /普通对话/);
	assert.match(panel.cardButton(card, "测试连接").parent.parent.textContent, /普通对话.*不支持思考强度/);
	assert.deepEqual(readSettings(), {});
	panel.cardButton("维护", "模型缓存").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(requests.length, 3);
	panel.openModel();
	assert.equal(panel.select(card, "思考强度").value, "high");
	assert.equal(option(panel, "思考强度", "high").textContent, "High · 待验证");
	panel.button("放弃").click();
	await panel.settle();
	assert.equal(panel.select(card, "思考强度").value, "original");
	assert.equal(panel.select(card, "响应速度").value, "original");
	assert.equal(chatRow(panel).querySelector(".eyebrow").textContent, "思考 默认 · 响应 默认");
	assert.equal(requests.length, 3);
});

test("同一账号更新模型，取消选择也会同步当前能力和已保存对话的冲突", async t => {
	const panel = await openPanel({ args: { ...args, RelayEffort: "high" } });
	const requests = stubHttp(t, "get", (_, done, n) => {
		done(null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", reasoning_efforts: [n === 1 ? "high" : "low"] }] }));
	});
	panel.cardButton(card, "选择").click();
	await panel.settle();
	panel.button("取消").click();
	assert.match(option(panel, "思考强度", "high").textContent, /上游声明/);
	choose(panel, "响应速度", "standard");
	await panel.settle();
	await refreshModels(panel);
	panel.button("取消").click();
	assert.equal(option(panel, "思考强度", "high").disabled, true);
	assert.doesNotMatch(chatRow(panel).textContent, /不支持思考强度/);
	assert.match(panel.cardButton(card, "测试连接").parent.parent.textContent, /不支持思考强度/);
	assert.equal(panel.select(card, "响应速度").value, "standard");
	assert.equal(requests.length, 2);
});

test("获取模型时取消选择后能切供应商，但需等同一面板的目录操作结束后才能再次获取或清除", async t => {
	const panel = await openPanel({ args });
	const callbacks = [];
	const requests = stubHttp(t, "get", (_, done) => callbacks.push(done));
	panel.cardButton(card, "选择").click();
	panel.button("取消").click();
	choose(panel, "供应商", "openai");
	await new Promise(resolve => setImmediate(resolve));
	panel.cardButton(card, "选择").click();
	panel.cardButton("维护", "模型缓存").click();
	panel.cardButton("维护", "一键清除").click();
	assert.equal(requests.length, 1);
	assert.equal(panel.sheet(), null);
	assert.equal(panel.dialog(), null);
	assert.match(panel.toast().textContent, /请稍后/);
	callbacks[0](null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", reasoning_efforts: ["low"] }] }));
	await panel.settle();
	panel.cardButton(card, "添加供应商").click();
	panel.button("GPT").click();
	assert.equal(panel.value(card, "供应商"), "GPT");
	assert.doesNotMatch(option(panel, "思考强度", "low").textContent, /上游声明/);
	choose(panel, "供应商", "relay");
	await panel.settle();
	assert.match(option(panel, "思考强度", "low").textContent, /上游声明/);
	panel.cardButton("维护", "模型缓存").click();
	panel.answer("清除");
	await panel.settle();
	panel.openModel();
	assert.equal(option(panel, "思考强度", "low").textContent, "Low · 待验证");
	assert.equal(requests.length, 1);
});

test("清除缓存后不采用迟到的旧状态，清除期间保存的新模型也不会被覆盖", async t => {
	let releaseStatus, releaseClear;
	const status = new Promise(resolve => { releaseStatus = resolve; });
	const clear = new Promise(resolve => { releaseClear = resolve; });
	let states = 0, clears = 0;
	const panel = await openPanel({ args: { ...args, RelayEffort: "high" }, transport: async (action, init) => {
		const data = await handleApi(action, init.body);
		if (action === "state" && ++states === 2) await status;
		if (action === "clear-model-cache" && ++clears === 2) await clear;
		return { status: 200, json: async () => data };
	} });
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", reasoning_efforts: ["low"] }] })));
	panel.cardButton(card, "选择").click();
	await new Promise(resolve => setImmediate(resolve));
	panel.button("取消").click();
	assert.doesNotMatch(chatRow(panel).textContent, /不支持/);
	panel.cardButton("维护", "模型缓存").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	releaseStatus();
	await panel.settle();
	assert.match(chatRow(panel).textContent, /High/);
	assert.doesNotMatch(chatRow(panel).textContent, /待验证/);
	assert.match(panel.cardButton(card, "测试连接").parent.parent.textContent, /待验证/);
	panel.cardButton("维护", "模型缓存").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	panel.type(panel.input(card, "模型"), "next-model");
	panel.button("保存").click();
	await new Promise(resolve => setImmediate(resolve));
	releaseClear();
	await panel.settle();
	assert.equal(readSettings().RelayModel, "next-model");
	assert.equal(panel.input(card, "模型").value, "next-model");
});

test("按供应商选择独立档位，分配写作保留已有 Responses 接口，不改变对话", async t => {
	const panel = await openPanel({ args: { ...args, OpenAIKey: "key", OpenAIFormat: "responses", OpenAIEffort: "high", RelaySpeed: "fast" } });
	choose(panel, "思考强度", "low");
	choose(panel, "供应商", "openai");
	assert.equal(panel.hasRow(card, "接口格式"), true);
	choose(panel, "响应速度", "standard");
	await panel.settle();
	assert.match(panel.value(card, "思考强度"), /High/);
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"pong"}]}]}'));
	panel.cardButton(card, "测试连接").click();
	await panel.settle();
	assert.match(requests[0].url, /\/responses$/);
	const sent = JSON.parse(requests[0].body);
	assert.equal(sent.reasoning.effort, "high");
	assert.equal(sent.service_tier, "default");
	panel.expand("任务分配");
	assert.doesNotMatch(panel.section("任务分配").textContent, /旧版设置/);
	panel.choose(panel.select("任务分配", "写作"), "openai");
	await panel.settle();
	assert.equal(panel.value("任务分配", "对话"), "alias · Low · Fast");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { RelayEffort: "low", ComposeProvider: "openai", OpenAISpeed: "standard" });
	choose(panel, "供应商", "relay");
	await panel.settle();
	assert.equal(panel.select(card, "思考强度").value, "low");
	assert.equal(panel.select(card, "响应速度").value, "fast");
	assert.match(chatRow(panel).textContent, /Low.*Fast/);
});

test("更换对话配置时，跟随对话的旧任务不带入旧模型与档位，独立分配的任务保留", async t => {
	const panel = await openPanel({ args: {
		...args, OpenAIKey: "key", ComposeModel: "legacy-writer", ComposeEffort: "low", ComposeSpeed: "fast",
		VisionProvider: "grok", VisionModel: "legacy-eye", GrokKey: "key",
	} });
	panel.expand("任务分配");
	assert.doesNotMatch(panel.section("任务分配").textContent, /legacy-writer/);
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	choose(panel, "供应商", "openai");
	panel.cardButton(card, "测试连接").click();
	await panel.settle();
	panel.choose(panel.select("任务分配", "对话"), "openai");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { Provider: "openai" });
	assert.doesNotMatch(panel.section("任务分配").textContent, /legacy-eye/);
	assert.equal(panel.value("任务分配", "识图"), "grok-4.7");
});

test("中转切换账号和模型后自动识别规格，晚到的上一个账号能力不覆盖新草稿", async () => {
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const panel = await openPanel({ args, transport: async (action, init) => {
		const { values } = JSON.parse(init.body);
		if (action === "model-capabilities" && values.RelayKey === "old-key") {
			await gate;
			return { status: 200, json: async () => ({ ok: true, warning: "旧账号的能力" }) };
		}
		const data = await handleApi(action, init.body);
		return { status: 200, json: async () => data };
	} });
	const key = panel.input(card, "密钥");
	await panel.settle();
	panel.type(key, "old-key");
	key.dispatch("change");
	assert.equal(panel.net.pending, 1);
	const before = panel.calls.length;
	panel.type(key, "another");
	panel.type(key, "another-key");
	assert.equal(panel.calls.length, before, "不逐字请求");
	key.dispatch("change");
	const model = panel.input(card, "模型");
	panel.type(model, "deepseek-flash");
	model.dispatch("change");
	await new Promise(resolve => setImmediate(resolve));
	release();
	await panel.settle();
	assert.doesNotMatch(panel.section(card).textContent, /旧账号的能力/);
	assert.match(option(panel, "思考强度", "medium").textContent, /待验证/);
	assert.match(option(panel, "响应速度", "fast").textContent, /待验证/);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { RelayKey: "another-key", RelayModel: "deepseek-flash" });
});

test("对话测试不附带绘图工具，DeepSeek 可以按所选思考强度发起多轮对话", async t => {
	const panel = await openPanel({ args: { Provider: "deepseek", DeepSeekKey: "key" } });
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 400 }, "{}"));
	choose(panel, "思考强度", "high");
	panel.expand("任务分配");
	panel.row("任务分配", "对话").querySelector("button").click();
	await panel.settle();
	const feedback = panel.row("任务分配", "对话").findAll(el => el.hasClass("check-feedback"));
	assert.equal(feedback.length, 1);
	const [context] = feedback;
	assert.equal(context.querySelector("details").querySelector(".check-error"), null);
	assert.equal(requests.length, 2);
	for (const request of requests) assert.equal(JSON.parse(request.body).tools, undefined);
	assert.match(context.textContent, /多轮对话[\s\S]*思考：发送 High · 实际 未确认/);
});

test("连接测试和能力检测的验证结果能同步给正在查看的供应商", async t => {
	const panel = await openPanel({ args: { ...args, RelaySpeed: "fast" } });
	const requests = stubHttp(t, "post", (_, done, n) => {
		if (n === 2) return done(null, { status: 400 }, '{"error":{"param":"service_tier","message":"unsupported value"}}');
		done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}],"service_tier":"priority"}');
	});
	await panel.settle();
	panel.cardButton(card, "测试连接").click();
	await panel.settle();
	assert.match(option(panel, "响应速度", "fast").textContent, /实测通过/);
	panel.expand("任务分配");
	panel.row("任务分配", "对话").querySelector("button").click();
	await panel.settle();
	const context = panel.row("任务分配", "对话").querySelector(".check-feedback");
	assert.match(context.textContent, /普通对话 · 调用 1 次.*模型 \d+ ms/);
	assert.match(context.textContent, /多轮对话 · 未发送模型请求/);
	assert.equal(option(panel, "响应速度", "fast").disabled, true);
	assert.doesNotMatch(chatRow(panel).textContent, /拒绝/);
	assert.match(panel.cardButton(card, "测试连接").parent.parent.textContent, /拒绝/);
	assert.equal(requests.length, 2);
});

test("中转测试实际发送 None 和 Fast，未回报档位也能通过、分配并保存", async t => {
	const panel = await openPanel({ args: { ...args, RelayModel: "gemini-3.5-flash-lite" } });
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"},"finish_reason":"stop"}]}'));
	choose(panel, "思考强度", "none");
	choose(panel, "响应速度", "fast");
	await panel.settle();
	assert.equal(panel.value(card, "思考强度"), "None · 待验证");
	assert.equal(panel.value(card, "响应速度"), "Fast · 待验证");
	assert.match(panel.cardButton(card, "测试连接").parent.parent.textContent, /待验证/);
	assert.doesNotMatch(panel.section("任务分配").textContent, /待验证|请手动测试/);
	panel.cardButton(card, "测试连接").click();
	await panel.settle();
	const sent = JSON.parse(requests[0].body);
	assert.deepEqual([sent.reasoning_effort, sent.service_tier], ["none", "fast"]);
	assert.equal(panel.value(card, "思考强度"), "None · 实测通过");
	assert.equal(panel.value(card, "响应速度"), "Fast · 实测通过");
	const result = panel.section(card).querySelector(".result");
	assert.match(result.querySelector(".meta").textContent, /测试通过/);
	assert.deepEqual(result.querySelector("details").textContent.split("\n").slice(-2), [
		"思考：发送 None · 实际 未确认", "速度：发送 Fast · 实际 未确认",
	]);
	panel.expand("任务分配");
	panel.choose(panel.select("任务分配", "写作"), "relay");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { RelayEffort: "none", RelaySpeed: "fast", ComposeProvider: "relay" });
	panel.openModel();
	assert.equal(panel.value(card, "响应速度"), "Fast · 实测通过");
	assert.equal(requests.length, 1);
});

test("连接测试和最近请求只在档位不同或回执缺失时补充实际值，未知和零值区分显示", async t => {
	const mode = { format: "responses", speed: "fast", selectedSpeed: "fast", effort: "low", reportedSpeed: "standard", reasoningTokens: 0 };
	const panel = await openPanel({ args, seed: () => {
		recordRequest({ ok: true, feature: "chat", model: "alias", ms: 500, metrics: { calls: 1, mode } });
	} });
	assert.doesNotMatch(panel.section("统计数据").textContent, /思考 Low|速度 Fast/);
	const log = panel.section("最近请求").querySelector(".log").querySelector("details");
	assert.equal(log.getAttribute("open"), null);
	const summary = log.querySelector("summary").textContent;
	assert.match(summary, /Siri 对话 · alias.*0\.5 秒.*成功/);
	assert.doesNotMatch(summary, /调用|Responses|Token|面板|上游/);
	assert.match(log.querySelector(".check-body").textContent, /Responses.*思考 Token 0/);
	assert.deepEqual(log.querySelector(".check-body").textContent.split("\n").slice(-2), [
		"思考：发送 Low · 实际 未确认",
		"速度：发送 Fast · 实际 Standard · 上游降档",
	]);
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({
		choices: [{ message: { content: "pong" } }], service_tier: "priority",
	})));
	choose(panel, "思考强度", "high");
	choose(panel, "响应速度", "fast");
	panel.cardButton(card, "测试连接").click();
	await panel.settle();
	const details = panel.section(card).querySelector(".result").querySelector("details");
	assert.equal(details.getAttribute("open"), null);
	assert.doesNotMatch(details.querySelector("summary").textContent, /pong|调用|Token|面板|上游/);
	const text = details.textContent;
	assert.match(text, /调用 1 次.*模型 \d+ ms/);
	assert.match(text, /思考 Token 未知/);
	assert.deepEqual(text.split("\n").slice(-2), ["思考：发送 High · 实际 未确认", "速度：发送 Fast"]);
	assert.match(option(panel, "响应速度", "fast").textContent, /实测通过/);
	assert.equal(option(panel, "思考强度", "high").textContent, "High · 实测通过");
	assert.equal(requests.length, 1);
});

test("已分配绘图也只在当前型号开启图片生成时加测工具，检查工具参数和带工具档位，每次只出一张图", async t => {
	const panel = await openPanel({ args: { ...args, RelayEffort: "high", ImageProvider: "relay", ImageModel: "draw" } });
	let valid = false;
	const calls = stubHttp(t, "post", ({ url, body }, done) => {
		if (url.endsWith("/images/generations")) return done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: Buffer.from(fakePng(32, 32)).toString("base64") }] }));
		const tools = JSON.parse(body).tools;
		const tool_calls = [{ function: { name: "generate_image", arguments: '{"prompt":"企鹅"}' } }];
		const message = tools && valid ? { tool_calls } : { content: "pong" };
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message }], reasoning_effort: tools ? "low" : "high" }));
	});
	panel.openModel();
	const trial = async () => {
		assert.equal(panel.hasButton("测试工具组合"), false);
		panel.cardButton(card, "测试连接").click();
		await panel.settle();
		return handleApi("model-capabilities", JSON.stringify({ values: panel.calls.findLast(c => c.action === "draw" || c.action === "test").body.values, cacheOnly: true }));
	};
	const first = await trial();
	assert.deepEqual(first.testedProviders, ["relay"]);
	assert.deepEqual(first.toolProviders, ["relay"]);
	assert.equal(first.pending, undefined);
	assert.equal(first.effort.find(e => e.value === "high").status, "tested");
	assert.equal(calls.length, 1);
	assert.equal(JSON.parse(calls[0].body).tools, undefined);
	panel.row(card, "图片生成").querySelector("button").click();
	await panel.settle();
	assert.deepEqual((await trial()).toolProviders, []);
	assert.match(panel.section(card).textContent, /未收到带绘图描述/);
	valid = true;
	assert.deepEqual((await trial()).toolProviders, ["relay"]);
	assert.match(panel.section(card).textContent, /绘图工具调用通过/);
	assert.match(panel.section(card).textContent, /思考：发送 High · 实际 Low · 上游降档/);
	assert.match(panel.value(card, "思考强度"), /实测通过/);
	const chats = calls.filter(c => c.url.endsWith("/chat/completions")).map(c => JSON.parse(c.body));
	assert.deepEqual(chats.map(request => !!request.tools), [false, false, true, false, true]);
	assert.ok(chats.every(request => request.reasoning_effort === "high"));
	assert.equal(calls.filter(c => c.url.endsWith("/images/generations")).length, 2);
});
