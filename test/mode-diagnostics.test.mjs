import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { stubHttp } from "./helpers.mjs";
import { testCapability } from "../src/models/capability.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { UpstreamError, callModel, parseResponse, toolsRejected } from "../src/llm/index.mjs";
import { readVerifications, saveCatalog } from "../src/models/model-cache.mjs";
import { testModel } from "../src/models/test-model.mjs";

const answer = { choices: [{ message: { content: "pong" } }] };
const draw = { type: "function_call", name: "generate_image", arguments: '{"prompt":"画一只鸟"}' };
const relay = { Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "chat", RelayEffort: "high", RelaySpeed: "fast" };
function declaredRelay(overrides = {}) {
	const cfg = resolveConfig({ ...relay, ...overrides });
	assert.ok(saveCatalog(cfg, { ids: ["chat"], capabilities: { chat: { effort: ["high"], speed: ["fast"] } }, t: Date.now() }));
	return cfg;
}
const stream = (...frames) => frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join("") + "data: [DONE]\n\n";

function compare(json, sse, expected) {
	const full = {}, chunks = {};
	const reply = parseResponse(200, JSON.stringify(json), "application/json", [], full);
	assert.deepEqual(parseResponse(200, sse, "text/event-stream", [], chunks), reply);
	assert.deepEqual(full, { accepted: true, ...expected });
	assert.deepEqual(chunks, full);
}

test("Chat：空 choices 用量帧、零思考 Token 和 Priority 速度回执", () => {
	const usage = { completion_tokens_details: { reasoning_tokens: 0 } };
	compare(
		{ ...answer, service_tier: "priority", usage },
		stream({ choices: [{ delta: { content: "pong" }, finish_reason: "stop" }], service_tier: "priority" }, { choices: [], usage }),
		{ reportedSpeed: "fast", reasoningTokens: 0 },
	);
});

test("Responses：最终帧带工具调用时仍读取实际降档、推理等级及用量", () => {
	const response = { output: [draw], service_tier: "default", reasoning: { effort: "high" }, usage: { output_tokens_details: { reasoning_tokens: 13 } } };
	compare(response, stream({ type: "response.completed", response }), { reportedSpeed: "standard", reportedEffort: "high", reasoningTokens: 13 });
	const plain = { output: [draw] };
	compare(plain, stream({ type: "response.created", response: { service_tier: "fast" } }, { type: "response.completed", response: plain }), {});
});

test("Responses：未完成的回答保留文字和回执，不能当作档位实测通过", () => {
	const response = {
		output: [{ type: "message", content: [{ type: "output_text", text: "半句" }] }],
		service_tier: "default", reasoning: { effort: "high" }, usage: { output_tokens_details: { reasoning_tokens: 13 } },
	};
	const partial = { ...response, status: "incomplete" };
	const delta = { type: "response.output_text.delta", delta: "半句" };
	const incomplete = { type: "response.incomplete", response: partial };
	for (const data of [
		JSON.stringify(partial), stream(delta, incomplete), stream(incomplete),
		...["in_progress", "cancelled", "queued"].map(status => JSON.stringify({ ...response, status })),
	]) {
		const mode = {};
		assert.equal(parseResponse(200, data, "", [], mode).text, "半句");
		assert.deepEqual(mode, { reportedSpeed: "standard", reportedEffort: "high", reasoningTokens: 13, finishReason: data.includes("incomplete") ? "truncated" : "interrupted" });
	}
});

test("Responses：未完成或已取消时屏蔽工具，包含已收齐的 SSE 参数", () => {
	const done = { type: "response.output_item.done", output_index: 0, item: draw };
	for (const status of ["in_progress", "queued", "cancelled", "failed", "incomplete"]) {
		const response = { status, output: [{ type: "message", content: "半句" }, draw] };
		const end = { type: status === "incomplete" ? "response.incomplete" : "response.completed", response };
		for (const body of [JSON.stringify(response), stream(done, end)]) {
			const mode = {};
			if (status === "failed") assert.throws(() => parseResponse(200, body, "", [], mode), /上游报错/);
			else assert.deepEqual(parseResponse(200, body, "", [], mode), { text: "半句", toolCalls: [] });
			assert.equal(mode.accepted, undefined);
		}
	}
	const pending = { ...draw, status: "in_progress" };
	const end = { type: "response.completed", response: { output: [pending] } };
	for (const body of [JSON.stringify(end.response), stream(done, end), stream({ ...done, item: pending }), stream(done, { type: "response.cancelled" })]) {
		assert.throws(() => parseResponse(200, body), { category: "interrupted" });
	}
	for (const status of ["queued", "in_progress"]) {
		const start = { type: "response." + status, response: { status } };
		assert.throws(() => parseResponse(200, stream(start, done)), { category: "interrupted" });
		assert.equal(parseResponse(200, stream(start, done, { type: "response.completed" })).toolCalls.length, 1);
	}
});

test("Claude：消息首尾的回执仅使用最终累计值", () => {
	const usage = { speed: "fast", reasoning_tokens: 14 };
	compare(
		{ content: [{ type: "text", text: "pong" }], usage },
		stream(
			{ type: "message_start", message: { usage: { speed: "fast", reasoning_tokens: 8 } } },
			{ type: "content_block_delta", delta: { type: "text_delta", text: "pong" } },
			{ type: "message_delta", usage: { reasoning_tokens: 14 } },
			{ type: "message_stop" },
		),
		{ reportedSpeed: "fast", reasoningTokens: 14 },
	);
});

test("恶意回执、未知档位和无效用量不进统计，缺少回执不能推算速度", () => {
	for (const reasoning_tokens of [-1, "14", 1.5, Number.MAX_VALUE]) {
		const result = {};
		const response = { ...answer, service_tier: "sk-private", reasoning: { effort: ["high"] }, usage: { speed: { text: "secret" }, reasoning_tokens } };
		parseResponse(200, JSON.stringify(response), "", [], result);
		assert.deepEqual(result, { accepted: true });
	}
});

test("测试连接断线重发时保留面板设置，降档按实际回执记录，工具测试另存", async t => {
	surge.reset();
	const cfg = resolveConfig({ Provider: "openai", OpenAIKey: "sk-test-01", OpenAIEffort: "high", OpenAISpeed: "fast" });
	cfg.body = { reasoning: { effort: "low", summary: "auto" }, service_tier: "default", store: true };
	const seen = stubHttp(t, "post", (_, callback, count) => {
		if (count === 1) return callback("Connection reset");
		const output = count === 2 ? [{ type: "message", content: "pong" }] : [draw];
		callback(null, { status: 200 }, JSON.stringify({ output, service_tier: "default" }));
	});
	const result = await testModel(cfg);
	assert.equal(result.ok, true);
	assert.equal(result.metrics.calls, 2);
	assert.deepEqual(result.metrics.mode, {
		format: "responses", tools: false, selectedEffort: "high", selectedSpeed: "fast",
		effort: "high", speed: "fast", reportedSpeed: "standard", accepted: true,
	});
	const check = await testCapability(cfg, "tools", 20);
	assert.equal(check.ok, true);
	assert.equal(check.metrics.mode.tools, true);
	assert.equal(seen.length, 3);
	for (const { body } of seen) {
		const data = JSON.parse(body);
		assert.deepEqual(data.reasoning, { effort: "high", summary: "auto" });
		assert.equal(data.service_tier, "fast");
		assert.equal(data.store, false);
	}
	assert.deepEqual(readVerifications(cfg).map(record => [record.tools, record.reportedSpeed]), [[true, "standard"], [false, "standard"]]);
});

test("临时工具和追问测试收到有效档位或参数拒绝，均不改变已有验证记录", async t => {
	surge.reset();
	const cfg = declaredRelay();
	const success = { service_tier: "priority", reasoning_effort: "high" };
	const error = { error: { code: "unsupported_value", param: "service_tier" } };
	const replies = [
		{ ...success, output: [draw] }, error,
		{ ...success, choices: [{ message: { content: "7319" } }] }, error,
		{ ...success, output: [draw] },
	];
	stubHttp(t, "post", (_, done, n) => done(null, { status: replies[n - 1].error ? 400 : 200 }, JSON.stringify(replies[n - 1])));
	for (const capability of ["tools", "context"]) {
		for (const ok of [true, false]) {
			const result = await testCapability(cfg, capability, 20, false);
			assert.equal(result.ok, ok, result.error);
			assert.equal(result.metrics.mode.accepted, ok);
			assert.deepEqual(readVerifications(cfg), []);
		}
	}
	assert.equal((await testCapability(cfg, "tools", 20)).ok, true);
	assert.equal(readVerifications(cfg).length, 1);
});

test("拒绝档位时不可去掉工具重试，普通限流、拒答及密钥回显不更新验证结果", async t => {
	surge.reset();
	assert.equal(toolsRejected(new UpstreamError("This reasoning model does not support tools", 400)), true);
	const cfg = declaredRelay({ RelayKey: "test-private-key" });
	const metrics = { calls: 0 };
	const replies = [
		[400, { error: { message: "Unsupported parameter: tools with reasoning_effort high" } }],
		[429, { error: { message: "service_tier not available" } }],
		[200, { choices: [{ message: { refusal: "拒绝" } }] }],
		[200, { choices: [{ message: { content: cfg.key } }] }],
		[200, { choices: [{ message: { content: "<think>只有思考</think>" } }] }],
		[200, { choices: [{ finish_reason: "length", message: { content: "只收到半句" } }] }],
	];
	stubHttp(t, "post", (_, callback, count) => {
		const [status, data] = replies[count - 1];
		callback(null, { status }, JSON.stringify(data));
	});
	const send = tools => callModel(cfg, [], { tools, metrics });
	const tools = [{ name: "draw" }];
	await assert.rejects(send(tools), error => error.status === 400 && !toolsRejected(error));
	assert.equal(metrics.mode.accepted, false);
	const previous = readVerifications(cfg);
	assert.equal(previous[0].accepted, false);
	await assert.rejects(send(tools), /上游曾拒绝/);
	assert.equal(metrics.calls, 1);
	await assert.rejects(send(), /429/);
	assert.equal(metrics.mode.accepted, undefined);
	await send();
	await assert.rejects(send(), /认证信息/);
	await send();
	await send();
	assert.deepEqual(readVerifications(cfg), previous);
	const partial = {};
	parseResponse(200, 'data: {"choices":[{"delta":{"content":"半句"}}]}\n', "", [], partial);
	assert.equal(partial.accepted, undefined);
});

test("未提供 param 时仍可识别 Unsupported service_tier: fast，并区分真实拒绝和本地拦截", async t => {
	surge.reset();
	const cfg = resolveConfig({ Provider: "openai", OpenAIModel: "gpt-6.1-terra", OpenAIKey: "test-key", OpenAISpeed: "fast" });
	stubHttp(t, "post", (_, done) => done(null, { status: 400 }, "Unsupported service_tier: fast"));
	const first = await testModel(cfg);
	assert.match(first.error, /400.*不支持.*service_tier/);
	assert.doesNotMatch(first.error, /Unsupported|: fast/);
	assert.equal(first.metrics.calls, 1);
	assert.equal(first.metrics.mode.accepted, false);
	const next = await testModel(cfg);
	assert.match(next.error, /上游曾拒绝/);
	assert.equal(next.metrics.calls, 0);
});

test("只在 param 中指明无效的速度参数时保留字段诊断", async t => {
	surge.reset();
	stubHttp(t, "post", (_, callback) => callback(null, { status: 422 }, JSON.stringify({ error: { param: "service_tier", message: "Invalid value" } })));
	const cfg = resolveConfig(relay);
	const result = await testModel(cfg);
	assert.match(result.error, /service_tier/);
	assert.equal(result.metrics.mode.accepted, false);
	assert.equal(readVerifications(cfg)[0].speed, "fast");
});

test("结构化拒绝码与字段足以确认档位被拒绝，说明文字可以不重复原因", async t => {
	surge.reset();
	const error = { code: "unsupported_value", param: "reasoning.effort", message: "Choose a different setting." };
	stubHttp(t, "post", (_, done) => done(null, { status: 400 }, JSON.stringify({ error })));
	const cfg = resolveConfig({ Provider: "openai", OpenAIKey: "test", OpenAIEffort: "high" });
	const result = await testModel(cfg);
	assert.match(result.error, /reasoning\.effort/);
	assert.equal(result.metrics.mode.accepted, false);
	assert.equal(readVerifications(cfg)[0].effort, "high");
});

test("HTTP 200 的 SSE 失败事件中仅明确的参数拒绝会写入缓存", async t => {
	surge.reset();
	const cfg = declaredRelay();
	const errors = [
		{ code: "rate_limit_exceeded", param: "service_tier", message: "Service tier not available" },
		{ code: "invalid_value", param: "temperature", message: "Invalid temperature with reasoning_effort enabled" },
		{ code: "unsupported_value", param: "reasoning_effort", message: "Unsupported" },
	];
	const seen = stubHttp(t, "post", (_, done, n) => done(null, { status: 200 }, stream(
		{ type: "response.failed", response: { error: errors[n - 1] } },
	)));
	for (const [i, error] of errors.entries()) {
		await assert.rejects(callModel(cfg, []), cause =>
			!cause.message.includes(error.message) && [/请求频率受限/, /参数 temperature/, /参数 reasoning_effort/][i].test(cause.message));
		assert.equal(readVerifications(cfg).length, i === 2 ? 1 : 0);
	}
	assert.equal(readVerifications(cfg)[0].accepted, false);
	await assert.rejects(callModel(cfg, []), /上游曾拒绝/);
	assert.equal(seen.length, 3);
});

test("结构化错误指明其他字段时，即使说明提到思考和速度也不记为档位拒绝", async t => {
	surge.reset();
	const cfg = declaredRelay();
	const errors = [
		{ param: "temperature", message: "Invalid temperature with reasoning_effort enabled." },
		{ param: "temperature", message: "Unsupported parameter for this service_tier." },
		{ param: "tools", message: "Unsupported parameter: tools with reasoning_effort high" },
	];
	stubHttp(t, "post", (_, done, n) => done(null, { status: 400 }, JSON.stringify({ error: errors[n - 1] })));
	for (const error of errors) {
		const metrics = {};
		await assert.rejects(callModel(cfg, [], { metrics, tools: [{ name: "draw" }] }), cause => toolsRejected(cause) === (error.param === "tools"));
		assert.equal(metrics.mode.accepted, undefined);
	}
	assert.deepEqual(readVerifications(cfg), []);
});

test("未发送档位时提到思考模型的工具错误仍可按原规则重试", async t => {
	surge.reset();
	const cfg = resolveConfig({ ...relay, RelayEffort: "", RelaySpeed: "" });
	stubHttp(t, "post", (_, done) => done(null, { status: 400 }, "This thinking model does not support tools"));
	await assert.rejects(callModel(cfg, [], { tools: [{ name: "draw" }] }), toolsRejected);
	assert.deepEqual(readVerifications(cfg), []);
});

test("检测工具时发现明确冲突，发出请求前拦截", async t => {
	surge.reset();
	const cfg = resolveConfig({ Provider: "deepseek", DeepSeekKey: "test", DeepSeekEffort: "high" });
	const seen = stubHttp(t, "post", (_, callback) => callback("不应请求"));
	const result = await testCapability(cfg, "tools", 20);
	assert.match(result.error, /DeepSeek.*工具/);
	assert.equal(result.metrics.calls, 0);
	assert.equal(seen.length, 0);
	assert.deepEqual(readVerifications(cfg), []);
});
