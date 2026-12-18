import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { stubHttp } from "./helpers.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { DASHSCOPE_ROOT } from "../src/config/urls.mjs";
import { IMAGE_TOOL } from "../src/features/image.mjs";
import { buildRequest, callModel, parseResponse, UpstreamError } from "../src/llm/index.mjs";
import { modeRejected, networkError, responseError } from "../src/llm/errors.mjs";
import { testCapability } from "../src/models/capability.mjs";
import { checkModes, modeView } from "../src/models/mode-view.mjs";
import { cachedCatalog, saveCatalog } from "../src/models/model-cache.mjs";
import { echoesCredentials } from "../src/security/redact.mjs";
import { conversationScope } from "../src/siri/scope.mjs";

const config = extra => ({ ...resolveConfig({ Provider: "relay", RelayURL: "https://relay.example/v1", RelayKey: "example-api-key", RelayModel: "chat" }), ...extra });
const frame = data => "data: " + (data === "[DONE]" ? data : JSON.stringify(data)) + "\n\n";
const stream = (...frames) => frames.map(frame).join("");
const message = (content, finish_reason = "stop") => ({ choices: [{ message: { content }, finish_reason }] });
const draw = (args, content) => ({ content, tool_calls: [{ index: 0, type: "function", function: { name: "generate_image", arguments: JSON.stringify(args) } }] });
const delta = (delta, finish_reason) => ({ choices: [{ delta, finish_reason }] });

test("会话和模型目录只按认证字段隔离，普通参数变化及键顺序不改变归属", () => {
	surge.reset();
	const original = config({ body: { auth: { secret: "tenant-A", token: "session-A" }, max_tokens: 42 } });
	const same = config({ body: { max_tokens: 64, auth: { token: "session-A", secret: "tenant-A" }, temperature: 0 } });
	const changed = config({ body: { auth: { secret: "tenant-A", token: "session-B" } } });
	const moved = config({ body: { auth: { token: "tenant-A", secret: "session-A" } } });
	assert.ok(saveCatalog(original, { t: Date.now(), ids: ["chat"], capabilities: {} }));
	assert.equal(conversationScope(original), conversationScope(same));
	assert.deepEqual(cachedCatalog(same).ids, ["chat"]);
	for (const next of [changed, moved, config()]) {
		assert.notEqual(conversationScope(original), conversationScope(next));
		assert.equal(cachedCatalog(next), undefined);
	}
});

test("正文和绘图参数均拦截独立 Cookie、认证子字段、自定义头和 OAuth 令牌", async t => {
	surge.reset();
	const cfg = config({
		headers: { Cookie: 'uid="cookie-value"; sid=sid-value', "X-Private": "Basic basic-value", "X-Title": "AppTitle" },
		body: { data: [{ credentials: { password: "data-value" } }], custom: "Bearer prefixed-value", max_tokens: 1234 },
	});
	const leaks = ["cookie-value", "sid-value", "basic-value", "data-value", "prefixed-value", cfg.key];
	const seen = stubHttp(t, "post", (_, callback, count) => {
		const secret = leaks[count - 1];
		const result = count % 3 === 1 ? message(secret) : { choices: [{ message: draw(count % 3 ? { prompt: secret } : { prompt: "a duck", caption: secret }), finish_reason: "tool_calls" }] };
		callback(null, { status: 200 }, JSON.stringify(result));
	});
	for (const value of leaks) {
		const metrics = {};
		await assert.rejects(callModel(cfg, [], { tools: [IMAGE_TOOL], metrics }), error =>
			/认证信息/.test(error.message) && !error.message.includes(value));
		assert.equal(metrics.mode.accepted, undefined);
		assert.ok(!JSON.stringify(metrics).includes(value));
	}
	assert.equal(seen.length, leaks.length);
	const reply = { text: "AppTitle 中的 1234", toolCalls: [] };
	assert.equal(echoesCredentials(cfg, reply), false);
	const tokens = ["access-value", "refresh-value", "identity-value"];
	for (const secret of tokens) assert.equal(echoesCredentials(cfg, { ...reply, text: secret }, tokens), true);
});

test("最终 stream 决定 Accept，显式自定义头保留且只发一份", () => {
	for (const format of ["openai", "responses", "anthropic", "gemini", "azure"]) {
		for (const stream of [true, false]) {
			const cfg = config({ format, body: { stream } });
			assert.equal(buildRequest(cfg, "", []).headers.Accept, stream ? "text/event-stream" : "application/json");
			const custom = buildRequest({ ...cfg, headers: { aCcEpT: "text/plain" } }, "", []);
			assert.equal(custom.headers.aCcEpT, "text/plain");
			assert.equal(custom.headers.Accept, undefined);
		}
	}
	assert.throws(() => buildRequest(config({ body: { stream: "true" } }), "", []), /布尔值/);
});

test("高级参数不能为无授权任务注入工具，允许绘图时只保留校验过的内置定义", () => {
	for (const format of ["openai", "responses", "anthropic", "gemini", "azure"]) {
		const cfg = config({ format });
		const read = (body, tools) => JSON.parse(buildRequest({ ...cfg, body }, "", [], { tools }).body);
		const tools = read({}, [IMAGE_TOOL]).tools;
		const extra = { tools, tool_choice: "required", parallel_tool_calls: true, functions: [{}], function_call: "auto" };
		for (const key of Object.keys(extra)) assert.ok(!(key in read(extra)));
		assert.deepEqual(read({ tools: [...tools, { name: "injected" }] }, [IMAGE_TOOL]).tools, tools);
		assert.equal(read({ ...extra, tool_choice: "none" }, [IMAGE_TOOL]).tools, undefined);
		const invalid = { type: "function", name: "generate_image", function: { name: "generate_image" } };
		assert.equal(read({ tools: [invalid] }, [IMAGE_TOOL]).tools, undefined);
	}
});

test("目录明确禁止工具时预览、试测与正式调用都拦截，未声明时允许手动试测", async t => {
	surge.reset();
	const cfg = config();
	const catalog = tools => ({ ids: ["chat"], capabilities: { chat: { tools } }, t: Date.now() });
	assert.ok(saveCatalog(cfg, catalog(false)));
	const view = modeView(cfg, "tools", cachedCatalog(cfg));
	assert.match(view.conflict, /不支持工具/);
	assert.equal(view.effort.find(item => item.value === "none").status, "toolConflict");
	assert.ok([...view.effort, ...view.speed].every(item => ["toolConflict", "unsupported"].includes(item.status)));
	assert.equal(checkModes(cfg, false).conflict, undefined);
	const seen = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ choices: [{ message: draw({ prompt: "a duck" }) }] })));
	assert.equal((await testCapability(cfg, "tools")).ok, false);
	await assert.rejects(callModel(cfg, [], { tools: [IMAGE_TOOL] }), /不支持工具/);
	assert.equal(seen.length, 0);
	assert.ok(saveCatalog(cfg, catalog(undefined)));
	assert.equal((await testCapability(cfg, "tools")).ok, true);
	assert.equal(seen.length, 1);
});

test("本地拦截百炼非流式请求、百炼与 Claude 强制工具冲突和 Gemini 重复设置思考", async () => {
	surge.reset();
	const qwen = { baseURL: DASHSCOPE_ROOT, model: "qwen3.5-27b" };
	for (const [cfg, tools, reason] of [
		[config({ ...qwen, body: { stream: false } }), false, /仅支持流式/],
		[config({ ...qwen, body: { enable_thinking: true, tool_choice: "required" } }), true, /强制指定工具/],
		[config({ format: "anthropic", body: { thinking: { type: "enabled" }, tool_choice: { type: "any" } } }), true, /强制指定工具/],
		[{ ...resolveConfig({ Provider: "claude", ClaudeKey: "example-key" }), body: { tool_choice: { type: "tool", name: IMAGE_TOOL.name } } }, true, /强制指定工具/],
		[config({ profile: "gemini", effort: "high", body: { extra_body: { google: { thinking_config: { thinking_budget: 1024 } } } } }), false, /思考强度/],
	]) {
		assert.match(checkModes(cfg, tools).conflict, reason);
		await assert.rejects(callModel(cfg, [], { tools: tools ? [IMAGE_TOOL] : undefined, trial: true }), reason);
	}
	assert.equal(surge.calls.length, 0);
	assert.equal(checkModes(config({ ...qwen, body: { enable_thinking: true, tool_choice: "auto" } }), true).conflict, undefined);
	assert.equal(checkModes(config({ model: qwen.model, body: { stream: false } }), false).conflict, undefined);
});

test("三种流都要求整个回答完成，单项完成和工具分片不能触发绘图", () => {
	const chat = delta(draw({ prompt: "duck" }, "半句"), "tool_calls");
	const claude = [
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "半句" } },
		{ type: "content_block_start", index: 1, content_block: { type: "tool_use", name: IMAGE_TOOL.name, input: { prompt: "duck" } } },
		{ type: "content_block_stop", index: 1 }, { type: "message_delta", delta: { stop_reason: "tool_use" } },
	];
	const item = { type: "function_call", name: IMAGE_TOOL.name, arguments: '{"prompt":"duck"}' };
	const responses = [{ type: "response.output_text.done", text: "半句" }, { type: "response.output_item.done", output_index: 1, item }];
	for (const [events, terminal] of [
		[[chat], "[DONE]"], [claude, { type: "message_stop" }], [responses, { type: "response.completed", response: { status: "completed", output: [item] } }],
	]) {
		const mode = {};
		assert.deepEqual(parseResponse(200, stream(...events), "", [], mode), { text: "半句", toolCalls: [] });
		assert.deepEqual(mode, { finishReason: "interrupted" });
		assert.equal(parseResponse(200, stream(...events, terminal)).toolCalls.length, 1);
	}
	const missingReason = stream(delta(draw({ prompt: "duck" }, "半句")), "[DONE]");
	assert.deepEqual(parseResponse(200, missingReason), { text: "半句", toolCalls: [] });
	assert.throws(() => parseResponse(200, stream(...responses), "", [], {}, true), { category: "interrupted" });
});

test("Chat 多候选只取序号 0，其他候选的结束理由、文字和工具不可拼入", async t => {
	surge.reset();
	const choice = (index, delta, finish_reason = null) => ({ index, delta, finish_reason });
	const first = choice(0, { content: "答" });
	const other = choice(1, { content: "另一句" });
	const end = choice(0, { content: "案" }, "stop");
	const mode = {};
	const body = stream({ choices: [other, first] }, { choices: [end] }, { choices: [choice(1, draw({ prompt: "duck" }), "tool_calls")] },
		{ choices: [], usage: { completion_tokens: 8 } }, "[DONE]");
	assert.deepEqual(parseResponse(200, body, "", [], mode), { text: "答案", toolCalls: [] });
	assert.deepEqual(mode, { accepted: true, outputTokens: 8 });
	const json = { choices: [{ index: 1, message: draw({ prompt: "duck" }), finish_reason: "tool_calls" }, { index: 0, message: { content: "答案" }, finish_reason: "stop" }] };
	assert.deepEqual(parseResponse(200, JSON.stringify(json)), { text: "答案", toolCalls: [] });
	const mixed = stream({ choices: [choice(0, draw({ prompt: "duck" }))] }, { choices: [choice(1, {}, "tool_calls")] }, "[DONE]");
	assert.throws(() => parseResponse(200, mixed), { category: "interrupted" });
	const ambiguous = stream({ choices: [choice(0, draw({ prompt: "duck" })), other] }, delta({}, "tool_calls"), "[DONE]");
	assert.throws(() => parseResponse(200, ambiguous), UpstreamError);
	const seen = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, mixed));
	assert.equal((await testCapability(config({ body: { n: 2 } }), "tools")).ok, false);
	assert.equal(seen.length, 1);
	for (const choices of [[first, first], [first, { delta: {} }], [{ index: "0", delta: {} }]]) {
		assert.throws(() => parseResponse(200, stream({ choices }, { choices: [end] }, "[DONE]")), UpstreamError);
	}
});

test("Chat 与 Claude 的额外未完成状态、混合结束事件和显式空停止原因不得放行工具", () => {
	const tool = draw({ prompt: "duck" }, "半句");
	const stop = delta(tool, "tool_calls");
	const claude = { type: "tool_use", name: IMAGE_TOOL.name, input: { prompt: "duck" } };
	const begin = { type: "content_block_start", index: 0, content_block: claude };
	const block = { type: "content_block_stop", index: 0 };
	const end = { type: "message_stop" };
	for (const status of [null, "incomplete", "cancelled", "unexpected"]) {
		const mode = {};
		assert.deepEqual(parseResponse(200, stream({ ...stop, status }, "[DONE]"), "", [], mode), { text: "半句", toolCalls: [] });
		assert.equal(mode.accepted, undefined);
		assert.deepEqual(parseResponse(200, stream(delta({ ...tool, status }, "tool_calls"), "[DONE]")), { text: "半句", toolCalls: [] });
		assert.throws(() => parseResponse(200, JSON.stringify({ status, stop_reason: "tool_use", content: [claude] })), UpstreamError);
		assert.throws(() => parseResponse(200, stream(begin, block, { ...end, status })), UpstreamError);
		assert.throws(() => parseResponse(200, stream(begin, block, { type: "message_delta", delta: { status, stop_reason: "tool_use" } }, end)), UpstreamError);
	}
	for (const event of [{ type: "message_stop", choices: [] }, { type: "response.completed", choices: [] }]) {
		assert.throws(() => parseResponse(200, stream(stop, event)), UpstreamError);
	}
	for (const event of ["message_stop", "response.incomplete", "response.cancelled", "response.completed"]) {
		assert.throws(() => parseResponse(200, frame(stop) + "event: " + event + "\n" + frame("[DONE]")), UpstreamError);
	}
	assert.throws(() => parseResponse(200, stream(begin, block, { type: "message_delta", delta: { stop_reason: null } }, end)), UpstreamError);
	assert.throws(() => parseResponse(200, stream(begin, block, { ...end, stop_reason: "max_tokens" })), { category: "truncated" });
	assert.equal(parseResponse(200, stream({ type: "message_start", message: { stop_reason: null } }, begin, block, end)).toolCalls.length, 1);
	const empty = { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "" } };
	assert.throws(() => parseResponse(200, stream(begin, empty, block, end)), UpstreamError);
});

test("Claude 流式工具必须按序开始、追加参数并结束，不能重开、交错或提前结束消息", () => {
	const start = { type: "message_start", message: { stop_reason: null } };
	const begin = { type: "content_block_start", index: 0, content_block: { type: "tool_use", name: IMAGE_TOOL.name, input: {} } };
	const part = { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"prompt":"duck"}' } };
	const stop = { type: "content_block_stop", index: 0 };
	const finish = { type: "message_delta", delta: { stop_reason: "tool_use" } };
	const parse = (...events) => parseResponse(200, stream(start, ...events, { type: "message_stop" }));
	const call = { name: IMAGE_TOOL.name, arguments: { prompt: "duck" } };
	const next = [begin, part, stop].map(event => ({ ...event, index: 1 }));
	const text = { ...begin, index: 1, content_block: { type: "text", text: "" } };
	assert.deepEqual(parse(begin, part, stop, ...next, finish).toolCalls, [call, call]);
	assert.deepEqual(parse(begin, part, stop, text, { ...stop, index: 1 }, finish).toolCalls, [call]);
	for (const events of [
		[start, begin, part, stop], [begin, begin, part, stop], [begin, part, stop, begin, part, stop],
		[part, begin, stop], [begin, stop, part], [begin, part, stop, stop], [begin, part], [begin, part, finish, stop],
		[begin, part, { type: "message_delta", delta: {} }, stop], [begin, ...next, part, stop], [...next, begin, part, stop],
		[begin, { ...part, index: 1 }, stop], [begin, part, { ...stop, index: "0" }],
		[{ ...begin, content_block: { ...begin.content_block, input: call.arguments } }, part, stop],
		[begin, part, stop, text, finish], [begin, part, stop, text],
	]) assert.throws(() => parse(...events), UpstreamError, JSON.stringify(events));
});

test("Chat 多工具分片的序号不可缺失、重复或显式为空，单一工具可省略序号", () => {
	const part = draw({ prompt: "duck" }).tool_calls[0];
	const plain = { function: part.function };
	const run = (...frames) => parseResponse(200, stream(...frames.map(tool_calls => delta({ tool_calls })), delta({}, "tool_calls"), "[DONE]"));
	assert.equal(run([plain]).toolCalls.length, 1);
	assert.equal(run([part], [{ ...part, index: 1 }]).toolCalls.length, 2);
	assert.throws(() => run([{ ...part, index: null }]), UpstreamError);
	assert.throws(() => run([plain], [{ ...part, index: 1 }]), UpstreamError);
	const split = [{ index: 0, function: { name: part.function.name } }, { index: 0, function: { arguments: part.function.arguments } }];
	assert.throws(() => run(split), UpstreamError);
	assert.throws(() => run([split[0], { ...part, index: 1 }], [{ function: split[1].function }]), UpstreamError);
});

test("Responses 不接受自相矛盾的完成状态或显式损坏的最终响应", () => {
	const item = { type: "function_call", name: IMAGE_TOOL.name, namespace: "siri", arguments: '{"prompt":"duck","caption":"鸭子"}' };
	const done = { type: "response.output_item.done", output_index: 0, item };
	const response = { status: "completed", output: [item] };
	const completed = response => ({ type: "response.completed", response });
	for (const value of [null, "completed", false, 1, []]) assert.throws(() => parseResponse(200, stream(done, completed(value))), UpstreamError);
	const truncated = { ...response, incomplete_details: { reason: "max_output_tokens" } };
	for (const chatgpt of [false, true]) {
		assert.throws(() => parseResponse(200, stream(completed(truncated)), "", [], {}, chatgpt), { category: "truncated" });
		assert.equal(parseResponse(200, stream(completed({ ...response, incomplete_details: null })), "", [], {}, chatgpt).toolCalls.length, 1);
	}
	assert.throws(() => parseResponse(200, JSON.stringify(truncated)), { category: "truncated" });
	assert.throws(() => parseResponse(200, JSON.stringify({ type: "response.incomplete", output: [item] })), { category: "truncated" });
	assert.throws(() => parseResponse(200, JSON.stringify({ type: "response.in_progress", output: [item] })), { category: "interrupted" });
	for (const event of [{ ...done, status: "unknown" }, { type: "response.in_progress", response: { status: "cancelled" } }]) {
		assert.throws(() => parseResponse(200, stream(event, completed(response))), { category: "interrupted" });
	}
	const invalid = [{ type: "reasoning", status: "incomplete" }, { type: "message", content: [{ type: "output_text", text: "半句" }] }];
	assert.throws(() => parseResponse(200, stream(completed({ ...response, output: invalid })), "", [], {}, true), /ChatGPT/);
	const partial = { ...truncated, output: [{ type: "message", content: "未完成" }, item] };
	const mode = {};
	assert.deepEqual(parseResponse(200, stream(completed(partial)), "", [], mode), { text: "未完成", toolCalls: [] });
	assert.deepEqual(mode, { finishReason: "truncated" });
	assert.throws(() => parseResponse(200, stream(completed(partial)), "", [], {}, true), { category: "truncated" });
});

test("SSE 保留文件开头带 BOM 的第一段，单个多行事件与相邻事件按边界解析", () => {
	const first = JSON.stringify(delta({ content: "首句" }), null, 2).split("\n").map(line => "data: " + line).join("\r\n");
	const next = frame(delta({ content: "后半" }, "stop"));
	assert.equal(parseResponse(200, "\ufeff" + first + "\r\n" + next + frame("[DONE]")).text, "首句后半");
	const multi = JSON.stringify({ type: "response.completed", response: { output: Array.from({ length: 200 }, () => ({
		type: "message", content: [{ type: "output_text", text: "字" }],
	})) } }, null, 2).split("\n").map(line => "data: " + line).join("\n");
	assert.equal(parseResponse(200, multi + "\n" + frame("[DONE]")).text, "字".repeat(200));
});

test("全局结束仍校验参数、思考是否闭合和迟到的错误帧", () => {
	const run = (args, text) => parseResponse(200, stream(delta(draw(args, text), "tool_calls"), "[DONE]"));
	for (const args of [{}, [], { prompt: null }, { prompt: "  " }, { prompt: "x", caption: 1 }, { prompt: "x", extra: true }, { prompt: "<think>private" }]) {
		assert.throws(() => run(args), UpstreamError);
	}
	assert.throws(() => run({ prompt: "x" }, "<think>closed</think><think>open"), { category: "interrupted" });
	assert.equal(run({ prompt: "x" }, "<think>closed</think>").toolCalls.length, 1);
	const late = stream(delta(draw({ prompt: "duck" }), "tool_calls"), "[DONE]") + 'event: error\ndata: {"message":"private-body"}\n\n';
	assert.throws(() => parseResponse(200, late), error => /上游报错/.test(error.message) && !error.message.includes("private-body"));
	const interrupted = stream(delta({ content: "半句" })) + 'data: {"choices":[';
	const mode = {};
	assert.equal(parseResponse(200, interrupted, "", [], mode).text, "半句");
	assert.deepEqual(mode, { finishReason: "interrupted" });
});

test("Responses 后续空参数、无效状态和拒答块不能沿用之前收齐的绘图参数", () => {
	const item = { type: "function_call", name: IMAGE_TOOL.name, arguments: '{"prompt":"duck"}' };
	const call = { type: "response.output_item.done", output_index: 0, item };
	const end = { type: "response.completed", response: { status: "completed" } };
	for (const invalid of [
		{ ...call, item: { ...item, arguments: "" } },
		{ ...call, item: { ...item, status: null } },
		{ type: "response.function_call_arguments.done", output_index: 0, arguments: null },
	]) assert.throws(() => parseResponse(200, stream(call, invalid, end)), UpstreamError);
	const refusal = { type: "message", content: [{ type: "refusal", refusal: "不能生成" }] };
	const mode = {};
	assert.deepEqual(parseResponse(200, stream(call, { ...call, output_index: 1, item: refusal }, end), "", [], mode), { text: "不能生成", toolCalls: [] });
	assert.deepEqual(mode, { finishReason: "refused" });
});

test("只记录可靠用量，区分 Claude 的缓存读写、DeepSeek 命中及 OpenAI 细分字段", () => {
	const read = body => {
		const mode = {};
		parseResponse(200, typeof body === "string" ? body : JSON.stringify(body), "", [], mode);
		return mode;
	};
	const chat = { ...message("ok"), usage: { prompt_tokens: 9, completion_tokens: 3, completion_tokens_details: { reasoning_tokens: 1 }, prompt_tokens_details: { cached_tokens: 0 } } };
	assert.deepEqual(read(chat), { accepted: true, inputTokens: 9, outputTokens: 3, reasoningTokens: 1, cachedTokens: 0 });
	const responses = { output: [{ type: "message", content: "ok" }], usage: { input_tokens: 12, output_tokens: 10, output_tokens_details: { reasoning_tokens: 2 }, input_tokens_details: { cached_tokens: 7 } } };
	assert.deepEqual(read(stream({ type: "response.completed", response: responses })), { accepted: true, inputTokens: 12, outputTokens: 10, reasoningTokens: 2, cachedTokens: 7 });
	const claude = stream(
		{ type: "message_start", message: { usage: { input_tokens: 4, cache_read_input_tokens: 11, cache_creation_input_tokens: 5, output_tokens: 1 } } },
		{ type: "content_block_delta", delta: { type: "text_delta", text: "ok" } },
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
		{ type: "message_stop" },
	);
	assert.deepEqual(read(claude), { accepted: true, inputTokens: 20, outputTokens: 3, cachedTokens: 11 });
	assert.deepEqual(read({ ...message("ok"), usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 7 } }), { accepted: true, inputTokens: 10, cachedTokens: 7 });
	assert.deepEqual(read({ ...message("ok"), usage: { prompt_tokens: "9", completion_tokens: -1, reasoning_tokens: 0.5, prompt_cache_hit_tokens: 1e19 } }), { accepted: true });
});

test("上游 HTTP 错误和网络错误不外泄正文，账号仅保留已知机器码，鉴权和限流不撤销档位资格", () => {
	const raw = "private-body";
	const account = "subscription_sharing_usage_limit_exceeded";
	for (const code of [account, "token_revoked", "access_token_revoked", "authorization_revoked", raw, "__proto__"]) {
		const error = responseError(403, { error: { code, param: raw, message: raw } });
		assert.equal(error.code, [raw, "__proto__"].includes(code) ? undefined : code);
		assert.ok(!JSON.stringify([error.message, error]).includes(raw));
	}
	for (const code of ["rate_limit_exceeded", "invalid_api_key"]) {
		const error = responseError(400, { error: { code, param: "service_tier", message: "Service tier not available" } });
		assert.equal(modeRejected(error, { speed: "fast" }), false);
	}
	for (const [kind, message] of [["script_timeout", "脚本等待超时"], ["network_timeout", "宿主网络超时"], ["network", "网络连接失败"]]) {
		const error = networkError("连接失败，", { kind, message: raw });
		assert.equal(error.message, "连接失败，" + message);
		assert.equal(error.category, kind);
	}
});

test("上下文、视觉和搜索检测验证完整回答，使用本地样例且每项只调用一次模型", async t => {
	surge.reset();
	const replies = [message("17319"), message("7319", "length"), message("7319"), message("不是红色"), message("red", "length"), message("红色。")];
	const seen = stubHttp(t, "post", (_, done, n) => done(null, { status: 200 }, JSON.stringify(replies[n - 1])));
	for (let i = 0; i < replies.length; i++) {
		const result = await testCapability(config(), i < 3 ? "context" : "vision");
		assert.equal(result.ok, i % 3 === 2, result.error);
		assert.equal(result.searchChecked, i === 5 ? true : undefined);
		assert.equal(result.metrics.calls, 1);
	}
	assert.equal(seen.length, replies.length);
	assert.ok(JSON.parse(seen.at(-1).body).messages.at(-1).content[0].image_url.url.startsWith("data:image/png;base64,"));
});
