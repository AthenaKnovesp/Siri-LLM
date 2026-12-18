import assert from "node:assert/strict";
import { test } from "node:test";
import { createQuantumultX } from "./platform-env.mjs";
import { putSecret } from "./vault-fixtures.mjs";

// util 在加载时判断脚本宿主；先注入 QX 全局变量，再加载业务模块。
const qx = createQuantumultX();
const { $task, $prefs } = qx.globals;
const timer = globalThis.setTimeout;
Object.assign(globalThis, { $task, $prefs, setTimeout: (...args) => timer(...args).unref() });
const { resolveConfig } = await import("../src/config/config.mjs");
const { IMAGE_TOOL } = await import("../src/features/image.mjs");
const { buildRequest, callModel, configId, parseResponse } = await import("../src/llm/index.mjs");
const { getCatalog } = await import("../src/models/models.mjs");
const { testModel } = await import("../src/models/test-model.mjs");
const { cachedCatalog } = await import("../src/models/model-cache.mjs");
const { conversationScope } = await import("../src/siri/scope.mjs");

const account = {
	scope: "openid offline_access chatgpt.tokens.use.direct",
	id: "a".repeat(32), clientId: "oaiapp_test", sub: "user", label: "q***@example.com",
	secret: "b".repeat(64), accessToken: "example.access.token", refreshToken: "example.refresh.token",
};
const save = patch => putSecret(qx.store, "SiriLLMOAuthAccounts", [{ ...account, expiresAt: Date.now() + 3600_000, ...patch }]);
const cfg = extra => resolveConfig({
	Provider: "custom:abc", CustomIds: "abc", Custom_abc_Builtin: "openai", Custom_abc_AuthType: "chatgpt",
	Custom_abc_AccountId: account.id, Custom_abc_Model: "gpt-a", Custom_abc_Speed: "fast", MaxTokens: "100", ...extra,
});
const data = event => "data: " + JSON.stringify(event) + "\n\n";
const completed = output => data({ type: "response.completed", response: { status: "completed", output } });
const answer = text => completed([{ type: "message", content: [{ type: "output_text", text }] }]);
const tool = { type: "function_call", name: IMAGE_TOOL.name, namespace: "siri", status: "completed", arguments: JSON.stringify({ prompt: "A cat", caption: "猫" }) };
const ok = body => ({ statusCode: 200, headers: {}, body });
const parse = body => parseResponse(200, body, "text/event-stream", [], {}, true);

test("ChatGPT 账号配置只在发送时注入令牌，Responses 使用订阅协议与命名空间，保留识图及追问", async t => {
	qx.reset();
	save();
	const config = cfg({ Custom_abc_Effort: "low" });
	assert.equal(config.ok, true);
	const messages = [
		{ role: "user", parts: [{ type: "image", mime: "image/png", data: "QUJD" }] },
		{ role: "assistant", parts: [{ type: "text", text: "一只猫" }] },
		{ role: "user", parts: [{ type: "text", text: "重新画一张" }] },
	];
	const request = buildRequest(config, "system", messages, { tools: [IMAGE_TOOL], maxTokens: 40 });
	assert.equal(request.headers.Authorization, undefined);
	assert.equal(request.headers.Accept, "text/event-stream");
	const body = JSON.parse(request.body);
	assert.equal(body.stream, true);
	assert.equal(body.store, false);
	assert.equal(body.instructions, "system");
	assert.equal(body.input[0].content[0].type, "input_image");
	assert.equal(body.input[1].content[0].type, "output_text");
	assert.equal(body.reasoning.effort, "low");
	assert.equal(body.max_output_tokens, undefined);
	assert.equal(body.service_tier, undefined);
	assert.equal(body.tools[0].type, "namespace");
	assert.equal(body.tools[0].name, tool.namespace);
	assert.equal(body.tools[0].tools[0].name, tool.name);
	const fetch = t.mock.method($task, "fetch", async req => req.method === "GET"
		? ok(JSON.stringify({ models: [{ slug: config.model, visibility: "list", supported_reasoning_levels: [{ effort: "low" }] }] }))
		: ok(completed([tool])));
	await getCatalog(config);
	const metrics = {};
	const reply = await callModel(config, messages, { metrics, tools: [IMAGE_TOOL] });
	assert.deepEqual(reply.toolCalls, [{ name: "generate_image", arguments: JSON.parse(tool.arguments) }]);
	assert.equal(metrics.mode.accepted, true);
	const [sent] = fetch.mock.calls[1].arguments;
	assert.equal(sent.url, "https://api.openai.com/v1/responses");
	assert.equal(sent.headers.Authorization, "Bearer " + account.accessToken);
	assert.equal(sent.opts.redirection, false);
	assert.doesNotMatch(JSON.stringify([sent.body, config, metrics]), /example\.(access|refresh)\.token/);
	assert.deepEqual((await callModel(config, messages)).toolCalls, [], "无绘图授权时丢弃工具");
});

test("ChatGPT Fast 试测通过后即使缺少回执或降到 Standard 也可用，后续仍请求 priority", async t => {
	qx.reset();
	save();
	const config = cfg({ Custom_abc_Model: "gpt-6.1-terra", Custom_abc_AccountSpeed: "fast" });
	let reported;
	const fetch = t.mock.method($task, "fetch", async request => {
		const tier = JSON.parse(request.body).service_tier;
		assert.equal(tier, "priority");
		return ok(data({ type: "response.completed", response: {
			status: "completed", service_tier: reported,
			output: [{ type: "message", content: [{ type: "output_text", text: "收到" }] }],
		} }));
	});
	await assert.rejects(callModel(config, []), /待验证/);
	assert.equal(fetch.mock.callCount(), 0);
	const missing = await testModel(config);
	assert.ok(missing.ok && !missing.pending);
	assert.equal(missing.metrics.mode.reportedSpeed, undefined);
	assert.equal((await callModel(config, [])).text, "收到");
	reported = "default";
	const downgraded = await testModel(config);
	assert.ok(downgraded.ok && !downgraded.pending);
	assert.equal(downgraded.metrics.mode.reportedSpeed, "standard");
	assert.equal((await callModel(config, [])).text, "收到");
	await assert.rejects(callModel(config, [], { tools: [IMAGE_TOOL] }), /待验证/);
	reported = "priority";
	assert.equal((await testModel(config)).pending, undefined);
	const metrics = {};
	await callModel(config, [], { metrics });
	await assert.rejects(callModel(config, [], { tools: [IMAGE_TOOL] }), /待验证/);
	assert.equal(fetch.mock.callCount(), 6);
	assert.deepEqual([metrics.mode.speed, metrics.mode.reportedSpeed, metrics.mode.accepted], ["fast", "fast", true]);
});

test("ChatGPT 仅接受完整 SSE 结束事件和正确的工具，失败事件与配额错误优先", () => {
	const delta = data({ type: "response.output_text.delta", delta: "半句" });
	assert.equal(parse(delta + data({ type: "response.output_text.delta", delta: "话" }) + completed([])).text, "半句话");
	for (const bad of [
		delta, delta + "data: [DONE]\n\n", delta + data({ type: "response.incomplete" }),
		data({ type: "response.output_item.done", item: tool }), JSON.stringify({ output: [] }),
		completed([{ ...tool, namespace: "other" }]), completed([{ ...tool, name: "other" }]),
		completed([{ ...tool, arguments: "{}" }]), completed([{ ...tool, arguments: '{"prompt":1}' }]),
	]) assert.throws(() => parse(bad));
	assert.throws(() => parse(answer("不接受") + data({ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } })), /使用上限/);
	assert.throws(() => parseResponse(403, '{"error":{"code":"subscription_sharing_user_not_eligible"}}'), /工作空间/);
});

test("ChatGPT 拒绝未完成或内容格式错误的消息，同批绘图工具不能执行", () => {
	const message = { type: "message", status: "completed", content: [{ type: "output_text", text: "正常" }] };
	for (const invalid of [
		{ ...message, status: "incomplete" }, { ...message, content: "错误" },
		{ ...message, content: [null] }, { ...message, content: [{ type: "output_text", text: {} }] },
		{ ...message, content: [{ type: "refusal", refusal: 42 }] },
	]) assert.throws(() => parse(completed([invalid, tool])), /ChatGPT/);
	const refused = { ...message, content: [{ type: "refusal", refusal: "无法执行" }] };
	assert.deepEqual(parse(completed([refused, tool])), { text: "无法执行", toolCalls: [] });
	assert.equal(parse(completed([message, tool])).toolCalls.length, 1);
});

test("ChatGPT 目录仅保留可见 slug、名称与服务端顺序，轮换不影响覆盖范围，换账号隔离缓存", async t => {
	qx.reset();
	save();
	const config = cfg();
	const models = [
		{ slug: "gpt-z", visibility: "list", display_name: "GPT Z", supported_reasoning_levels: [{ effort: "low" }], service_tiers: [{ id: "fast" }] },
		{ slug: "hidden", visibility: "hide" }, { slug: "bad id", visibility: "list" }, null,
		{ slug: account.accessToken, visibility: "list" }, { slug: "gpt-a", visibility: "list", display_name: account.accessToken },
	];
	const fetch = t.mock.method($task, "fetch", async () => ok(JSON.stringify({ models })));
	const catalog = await getCatalog(config);
	assert.deepEqual(catalog.ids, ["gpt-z", "gpt-a"]);
	assert.deepEqual(catalog.labels, { "gpt-z": "GPT Z" });
	assert.deepEqual(catalog.capabilities["gpt-z"].effort, ["low"]);
	assert.deepEqual(catalog.capabilities["gpt-z"].speed, ["fast"]);
	assert.equal(catalog.capabilities["gpt-a"]?.speed, undefined);
	assert.equal(cachedCatalog({ ...config, authType: "apikey", key: config.accountScope }), undefined);
	const [sent] = fetch.mock.calls[0].arguments;
	assert.equal(sent.url, "https://api.openai.com/v1/models");
	assert.equal(sent.headers.Authorization, "Bearer " + account.accessToken);
	assert.equal(sent.opts.redirection, false);
	save({ accessToken: "next.access.token", refreshToken: "next.refresh.token" });
	assert.deepEqual(cachedCatalog(cfg()).labels, catalog.labels);
	assert.equal(configId(cfg()), configId(config));
	assert.equal(conversationScope(cfg()), conversationScope(config));
	save({ secret: "c".repeat(64) });
	assert.equal(cachedCatalog(cfg()), undefined);
	assert.notEqual(configId(cfg()), configId(config));
	assert.notEqual(conversationScope(cfg()), conversationScope(config));
	await assert.rejects(callModel(config, []), /登录/);
	assert.equal(fetch.mock.callCount(), 1);
});

test("账号刷新目录时最后一个模型被隐藏会清空列表，损坏的目录仍按原规则报告失败", async t => {
	qx.reset();
	save();
	const config = cfg();
	let models = [{ slug: "gpt-z", visibility: "list" }];
	t.mock.method($task, "fetch", async () => ok(JSON.stringify({ models })));
	assert.deepEqual((await getCatalog(config)).ids, ["gpt-z"]);
	models = [{ slug: "gpt-z", visibility: "hide" }];
	assert.deepEqual((await getCatalog(config, { force: true })).ids, []);
	assert.deepEqual(cachedCatalog(config).ids, []);
	models = [null];
	assert.equal((await getCatalog(config, { force: true })).status, "stale");
});

test("账号请求拒绝改写接口或自定义参数，拦截令牌回显", async t => {
	qx.reset();
	save();
	const config = cfg();
	const fetch = t.mock.method($task, "fetch", async () => ok(answer(account.accessToken)));
	for (const patch of [{ baseURL: "https://elsewhere.invalid/v1" }, { format: "openai" }, { headers: { Host: "forged" } }, { body: { stream: false } }, { key: "api-key" }]) {
		await assert.rejects(callModel({ ...config, ...patch }, []), /账号配置/);
		await assert.rejects(getCatalog({ ...config, ...patch }), /账号配置/);
	}
	await assert.rejects(callModel({ ...config, speed: "ultrafast" }, []), /账号仅支持默认速度或 Fast/);
	await assert.rejects(getCatalog({ ...config, speed: "ultrafast" }), /账号配置/);
	assert.equal(fetch.mock.callCount(), 0);
	await assert.rejects(callModel(config, []), /认证信息/);
	fetch.mock.mockImplementation(async () => ({ statusCode: 401, headers: {}, body: JSON.stringify({ error: { message: account.accessToken } }) }));
	await assert.rejects(callModel(config, []), error => !error.message.includes(account.accessToken) && error.status === 401);
});

test("账号续期耗时计入请求预算，使用轮换后的短期令牌", async t => {
	qx.reset();
	save({ expiresAt: Date.now() + 10_000 });
	const config = cfg();
	const clock = Date.now();
	const now = t.mock.method(Date, "now", () => clock);
	const fetch = t.mock.method($task, "fetch", async request => {
		if (request.url.endsWith("/token")) {
			now.mock.mockImplementation(() => clock + 3000);
			return ok(JSON.stringify({ access_token: "next.access.token", refresh_token: "next.refresh.token", token_type: "Bearer", expires_in: 3600 }));
		}
		return ok(answer("续期成功"));
	});
	assert.equal((await callModel(config, [], { timeout: 15 })).text, "续期成功");
	assert.equal(fetch.mock.callCount(), 2);
	const [sent] = fetch.mock.calls[1].arguments;
	assert.equal(sent.headers.Authorization, "Bearer next.access.token");
	assert.equal(sent.timeout, 12000);
});
