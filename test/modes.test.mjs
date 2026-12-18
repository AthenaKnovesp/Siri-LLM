import assert from "node:assert/strict";
import { test } from "node:test";
import { surge, setInput } from "./surge-global.mjs";
import { stubHttp } from "./helpers.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { buildRequest, configId, callModel } from "../src/llm/index.mjs";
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

test("同一配置的任务共享模型和档位，显式档位覆盖 JSON，不影响独立配置", () => {
	const args = {
		...custom, Custom_abc_Effort: "low", Custom_abc_Speed: "fast",
		Custom_abc_Body: JSON.stringify({ reasoning_effort: "medium", service_tier: "priority", temperature: 0.7 }),
	};
	for (const task of ["chat", "compose", "vision"]) {
		const data = body(args, task);
		assert.deepEqual([data.reasoning_effort, data.service_tier, data.temperature], ["low", "fast", 0.7]);
	}
	const writer = body({ ...args, ComposeProvider: "claude", ClaudeKey: "c", ClaudeEffort: "high" }, "compose");
	assert.deepEqual([writer.thinking.type, writer.output_config.effort], ["adaptive", "high"]);
	assert.ok(!("service_tier" in writer) && !("reasoning_effort" in writer));
});

test("GPT 默认 Responses，手选 Chat 才使用 Luna 预设。档位改变仅使连接测试失效", () => {
	const args = { Provider: "openai", OpenAIKey: "key" };
	const chat = resolveConfig({ ...args, OpenAIFormat: "openai" });
	assert.equal(chat.body.reasoning_effort, "none");
	const responses = resolveConfig(args);
	assert.equal(buildRequest(responses, "", []).url, "https://api.openai.com/v1/responses");
	assert.equal(responses.body, undefined);
	assert.notEqual(conversationScope(chat), conversationScope(responses));
	const next = resolveConfig({ ...args, OpenAIEffort: "high", OpenAISpeed: "fast" });
	assert.equal(conversationScope(responses), conversationScope(next));
	assert.notEqual(configId(responses), configId(next));
	const sent = JSON.parse(buildRequest(next, "", []).body);
	assert.deepEqual([sent.reasoning, sent.service_tier, sent.store, sent.reasoning_effort], [{ effort: "high" }, "fast", false, undefined]);
});

test("Responses、Claude、DeepSeek 和 Azure 均按协议生成字段，保留无关嵌套设置", () => {
	const json = { reasoning: { summary: "auto", effort: "low" }, service_tier: "default", store: true };
	const responses = body({ ...custom, Custom_abc_Format: "responses", Custom_abc_Speed: "ultrafast", Custom_abc_Effort: "high", Custom_abc_Body: JSON.stringify(json) });
	assert.deepEqual(responses.reasoning, { effort: "high", summary: "auto" });
	assert.deepEqual([responses.service_tier, responses.store], ["ultrafast", false]);
	const settings = { thinking: { type: "enabled", budget_tokens: 512 }, output_config: { effort: "low", format: { type: "json_schema" } } };
	const claude = { ...custom, Custom_abc_Format: "anthropic", Custom_abc_Body: JSON.stringify(settings), Custom_abc_Speed: "fast" };
	const thinking = body({ ...claude, Custom_abc_Effort: "high" });
	assert.deepEqual(thinking.thinking, { type: "adaptive" });
	assert.deepEqual(thinking.output_config, { effort: "high", format: settings.output_config.format });
	assert.equal(thinking.speed, "fast");
	const off = body({ ...claude, Custom_abc_Effort: "none" });
	assert.deepEqual(off.thinking, { type: "disabled" });
	assert.deepEqual(off.output_config, { format: settings.output_config.format });
	for (const base of [{ Provider: "deepseek", DeepSeekKey: "k" }, { ...relay, RelayModel: "vendor/deepseek-flash" }, { ...custom, Custom_abc_Profile: "deepseek" }]) {
		const field = { deepseek: "DeepSeekEffort", relay: "RelayEffort" }[base.Provider] || "Custom_abc_Effort";
		const high = body({ ...base, [field]: "high" });
		assert.deepEqual([high.thinking.type, high.reasoning_effort], ["enabled", "high"]);
		const disabled = body({ ...base, [field]: "none" });
		assert.deepEqual([disabled.thinking.type, disabled.reasoning_effort], ["disabled", undefined]);
	}
	const azure = body({ ...custom, Custom_abc_Format: "azure", Custom_abc_Effort: "low", Custom_abc_Speed: "fast" });
	assert.deepEqual([azure.reasoning_effort, azure.service_tier], ["low", "fast"]);
});

test("未声明的 Fast 在测试通过后可用，缺少回执或降档都保留选择，刷新撤档后再次拦截", async t => {
	surge.reset();
	setInput({ argument: JSON.stringify(relay) });
	const values = { RelayEffort: "high", RelaySpeed: "fast" };
	let list = [{ id: "m", reasoning_efforts: ["high", "low"] }];
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: list })));
	const caps = extra => api("model-capabilities", { values, ...extra });
	assert.equal((await caps({ cacheOnly: true })).cache.status, "empty");
	assert.equal(gets.length, 0);
	const first = await caps();
	assert.equal(option(first.effort, "high"), "declared");
	assert.equal(option(first.effort, "medium"), "unsupported");
	assert.equal(option(first.speed, "fast"), "unknown");
	assert.equal((await caps({ target: "compose" })).cache.status, "cached");
	const posts = stubHttp(t, "post", (_, done, n) => done(null, { status: 200 }, JSON.stringify({
		choices: [{ message: { content: "pong" } }], service_tier: [undefined, "default", "priority"][n - 1],
	})));
	const cfg = resolveConfig({ ...relay, ...values });
	const view = await api("save", { set: values });
	assert.match(view.modes.chat.pending, /待验证/);
	assert.deepEqual((await api("state")).testedProviders, []);
	await assert.rejects(callModel(cfg, []), /待验证/);
	await assert.rejects(api("save", { set: { ComposeProvider: "relay" } }), /待验证/);
	assert.equal(posts.length, 0);
	const result = await api("test", { values });
	assert.ok(result.ok && !result.pending);
	assert.equal(result.metrics.mode.reportedSpeed, undefined);
	assert.deepEqual((await api("state")).testedProviders, ["relay"]);
	assert.equal(option((await caps()).speed, "fast"), "tested");
	assert.equal(posts.length, 1);
	assert.equal((await api("test", { values })).pending, undefined);
	const saved = await api("save", { set: { ComposeProvider: "relay" } });
	assert.deepEqual(saved.testedProviders, ["relay"]);
	assert.equal(option(saved.modes.compose.speed, "fast"), "downgraded");
	assert.equal((await callModel(cfg, [])).text, "pong");
	assert.equal(option((await caps()).speed, "fast"), "tested");
	assert.equal(gets.length, 1);
	list = [{ id: "m", service_tiers: ["default"] }];
	const refresh = await caps({ force: true });
	assert.match(refresh.conflict, /fast/);
	assert.deepEqual(refresh.testedProviders, []);
	assert.equal(readSettings().RelaySpeed, "fast");
	await assert.rejects(callModel(cfg, []), /不支持/);
	assert.equal((await api("save", { set: { Timeout: "42" } })).values.Timeout, "42");
	await assert.rejects(api("save", { set: values }), /不支持/);
	assert.equal((await api("clear-model-cache")).ok, true);
	assert.equal((await api("state")).modes.chat.cache.status, "empty");
	assert.equal(gets.length, 2);
	assert.equal(posts.length, 3);
});

test("工具限制只影响携带工具的对话，切换 Responses 或单独关闭思考可解除冲突", async () => {
	surge.reset();
	const gpt = { Provider: "openai", OpenAIKey: "test-key", OpenAIFormat: "openai", ImageProvider: "openai", OpenAIEffort: "high" };
	await assert.rejects(api("save", { set: gpt }), /普通对话.*Responses/);
	const ok = await api("save", { set: { ...gpt, OpenAIFormat: "responses" } });
	assert.equal(ok.modes.chat.preview.tools, true);
	assert.equal(ok.modes.vision.preview.tools, false);
	await assert.rejects(api("save", { set: { Provider: "deepseek", DeepSeekKey: "deep-key", DeepSeekEffort: "high" } }), /DeepSeek.*绘图/);
	const saved = await api("save", { set: { Provider: "deepseek", DeepSeekKey: "deep-key", DeepSeekEffort: "none", ComposeProvider: "openai" } });
	assert.deepEqual([saved.modes.chat.preview.effort, saved.modes.compose.preview.effort], ["none", "high"]);
});

test("思考与速度独立标记，不能因为另一项冲突而禁用所有候选值", async () => {
	surge.reset();
	const values = { Provider: "claude", ClaudeKey: "key", ClaudeModel: "claude-opus-5-5" };
	const preview = extra => api("model-capabilities", { values: { ...values, ...extra }, cacheOnly: true });
	assert.equal(option((await preview({ ClaudeSpeed: "ultrafast" })).effort, "high"), "documented");
	assert.equal(option((await preview({ ClaudeEffort: "minimal" })).speed, "fast"), "documented");
});

test("Claude 明确不支持自适应思考时，不能将只支持手动预算的模型误判为可发送 adaptive", async t => {
	surge.reset();
	const values = { ...custom, Custom_abc_Format: "anthropic", Custom_abc_Effort: "high" };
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
	assert.equal((await api("save", { set: { ...values, Custom_abc_Effort: "none" } })).ok, true);
});

test("用户已写的布尔思考开关不能与面板显式选择的档位矛盾", () => {
	const args = { ...custom, Custom_abc_Body: '{"enable_thinking":false,"temperature":0.3}' };
	assert.equal(body(args).enable_thinking, false);
	const enabled = body({ ...args, Custom_abc_Effort: "high" });
	assert.deepEqual([enabled.enable_thinking, enabled.reasoning_effort, enabled.temperature], [true, "high", 0.3]);
	assert.equal(body({ ...custom, Custom_abc_Effort: "low" }).enable_thinking, undefined);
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

test("实测结果区分组合、工具与账号。未回报的档位可以通过，拒绝后不可保存", async t => {
	surge.reset();
	setInput({ argument: JSON.stringify(relay) });
	const values = { ...relay, RelaySpeed: "fast", RelayEffort: "high" };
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
	assert.equal(option(observed.effort, "high"), "tested");
	assert.equal(observed.verification.reportedEffort, undefined);
	assert.equal(observed.verification.accepted, true);
	assert.equal((await check({ RelayKey: "different" })).verification, undefined);
	assert.equal((await check({ ImageProvider: "relay", ImageModel: "draw" })).verification, undefined);
	assert.equal(option((await check({ RelayEffort: "medium" })).speed, "fast"), "unknown");
	const rejected = { ...values, RelaySpeed: "standard" };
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
	for (const set of [{ Speed: "priority" }, { Custom_abc_Effort: [] }, { OpenAIFormat: "azure" }, { Custom_abc_Body: '{"model":{}}' }]) {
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

test("官方档位只用于完全匹配的 API 和协议，工具模式单独限制", async () => {
	surge.reset();
	const preview = values => api("model-capabilities", { values, cacheOnly: true });
	const gpt = { Provider: "openai", OpenAIKey: "test-key", OpenAIModel: "gpt-6.2-sol" };
	assert.equal(option((await preview(gpt)).speed, "ultrafast"), "documented");
	assert.equal(option((await preview({ ...gpt, OpenAIFormat: "openai" })).speed, "ultrafast"), "unsupported");
	for (const values of [
		{ ...gpt, OpenAIModel: "gpt-6.2-sol-variant" },
		{ ...relay, RelayModel: gpt.OpenAIModel },
		{ ...custom, Custom_abc_Model: gpt.OpenAIModel, Custom_abc_URL: "https://api.openai.com/v1", Custom_abc_Format: "responses" },
	]) {
		const info = await preview(values);
		assert.equal(option(info.speed, "fast"), "unknown");
		assert.equal(option(info.effort, "high"), "unknown");
	}
	const claude = { Provider: "claude", ClaudeKey: "test-key", ClaudeModel: "claude-opus-5", ClaudeSpeed: "fast" };
	assert.equal(option((await preview(claude)).effort, "none"), "documented");
	assert.equal(buildRequest(resolveConfig(claude), "", []).headers["anthropic-beta"], "fast-mode-2026-02-01");
	assert.equal(option((await preview({ Provider: "gemini", GeminiKey: "key" })).effort, "minimal"), "documented");
	assert.equal(surge.calls.length, 0);
});

test("Claude 目录把关闭思考与开启后的强度分开声明，显式拒绝仍然生效", async t => {
	surge.reset();
	const values = { Provider: "claude", ClaudeKey: "test-key", ClaudeEffort: "none" };
	const types = supported => ({ disabled: { supported } });
	const data = [
		{ id: "legacy", capabilities: { thinking: { supported: false, types: types(true) }, effort: { supported: false } } },
		{ id: "partial", capabilities: { thinking: { types: types(true) } } },
		{ id: "bad", capabilities: { thinking: { types: types("true") } } },
		{ id: "claude-opus-5", capabilities: { effort: { high: { supported: true } } } },
		{ id: "claude-sonnet-5", capabilities: { thinking: { types: types(false) }, effort: { low: { supported: true } } } },
	];
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data })));
	await api("models", { values });
	const preview = ClaudeModel => api("model-capabilities", { values: { ...values, ClaudeModel }, cacheOnly: true });
	for (const [id, none, high] of [
		["legacy", "declared", "unsupported"], ["partial", "declared", "unknown"], ["bad", "unknown", "unknown"],
		["claude-opus-5", "documented", "declared"], ["claude-sonnet-5", "unsupported", "unsupported"],
	]) {
		const view = await preview(id);
		assert.deepEqual([option(view.effort, "none"), option(view.effort, "high")], [none, high], id);
	}
	const saved = await api("save", { set: { ...values, ClaudeModel: "legacy" } });
	assert.equal(saved.modes.chat.preview.effort, "none");
	await assert.rejects(api("save", { set: { ClaudeModel: "claude-sonnet-5" } }), /不支持.*none/);
});

test("官方型号和已公布的快照按接口给出思考和响应档位，未知快照不套用", async () => {
	surge.reset();
	for (const [provider, arg, model, none, standard, fast] of [
		["openai", "OpenAI", "gpt-5.4-mini-2026-03-17", true, true, true],
		["openai", "OpenAI", "gpt-5.4-nano", true, true, false],
		["openai", "OpenAI", "gpt-5.3-codex", false, true, true],
		["openai", "OpenAI", "gpt-6.1-terra", true, true, true],
		["openai", "OpenAI", "gpt-6.2-sol", false, true, true],
		["claude", "Claude", "claude-haiku-4-5-20251001", true, true, false],
		["claude", "Claude", "claude-sonnet-5-5", false, true, false],
		["claude", "Claude", "claude-opus-5", true, true, true],
		["deepseek", "DeepSeek", "deepseek-v4-flash-vision-exp", true, false, false],
		["grok", "Grok", "grok-4.3-latest", true, true, true],
		["grok", "Grok", "grok-4.7-latest", false, true, true],
		["gemini", "Gemini", "gemini-2.5-flash-lite", true, true, true],
		["gemini", "Gemini", "gemini-3.8-flash", false, true, true],
	]) {
		const values = { Provider: provider, [arg + "Key"]: "test-key", [arg + "Model"]: model };
		const view = await api("model-capabilities", { values, cacheOnly: true });
		assert.deepEqual([option(view.effort, "none"), option(view.speed, "standard"), option(view.speed, "fast")],
			[none, standard, fast].map(ok => ok ? "documented" : "unsupported"), model);
	}
	const values = { Provider: "openai", OpenAIKey: "test-key", OpenAIModel: "gpt-5.4-mini-2099-01-01" };
	assert.equal(option((await api("model-capabilities", { values, cacheOnly: true })).effort, "none"), "unknown");
});

test("上游拒绝 None 和 Fast 的组合时不误报单项不支持，切换速度后可保存", async () => {
	surge.reset();
	const values = { Provider: "openai", OpenAIKey: "test-key", OpenAIEffort: "none", OpenAISpeed: "fast" };
	saveVerification(resolveConfig(values), { tools: false, effort: "none", speed: "fast", accepted: false });
	const view = await api("model-capabilities", { values, cacheOnly: true });
	assert.deepEqual([option(view.effort, "none"), option(view.speed, "fast")], ["rejected", "rejected"]);
	await assert.rejects(api("save", { set: values }), /拒绝/);
	const saved = await api("save", { set: { ...values, OpenAISpeed: "standard" } });
	assert.equal(option(saved.modes.chat.effort, "none"), "documented");
});

test("Grok 和 Gemini 官方接口使用 priority 请求 Fast，标准速度分别使用 default 和 standard", async () => {
	surge.reset();
	const preview = values => api("model-capabilities", { values, cacheOnly: true });
	const grok = { Provider: "grok", GrokKey: "test-key" };
	const gemini = { Provider: "gemini", GeminiKey: "test-key" };
	for (const [values, key, tiers] of [[grok, "GrokSpeed", ["priority", "default"]], [gemini, "GeminiSpeed", ["priority", "standard"]]]) {
		assert.equal(body(values).service_tier, undefined);
		for (const [i, speed] of ["fast", "standard"].entries()) {
			const selected = { ...values, [key]: speed };
			const view = await preview(selected);
			assert.equal(option(view.speed, speed), "documented");
			assert.equal(view.preview.speed, speed);
			assert.equal(body(selected).service_tier, tiers[i]);
		}
	}
	assert.equal(option((await preview({ ...gemini, GeminiModel: "gemini-2.5-pro" })).speed, "fast"), "unsupported");
	assert.equal(option((await preview({ ...gemini, GeminiModel: "gemini-2.5-flash-lite" })).speed, "fast"), "documented");
	const viaRelay = { ...relay, RelayModel: "gemini-3.5-flash-lite", RelaySpeed: "fast" };
	assert.equal(option((await preview(viaRelay)).speed, "fast"), "unknown");
	assert.equal(body(viaRelay).service_tier, "fast");
	assert.equal(surge.calls.length, 0);
});

test("目录按项拒绝优先于预设及父级声明，不能试发明确拒绝的 Grok 默认档", async t => {
	surge.reset();
	const values = { Provider: "grok", GrokKey: "test-key" };
	const models = [
		{ id: "grok-4.7", reasoning_efforts: [{ effort: "low", supported: false }] },
		{ id: "other", effort: { supported: false, supported_levels: ["max"] }, thinking: true },
	];
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: models })));
	const posts = stubHttp(t, "post", () => assert.fail("不应发出请求"));
	const list = await api("models", { values });
	assert.ok(!list.features.other?.includes("thinking"));
	const info = await api("model-capabilities", { values, cacheOnly: true });
	assert.equal(option(info.effort, "low"), "unsupported");
	assert.equal(option(info.effort, "medium"), "documented");
	assert.match((await api("test", { values })).error, /不支持.*low/);
	await assert.rejects(callModel(resolveConfig(values), []), /不支持.*low/);
	assert.equal(posts.length, 0);
});

test("中转按目录原样发送 priority，验证不可复用于另一个拼写", async t => {
	surge.reset();
	const values = { ...relay, RelaySpeed: "fast" };
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [{ id: "m", service_tiers: [{ id: "priority" }] }] })));
	const posts = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content: "pong" } }], service_tier: "priority" })));
	await api("models", { values });
	assert.ok((await api("test", { values })).ok);
	assert.ok((await api("save", { set: values })).testedProviders.includes("relay"));
	assert.equal(JSON.parse(posts[0].body).service_tier, "priority");
	const cfg = resolveConfig(values);
	assert.equal(readVerifications(cfg)[0].wireSpeed, "priority");
});

test("额外 JSON 中的有效未知档位可保存，协议错位、类型错误和冲突值无法绕过检查", async () => {
	surge.reset();
	setInput({ argument: JSON.stringify(custom) });
	const set = body => ({ Custom_abc_Body: JSON.stringify(body) });
	const raw = { ...custom, ...set({ reasoning_effort: "high", service_tier: "priority" }) };
	assert.match((await api("save", { set: raw })).modes.chat.pending, /high.*fast/);
	await assert.rejects(callModel(resolveConfig({ ...custom, ...raw }), []), /待验证/);
	for (const body of [{ reasoning: { effort: "low" } }, { speed: "fast" }, { reasoning_effort: ["low"] }, { enable_thinking: "true" }, { enable_thinking: false, reasoning_effort: "high" }]) {
		await assert.rejects(api("save", { set: set(body) }), /无效|布尔值/);
	}
	assert.equal(readSettings().Custom_abc_Body, raw.Custom_abc_Body);
	assert.equal(surge.calls.length, 0);
});

test("面板切回跟随对话也要按最终连接检查资格和识图能力，直接保存保留兼容", async () => {
	surge.reset();
	setInput({ argument: JSON.stringify({ ...custom, VisionProvider: "openai", ComposeProvider: "openai", OpenAIKey: "test", Custom_abc_Vision: "no" }) });
	await assert.rejects(api("save", { set: { ComposeProvider: "" }, panel: true }), /连接测试/);
	await assert.rejects(api("save", { set: { VisionProvider: "" }, panel: true }), /不支持识图/);
	const direct = await api("save", { set: { VisionProvider: "" } });
	assert.equal(direct.targets.vision.issue, "当前模型不支持识图");
	assert.ok((await api("save", { set: { Timeout: "90" }, panel: true })).ok);
});

test("自定义参数关掉工具后不能分配绘图或发起付费工具组合检测", async t => {
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content: "pong" } }] })));
	for (const body of [{ tools: [] }, { tool_choice: "none" }, { tool_choice: { type: "none" } }]) {
		surge.reset();
		setInput({ argument: JSON.stringify({ ...custom, Custom_abc_Body: JSON.stringify(body), Custom_abc_ImageModel: "gpt-image-2" }) });
		assert.equal((await api("test", {})).ok, true);
		const view = await api("state", {});
		assert.deepEqual(view.testedProviders, [custom.Provider]);
		assert.deepEqual(view.toolProviders, []);
		assert.match(view.toolIssues[custom.Provider], /工具/);
		await assert.rejects(api("save", { set: { ImageProvider: custom.Provider }, panel: true }), /工具/);
		const before = calls.length;
		const check = await api("test", { capability: "tools" });
		assert.match(check.error, /工具/);
		assert.equal(calls.length, before);
	}
});

test("同一档位修改参数后试测未回报或拒绝，取消时保留已保存档位和连接资格", async t => {
	const base = { ...custom, Custom_abc_Speed: "fast" };
	stubHttp(t, "post", (_, done, n) => {
		const response = n === 3 ? { error: { message: "unsupported service_tier" } } : { choices: [{ message: { content: "pong" } }], ...(n === 1 && { service_tier: "priority" }) };
		done(null, { status: n === 3 ? 400 : 200 }, JSON.stringify(response));
	});
	surge.reset();
	setInput({ argument: JSON.stringify(base) });
	const first = await api("test", {});
	assert.equal(first.metrics.mode.reportedSpeed, "fast");
	for (const change of [{ Custom_abc_Body: '{"temperature":0.3}' }, { MaxTokens: "910" }]) {
		const values = { ...base, ...change };
		const trial = await api("test", { values });
		assert.equal(trial.ok, !change.MaxTokens);
		assert.equal(trial.pending, undefined);
		const view = await api("state", {});
		assert.deepEqual(view.testedProviders, [custom.Provider]);
		assert.equal(view.modes.chat.verification.reportedSpeed, "fast");
	}
});

test("同一配置的旧测试晚返回时不覆盖新连接和档位回执", async t => {
	surge.reset();
	const base = { ...relay, RelaySpeed: "fast" };
	setInput({ argument: JSON.stringify(base) });
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const replies = [];
	stubHttp(t, "post", (_, done) => replies.push(done));
	const older = api("test", {});
	now += 5;
	const newer = api("test", {});
	replies[1](null, { status: 200 }, JSON.stringify({ choices: [{ message: { content: "pong" } }], service_tier: "priority" }));
	assert.ok((await newer).ok);
	now += 20;
	replies[0](null, { status: 400 }, JSON.stringify({ error: { message: "unsupported service_tier" } }));
	assert.equal((await older).ok, false);
	const view = await api("state", {});
	assert.deepEqual(view.testedProviders, ["relay"]);
	assert.equal(view.modes.chat.verification.reportedSpeed, "fast");
	assert.equal(JSON.parse(surge.store.get("SiriLLM")).test.ok, true);
});

test("Gemini 原生目录按 pageToken 翻页，两个模型的关闭思考和速度按实际协议发送", async t => {
	surge.reset();
	setInput();
	const values = {
		Provider: "relay", RelayURL: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
		RelayFormat: "gemini", RelayKey: "test-key", RelayModel: "gemini-2.5-flash-lite", RelayEffort: "none", RelaySpeed: "fast",
	};
	const gets = stubHttp(t, "get", (_, done, n) => done(null, { status: 200 }, JSON.stringify({
		models: [{ name: "models/" + (n === 1 ? values.RelayModel : "gemini-4-neon"), thinking: true }],
		...(n === 1 && { nextPageToken: "next/1" }),
	})));
	const root = "https://generativelanguage.googleapis.com/v1beta/models";
	const full = { ...values, RelayURL: root + "/old:streamGenerateContent?alt=sse" };
	assert.equal(resolveConfig(full).baseURL, "https://generativelanguage.googleapis.com/v1beta");
	const compatible = resolveConfig({ ...full, RelayFormat: "openai" });
	assert.equal(buildRequest(compatible, "", []).url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
	assert.deepEqual((await api("models", { values })).models, [values.RelayModel, "gemini-4-neon"]);
	assert.deepEqual(gets.map(item => item.url), [root + "?pageSize=500", root + "?pageSize=500&pageToken=next%2F1"]);
	assert.ok(gets.every(item => item.headers["x-goog-api-key"] === values.RelayKey && !item.headers.Authorization));
	const preview = extra => api("model-capabilities", { values: { ...values, ...extra }, cacheOnly: true });
	assert.equal(option((await preview()).effort, "none"), "documented");
	assert.equal(option((await preview({ RelayModel: "gemini-4-neon" })).effort, "none"), "unsupported");
	assert.equal(option((await preview({ RelayURL: "https://proxy.test/v1beta" })).effort, "none"), "unknown");
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({
		candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }],
	})));
	const saved = await api("save", { set: values });
	assert.equal(saved.modes.chat.preview.effort, "none");
	assert.equal((await api("test", {})).ok, true);
	await callModel(resolveConfig(values), []);
	for (const { url, body } of requests) {
		assert.equal(url, root + "/" + values.RelayModel + ":generateContent");
		const sent = JSON.parse(body);
		assert.deepEqual(sent.generationConfig.thinkingConfig, { thinkingBudget: 0 });
		assert.equal(sent.serviceTier, "priority");
	}
	assert.equal(requests.length, 2);
	const neon = { ...values, RelayModel: "gemini-4-neon", RelayEffort: "xhigh", RelaySpeed: "standard" };
	assert.deepEqual(body(neon).generationConfig.thinkingConfig, { thinkingLevel: "XHIGH" });
	assert.equal(body(neon).serviceTier, "standard");
	await assert.rejects(api("save", { set: { RelayModel: neon.RelayModel } }), /不支持.*none/);
});

test("切换中转协议更新地址与认证，已分配绘图不能切换到不支持绘图的协议", async () => {
	surge.reset();
	setInput();
	const azure = { ...relay, RelayURL: "https://res.openai.azure.com", RelayFormat: "azure" };
	await api("save", { set: azure });
	const request = buildRequest(resolveConfig(readSettings()), "", []);
	assert.equal(request.url, azure.RelayURL + "/openai/deployments/m/chat/completions?api-version=2024-10-21");
	assert.equal(request.headers["api-key"], azure.RelayKey);
	await api("save", { set: { RelayURL: "https://second.openai.azure.com", RelayKey: "new-key" } });
	assert.equal(resolveConfig(readSettings()).baseURL, "https://second.openai.azure.com");
	await api("save", { set: { ...relay, RelayFormat: "responses", ImageProvider: "relay", RelayImageModel: "draw" } });
	assert.equal(buildRequest(resolveConfig(readSettings()), "", []).url, relay.RelayURL + "/responses");
	await assert.rejects(api("save", { set: { RelayFormat: "gemini" } }), /不支持绘图/);
});

test("Gemini 原生思考和响应的高级参数校验，显式选项保留其他生成参数", async () => {
	surge.reset();
	setInput();
	const select = body => ({ ...custom, Custom_abc_Format: "gemini", Custom_abc_Body: JSON.stringify(body) });
	for (const invalid of [
		{ generationConfig: [] }, { generationConfig: { thinkingConfig: "high" } },
		{ serviceTier: "fast" }, { reasoning_effort: "low" }, { service_tier: "default" },
		...[{ thinkingLevel: 1 }, { thinkingBudget: "0" }, { thinkingLevel: "HIGH", thinkingBudget: 0 }]
			.map(thinkingConfig => ({ generationConfig: { thinkingConfig } })),
	]) await assert.rejects(api("save", { set: select(invalid) }), /JSON 对象|无效/);
	const args = select({ generationConfig: { temperature: 0.2, thinkingConfig: { thinkingBudget: 0, includeThoughts: false } } });
	assert.deepEqual(body({ ...args, Custom_abc_Effort: "high" }).generationConfig,
		{ temperature: 0.2, thinkingConfig: { thinkingLevel: "HIGH", includeThoughts: false } });
});

test("模型设置和添加模型都能选择 None，保存后按各自的请求型号和速度发送", async t => {
	const { openPanel } = await import("./panel-harness.mjs");
	const panel = await openPanel({ args: { Provider: "openai", OpenAIKey: "test-key", OpenAIModel: "gpt-6-luna" } });
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({
		status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }],
	})));
	const card = "模型供应商";
	const choice = (label, value) => panel.select(card, label).children.find(item => item.value === value);
	panel.openModel();
	for (const speed of ["standard", "fast"]) {
		if (speed === "fast") {
			panel.section(card).querySelector(".provider-group").click();
			panel.button("添加模型").click();
			const model = panel.input(card, "模型");
			panel.type(model, "gpt-6.2-sol");
			model.dispatch("change");
			await panel.settle();
			assert.match(choice("思考强度", "none").textContent, /不支持/);
			panel.type(model, "gpt-5.4-mini-2026-03-17");
			model.dispatch("change");
		}
		await panel.settle();
		for (const [label, value] of [["思考强度", "none"], ["响应速度", speed]]) {
			const option = choice(label, value);
			assert.match(option.textContent, label === "思考强度" ? /^None · 官方支持$/ : / · 官方文档$/);
			assert.ok(!option.disabled);
			panel.choose(panel.select(card, label), value);
			await panel.settle();
		}
		panel.cardButton(card, "测试连接").click();
		await panel.settle();
		panel.cardButton(card, "完成").click();
		await panel.settle();
	}
	panel.button("保存").click();
	await panel.settle();
	const saved = readSettings();
	assert.deepEqual([saved.OpenAIEffort, saved.OpenAISpeed, saved[`Custom_${saved.CustomIds}_Effort`], saved[`Custom_${saved.CustomIds}_Speed`]],
		["none", "standard", "none", "fast"]);
	assert.deepEqual(requests.map(item => {
		const sent = JSON.parse(item.body);
		return [sent.model, sent.reasoning.effort, sent.service_tier];
	}), [["gpt-6-luna", "none", "default"], ["gpt-5.4-mini-2026-03-17", "none", "fast"]]);
});
