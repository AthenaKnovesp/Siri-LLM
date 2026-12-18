import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { resolveConfig, resolveImageConfig } from "../src/config/config.mjs";
import { PROVIDERS } from "../src/config/providers.mjs";
import { loadArgs, readSettings } from "../src/config/settings.mjs";
import { handleApi } from "../src/web/web-api.mjs";
import { argString, stubHttp } from "./helpers.mjs";
import { getSecret } from "./vault-fixtures.mjs";

const api = (action, body) => handleApi(action, JSON.stringify(body));
const save = set => api("save", { set });
const key = "PrivateMarkerFirst-012345-PrivateMarkerEnd";
const relay = { Provider: "relay", RelayURL: "https://relay.test/v1", RelayKey: key, RelayModel: "m" };
const custom = {
	Provider: "custom:abc", CustomIds: "abc", Custom_abc_URL: "https://a.test/v1", Custom_abc_Model: "m",
	Custom_abc_Key: key, Custom_abc_Headers: "X-Token: header-private-value", Custom_abc_Body: '{"nested":{"api_key":"body-private-value"}}',
};
function fresh(args = {}) {
	surge.reset();
	globalThis.$argument = argString(args);
}

test("所有供应商共用本机安装密钥，普通设置变更、重读与重置均不暴露密钥", async () => {
	fresh();
	const master = surge.store.get("SiriLLMStorageKey");
	const secrets = Object.fromEntries(Object.values(PROVIDERS).map(({ arg }) => [arg + "Key", "private-value-" + arg]));
	const views = [await save({ ...secrets, RelayURL: relay.RelayURL }), await save({ Timeout: "30" }), await api("state")];
	const credentials = getSecret(surge.store, "SiriLLMSettings");
	for (const [name, value] of Object.entries(secrets)) {
		assert.equal(credentials[name].value, value);
		assert.equal(loadArgs()[name], value);
	}
	const raw = JSON.stringify([views, [...surge.store].filter(([name]) => name !== "SiriLLMStorageKey")]);
	assert.doesNotMatch(raw, /private-value/);
	assert.ok(!raw.includes(JSON.parse(master).key));
	await api("reset");
	assert.equal(surge.store.get("SiriLLMStorageKey"), master);
	assert.deepEqual(readSettings(), {});
});

test("凭据按来源独立保存，面板响应不含密钥片段或高级参数，删除配置一并删除凭据", async () => {
	fresh();
	for (const view of [await save(custom), await api("state"), await api("clear-stats"), await api("reset")]) {
		assert.deepEqual(view.secrets.Custom_abc_Key, { hint: "" });
		assert.doesNotMatch(JSON.stringify(view), /Priv|rEnd|header-private|body-private/);
		for (const field of ["Key", "Headers", "Body"]) assert.ok(!("Custom_abc_" + field in view.values));
	}
	const credentials = getSecret(surge.store, "SiriLLMSettings");
	assert.doesNotMatch(JSON.stringify([...surge.store]), /PrivateMarker|header-private|body-private/);
	assert.equal(credentials.Custom_abc_Key.origin, "https://a.test:443");
	assert.equal(readSettings().Custom_abc_Key, key);
	await save({ CustomIds: "" });
	assert.deepEqual(getSecret(surge.store, "SiriLLMSettings") ?? {}, {});
	assert.doesNotMatch(JSON.stringify([...surge.store]), /PrivateMarker|header-private|body-private/);
});

test("面板草稿和保存共用来源限制，协议、主机或端口改变时必须重新填写凭据", async () => {
	fresh(relay);
	await save({ RelayURL: "https://RELAY.test:443/v2" });
	for (const url of ["https://b.test/v1", "http://relay.test/v1", "https://relay.test:444/v1"]) {
		const values = { RelayURL: url };
		for (const action of ["models", "model-capabilities", "test", "draw", "save"]) {
			await assert.rejects(api(action, action === "save" ? { set: values } : { values }), e => e.status === 400 && e.providerId === "relay" && /重新填写/.test(e.message));
		}
	}
	assert.equal(surge.calls.length, 0);
	await save({ RelayURL: "http://other.test/v1", RelayKey: "new-key" });
	assert.equal(loadArgs().RelayKey, "new-key");
	await assert.rejects(api("save", { remove: ["RelayKey"] }), /重新填写/);
	await save({ RelayKey: "" });
	assert.equal(loadArgs().RelayKey, "");
});

test("模块更新后不向新地址发送面板保存的密钥，重填后恢复", async () => {
	fresh({ ...relay, ImageProvider: "relay", ImageModel: "img" });
	await save({ RelayKey: "stored-secret" });
	globalThis.$argument = argString({ ...relay, RelayURL: "https://other.test/v1", ImageProvider: "relay", ImageModel: "img" });
	assert.equal(resolveConfig(loadArgs()).ok, false);
	assert.equal(resolveImageConfig(loadArgs()).ok, false);
	await save({ RelayKey: "fresh" });
	assert.equal(resolveConfig(loadArgs()).key, "fresh");
});

test("自定义配置换源、改为内置预设时，不能沿用旧请求头或请求体", async () => {
	fresh();
	await save(custom);
	for (const change of [{ Custom_abc_URL: "https://b.test" }, { Custom_abc_Builtin: "openai" }]) {
		await assert.rejects(save({ ...change, Custom_abc_Key: "replaced" }), /重新填写|新建配置/);
	}
	assert.equal(readSettings().Custom_abc_Key, key);
});

test("宿主拒绝写入或删除时不返回保存成功，宿主错误不得带出凭据", async t => {
	fresh();
	await save(relay);
	const write = t.mock.method($persistentStore, "write", () => false);
	await assert.rejects(save({ RelayKey: "changed" }), /保存失败/);
	await assert.rejects(api("reset"), /保存失败/);
	write.mock.mockImplementation(() => { throw new Error(key); });
	await assert.rejects(save({ RelayKey: "changed" }), error => /保存失败/.test(error.message) && !error.message.includes(key));
	assert.equal(readSettings().RelayKey, key);
});

test("认证请求禁止自动跳转，嵌套请求体凭据不进入模型回答、错误和历史", async t => {
	fresh();
	await save(custom);
	const requests = stubHttp(t, "post", (_, done, n) => done(null, { status: n === 1 ? 200 : 401 }, JSON.stringify(n === 1
		? { choices: [{ message: { content: "body-private-value" } }] }
		: { error: { message: "rejected body-private-value" } })));
	for (let i = 0; i < 2; i++) {
		const result = await api("test");
		assert.equal(result.ok, false);
		assert.doesNotMatch(JSON.stringify([result, surge.store.get("SiriLLM")]), /body-private-value/);
	}
	assert.equal(requests[0]["auto-redirect"], false);
	assert.equal(requests[0].headers["X-Token"], "header-private-value");
});

test("测试详情只提供限长的上游原因，先过滤凭据、地址和测试内容，不保存到记录", async t => {
	fresh();
	const prompt = "private-question", system = "private-system";
	const values = { ...custom, SystemPrompt: system, ImageProvider: custom.Provider, ImageModel: "draw" };
	const message = ["region not enabled", key, "header-private-value", "https://host.test/?sig=private-link", prompt].join(" ");
	const responses = [
		JSON.stringify({ error: { code: "region_denied", message: message + " " + system + " body-private-value" }, request: "private-payload" }),
		JSON.stringify({ error: { code: key, message }, debug: "private-debug" }),
		JSON.stringify({ error: { message: "x".repeat(500) + key + "y".repeat(500) } }),
		"<html>private-html</html>",
		JSON.stringify({ error: { message: ["private-invalid"], code: { reason: "private-invalid" } } }),
	];
	stubHttp(t, "post", (_, done) => done(null, { status: 400 }, responses.shift()));
	for (const action of ["test", "draw"]) {
		const result = await api(action, { prompt, values });
		assert.match(result.metrics.upstreamReason, /region not enabled/);
		assert.doesNotMatch(JSON.stringify(result), /PrivateMarker|private-|host\.test/);
		assert.doesNotMatch(JSON.stringify([...surge.store]), /region not enabled|region_denied/);
	}
	const long = await api("test", { prompt, values });
	assert.ok(long.metrics.upstreamReason.endsWith("…"));
	assert.doesNotMatch(long.metrics.upstreamReason, /Private/);
	for (const action of ["test", "draw"]) assert.equal((await api(action, { prompt, values })).metrics.upstreamReason, undefined);
});

test("上游原因保留实际型号，过滤额外请求体、转义提示词、账号和请求报文", async t => {
	fresh();
	const values = { ...custom, Custom_abc_UserAgent: "private-agent", Custom_abc_Body: '{"model":"mixed-ID","metadata":{"user":"private-tenant"}}' };
	const prompt = "private-line1\nprivate-line2";
	let message;
	stubHttp(t, "post", (_, done) => done(null, { status: 400 }, JSON.stringify({ error: { message } })));
	for (const [reason, expected] of [
		['unknown model "mixed-ID" for private-tenant, client private-agent', /mixed-ID/],
		["rejected argument private-line1\\nprivate-line2", /rejected argument/],
		["provided API key is incorrect: PrivateMarkerFirst-****-PrivateMarkerEnd (user@internal.test)", /API key/],
		["request failed\nPOST /service HTTP/1.1\nHost: internal.test\nX-Data: private-header\n\nfield=private-data"],
		['Failed parsing body: {\\"foo\\":\\"private-body\\"}'],
		['["private-body"]'],
	]) {
		message = reason;
		const result = await api("test", { values, prompt });
		assert.equal(result.ok, false);
		if (expected) assert.match(result.metrics.upstreamReason, expected);
		else assert.equal(result.metrics.upstreamReason, undefined);
		assert.doesNotMatch(JSON.stringify(result), /private-|PrivateMarker|internal\.test|HTTP\/1\.1/);
	}
});

test("编辑供应商只影响本次连接和模型查询，非法编辑对象在发请求前被拒绝", async t => {
	fresh({ ...relay, GrokKey: "grok-key", ChatEffort: "high" });
	const get = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"m"}]}'));
	const post = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	for (const action of ["models", "test"]) {
		for (const editingProvider of [null, [], "missing", "custom:abc"]) await assert.rejects(api(action, { editingProvider }), /供应商无效/);
		assert.ok((await api(action, { editingProvider: "grok" })).ok);
	}
	await assert.rejects(api("models", { target: "image", editingProvider: "grok" }), /供应商无效/);
	await assert.rejects(api("test", { capability: "vision", editingProvider: "grok" }), /供应商无效/);
	assert.equal(get.length, 1);
	assert.equal(post.length, 1);
	for (const req of [...get, ...post]) {
		assert.equal(req.headers.Authorization, "Bearer grok-key");
		assert.equal(req["auto-redirect"], false);
	}
	assert.equal(JSON.parse(post[0].body).reasoning_effort, "low");
	assert.equal(loadArgs().Provider, "relay");
});

test("服务地址不能带 URL 片段，包括旧配置读取和 Azure 资源地址", async () => {
	fresh();
	for (const url of ["https://relay.test#part", "https://relay.test/v1?channel=1#part"]) {
		for (const field of ["RelayURL", "Custom_abc_URL"]) await assert.rejects(save({ [field]: url }), error => error.status === 400 && /片段/.test(error.message));
		assert.equal(resolveConfig({ ...relay, RelayURL: url }).ok, false);
		assert.equal(resolveConfig({ ...custom, Custom_abc_Format: "azure", Custom_abc_URL: url }).ok, false);
	}
});

test("接口地址不能包含用户名、口令或认证查询参数，拒绝时不回显原值", async () => {
	fresh();
	for (const url of ["https://user:private-value@relay.test", "https://relay.test:65536", "https://relay.test/v1?api_key=private-value", "http://example.test/v1?access_token=private-value", "https://relay.test/v1?api%5Fkey=private-value", "https://relay.test/v1?x-api-key=private-value"]) {
		for (const field of ["RelayURL", "Custom_abc_URL"]) {
			await assert.rejects(save({ [field]: url }), error => error.status === 400 && !error.message.includes("private-value"));
		}
	}
	assert.deepEqual(readSettings(), {});
});

test("面板保存后宿主重读时，模块密钥不能跟随面板改到另一个来源", async () => {
	fresh(relay);
	await save({ RelayURL: "https://relay.test/v2" });
	globalThis.$argument = argString({ ...relay, RelayURL: "https://next.test", RelayKey: "new-credential" });
	const args = loadArgs();
	assert.equal(args.RelayKey, undefined);
	assert.equal(resolveConfig(args).ok, false);
	assert.equal((await api("reset")).config.ok, true);
	assert.equal(loadArgs().RelayKey, "new-credential");
});

test("非标准名称的 Bearer 和 Basic 认证值不能经回答或测试记录回显", async t => {
	fresh();
	await save({ ...custom, Custom_abc_Headers: "X-Service: Bearer header-private-value", Custom_abc_Body: '{"nested":{"client":"Basic body-private-value"}}' });
	stubHttp(t, "post", (_, done, n) => done(null, { status: 200 }, JSON.stringify({
		choices: [{ message: { content: n === 1 ? "header-private-value" : "body-private-value" } }],
	})));
	for (let i = 0; i < 2; i++) {
		const result = await api("test");
		assert.equal(result.ok, false);
		assert.doesNotMatch(JSON.stringify([result, surge.store.get("SiriLLM")]), /private-value/);
	}
});
