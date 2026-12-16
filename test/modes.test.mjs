import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { stubHttp } from "./helpers.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { buildRequest, configId } from "../src/llm/index.mjs";
import { conversationScope } from "../src/siri/scope.mjs";
import { readVerifications, saveVerification } from "../src/models/model-cache.mjs";
import { readSettings } from "../src/config/settings.mjs";
import { recordRequest } from "../src/core/state.mjs";
import { handleApi } from "../src/web/web-api.mjs";

const api = (action, data) => handleApi(action, JSON.stringify(data));
const relay = { Provider: "relay", RelayURL: "https://example.test/v1", RelayKey: "test-credential", RelayModel: "m" };
const custom = { Provider: "custom:abc", CustomIds: "abc", Custom_abc_URL: relay.RelayURL, Custom_abc_Model: "alias" };
const body = (args, task) => JSON.parse(buildRequest(resolveConfig(args, task), "system", []).body);
const option = (list, value) => list.find(entry => entry.value === value).status;

test("任务各字段独立继承，面板参数覆盖高级 JSON，沿用原配置可跳过全局设置", () => {
	const args = {
		...custom, ReasoningEffort: "high", Speed: "fast", ChatEffort: "low", ComposeSpeed: "standard",
		VisionEffort: "original", VisionSpeed: "original",
		Custom_abc_Body: JSON.stringify({ reasoning_effort: "medium", service_tier: "priority", temperature: 0.7 }),
	};
	for (const [task, effort, speed] of [["chat", "low", "fast"], ["compose", "high", "default"], ["vision", "medium", "priority"]]) {
		const data = body(args, task);
		assert.deepEqual([data.reasoning_effort, data.service_tier, data.temperature], [effort, speed, 0.7]);
	}
	const writer = body({ ...args, ComposeProvider: "claude", ClaudeKey: "c" }, "compose");
	assert.deepEqual([writer.thinking.type, writer.output_config.effort, writer.speed], ["adaptive", "high", "standard"]);
	assert.ok(!("service_tier" in writer) && !("reasoning_effort" in writer));
});

test("GPT 接口默认不变，Responses 不带 Chat 预设。仅切换档位保持会话隔离范围，旧测试失效", () => {
	const args = { Provider: "openai", OpenAIKey: "key" };
	assert.equal(body(args).reasoning_effort, "none");
	const legacy = resolveConfig(args);
	const responses = resolveConfig({ ...args, OpenAIFormat: "responses" });
	assert.equal(buildRequest(responses, "", []).url, "https://api.openai.com/v1/responses");
	assert.equal(responses.body, undefined);
	assert.notEqual(conversationScope(legacy), conversationScope(responses));
	const next = resolveConfig({ ...args, OpenAIFormat: "responses", ReasoningEffort: "high", Speed: "fast" });
	assert.equal(conversationScope(responses), conversationScope(next));
	assert.notEqual(configId(responses), configId(next));
	const sent = JSON.parse(buildRequest(next, "", []).body);
	assert.deepEqual([sent.reasoning, sent.service_tier, sent.store, sent.reasoning_effort], [{ effort: "high" }, "fast", false, undefined]);
});

test("Responses、Claude、DeepSeek 和 Azure 均按协议生成字段，保留无关嵌套设置", () => {
	const json = { reasoning: { summary: "auto", effort: "low" }, service_tier: "default", store: true };
	const responses = body({ ...custom, Custom_abc_Format: "responses", Speed: "ultrafast", ReasoningEffort: "high", Custom_abc_Body: JSON.stringify(json) });
	assert.deepEqual(responses.reasoning, { effort: "high", summary: "auto" });
	assert.deepEqual([responses.service_tier, responses.store], ["ultrafast", false]);
	const settings = { thinking: { type: "enabled", budget_tokens: 512 }, output_config: { effort: "low", format: { type: "json_schema" } } };
	const claude = { ...custom, Custom_abc_Format: "anthropic", Custom_abc_Body: JSON.stringify(settings), Speed: "fast" };
	const thinking = body({ ...claude, ReasoningEffort: "high" });
	assert.deepEqual(thinking.thinking, { type: "adaptive" });
	assert.deepEqual(thinking.output_config, { effort: "high", format: settings.output_config.format });
	assert.equal(thinking.speed, "fast");
	const off = body({ ...claude, ReasoningEffort: "none" });
	assert.deepEqual(off.thinking, { type: "disabled" });
	assert.deepEqual(off.output_config, { format: settings.output_config.format });
	for (const base of [{ Provider: "deepseek", DeepSeekKey: "k" }, { ...relay, RelayModel: "vendor/deepseek-flash" }, { ...custom, Custom_abc_Profile: "deepseek" }]) {
		const high = body({ ...base, ReasoningEffort: "high" });
		assert.deepEqual([high.thinking.type, high.reasoning_effort], ["enabled", "high"]);
		const disabled = body({ ...base, ReasoningEffort: "none" });
		assert.deepEqual([disabled.thinking.type, disabled.reasoning_effort], ["disabled", undefined]);
	}
	const azure = body({ ...custom, Custom_abc_Format: "azure", ReasoningEffort: "low", Speed: "fast" });
	assert.deepEqual([azure.reasoning_effort, azure.service_tier], ["low", "fast"]);
});

test("能力接口首次按需获取，草稿预览及保存不联网，已知冲突整批拦截，未声明档位按原值发送", async t => {
	surge.reset();
	const values = { ...relay, ComposeModel: "writer", ReasoningEffort: "high", Speed: "fast" };
	let list = [{ id: "m", reasoning_efforts: ["high", "low"] }, { id: "writer", service_tiers: ["default"] }];
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: list })));
	const caps = extra => api("model-capabilities", { values, ...extra });
	assert.equal((await caps({ cacheOnly: true })).cache.status, "empty");
	assert.equal(gets.length, 0);
	const first = await caps();
	assert.equal(option(first.effort, "high"), "declared");
	assert.equal(option(first.effort, "medium"), "unsupported");
	assert.equal(option(first.speed, "fast"), "unknown");
	assert.equal((await caps({ target: "compose" })).cache.status, "cached");
	assert.equal(gets.length, 1);
	await assert.rejects(api("save", { set: values }), /写作.*fast/);
	assert.deepEqual(readSettings(), {});
	const posts = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	const invalid = await api("test", { values, capability: "compose" });
	assert.match(invalid.error, /不支持速度/);
	assert.equal(posts.length, 0, "不测试已知无效的参数");
	assert.equal((await api("test", { values })).ok, true, "未声明的候选档位允许主动实测");
	assert.equal(posts.length, 1);
	assert.equal(JSON.parse(posts[0].body).service_tier, "fast");
	values.ComposeSpeed = "original";
	const view = await api("save", { set: values });
	assert.equal(view.modes.compose.preview.speed, undefined);
	assert.equal(view.modes.compose.preview.effort, "high");
	assert.equal(gets.length, 1);
	list = [{ id: "m", service_tiers: ["default"] }];
	const refresh = await caps({ force: true });
	assert.equal(gets.length, 2);
	assert.match(refresh.conflict, /fast/);
	assert.equal(readSettings().Speed, "fast");
	assert.equal((await api("state")).modes.chat.preview.speed, "fast");
	assert.equal((await api("save", { set: { Timeout: "42" } })).values.Timeout, "42");
	await assert.rejects(api("save", { set: { Speed: "fast" } }), /不支持/);
	assert.equal((await api("clear-model-cache")).ok, true);
	assert.equal((await api("state")).modes.chat.cache.status, "empty");
	assert.equal(gets.length, 2);
});

test("工具限制只影响携带工具的对话，切换 Responses 或单独关闭思考可解除冲突", async () => {
	surge.reset();
	const namespaced = { ...relay, RelayModel: "openai/gpt-6-luna", ImageProvider: "relay", ImageModel: "img", ChatEffort: "high" };
	await assert.rejects(api("save", { set: namespaced }), /普通对话.*Responses/);
	const gpt = { Provider: "openai", OpenAIKey: "test-key", ImageProvider: "openai", ReasoningEffort: "high" };
	await assert.rejects(api("save", { set: gpt }), /普通对话.*Responses/);
	const ok = await api("save", { set: { ...gpt, OpenAIFormat: "responses" } });
	assert.equal(ok.modes.chat.preview.tools, true);
	assert.equal(ok.modes.vision.preview.tools, false);
	await assert.rejects(api("save", { set: { Provider: "deepseek", DeepSeekKey: "deep-key" } }), /DeepSeek.*绘图/);
	const saved = await api("save", { set: { Provider: "deepseek", DeepSeekKey: "deep-key", ChatEffort: "none" } });
	assert.deepEqual([saved.modes.chat.preview.effort, saved.modes.compose.preview.effort], ["none", "high"]);
});

test("思考与速度独立标记，不能因为另一项冲突而禁用所有候选值", async () => {
	surge.reset();
	const values = { Provider: "claude", ClaudeKey: "key", ClaudeModel: "claude-opus-5-5" };
	const preview = extra => api("model-capabilities", { values: { ...values, ...extra }, cacheOnly: true });
	assert.equal(option((await preview({ ChatSpeed: "ultrafast" })).effort, "high"), "unknown");
	assert.equal(option((await preview({ ChatEffort: "minimal" })).speed, "fast"), "unknown");
});

test("Claude 明确不支持自适应思考时，不能将只支持手动预算的模型误判为可发送 adaptive", async t => {
	surge.reset();
	const values = { ...custom, Custom_abc_Format: "anthropic", ChatEffort: "high" };
	const capabilities = {
		effort: { high: { supported: true } },
		thinking: { types: { adaptive: { supported: false }, disabled: { supported: true } } },
	};
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [{ id: "alias", capabilities }] })));
	await api("models", { values });
	const view = await api("model-capabilities", { values, cacheOnly: true });
	assert.equal(option(view.effort, "high"), "unsupported");
	assert.equal(option(view.effort, "none"), "declared");
	await assert.rejects(api("save", { set: values }), /普通对话.*high/);
	assert.equal((await api("save", { set: { ...values, ChatEffort: "none" } })).ok, true);
});

test("用户已写的布尔思考开关不能与面板显式选择的档位矛盾", () => {
	const args = { ...custom, Custom_abc_Body: '{"enable_thinking":false,"temperature":0.3}' };
	assert.equal(body(args).enable_thinking, false);
	const enabled = body({ ...args, ChatEffort: "high" });
	assert.deepEqual([enabled.enable_thinking, enabled.reasoning_effort, enabled.temperature], [true, "high", 0.3]);
	assert.equal(body({ ...custom, ChatEffort: "low" }).enable_thinking, undefined);
});

test("Azure 用部署名隔离验证，即使两个部署的 JSON 传同名模型", async () => {
	surge.reset();
	const values = { ...custom, Custom_abc_Format: "azure", Custom_abc_Body: '{"model":"gpt-5"}' };
	const cfg = resolveConfig(values);
	saveVerification(cfg, { tools: false, speed: "fast", accepted: false });
	assert.equal(readVerifications(cfg).length, 1);
	assert.equal(readVerifications(resolveConfig({ ...values, Custom_abc_Model: "another" })).length, 0);
	assert.equal((await api("model-capabilities", { values })).model, "alias");
});

test("实测结果区分组合、工具、回执与账号。拒绝后不可保存，未回报不能冒充已验证", async t => {
	surge.reset();
	const values = { ...relay, Speed: "fast", ReasoningEffort: "high" };
	const calls = stubHttp(t, "post", (_, done, count) => {
		const rejected = count === 2;
		const response = rejected ? { error: { message: "unsupported service_tier" } } : { choices: [{ message: { content: "pong" } }], service_tier: "priority" };
		done(null, { status: rejected ? 400 : 200 }, JSON.stringify(response));
	});
	const check = extra => api("model-capabilities", { values: { ...values, ...extra }, cacheOnly: true });
	const result = await api("test", { values });
	assert.equal(result.metrics.mode.reportedSpeed, "fast");
	const observed = await check();
	assert.equal(option(observed.speed, "fast"), "tested");
	assert.equal(option(observed.effort, "high"), "unknown");
	assert.equal(observed.verification.accepted, true);
	assert.equal((await check({ RelayKey: "different" })).verification, undefined);
	assert.equal((await check({ ImageProvider: "relay", ImageModel: "draw" })).verification, undefined);
	assert.equal(option((await check({ ReasoningEffort: "medium" })).speed, "fast"), "unknown");
	const rejected = { ...values, Speed: "standard" };
	assert.equal((await api("test", { values: rejected })).metrics.mode.accepted, false);
	await assert.rejects(api("save", { set: rejected }), /拒绝/);
	assert.equal((await api("save", { set: values })).ok, true);
	assert.equal(calls.length, 2);
});

test("模型能力与设置输入校验，Azure 只预览，非法参数不得发请求", async () => {
	surge.reset();
	for (const params of [{ target: "__proto__" }, { target: ["chat"] }, { force: 1 }, { cacheOnly: null }, { cacheOnly: true, force: true }]) {
		await assert.rejects(api("model-capabilities", params), /未知|无效/);
	}
	await assert.rejects(api("models", { force: "1" }), /布尔/);
	for (const set of [{ Speed: "priority" }, { ChatEffort: [] }, { OpenAIFormat: "azure" }, { Custom_abc_Body: '{"model":{}}' }]) {
		await assert.rejects(api("save", { set }));
	}
	const result = await api("model-capabilities", { values: { ...custom, Custom_abc_Format: "azure" } });
	assert.equal(result.format, "azure");
	assert.equal(surge.calls.length, 0);
});

test("中位耗时按同一模型的发送档位分别汇总，图片不计入前置对话", async () => {
	surge.reset();
	for (const [effort, speed, ms] of [["low", "fast", 10], ["low", "fast", 20], ["high", "fast", 100], ["low", "standard", 40]]) {
		recordRequest({ feature: "chat", provider: "relay", model: "m", kind: "text", ok: true, ms, metrics: { mode: { effort, speed }, calls: 1 } });
	}
	const groups = (await api("state")).performance;
	assert.equal(groups.length, 3);
	assert.equal(groups.find(item => item.effort === "low" && item.speed === "fast").medianMs, 15);
});
