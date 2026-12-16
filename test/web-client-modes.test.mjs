import assert from "node:assert/strict";
import { test } from "node:test";
import { stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";
import { readSettings } from "../src/settings.mjs";
import { recordRequest } from "../src/state.mjs";
import { handleApi } from "../src/web-api.mjs";

const args = { Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "alias" };
const card = "思考与速度";
const choose = (panel, label, value) => panel.choose(panel.select(card, label), value);
const option = (panel, label, value) => panel.select(card, label).children.find(item => item.value === value);

test("模型、能力共享缓存，手动刷新更新选项，刷新失败保留旧数据，清理不丢草稿", async t => {
	const panel = await openPanel({ args });
	const requests = stubHttp(t, "get", (_, done, n) => {
		if (n === 3) return done(null, { status: 403 }, '{"error":{"message":"无访问权限"}}');
		const model = { id: "alias", reasoning_efforts: n === 1 ? ["high"] : ["low"], service_tiers: ["priority", "default"] };
		done(null, { status: 200 }, JSON.stringify({ data: [model, { id: "other" }] }));
	});
	assert.match(option(panel, "思考强度", "high").textContent, /未验证/);
	assert.equal(requests.length, 0);
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	assert.match(panel.sheet().textContent, /已缓存 2 个模型/);
	panel.button("取消").click();
	assert.match(option(panel, "思考强度", "high").textContent, /上游声明/);
	assert.equal(option(panel, "思考强度", "low").disabled, true);
	assert.match(option(panel, "响应速度", "fast").textContent, /上游声明/);
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	assert.equal(requests.length, 1);
	panel.button("刷新模型").click();
	await panel.settle();
	panel.button("取消").click();
	assert.equal(requests.length, 2);
	assert.equal(option(panel, "思考强度", "high").disabled, true);
	panel.cardButton(card, "刷新能力").click();
	await panel.settle();
	assert.match(panel.section(card).textContent, /无访问权限/);
	assert.match(option(panel, "思考强度", "low").textContent, /上游声明/);
	choose(panel, "全局思考强度", "high");
	await panel.settle();
	assert.match(panel.value(card, "思考强度"), /继承全局.*High.*不支持/);
	assert.match(panel.section(card).textContent, /不支持思考强度/);
	panel.button("保存").click();
	await panel.settle();
	assert.match(panel.toast().textContent, /普通对话/);
	assert.deepEqual(readSettings(), {});
	panel.cardButton(card, "写作").click();
	await panel.settle();
	panel.cardButton("维护", "清除模型缓存").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(requests.length, 3);
	assert.match(panel.section(card).textContent, /尚未缓存/);
	assert.equal(panel.select(card, "全局思考强度").value, "high");
	assert.match(option(panel, "思考强度", "high").textContent, /未验证/);
	panel.button("放弃").click();
	await panel.settle();
	assert.match(panel.section(card).textContent, /尚未缓存/);
	assert.equal(panel.select(card, "全局思考强度").value, "");
	assert.match(panel.value(card, "预计发送"), /思考 默认.*速度 默认/);
	assert.match(panel.heroValue("对话参数"), /思考 默认.*速度 默认/);
	assert.equal(requests.length, 3);
});

test("同一账号跨任务更新模型，取消选择也会同步当前能力和已保存对话的冲突", async t => {
	const panel = await openPanel({ args: { ...args, ChatEffort: "high" } });
	const requests = stubHttp(t, "get", (_, done, n) => {
		done(null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", reasoning_efforts: [n === 1 ? "high" : "low"] }] }));
	});
	panel.row("按任务选模型", "写作模型").querySelector("button").click();
	await panel.settle();
	panel.button("取消").click();
	assert.match(option(panel, "思考强度", "high").textContent, /上游声明/);
	panel.cardButton(card, "写作").click();
	choose(panel, "响应速度", "standard");
	await panel.settle();
	panel.cardButton(card, "刷新能力").click();
	await panel.settle();
	assert.equal(option(panel, "思考强度", "high").disabled, true);
	assert.match(panel.heroValue("对话参数"), /不支持思考强度/);
	assert.equal(panel.select(card, "响应速度").value, "standard");
	assert.equal(requests.length, 2);
});

test("获取能力时能切任务，但需等同一面板的目录操作结束后才能再次获取或清除", async t => {
	const panel = await openPanel({ args });
	const callbacks = [];
	const requests = stubHttp(t, "get", (_, done) => callbacks.push(done));
	panel.cardButton(card, "获取能力").click();
	panel.cardButton(card, "写作").click();
	await new Promise(resolve => setImmediate(resolve));
	panel.cardButton(card, "获取能力").click();
	panel.cardButton("对话模型", "选择").click();
	panel.cardButton("维护", "清除模型缓存").click();
	assert.equal(requests.length, 1);
	assert.equal(panel.sheet(), null);
	assert.equal(panel.dialog(), null);
	assert.match(panel.toast().textContent, /请稍后/);
	callbacks[0](null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", reasoning_efforts: ["low"] }] }));
	await panel.settle();
	assert.equal(panel.cardButton(card, "写作").getAttribute("aria-pressed"), "true");
	assert.match(option(panel, "思考强度", "low").textContent, /上游声明/);
	panel.cardButton("维护", "清除模型缓存").click();
	panel.answer("清除");
	await panel.settle();
	assert.match(panel.section(card).textContent, /尚未缓存/);
});

test("清除缓存后不采用迟到的旧状态，清除期间保存的新模型也不会被覆盖", async t => {
	let releaseStatus, releaseClear;
	const status = new Promise(resolve => { releaseStatus = resolve; });
	const clear = new Promise(resolve => { releaseClear = resolve; });
	let states = 0, clears = 0;
	const panel = await openPanel({ args: { ...args, ChatEffort: "high" }, transport: async (action, init) => {
		const data = await handleApi(action, init.body);
		if (action === "state" && ++states === 2) await status;
		if (action === "clear-model-cache" && ++clears === 2) await clear;
		return { status: 200, json: async () => data };
	} });
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", reasoning_efforts: ["low"] }] })));
	panel.cardButton(card, "获取能力").click();
	await new Promise(resolve => setImmediate(resolve));
	assert.match(panel.heroValue("对话参数"), /不支持/);
	panel.cardButton("维护", "清除模型缓存").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	releaseStatus();
	await panel.settle();
	assert.match(panel.heroValue("对话参数"), /High/);
	panel.cardButton("维护", "清除模型缓存").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	panel.type(panel.input("对话模型", "模型"), "next-model");
	panel.button("保存").click();
	await new Promise(resolve => setImmediate(resolve));
	releaseClear();
	await panel.settle();
	assert.equal(readSettings().RelayModel, "next-model");
	assert.match(panel.row(card, "当前模型").textContent, /next-model/);
});

test("任务分别继承思考与速度，写作单独使用 GPT 时也能切换到 Responses 并保存", async () => {
	const panel = await openPanel({ args: { ...args, OpenAIKey: "key" } });
	choose(panel, "全局思考强度", "high");
	choose(panel, "全局响应速度", "fast");
	choose(panel, "思考强度", "low");
	panel.choose(panel.select("按任务选模型", "写作服务商"), "openai");
	choose(panel, "GPT 接口", "responses");
	choose(panel, "响应速度", "standard");
	await panel.settle();
	assert.match(panel.value(card, "思考强度"), /继承全局.*High/);
	assert.match(panel.value(card, "预计发送"), /High.*Standard/);
	panel.cardButton(card, "识图").click();
	choose(panel, "响应速度", "original");
	await panel.settle();
	assert.match(panel.value(card, "预计发送"), /High.*默认/);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { ReasoningEffort: "high", Speed: "fast", ChatEffort: "low", ComposeProvider: "openai", OpenAIFormat: "responses", ComposeSpeed: "standard", VisionSpeed: "original" });
	panel.cardButton(card, "普通对话").click();
	await panel.settle();
	assert.match(panel.value(card, "预计发送"), /Low.*Fast/);
	assert.match(panel.heroValue("对话参数"), /Low.*Fast/);
});

test("切换中转模型规格，晚到的上一个账号能力不覆盖新草稿", async () => {
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const panel = await openPanel({ args, transport: async (action, init) => {
		const { cacheOnly } = JSON.parse(init.body);
		if (action === "model-capabilities" && !cacheOnly) {
			await gate;
			return { status: 200, json: async () => ({ ok: true, model: "旧模型", cache: { t: Date.now(), count: 654 } }) };
		}
		const data = await handleApi(action, init.body);
		return { status: 200, json: async () => data };
	} });
	panel.cardButton(card, "获取能力").click();
	const key = panel.input("对话模型", "密钥");
	const before = panel.calls.length;
	panel.type(key, "another");
	panel.type(key, "another-key");
	assert.equal(panel.calls.length, before, "不逐字请求");
	key.dispatch("change");
	choose(panel, "模型规格", "deepseek");
	release();
	await panel.settle();
	assert.doesNotMatch(panel.section(card).textContent, /旧模型|654 个模型/);
	assert.equal(option(panel, "思考强度", "medium").disabled, true);
	assert.equal(option(panel, "响应速度", "fast").disabled, true);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().RelayProfile, "deepseek");
});

test("绘图工具与思考设置冲突时，检测明确说明未发送，不显示为已发送参数", async t => {
	const panel = await openPanel({ args });
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 400 }, "{}"));
	choose(panel, "模型规格", "deepseek");
	choose(panel, "思考强度", "high");
	panel.row("能力检测", "绘图工具调用").querySelector("button").click();
	await panel.settle();
	const result = panel.row("能力检测", "绘图工具调用").textContent;
	assert.match(result, /DeepSeek.*未发送模型请求/);
	assert.doesNotMatch(result, /发送 High/);
	assert.equal(requests.length, 0);
});

test("连接测试和能力检测的验证结果能同步给正在查看的同模型任务", async t => {
	const panel = await openPanel({ args: { ...args, Speed: "fast" } });
	const requests = stubHttp(t, "post", (_, done, n) => {
		if (n === 2) return done(null, { status: 400 }, '{"error":{"param":"service_tier","message":"unsupported value"}}');
		done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}],"service_tier":"priority"}');
	});
	panel.cardButton(card, "写作").click();
	await panel.settle();
	panel.cardButton("测试连接", "发送测试").click();
	await panel.settle();
	assert.match(option(panel, "响应速度", "fast").textContent, /实测通过/);
	panel.row("能力检测", "多轮对话").querySelector("button").click();
	await panel.settle();
	assert.match(panel.row("能力检测", "多轮对话").textContent, /调用 1 次.*模型 \d+ ms/);
	assert.equal(option(panel, "响应速度", "fast").disabled, true);
	assert.match(panel.heroValue("对话参数"), /拒绝/);
	assert.equal(requests.length, 2);
});

test("连接测试和最近请求分别展示指定、发送和回报档位，未知和零值区分显示", async t => {
	const mode = { format: "responses", speed: "fast", selectedSpeed: "fast", effort: "low", reportedSpeed: "standard", reasoningTokens: 0 };
	const panel = await openPanel({ args, seed: () => {
		recordRequest({ ok: true, feature: "chat", model: "alias", ms: 500, metrics: { calls: 1, mode } });
	} });
	assert.match(panel.section("数据").textContent, /思考 Low.*速度 Fast/);
	assert.match(panel.log()[0].detail, /Responses.*思考 Token 0/);
	assert.match(panel.log()[0].detail, /上游降档/);
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({
		choices: [{ message: { content: "pong" } }], service_tier: "priority",
	})));
	choose(panel, "思考强度", "high");
	choose(panel, "响应速度", "fast");
	panel.cardButton("测试连接", "发送测试").click();
	await panel.settle();
	const text = panel.section("测试连接").querySelector(".result").textContent;
	assert.match(text, /调用 1 次.*模型 \d+ ms/);
	assert.match(text, /思考 Token 未知/);
	assert.match(text, /面板 High.*发送 High.*上游 未确认/);
	assert.match(text, /面板 Fast.*发送 Fast.*上游 Fast/);
	assert.match(option(panel, "响应速度", "fast").textContent, /实测通过/);
	assert.match(option(panel, "思考强度", "high").textContent, /未验证/);
	assert.equal(requests.length, 1);
});
