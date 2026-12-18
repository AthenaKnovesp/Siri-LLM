import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { stubHttp } from "./helpers.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { IMAGE_TOOL } from "../src/features/image.mjs";
import { apiRoot, buildRequest, callModel, parseResponse, responseError, UpstreamError } from "../src/llm/index.mjs";
import { modeRejected } from "../src/llm/errors.mjs";

const custom = (extra = {}) => resolveConfig({
	Provider: "custom:abc", CustomIds: "abc", Custom_abc_Format: "gemini", Custom_abc_URL: "https://api.test/v1beta",
	Custom_abc_Key: "gemini-secret", Custom_abc_Model: "gemini-4-neon", ...extra,
});
const chat = [
	{ role: "user", parts: [{ type: "text", text: "你好" }] },
	{ role: "assistant", parts: [{ type: "text", text: "嗨" }] },
	{ role: "user", parts: [{ type: "image", mime: "image/png", data: "QUJD" }, { type: "text", text: "什么颜色" }] },
];
const draw = { functionCall: { name: "generate_image", args: { prompt: "a cat", caption: "猫" } } };
const gemini = (parts, finishReason) => ({ candidates: [{ content: { role: "model", parts }, finishReason }] });
const sse = (...items) => items.map(item => "data: " + JSON.stringify(item) + "\n\n").join("");
const parse = (item, mode = {}) => parseResponse(200, typeof item === "string" ? item : JSON.stringify(item), "", [], mode);

test("Gemini 原生请求按消息角色和图片组织内容，合并档位、长度和绘图函数", () => {
	const cfg = custom({ Custom_abc_Effort: "xhigh", Custom_abc_Speed: "fast", Custom_abc_Body: '{"generationConfig":{"temperature":0.2}}' });
	const metrics = {};
	const request = buildRequest(cfg, "系统提示", chat, { maxTokens: 600, tools: [IMAGE_TOOL], metrics });
	assert.equal(request.url, "https://api.test/v1beta/models/gemini-4-neon:generateContent");
	assert.equal(request.headers["x-goog-api-key"], "gemini-secret");
	assert.equal(request.headers.Authorization, undefined);
	assert.deepEqual(JSON.parse(request.body), {
		systemInstruction: { parts: [{ text: "系统提示" }] },
		contents: [
			{ role: "user", parts: [{ text: "你好" }] }, { role: "model", parts: [{ text: "嗨" }] },
			{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "QUJD" } }, { text: "什么颜色" }] },
		],
		generationConfig: { temperature: 0.2, maxOutputTokens: 600, thinkingConfig: { thinkingLevel: "XHIGH" } },
		serviceTier: "priority",
		tools: [{ functionDeclarations: [{ name: IMAGE_TOOL.name, description: IMAGE_TOOL.description, parametersJsonSchema: IMAGE_TOOL.parameters }] }],
	});
	assert.deepEqual([metrics.mode.effort, metrics.mode.speed, metrics.mode.tools], ["xhigh", "fast", true]);
	assert.deepEqual(metrics.allowedTools, ["generate_image"]);
});

test("Gemini 仅在裸域名补版本，完整接口保留中转商的根路径", () => {
	for (const [url, prefix] of [
		["https://api.test/?route=a", "https://api.test/v1beta"],
		["https://api.test/models/demo:generateContent?route=a", "https://api.test"],
		["https://api.test/models/demo:streamGenerateContent?alt=sse&route=a", "https://api.test"],
	]) {
		const cfg = custom({ Custom_abc_URL: url });
		assert.equal(buildRequest(cfg, "", []).url, prefix + "/models/gemini-4-neon:generateContent?route=a");
	}
});

test("完整地址更换型号和协议只替换接口路径，流式方法和 alt 由 stream 决定", () => {
	const root = "https://api.test/v1beta";
	const old = root + "/models/old:streamGenerateContent?alt=sse&route=one%23a&route=two";
	const query = "?route=one%23a&route=two";
	assert.equal(apiRoot(old), root + query);
	const cfg = custom({ Custom_abc_URL: old, Custom_abc_Model: "models/vendor/new" });
	assert.equal(buildRequest(cfg, "", []).url, root + "/models/vendor%2Fnew:generateContent" + query);
	const stream = buildRequest({ ...cfg, body: { stream: true } }, "", []);
	assert.equal(stream.url, root + "/models/vendor%2Fnew:streamGenerateContent" + query + "&alt=sse");
	assert.equal(stream.headers.Accept, "text/event-stream");
	assert.equal(JSON.parse(stream.body).stream, undefined);
	for (const [format, path] of [["openai", "/chat/completions"], ["responses", "/responses"], ["anthropic", "/messages"]]) {
		assert.equal(buildRequest({ ...cfg, format }, "", []).url, root + path + query);
		assert.equal(buildRequest({ ...cfg, format, baseURL: root + "/chat/completions" + query }, "", []).url, root + path + query);
	}
});

test("Gemini JSON 和 SSE 只取首个候选公开的文本和完整工具调用，记录实际速度和用量", () => {
	const start = [{ text: "私密思考", thought: true }, { text: "画", thoughtSignature: "私密签名" }];
	const end = [{ text: "猫" }, draw];
	const usageMetadata = { promptTokenCount: 22, candidatesTokenCount: 5, thoughtsTokenCount: 4, cachedContentTokenCount: 0, serviceTier: "standard" };
	const full = gemini([...start, ...end], "STOP");
	full.candidates[0].index = 0;
	full.candidates.unshift({ index: 1, content: { parts: [{ text: "忽略" }] }, finishReason: "STOP" });
	for (const response of [{ ...full, usageMetadata }, sse(gemini(start), gemini(end, "STOP"), { usageMetadata })]) {
		const mode = {};
		assert.deepEqual(parse(response, mode), { text: "画猫", toolCalls: [{ name: "generate_image", arguments: draw.functionCall.args }] });
		assert.deepEqual(mode, { reportedSpeed: "standard", inputTokens: 22, outputTokens: 5, reasoningTokens: 4, cachedTokens: 0, accepted: true });
	}
});

test("Gemini 截断、中断和拦截不能执行绘图或通过测试，非法响应不泄露原文", () => {
	for (const [finish, reason] of [["MAX_TOKENS", "truncated"], ["CONTINUATION", "truncated"], [undefined, "interrupted"]]) {
		const event = gemini([{ text: "片段" }, draw], finish);
		for (const item of [event, sse(event)]) {
			const mode = {};
			assert.deepEqual(parse(item, mode), { text: "片段", toolCalls: [] });
			assert.deepEqual(mode, { finishReason: reason });
		}
	}
	for (const response of [
		{ promptFeedback: { blockReason: "SAFETY" } }, gemini([draw], "SAFETY"), gemini([draw], "MALFORMED_FUNCTION_CALL"),
		gemini([{ text: "secret", thought: "true" }], "STOP"), gemini([{ text: {} }], "STOP"),
		gemini([{ functionCall: { name: "generate_image", args: "secret" } }], "STOP"),
		sse(gemini([draw], "STOP"), { error: { message: "secret" } }), sse(gemini([draw], "STOP"), gemini([{ text: "secret" }])),
	]) assert.throws(() => parse(response), err => err instanceof UpstreamError && !err.message.includes("secret"));
});

test("Gemini 普通对话不接受未经授权的工具，试测只返回本次声明的绘图函数", async t => {
	surge.reset();
	const cfg = custom();
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify(gemini([draw], "STOP"))));
	const metrics = {};
	assert.deepEqual(await callModel(cfg, chat, { metrics }), { text: "", toolCalls: [] });
	assert.equal(metrics.mode.accepted, undefined);
	assert.equal(JSON.parse(requests[0].body).tools, undefined);
	const reply = await callModel(cfg, chat, { trial: true, tools: [IMAGE_TOOL] });
	assert.deepEqual(reply.toolCalls, [{ name: "generate_image", arguments: draw.functionCall.args }]);
	assert.equal(requests.length, 2);
});

test("原生思考与速度参数被明确拒绝才记录档位失败", () => {
	for (const field of ["thinkingLevel", "thinkingBudget", "serviceTier"]) {
		const rejected = responseError(400, { error: { code: 400, message: "Unsupported parameter: " + field } });
		const mode = field === "serviceTier" ? { speed: "fast" } : { effort: "high" };
		assert.ok(modeRejected(rejected, mode));
		assert.equal(modeRejected(responseError(429, { error: { message: "Unsupported parameter: " + field } }), mode), false);
	}
});
