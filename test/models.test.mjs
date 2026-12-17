import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { UpstreamError, apiRoot, authHeaders, buildRequest, configId } from "../src/llm/index.mjs";
import { buildModelsRequest, getCatalog, isChatModel, listModels, parseModels } from "../src/models/models.mjs";
import { reply, startUpstream, stubHttp } from "./helpers.mjs";

test("apiRoot：去掉末尾的 /chat/completions 或 /messages 和多余的斜杠，其余原样", () => {
	assert.equal(apiRoot("https://api.x.ai/v1"), "https://api.x.ai/v1");
	assert.equal(apiRoot(" https://api.x.ai/v1/ "), "https://api.x.ai/v1");
	assert.equal(apiRoot("https://a.com/v1/chat/completions"), "https://a.com/v1");
	assert.equal(apiRoot("https://a.com/v1/chat/completions/"), "https://a.com/v1");
	assert.equal(apiRoot("https://api.anthropic.com/v1/messages"), "https://api.anthropic.com/v1");
	assert.equal(apiRoot("https://a.com/messages-api/v1"), "https://a.com/messages-api/v1");
	assert.equal(apiRoot("http://chat/completions?group=2"), "http://chat/completions?group=2");
});

test("地址只拼接路径，保留查询参数的编码、顺序、重复项和参数值中的斜杠", () => {
	const query = "?channel=one%23a&channel=two+more&to=/responses/";
	const relay = resolveConfig({ Provider: "relay", RelayURL: "https://a.test" + query, RelayModel: "m" });
	assert.equal(relay.baseURL, "https://a.test/v1" + query);
	assert.equal(buildRequest(relay, "", []).url, "https://a.test/v1/chat/completions" + query);
	assert.notEqual(configId(relay), configId({ ...relay, baseURL: "https://a.test/v1?channel=other" }));
	for (const [format, path] of [["openai", "/chat/completions"], ["responses", "/responses"], ["anthropic", "/messages"]]) {
		const url = "https://a.test/v1" + path;
		const cfg = resolveConfig({ Provider: "custom:abc", CustomIds: "abc", Custom_abc_Format: format, Custom_abc_URL: url + "/" + query, Custom_abc_Model: "m" });
		assert.equal(apiRoot(cfg.baseURL), "https://a.test/v1" + query);
		assert.equal(buildRequest(cfg, "", []).url, url + query);
		assert.equal(buildModelsRequest(cfg).url, "https://a.test/v1/models" + query + (format === "anthropic" ? "&limit=1000" : ""));
	}
});

test("Claude 列模型只在缺少 limit 时添加默认值，查询参数值中的问号不分隔参数", () => {
	const list = query => buildModelsRequest({ format: "anthropic", provider: "relay", baseURL: "https://a.test/v1/messages" + query }).url;
	for (const query of ["?limit=20", "?group=2&limit=50", "?l%69mit=10"]) assert.equal(list(query), "https://a.test/v1/models" + query);
	assert.equal(list("?path=/p?limit=20"), "https://a.test/v1/models?path=/p?limit=20&limit=1000");
});

test("不同查询参数下模型目录互相隔离，同一地址复用缓存", async t => {
	const up = await startUpstream((req, res) => reply(res, req.url.endsWith("=1") ? ["a"] : ["b"]));
	t.after(() => up.close());
	surge.reset();
	const load = channel => getCatalog(resolveConfig({ Provider: "relay", RelayURL: up.url + "?channel=" + channel, RelayModel: "m" }));
	assert.deepEqual((await load(1)).ids, ["a"]);
	assert.deepEqual((await load(2)).ids, ["b"]);
	assert.deepEqual((await load(1)).ids, ["a"]);
	assert.deepEqual(up.requests.map(req => req.url), ["/v1/models?channel=1", "/v1/models?channel=2"]);
});

test("authHeaders：OpenAI 格式用 Bearer；Claude 官方只用 x-api-key；Claude 格式的中转两种都带；没有密钥就不带", () => {
	assert.deepEqual(authHeaders({ format: "openai", provider: "grok", key: "k" }), { Authorization: "Bearer k" });
	assert.deepEqual(authHeaders({ format: "openai", provider: "relay", key: "" }), {});
	assert.deepEqual(authHeaders({ format: "anthropic", provider: "claude", key: "k" }), { "anthropic-version": "2023-06-01", "x-api-key": "k" });
	assert.deepEqual(authHeaders({ format: "anthropic", provider: "relay", key: "k" }), { "anthropic-version": "2023-06-01", "x-api-key": "k", Authorization: "Bearer k" });
	assert.deepEqual(authHeaders({ format: "anthropic", provider: "relay", key: "" }), { "anthropic-version": "2023-06-01" });
});

test("buildModelsRequest：OpenAI 格式是 GET {前缀}/models；Claude 格式带 limit；填了完整接口地址也能找对前缀", () => {
	const openai = buildModelsRequest({ format: "openai", provider: "grok", baseURL: "https://api.x.ai/v1", key: "xai-k" });
	assert.equal(openai.url, "https://api.x.ai/v1/models");
	assert.equal(openai.headers.Authorization, "Bearer xai-k");
	assert.equal(openai.headers.Accept, "application/json");
	assert.ok(openai.headers["User-Agent"]);
	assert.ok(!("Content-Type" in openai.headers), "GET 不带请求体，不需要 Content-Type");

	const claude = buildModelsRequest({ format: "anthropic", provider: "claude", baseURL: "https://api.anthropic.com/v1", key: "sk-ant" });
	assert.equal(claude.url, "https://api.anthropic.com/v1/models?limit=1000");
	assert.equal(claude.headers["x-api-key"], "sk-ant");
	assert.equal(claude.headers["anthropic-version"], "2023-06-01");

	assert.equal(buildModelsRequest({ format: "openai", provider: "relay", baseURL: "https://a.com/v1/chat/completions", key: "" }).url, "https://a.com/v1/models");
	assert.equal(buildModelsRequest({ format: "anthropic", provider: "relay", baseURL: "https://a.com/v1/messages", key: "k" }).url, "https://a.com/v1/models?limit=1000");
});

test("parseModels：OpenAI / Claude 的 { data: [{ id }] }、{ models: [...] }、直接数组、纯文字数组都认", () => {
	assert.deepEqual(parseModels(200, JSON.stringify({ object: "list", data: [{ id: "gpt-5" }, { id: "gpt-4o" }] })), ["gpt-4o", "gpt-5"]);
	assert.deepEqual(parseModels(200, JSON.stringify({ data: [{ id: "claude-b", display_name: "B" }, { id: "claude-a" }], has_more: false })), ["claude-a", "claude-b"]);
	assert.deepEqual(parseModels(200, JSON.stringify({ models: [{ name: "m2" }, { name: "m1" }] })), ["m1", "m2"]);
	assert.deepEqual(parseModels(200, JSON.stringify([{ id: "b" }, "a"])), ["a", "b"]);
	assert.deepEqual(parseModels(200, JSON.stringify({ data: ["z", "y"] })), ["y", "z"]);
});

test("Gemini 的独立配置沿用原生模型目录，使用该配置的密钥", () => {
	const cfg = resolveConfig({ Provider: "custom:alt", GeminiKey: "main", CustomIds: "alt", Custom_alt_Builtin: "gemini", Custom_alt_Key: "alt-key" });
	const { url, headers } = buildModelsRequest(cfg);
	assert.match(url, /\/models\?pageSize=/);
	assert.equal(headers["x-goog-api-key"], "alt-key");
	assert.equal(headers.Authorization, undefined);
});

test("parseModels：去重、排序、去掉 Gemini 的 models/ 前缀、最多 500 个", () => {
	assert.deepEqual(parseModels(200, JSON.stringify({ data: [{ id: "models/gemini-2.5-pro" }, { id: "gemini-2.5-pro" }, { id: "models/gemini-2.5-flash" }] })), ["gemini-2.5-flash", "gemini-2.5-pro"]);
	const many = { data: Array.from({ length: 800 }, (_, i) => ({ id: `m-${String(i).padStart(3, "0")}` })) };
	const models = parseModels(200, JSON.stringify(many));
	assert.equal(models.length, 500);
	assert.equal(models[0], "m-000");
});

test("parseModels：形状不对时给空列表而不是抛错；空 id、非文字的项被忽略", () => {
	for (const body of [{}, { data: "oops" }, { data: null }, { data: [] }, { data: [null, 5, {}, { id: "" }, { id: 7 }] }, "plain", 42]) {
		assert.deepEqual(parseModels(200, JSON.stringify(body)), [], JSON.stringify(body));
	}
});

test("parseModels：非 2xx、不是 JSON、上游报错都变成中文说明", () => {
	assert.throws(
		() => parseModels(401, JSON.stringify({ error: { message: "Invalid API key" } })),
		error => error instanceof UpstreamError && error.status === 401 && /上游返回 401：密钥无效/.test(error.message),
	);
	assert.throws(() => parseModels(200, "<html>登录</html>"), /上游返回的不是 JSON。$/);
	assert.throws(() => parseModels(200, JSON.stringify({ error: { message: "quota" } })), /上游报错：额度不足，请检查可用额度。/);
	assert.throws(() => parseModels(200, "", "application/octet-stream"), /上游返回 200，但内容是空的（Content-Type: application\/octet-stream）/);
});

test("listModels：真的发一次 GET（带认证头、不带请求体），返回排好序的模型名；策略和超时照传", async t => {
	const up = await startUpstream((_, res) => reply(res, { data: [{ id: "model-b" }, { id: "model-a" }] }));
	t.after(() => up.close());
	surge.reset();
	const models = await listModels({ format: "openai", provider: "relay", baseURL: `${up.url}/v1`, key: "sk-listing", policy: "MyProxy" }, { timeout: 9 });
	assert.deepEqual(models, ["model-a", "model-b"]);
	assert.equal(up.requests[0].method, "GET");
	assert.equal(up.requests[0].url, "/v1/models");
	assert.equal(up.requests[0].headers.authorization, "Bearer sk-listing");
	assert.equal(up.requests[0].body, null);
	assert.equal(surge.calls[0].policy, "MyProxy");
	assert.equal(surge.calls[0].timeout, 9);
});

test("listModels：Claude 格式的请求带 x-api-key 和版本头；没写策略就不带 policy", async t => {
	const up = await startUpstream((_, res) => reply(res, { data: [{ id: "claude-x" }] }));
	t.after(() => up.close());
	surge.reset();
	await listModels({ format: "anthropic", provider: "claude", baseURL: `${up.url}/v1`, key: "sk-ant-k" });
	assert.equal(up.requests[0].url, "/v1/models?limit=1000");
	assert.equal(up.requests[0].headers["x-api-key"], "sk-ant-k");
	assert.equal(up.requests[0].headers["anthropic-version"], "2023-06-01");
	assert.ok(!("policy" in surge.calls[0]));
});

test("目录分页：保留线路、鉴权和限额，游标只作为查询值，跨页去重并缓存能力", async t => {
	surge.reset();
	const source = { provider: "relay", format: "anthropic", key: "test-key", policy: "proxy", baseURL: "https://example.test/v1?group=one%23a&group=b&limit=2" };
	const calls = stubHttp(t, "get", (_, done, n) => done(null, { status: 200 }, JSON.stringify(n === 1
		? { data: ["z", "a"], has_more: true, last_id: "a/b&group=x" }
		: { data: ["a", { id: "b", capabilities: { tools: true } }], has_more: false })));
	const catalog = await getCatalog(source);
	assert.deepEqual(catalog.ids, ["a", "b", "z"]);
	assert.deepEqual(catalog.capabilities, { b: { tools: true } });
	assert.equal((await getCatalog(source)).status, "cached");
	const url = "https://example.test/v1/models?group=one%23a&group=b&limit=2";
	assert.deepEqual(calls.map(call => call.url), [url, url + "&after_id=a%2Fb%26group%3Dx"]);
	assert.equal(calls[1].headers["x-api-key"], source.key);
	assert.equal(calls[1].policy, source.policy);
});

test("仅 Gemini 原生目录按 nextPageToken 翻页，保留原认证头", async t => {
	surge.reset();
	const calls = stubHttp(t, "get", (_, done, n) => done(null, { status: 200 }, JSON.stringify(n === 2
		? { models: [{ name: "models/b" }] }
		: { models: [{ name: "models/a" }], nextPageToken: "x+/=" })));
	const cfg = resolveConfig({ Provider: "gemini", GeminiKey: "gem-key" });
	assert.deepEqual(await listModels(cfg), ["a", "b"]);
	assert.equal(calls[1].url, calls[0].url + "&pageToken=x%2B%2F%3D");
	assert.equal(calls[1].headers["x-goog-api-key"], "gem-key");
	assert.equal(calls[1].headers.Authorization, undefined);
	assert.deepEqual(await listModels({ ...cfg, provider: "relay", baseURL: "https://example.test/v1" }), ["a"]);
	assert.equal(calls.length, 3);
});

test("分页失败、游标无效或重复均不以半份目录覆盖缓存", async t => {
	surge.reset();
	const cfg = { provider: "relay", format: "openai", baseURL: "https://example.test/v1", key: "test-key" };
	let page = { data: ["old"] };
	const calls = stubHttp(t, "get", ({ url }, done) => done(null, { status: url.includes("after_id=fail") ? 503 : 200 }, JSON.stringify(page)));
	const old = await getCatalog(cfg);
	for (const last_id of ["fail", undefined, {}, "repeat"]) {
		page = { data: ["partial"], has_more: true, last_id };
		const result = await getCatalog(cfg, { force: true });
		assert.equal(result.status, "stale");
		assert.deepEqual(result.ids, old.ids);
		assert.equal(result.t, old.t);
	}
	assert.equal(calls.length, 7);
	assert.deepEqual((await getCatalog(cfg)).ids, ["old"]);
});

test("分页共用超时，最多读取 20 页或 500 个模型", async t => {
	surge.reset();
	const cfg = { provider: "relay", format: "openai", baseURL: "https://example.test/v1?after_id=old", key: "" };
	let now = Date.now(), elapsed = 0, size = 1;
	t.mock.method(Date, "now", () => now);
	const calls = stubHttp(t, "get", (_, done, n) => {
		now += elapsed;
		const data = Array.from({ length: size }, (_, i) => `model-${n}-${i}`);
		done(null, { status: 200 }, JSON.stringify({ data, has_more: true, last_id: data.at(-1) }));
	});
	await assert.rejects(listModels(cfg), /分页异常/);
	assert.equal(calls.length, 20);
	assert.equal(calls[1].url, "https://example.test/v1/models?after_id=model-1-0");
	size = 300;
	assert.equal((await listModels(cfg)).length, 500);
	assert.equal(calls.length, 22);
	size = 1;
	elapsed = 2000;
	await assert.rejects(listModels(cfg, { timeout: 4 }), /超时/);
	assert.deepEqual(calls.slice(22).map(call => call.timeout), [4, 2]);
});

test("listModels：上游报错、连不上，都抛出能直接给用户看的说明", async t => {
	const up = await startUpstream((_, res) => reply(res, { error: { message: "密钥无效" } }, 401));
	t.after(() => up.close());
	surge.reset();
	await assert.rejects(listModels({ format: "openai", provider: "relay", baseURL: `${up.url}/v1`, key: "k" }), /上游返回 401：密钥无效/);
	await assert.rejects(listModels({ format: "openai", provider: "relay", baseURL: "http://127.0.0.1:1/v1", key: "k" }), error => error instanceof UpstreamError && /^连不上模型服务：/.test(error.message));
});

test("isChatModel：画图模型（含 Nano Banana 和 Gemini 的 -image 系列）不算对话模型，对话的 Gemini 照常", () => {
	for (const id of ["gemini-nano-banana-3", "gemini-nano-banana-2.1", "nano-banana-pro-preview", "gemini-3.1-flash-image", "gemini-3.1-flash-lite-image", "gemini-3-pro-image-preview", "gemini-2.5-flash-image", "gpt-image-2.6-flare", "grok-imagine-image-2.0", "imagen-4.0-generate-001"]) {
		assert.equal(isChatModel(id), false, id);
	}
	for (const id of ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-3.1-pro", "gpt-6-luna", "gpt-6.2-sol", "grok-4.7", "claude-sonnet-5-5", "deepseek-flash", "deepseek-v4-pro"]) assert.equal(isChatModel(id), true, id);
});

test("同一模型的同页和跨页声明不会丢掉已声明的图片、工具及档位限制", async t => {
	surge.reset();
	const cfg = { provider: "relay", format: "openai", baseURL: "https://example.test/v1", key: "test-key" };
	const pages = [{ data: [
		{ id: "x", capabilities: { tools: false, effort: ["high", "low"] } },
		{ id: "x", capabilities: { vision: false, speed: false } },
	], has_more: true, last_id: "x" }, { data: [
		{ id: "x", capabilities: { tools: true, speed: ["fast"], effort: ["high", "max"] } },
		{ id: "y", capabilities: { tools: true } },
	], has_more: false }];
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify(pages.shift())));
	const catalog = await getCatalog(cfg);
	assert.deepEqual(catalog.ids, ["x", "y"]);
	assert.deepEqual(catalog.capabilities.x, { vision: false, tools: false, speed: [], effort: ["high"] });
	assert.deepEqual(catalog.capabilities.y, { tools: true });
});

test("分页标志是非法类型时保留上次完整目录和时间", async t => {
	surge.reset();
	const cfg = { provider: "relay", format: "openai", baseURL: "https://example.test/v1", key: "test-key" };
	let page = { data: ["old"] };
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify(page)));
	const old = await getCatalog(cfg);
	for (const flag of ["true", 1, null, {}, []]) {
		page = { data: ["partial"], has_more: flag };
		const result = await getCatalog(cfg, { force: true });
		assert.equal(result.status, "stale");
		assert.deepEqual(result.ids, old.ids);
		assert.equal(result.t, old.t);
	}
});
