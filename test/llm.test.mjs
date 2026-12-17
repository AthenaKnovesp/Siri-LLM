import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { TEMPLATES } from "../src/config/custom.mjs";
import { IMAGE_TOOL } from "../src/features/image.mjs";
import { testModel } from "../src/models/test-model.mjs";
import { UpstreamError, buildRequest, callModel, configId, endpoint, failureText, fetchWithRetry, notJsonError, parseResponse, toolsRejected } from "../src/llm/index.mjs";
import { describeNow } from "../src/core/now.mjs";
import { reply, startUpstream, stubHttp } from "./helpers.mjs";

const text = t => ({ role: "user", parts: [{ type: "text", text: t }] });
const image = { type: "image", mime: "image/jpeg", data: "QUJD" };
const relay = extra => resolveConfig({ Provider: "relay", RelayModel: "m-1", RelayKey: "k-1", ...extra });
const dashscope = TEMPLATES.find(item => item.id === "dashscope").url;

test("百炼只为指定的 Chat 模型默认开启流式输出，按任务实际模型选择，保留高级参数", () => {
	const args = {
		Provider: "custom:abc", CustomIds: "abc,writer,eye", Custom_abc_URL: dashscope, Custom_abc_Model: "qwen-plus",
		Custom_abc_Body: '{"model":"qwen3.5-27b","enable_thinking":true}',
		ComposeProvider: "custom:writer", Custom_writer_URL: dashscope, Custom_writer_Model: "qwen3.5-122b-a10b", Custom_writer_Body: '{"enable_thinking":true}',
		VisionProvider: "custom:eye", Custom_eye_URL: dashscope, Custom_eye_Model: "qwen-plus", Custom_eye_Body: '{"enable_thinking":true}',
	};
	const sent = (extra, task) => JSON.parse(buildRequest(resolveConfig({ ...args, ...extra }, task), "", []).body);
	for (const task of ["chat", "compose", "vision"]) {
		const body = sent({}, task);
		assert.equal(body.stream, task !== "vision", task);
		assert.equal(body.enable_thinking, true);
	}
	const explicit = sent({ Custom_writer_Body: '{"stream":false,"enable_thinking":false}' }, "compose");
	assert.deepEqual([explicit.stream, explicit.enable_thinking], [false, false]);
	for (const url of ["https://relay.test/compatible-mode/v1", dashscope + "/other", "https://dashscope.aliyuncs.com.test/compatible-mode/v1"]) {
		assert.equal(sent({ Custom_abc_URL: url }).stream, false);
	}
	assert.equal(sent({ Custom_abc_Format: "responses" }).stream, false);
	assert.equal(sent({ Custom_writer_Model: "qwen3.5-27b-custom" }, "compose").stream, false);
});

test("百炼连接测试接收 SSE，忽略推理内容，保留思考档位并且只发一次请求", async t => {
	surge.reset();
	const cfg = relay({ RelayURL: dashscope + "/chat/completions?channel=1", RelayModel: "qwen3.5-27b", RelayEffort: "high" });
	const seen = stubHttp(t, "post", (_, done) => {
		const events = [{ reasoning_content: "思考" }, { content: "po" }, { content: "ng" }].map(delta => "data: " + JSON.stringify({ choices: [{ delta }] }));
		done(null, { status: 200, headers: { "Content-Type": "text/event-stream" } }, [...events, 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}', "data: [DONE]"].join("\n\n"));
	});
	const result = await testModel(cfg);
	assert.equal(result.reply, "pong");
	assert.equal(result.pending, undefined);
	assert.equal(result.metrics.mode.reportedEffort, undefined);
	assert.equal(seen.length, 1);
	const body = JSON.parse(seen[0].body);
	assert.deepEqual([body.stream, body.reasoning_effort, body.enable_thinking], [true, "high", undefined]);
	assert.equal(seen[0].headers.Accept, "text/event-stream");
});

test("百炼其他模型明确要求流式请求时提示原因，不重发也不更改其他中转的报错", async t => {
	surge.reset();
	const seen = stubHttp(t, "post", (_, done) => done(null, { status: 400 }, JSON.stringify({ error: { message: "parameter.enable_thinking only support stream call" } })));
	for (const url of [dashscope, "https://relay.test/v1"]) {
		const result = await testModel(relay({ RelayURL: url, RelayModel: "qwen-plus" }));
		assert.equal(result.ok, false);
		assert.equal(result.error.includes("流式输出"), url === dashscope);
		assert.equal(JSON.parse(seen.at(-1).body).stream, false);
	}
	assert.equal(seen.length, 2);
});

test("配置和连接均使用 SHA-256 摘要，连接指纹不受提示词影响", () => {
	const cfg = relay({ RelayURL: "https://r.test" });
	for (const connectionOnly of [true, false]) {
		const id = configId(cfg, { connectionOnly });
		assert.match(id, /^[a-f0-9]{64}$/);
		assert.notEqual(configId({ ...cfg, key: "changed" }, { connectionOnly }), id);
		assert.equal(configId({ ...cfg, system: "changed" }, { connectionOnly }) === id, connectionOnly);
	}
});

test("callModel 只返回调用方允许且实际请求中仍声明的工具", async t => {
	const name = IMAGE_TOOL.name;
	const response = { output: [{ type: "function_call", name, arguments: JSON.stringify({ prompt: "cat", caption: "猫" }) }] };
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify(response)));
	for (const format of ["openai", "azure", "responses", "anthropic"]) {
		const cfg = { ...relay({ RelayURL: "https://r.test" }), format };
		const allowed = [IMAGE_TOOL];
		const actual = JSON.parse(buildRequest(cfg, "", [], { tools: allowed }).body).tools;
		for (const [tools, override, count] of [[allowed, actual, 1], [undefined, actual, 0], [allowed, [], 0], [allowed, [{ name: "other" }], 0]]) {
			const reply = await callModel({ ...cfg, body: { tools: override } }, [], { tools });
			assert.equal(reply.toolCalls.length, count, format);
		}
	}
});

test("endpoint：补路径、去重复斜杠、已经是完整接口就原样用", () => {
	assert.equal(endpoint("https://a.com/v1", "/chat/completions"), "https://a.com/v1/chat/completions");
	assert.equal(endpoint("https://a.com/v1/", "/chat/completions"), "https://a.com/v1/chat/completions");
	assert.equal(endpoint("https://a.com/v1/chat/completions", "/chat/completions"), "https://a.com/v1/chat/completions");
	assert.equal(endpoint("https://a.com/v1/messages/", "/messages"), "https://a.com/v1/messages");
});

test("buildRequest（OpenAI 格式）：地址、请求头、没有图片时用字符串、不带 max_tokens 和 tools", () => {
	const cfg = resolveConfig({ GrokKey: "xai-1", GrokModel: "grok-x" });
	const req = buildRequest(cfg, "系统", [text("你好"), { role: "assistant", parts: [{ type: "text", text: "嗨" }] }]);
	assert.equal(req.url, "https://api.x.ai/v1/chat/completions");
	assert.equal(req.headers.Authorization, "Bearer xai-1");
	assert.equal(req.headers["Content-Type"], "application/json");
	assert.deepEqual(JSON.parse(req.body), {
		model: "grok-x",
		stream: false,
		messages: [
			{ role: "system", content: "系统" },
			{ role: "user", content: "你好" },
			{ role: "assistant", content: "嗨" },
		],
	});
});

test("buildRequest（OpenAI 格式）：有图片时用 content 数组；max tokens 的字段名因服务商而异", () => {
	const grok = resolveConfig({ GrokKey: "k", MaxTokens: "300" });
	const gpt = resolveConfig({ Provider: "openai", OpenAIKey: "k", OpenAIFormat: "openai", MaxTokens: "300" });
	const deepseek = resolveConfig({ Provider: "deepseek", DeepSeekKey: "k", MaxTokens: "300" });
	const messages = [{ role: "user", parts: [image, { type: "text", text: "这是什么" }] }];
	const bodyOf = cfg => JSON.parse(buildRequest(cfg, "s", messages).body);
	assert.deepEqual(bodyOf(grok).messages[1].content, [
		{ type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
		{ type: "text", text: "这是什么" },
	]);
	assert.equal(bodyOf(deepseek).max_tokens, 300);
	for (const cfg of [grok, gpt]) {
		assert.equal(bodyOf(cfg).max_completion_tokens, 300, cfg.provider);
		assert.ok(!("max_tokens" in bodyOf(cfg)), cfg.provider);
	}
});

test("buildRequest：中转可以不带密钥（不发 Authorization）", () => {
	assert.ok(!("Authorization" in buildRequest(relay({ RelayURL: "https://a.com/v1", RelayKey: "" }), "s", [text("x")]).headers));
});

test("buildRequest（Claude 格式）：x-api-key、版本头、默认 max_tokens、图片 block；官方接口不带 Authorization", () => {
	const cfg = resolveConfig({ Provider: "claude", ClaudeKey: "sk-ant-1" });
	const req = buildRequest(cfg, "系统", [{ role: "user", parts: [image, { type: "text", text: "这是什么" }] }]);
	assert.equal(req.url, "https://api.anthropic.com/v1/messages");
	assert.equal(req.headers["x-api-key"], "sk-ant-1");
	assert.equal(req.headers["anthropic-version"], "2023-06-01");
	assert.ok(!("Authorization" in req.headers));
	assert.deepEqual(JSON.parse(req.body), {
		model: "claude-sonnet-5-5",
		max_tokens: 16000,
		system: "系统",
		messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } }, { type: "text", text: "这是什么" }] }],
	});
	assert.equal(JSON.parse(buildRequest(resolveConfig({ Provider: "claude", ClaudeKey: "k", MaxTokens: "999" }), "s", [text("x")]).body).max_tokens, 999);
});

test("buildRequest：Claude 格式的中转两种认证头都带", () => {
	const req = buildRequest(relay({ RelayURL: "https://a.com", RelayFormat: "anthropic" }), "s", [text("x")]);
	assert.equal(req.url, "https://a.com/v1/messages");
	assert.equal(req.headers["x-api-key"], "k-1");
	assert.equal(req.headers.Authorization, "Bearer k-1");
});

test("buildRequest：工具按各家的格式带上（OpenAI 的 function，Claude 的 input_schema）", () => {
	const openai = JSON.parse(buildRequest(resolveConfig({ GrokKey: "k" }), "s", [text("画只猫")], { tools: [IMAGE_TOOL] }).body);
	assert.deepEqual(openai.tools, [{ type: "function", function: { name: "generate_image", description: IMAGE_TOOL.description, parameters: IMAGE_TOOL.parameters } }]);
	const claude = JSON.parse(buildRequest(resolveConfig({ Provider: "claude", ClaudeKey: "k" }), "s", [text("画只猫")], { tools: [IMAGE_TOOL] }).body);
	assert.deepEqual(claude.tools, [{ name: "generate_image", description: IMAGE_TOOL.description, input_schema: IMAGE_TOOL.parameters }]);
	assert.ok(!("tools" in JSON.parse(buildRequest(resolveConfig({ GrokKey: "k" }), "s", [text("x")], { tools: [] }).body)), "空的工具列表不发");
});

test("parseResponse：OpenAI 的各种返回形态", () => {
	const ok = content => parseResponse(200, JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
	assert.deepEqual(ok("你好"), { text: "你好", toolCalls: [] });
	assert.equal(ok([{ type: "text", text: "你" }, { type: "text", text: "好" }]).text, "你好");
	assert.equal(ok(null).text, "");
	assert.equal(parseResponse(200, JSON.stringify({ choices: [{ message: { content: null, refusal: "不能回答" } }] })).text, "不能回答");
	assert.equal(parseResponse(200, JSON.stringify({ choices: [] })).text, "");
});

test("parseResponse：OpenAI 的工具调用（参数是 JSON 字符串，坏参数不能触发绘图）", () => {
	const call = args => ({ choices: [{ finish_reason: "tool_calls", message: { content: "我来画", tool_calls: [{ id: "c1", type: "function", function: { name: "generate_image", arguments: args } }] } }] });
	const reply1 = parseResponse(200, JSON.stringify(call(JSON.stringify({ prompt: "a penguin", caption: "小企鹅" }))));
	assert.equal(reply1.text, "我来画");
	assert.deepEqual(reply1.toolCalls, [{ name: "generate_image", arguments: { prompt: "a penguin", caption: "小企鹅" } }]);
	assert.throws(() => parseResponse(200, JSON.stringify(call("{坏的"))), /工具调用参数/);
});

test("parseResponse：Claude 只取 text block，忽略思考；tool_use 变成工具调用", () => {
	const body = JSON.stringify({
		type: "message",
		content: [
			{ type: "thinking", thinking: "嗯" },
			{ type: "text", text: "你好" },
			{ type: "text", text: "！" },
			{ type: "tool_use", id: "t1", name: "generate_image", input: { prompt: "a cat", caption: "猫" } },
		],
	});
	assert.deepEqual(parseResponse(200, body), { text: "你好！", toolCalls: [{ name: "generate_image", arguments: { prompt: "a cat", caption: "猫" } }] });
});

test("parseResponse：错误会变成可读的中文信息，并带上状态码", () => {
	assert.throws(() => parseResponse(401, JSON.stringify({ error: { message: "Incorrect API key" } })), /上游返回 401：密钥无效/);
	assert.throws(() => parseResponse(429, JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "慢一点" } })), /上游返回 429：.*请求频率受限/);
	assert.throws(() => parseResponse(502, "<html><body>Bad  Gateway</body></html>"), /上游返回 502：服务异常，请稍后再试。$/);
	assert.throws(() => parseResponse(500, ""), /上游返回 500：服务异常，请稍后再试。$/);
	assert.throws(() => parseResponse(200, JSON.stringify({ error: { message: "额度不足" } })), /上游报错：额度不足/);
	assert.throws(() => parseResponse(200, "<html>登录</html>"), /上游返回的不是 JSON/);
	assert.throws(() => parseResponse(200, JSON.stringify({ type: "error", error: { message: "过载" } })), /上游报错：服务繁忙，请稍后再试。/);
	try {
		parseResponse(401, "{}");
		assert.fail("应该抛错");
	} catch (error) {
		assert.ok(error instanceof UpstreamError);
		assert.equal(error.status, 401);
	}
});

test("notJsonError：不展示原文，内容为空时说明状态码和已知 Content-Type", () => {
	assert.equal(notJsonError(200, "<html>登录</html>", "text/html").message, "上游返回的不是 JSON。");
	assert.equal(notJsonError(200, "", "application/octet-stream").message, "上游返回 200，但内容是空的（Content-Type: application/octet-stream）。可能是这个入口没开放这个接口，或被它前面的防护拦了。");
	assert.equal(notJsonError(204, " \n ").message, "上游返回 204，但内容是空的。可能是这个入口没开放这个接口，或被它前面的防护拦了。");
	assert.ok(notJsonError(200, "") instanceof UpstreamError);
	assert.throws(() => parseResponse(200, "", "text/plain"), /上游返回 200，但内容是空的（Content-Type: text\/plain）/);
	assert.throws(() => parseResponse(204, ""), /上游返回 204，但内容是空的。/);
	assert.throws(() => parseResponse(500, "", "text/plain"), /上游返回 500：服务异常，请稍后再试。$/, "非 2xx 空内容按状态码分类");
});

test("toolsRejected：仅当 400/404/422 明确拒绝工具能力时去掉工具", () => {
	const err = (status, message) => new UpstreamError(message, status);
	assert.equal(toolsRejected(err(400, "上游返回 400：Unsupported parameter: tools")), true);
	assert.equal(toolsRejected(err(422, "上游返回 422：function calling is not supported")), true);
	assert.equal(toolsRejected(err(400, "上游返回 400：该模型不支持工具调用")), true);
	assert.equal(toolsRejected(err(404, "Model does not support tools")), true);
	assert.equal(toolsRejected(err(400, "Invalid tool schema: unknown property")), false);
	assert.equal(toolsRejected(err(422, "Missing function argument")), false);
	assert.equal(toolsRejected(err(400, "上游返回 400：model not found")), false);
	assert.equal(toolsRejected(err(401, "上游返回 401：invalid tool key")), false);
	assert.equal(toolsRejected(new Error("tool")), false);
});

test("parseResponse：个别中转无视 stream:false 仍返回 SSE，也能拼出完整回答", () => {
	const openai = ['data: {"choices":[{"delta":{"role":"assistant"}}]}', 'data: {"choices":[{"delta":{"content":"你"}}]}', 'data: {"choices":[{"delta":{"content":"好"}}]}', "data: [DONE]", ""].join("\n\n");
	assert.equal(parseResponse(200, openai).text, "你好");
	const claude = [
		'event: message_start\ndata: {"type":"message_start"}',
		'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你"}}',
		'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}',
		'event: message_stop\ndata: {"type":"message_stop"}',
		"",
	].join("\r\n\r\n");
	assert.equal(parseResponse(200, claude).text, "你好");
	assert.throws(() => parseResponse(200, 'data: {"error":{"message":"中途出错"}}\n\n'), /上游报错：服务异常，请稍后再试。/);
});

test("parseResponse：并发受限、额度不足和普通限流的提示不同", () => {
	assert.throws(() => parseResponse(403, "Reached your concurrent request limit"), /并发受限/);
	assert.throws(() => parseResponse(429, "You have no credits remaining."), /429：API 账户余额不足，请充值后重试/);
	assert.throws(() => parseResponse(429, "Insufficient quota"), /检查可用额度/);
	assert.throws(() => parseResponse(429, "Too many requests"), /频率受限/);
});

test("callModel：上游回显密钥、额外请求头、问题和地址时先脱敏再截断", async t => {
	const key = "private-credential-012345";
	const cfg = relay({ RelayURL: "https://example.test", RelayKey: key });
	cfg.headers = { Authorization: "Bearer header-credential-67890", "X-Title": "普通标题" };
	const prompt = "不应再次显示的私密问题";
	const leaked = [key, "header-credential-67890", prompt, "query-credential"];
	const check = error => error instanceof UpstreamError && !leaked.some(part => error.message.includes(part));
	const message = leaked.slice(0, 3).join(" ") + " https://host.test/?sig=query-credential";
	const seen = stubHttp(t, "post", (_, callback, count) => {
		if (count === 1) return callback(message);
		if (count === 2) return callback(null, { status: 401 }, JSON.stringify({ error: { message } }));
		if (count === 3) return callback(null, { status: 200 }, "data: " + JSON.stringify({ error: { message } }));
		if (count === 4) return callback(null, { status: 403 }, "a".repeat(190) + key);
		const content = [key, "header-credential-67890", "普通标题"][count - 5];
		callback(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content } }] }));
	});
	const ask = () => callModel(cfg, [text(prompt)]);
	await assert.rejects(ask(), check);
	await assert.rejects(ask(), error => error.status === 401 && check(error));
	await assert.rejects(ask(), check);
	await assert.rejects(ask(), error => error.status === 403 && !error.message.includes("private"));
	await assert.rejects(ask(), /包含认证信息/);
	await assert.rejects(ask(), /包含认证信息/);
	assert.equal((await ask()).text, "普通标题");
	assert.equal(seen.length, 7);
});

test("callModel：累计实际调用次数和耗时，含断线重发和最终失败", async t => {
	const cfg = relay({ RelayURL: "https://example.test" });
	const metrics = { calls: 0, modelMs: 10 };
	stubHttp(t, "post", (_, callback, count) => {
		if (count === 1) return callback("Connection reset");
		callback(null, { status: count === 2 ? 200 : 429 }, JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
	});
	await callModel(cfg, [text("abc")], { metrics });
	assert.equal(metrics.calls, 2);
	assert.ok(metrics.modelMs >= 10);
	await assert.rejects(callModel(cfg, [text("abc")], { metrics }), /429/);
	assert.equal(metrics.calls, 3);
});

test("callModel：真的发请求、带上超时与策略，并返回回答", async t => {
	const up = await startUpstream((_, res) => reply(res, { choices: [{ message: { content: "pong" } }] }));
	t.after(() => up.close());
	surge.reset();
	const cfg = relay({ RelayURL: `${up.url}/v1`, Policy: "我的节点", Timeout: "30" });
	assert.deepEqual(await callModel(cfg, [text("ping")]), { text: "pong", toolCalls: [] });
	assert.equal(up.requests[0].url, "/v1/chat/completions");
	assert.equal(surge.calls[0].policy, "我的节点");
	assert.equal(surge.calls[0].timeout, 30);
});

test("callModel：超时 / 连不上 / 上游出错都抛出中文信息", async t => {
	const hang = await startUpstream(() => new Promise(() => {}));
	const bad = await startUpstream((_, res) => reply(res, { error: { message: "密钥无效" } }, 401));
	t.after(() => Promise.all([hang.close(), bad.close()]));
	surge.reset();
	await assert.rejects(callModel(relay({ RelayURL: `${hang.url}/v1` }), [text("x")], { timeout: 1 }), /连不上模型服务/);
	await assert.rejects(callModel(relay({ RelayURL: "http://127.0.0.1:1/v1" }), [text("x")]), /连不上模型服务/);
	await assert.rejects(callModel(relay({ RelayURL: `${bad.url}/v1` }), [text("x")]), error => error instanceof UpstreamError && error.status === 401 && /上游返回 401：密钥无效/.test(error.message));
});

test("callModel：系统提示词最后会附上手机上的当前时间（OpenAI 和 Claude 两种格式、自定义提示词都一样）", async t => {
	const up = await startUpstream((req, res) => reply(res, req.url.endsWith("/messages") ? { type: "message", content: [{ type: "text", text: "ok" }] } : { choices: [{ message: { content: "ok" } }] }));
	t.after(() => up.close());
	surge.reset();
	const now = new Date(2026, 10, 5, 8, 22);
	const line = describeNow(now);
	assert.match(line, /^当前时间：2026年11月5日 星期四 08:22/);

	const openai = relay({ RelayURL: `${up.url}/v1` });
	await callModel(openai, [text("今天什么日子")], { now });
	assert.equal(up.requests[0].body.messages[0].content, `${openai.system}\n\n${line}`);

	const claude = relay({ RelayURL: `${up.url}/v1`, RelayFormat: "anthropic" });
	await callModel(claude, [text("今天什么日子")], { now });
	assert.equal(up.requests[1].body.system, `${claude.system}\n\n${line}`);

	const custom = relay({ RelayURL: `${up.url}/v1`, SystemPrompt: "只说中文" });
	await callModel(custom, [text("今天什么日子")], { now });
	assert.equal(up.requests[2].body.messages[0].content, `只说中文\n\n${line}`);
});

test("callModel：不传 now 时用的是调用那一刻的时间", async t => {
	const up = await startUpstream((_, res) => reply(res, { choices: [{ message: { content: "ok" } }] }));
	t.after(() => up.close());
	surge.reset();
	await callModel(relay({ RelayURL: `${up.url}/v1` }), [text("x")]);
	const system = up.requests[0].body.messages[0].content;
	assert.match(system, /\n\n当前时间：\d{4}年\d{1,2}月\d{1,2}日 星期[日一二三四五六] \d{2}:\d{2}/);
	assert.ok(system.includes(`${new Date().getFullYear()}年`));
});

test("failureText：字符串、Error、带 message 的对象、其它值，都能变成一句话", () => {
	assert.equal(failureText("timeout"), "timeout");
	assert.equal(failureText(new Error("boom")), "boom");
	assert.equal(failureText({ message: "m" }), "m");
	assert.equal(failureText(undefined), "undefined");
	assert.equal(failureText(null), "null");
	assert.equal(failureText(42), "42");
});

test("callModel：可以指定系统提示词（写作工具用自己的），不指定就用 cfg.system；当前时间照样附在后面；Claude 格式也一样", async t => {
	const up = await startUpstream((_, res) => reply(res, { choices: [{ message: { content: "ok" } }], content: [{ type: "text", text: "ok" }] }));
	t.after(() => up.close());
	surge.reset();
	const cfg = relay({ RelayURL: `${up.url}/v1`, SystemPrompt: "默认的提示词" });
	await callModel(cfg, [text("x")]);
	await callModel(cfg, [text("x")], { system: "另一份提示词" });
	const [plain, custom] = up.requests.map(request => request.body.messages[0].content);
	assert.ok(plain.startsWith("默认的提示词\n\n当前时间："));
	assert.ok(custom.startsWith("另一份提示词\n\n当前时间："));
	assert.ok(!custom.includes("默认的提示词"));

	const claude = relay({ RelayURL: `${up.url}/v1`, RelayFormat: "anthropic", SystemPrompt: "默认的提示词" });
	await callModel(claude, [text("x")], { system: "Claude 用的另一份" });
	assert.ok(up.requests[2].body.system.startsWith("Claude 用的另一份\n\n当前时间："));
});

const GOOD = { status: 200, headers: { "content-type": "application/json" } };
const POST = { url: "https://example.com/x", method: "POST", timeout: 30 };

test("fetchWithRetry：连接被对方断开（各种说法）就重发一次，重发的请求和原来的一样，不加 Connection 头", async t => {
	let failure = "";
	const seen = stubHttp(t, "post", (_, callback, count) => (count === 1 ? callback(failure) : callback(null, GOOD, "{}")));
	for (const text of ["Read stream EOF", "read tcp 10.0.0.2:443: connection reset by peer", "Connection reset", "write: broken pipe", "socket hang up", "stream closed", "Unexpected end of stream"]) {
		failure = text;
		seen.length = 0;
		const response = await fetchWithRetry({ ...POST, body: "b" });
		assert.equal(response.status, 200, text);
		assert.equal(seen.length, 2, text);
		assert.equal(seen[1].url, POST.url);
		assert.equal(seen[1].body, "b");
		assert.ok(!("Connection" in (seen[1].headers ?? {})), "HTTP/2 上 Connection 是非法的头");
	}
});

test("fetchWithRetry：超时、域名解析、证书这类别的错误不重发", async t => {
	let failure = "";
	const seen = stubHttp(t, "post", (_, callback) => callback(failure));
	for (const text of ["HTTP request timeout", "The request timed out.", "Read stream EOF: request timed out", "connection reset: deadline exceeded", { kind: "network_timeout", message: "socket hang up" }, "DNS lookup failed", "SSL handshake failed", "context deadline exceeded"]) {
		failure = text;
		seen.length = 0;
		await assert.rejects(fetchWithRetry(POST), error => error === text, text);
		assert.equal(seen.length, 1, text);
	}
});

test("fetchWithRetry：剩下的时间不少于 10 秒才重发，重发的超时就是剩下的秒数；最多重发一次", async t => {
	let alwaysFail = false;
	const seen = stubHttp(t, "post", (_, callback, count) => (alwaysFail || count === 1 ? callback("Read stream EOF") : callback(null, GOOD, "{}")));
	const clock = (...times) => () => times.shift();
	await fetchWithRetry(POST, clock(0, 20_000));
	assert.deepEqual(
		seen.map(options => options.timeout),
		[30, 10],
		"刚好剩 10 秒：重发",
	);

	seen.length = 0;
	await assert.rejects(fetchWithRetry(POST, clock(0, 20_001)), error => error === "Read stream EOF");
	assert.equal(seen.length, 1, "剩不到 10 秒：不重发");

	seen.length = 0;
	alwaysFail = true;
	await assert.rejects(fetchWithRetry(POST), error => error === "Read stream EOF");
	assert.equal(seen.length, 2, "重发之后还失败，就把错误交出去，不再重发");
});

test("callModel：连接被断开会自动重发一次；剩下的时间不够就直接报错", async t => {
	const seen = stubHttp(t, "post", (_, callback, count) => (count === 1 ? callback("Read stream EOF") : callback(null, GOOD, JSON.stringify({ choices: [{ message: { content: "重试成功" } }] }))));
	const cfg = relay({ RelayURL: "https://example.com/v1", Timeout: "30" });
	assert.equal((await callModel(cfg, [text("ping")])).text, "重试成功");
	assert.equal(seen.length, 2);

	seen.length = 0;
	await assert.rejects(callModel(cfg, [text("ping")], { timeout: 5 }), /连不上模型服务：网络连接中断/);
	assert.equal(seen.length, 1);
});

const BUSY = { status: 503, headers: { "content-type": "application/json" } };
const BUSY_BODY = JSON.stringify({ error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" } });
/** 不真等的 pause：记下每次要等多久 */
const pauses = () => {
	const waited = [];
	return { waited, pause: async ms => void waited.push(ms) };
};

test("fetchWithRetry：上游回 503（太忙）就隔 1 秒重发一次，重发的请求和原来的一样；第二次成功就用第二次的响应", async t => {
	const seen = stubHttp(t, "post", (_, callback, count) => (count === 1 ? callback(null, BUSY, BUSY_BODY) : callback(null, GOOD, '{"ok":true}')));
	const { waited, pause } = pauses();
	const response = await fetchWithRetry({ ...POST, body: "b" }, Date.now, pause);
	assert.deepEqual([response.status, response.body], [200, '{"ok":true}']);
	assert.equal(seen.length, 2);
	assert.deepEqual(waited, [1000]);
	assert.equal(seen[1].url, POST.url);
	assert.equal(seen[1].body, "b");
});

test("fetchWithRetry：只有 503 才重发；别的状态码（含 429、500、502、504、529）原样交出去", async t => {
	let status = 0;
	const seen = stubHttp(t, "post", (_, callback) => callback(null, { status, headers: {} }, "{}"));
	const { waited, pause } = pauses();
	for (status of [200, 400, 401, 404, 429, 500, 502, 504, 529]) {
		seen.length = 0;
		assert.equal((await fetchWithRetry(POST, Date.now, pause)).status, status);
		assert.equal(seen.length, 1, String(status));
	}
	assert.deepEqual(waited, []);
});

test("fetchWithRetry：重发之后还是 503，就把第二次的响应交出去，不再重发", async t => {
	const seen = stubHttp(t, "post", (_, callback, count) => callback(null, BUSY, `{"n":${count}}`));
	const { waited, pause } = pauses();
	const response = await fetchWithRetry(POST, Date.now, pause);
	assert.deepEqual([response.status, response.body], [503, '{"n":2}']);
	assert.equal(seen.length, 2);
	assert.deepEqual(waited, [1000]);
});

test("fetchWithRetry：503 时剩下的时间不少于 10 秒才重发，重发的超时是剩下的秒数减去等的 1 秒", async t => {
	const seen = stubHttp(t, "post", (_, callback, count) => (count === 1 ? callback(null, BUSY, BUSY_BODY) : callback(null, GOOD, "{}")));
	const { waited, pause } = pauses();
	const clock = (...times) => () => times.shift();
	await fetchWithRetry(POST, clock(0, 20_000, 21_000), pause);
	assert.deepEqual(
		seen.map(options => options.timeout),
		[30, 9],
		"刚好剩 10 秒：重发",
	);

	seen.length = 0;
	waited.length = 0;
	const late = await fetchWithRetry(POST, clock(0, 20_000, 30_000), pause);
	assert.equal(late.status, 503);
	assert.equal(seen.length, 1, "503 等待后超出预算，不再重发");
	assert.deepEqual(waited, [1000]);

	seen.length = 0;
	waited.length = 0;
	const response = await fetchWithRetry(POST, clock(0, 20_001), pause);
	assert.equal(response.status, 503);
	assert.equal(seen.length, 1, "剩不到 10 秒：不重发");
	assert.deepEqual(waited, []);
});

test("callModel：上游回 503 会自动重发一次（这里真等 1 秒），第二次的回答照常用", async t => {
	const seen = stubHttp(t, "post", (_, callback, count) => (count === 1 ? callback(null, BUSY, BUSY_BODY) : callback(null, GOOD, JSON.stringify({ choices: [{ message: { content: "重试成功" } }] }))));
	const cfg = relay({ RelayURL: "https://example.com/v1", Timeout: "30" });
	const started = Date.now();
	assert.equal((await callModel(cfg, [text("ping")])).text, "重试成功");
	assert.ok(Date.now() - started >= 900, "默认真的会等");
	assert.equal(seen.length, 2);
});
