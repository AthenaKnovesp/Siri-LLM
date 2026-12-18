import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { reply, startUpstream, stubHttp } from "./helpers.mjs";
import { callModel } from "../src/llm/index.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { buildView, handleApi } from "../src/web/web-api.mjs";
import { modeView } from "../src/models/mode-view.mjs";
import { buildModelsRequest, getCatalog, parseModels } from "../src/models/models.mjs";
import { cachedCatalog, clearModelCache, readVerifications, saveCatalog, saveVerification } from "../src/models/model-cache.mjs";

const source = { provider: "relay", format: "openai", model: "alpha", key: "test-key", headers: { "X-Tenant": "tenant-token" } };
const mode = { effort: "low", speed: "fast", tools: false, accepted: true };

function onlyClearTime() {
	assert.deepEqual([...surge.store.keys()], ["SiriLLMStorageKey", "SiriLLMModelChecks"]);
	const saved = JSON.parse(surge.store.get("SiriLLMModelChecks"));
	assert.ok(Number.isSafeInteger(saved[0].clearedAt) && saved[0].clearedAt > 0);
	assert.deepEqual(saved, [{ clearedAt: saved[0].clearedAt }]);
	return saved[0].clearedAt;
}

test("面板加载、保存时同源任务只读一次目录、索引、实测记录和状态", async t => {
	surge.reset();
	const args = { Provider: "deepseek", DeepSeekKey: "test-key" };
	setInput({ argument: JSON.stringify(args) });
	const cfg = resolveConfig(args);
	saveCatalog(cfg, { ids: [cfg.model], capabilities: {}, t: Date.now() });
	const read = t.mock.method(globalThis.$persistentStore, "read");
	const check = view => {
		for (const task of ["chat", "compose", "vision"]) assert.equal(view.modes[task].cache.count, 1);
		const keys = read.mock.calls.map(call => call.arguments[0].split("_")[0]);
		for (const key of ["SiriLLM", "SiriLLMModelIndex", "SiriLLMModels", "SiriLLMModelChecks"]) assert.equal(keys.filter(name => name === key).length, 1, key);
	};
	check(buildView());
	read.mock.resetCalls();
	check(await handleApi("save", JSON.stringify({ set: { DeepSeekEffort: "low" } })));
});

test("一次任务预览共用目录和实测记录，按账号、模型和工具状态隔离，下次重新读取", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, ["alpha", "beta"]));
	const chat = { ...cfg, ok: true, image: { ok: true } };
	await getCatalog(chat);
	saveVerification(chat, { tools: false, accepted: true });
	saveVerification(chat, { tools: true, accepted: false });
	const read = t.mock.method(globalThis.$persistentStore, "read");
	const cache = {};
	const preview = (task, patch) => modeView({ ...chat, ...patch }, task, undefined, cache);
	assert.equal(preview("chat").verification.accepted, false);
	assert.equal(preview("compose").verification.accepted, true);
	assert.equal(preview("vision", { model: "beta" }).verification, undefined);
	assert.deepEqual(preview("vision", { key: "another" }).cache, { count: 0, status: "empty" });
	assert.equal(read.mock.callCount(), 3, "索引、目录、实测各读取一次");
	clearModelCache();
	const next = modeView(chat, "chat", undefined, {});
	assert.equal(next.cache.status, "empty");
	assert.equal(next.verification, undefined);
});

async function setup(t, respond) {
	surge.reset();
	const up = await startUpstream(respond);
	t.after(() => up.close());
	return { cfg: { ...source, baseURL: up.url + "/v1" }, requests: up.requests };
}

test("仅内置 Gemini 在官方地址读取原生模型目录，不附加 Bearer 头", () => {
	const baseURL = "https://generativelanguage.googleapis.com/v1beta/openai";
	const cfg = { baseURL, provider: "gemini", format: "openai", key: "sample-key" };
	const request = buildModelsRequest(cfg);
	assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=500");
	assert.equal(request.headers["x-goog-api-key"], cfg.key);
	assert.equal(request.headers.Authorization, undefined);
	for (const other of [{ ...cfg, provider: "custom:abc" }, { ...cfg, baseURL: "https://example.org/v1" }]) {
		const { url, headers } = buildModelsRequest(other);
		assert.equal(url, other.baseURL + "/models");
		assert.equal(headers.Authorization, "Bearer sample-key");
		assert.equal(headers["x-goog-api-key"], undefined);
	}
});

test("列表中的短标记只按完整名称过滤，长凭据、网址和请求头回显不会作为模型名", () => {
	const body = ["1", "whisper-1", "gpt-5", "gpt-5-test-key", "foo-tenant-token", "https://example.org"];
	assert.deepEqual(parseModels(200, JSON.stringify(body), "", "1", "test-key", "tenant-token"), ["gpt-5", "whisper-1"]);
});

test("模型选择器不提供会被设置校验拒绝或改名的空白名称", () => {
	const list = ["bad model", " bad", "alpha ", "a\u00a0b", { name: "models/ beta" }, "vendor/alpha", "models/beta"];
	assert.deepEqual(parseModels(200, JSON.stringify(list)), ["beta", "vendor/alpha"]);
});

test("模型目录只保留有效名称和明确声明的档位，兼容 DeepSeek、Claude、Gemini 和中转", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, { data: [
		{ id: "a", effort: { supported_levels: ["low", "max", "max", "test-key"] } },
		{ id: "b", capabilities: { effort: { supported: true, low: { supported: true }, high: { supported: false } }, thinking: { types: { disabled: { supported: true } } } } },
		{ name: "models/c", thinking: true },
		{ id: "d", thinking: false },
		{ id: "e", reasoning_efforts: ["high", "xhigh"], service_tiers: ["default", "priority", "fast", "ultrafast", "tenant-token"] },
		{ id: "f", capabilities: { effort: { supported: false }, speed: false } },
		{ id: "g", reasoning_efforts: [null, {}, "test-key"], service_tiers: { bogus: true } },
		"unverified", "__proto__", "constructor", "test-key", "tenant-token", "bad\nmodel", "Bearer test-key", "x".repeat(201),
	] }));
	const data = await getCatalog(cfg);
	assert.deepEqual(data.ids, ["a", "b", "c", "d", "e", "f", "g", "unverified"]);
	assert.deepEqual(data.capabilities, {
		a: { effort: ["low", "max"] },
		b: { effort: ["none", "low"] },
		c: { thinking: true },
		d: { thinking: false, effort: [] },
		e: { effort: ["high", "xhigh"], speed: ["standard", "fast", "ultrafast"] },
		f: { effort: [], speed: [] },
	});
	assert.doesNotMatch(JSON.stringify([...surge.store]), /test-key|tenant-token|__proto__|supported_levels/);
});

test("模型目录校验能力声明和创建时间，只缓存支持标记与毫秒时间戳", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, [
		{ id: "a", created: 1700000000, capabilities: { vision: { supported: true }, tools: true, token: "test-key" } },
		{ id: "b", created_at: "2024-02-29T08:00:00+08:00", input_modalities: ["image"], architecture: { output_modalities: ["image"] } },
		{ id: "c", created_at: "2025-01-01", capabilities: { thinking: { supported: true } } },
		{ id: "d", created: "1700000000", input_modalities: "image", output_modalities: [true], supported_parameters: "tools" },
		{ id: "e", created_at: "2023-02-29T00:00:00Z", capabilities: { vision: "true", tools: { supported: 1 }, image: "test-key" } },
		{ id: "f", created: -50, created_at: "2023-13-01" },
		{ id: "g", created: 1700000000000, created_at: "now" },
	]));
	const expected = {
		a: { created: 1700000000000, vision: true, tools: true },
		b: { created: Date.UTC(2024, 1, 29), vision: true, image: true, imageOnly: true },
		c: { created: Date.UTC(2025, 0, 1), thinking: true },
	};
	assert.deepEqual((await getCatalog(cfg)).capabilities, expected);
	assert.deepEqual(cachedCatalog(cfg).capabilities, expected);
	assert.doesNotMatch(JSON.stringify([...surge.store]), /test-key|input_modalities|created_at/);
});

test("首次获取持久化，支持跳过缓存刷新；抓取失败只展示旧时间和脱敏提示", async t => {
	let data = { data: [{ id: "alpha", speeds: ["fast"] }] };
	const { cfg, requests } = await setup(t, (_, res) => reply(res, data, data.error ? 403 : 200));
	const first = await getCatalog(cfg);
	assert.equal(first.status, "fresh");
	assert.equal(requests.length, 1);
	const old = { ...first, status: "cached" };
	assert.deepEqual(await getCatalog({ ...cfg, model: "other", profile: "deepseek" }), old);
	assert.deepEqual(cachedCatalog(cfg), old);
	assert.equal(requests.length, 1);
	for (const bad of [{ error: "invalid test-key" }, {}, { models: [null, 2] }]) {
		data = bad;
		const stale = await getCatalog(cfg, { force: true });
		assert.equal(stale.status, "stale");
		assert.ok(stale.error);
		assert.doesNotMatch(stale.error, /test-key/);
		assert.equal(stale.t, first.t);
		assert.deepEqual(await getCatalog(cfg), old);
	}
	assert.equal(requests.length, 4);
	data = { data: [{ id: "alpha", speeds: ["fast", "ultrafast"] }, "beta"] };
	const next = await getCatalog(cfg, { force: true });
	assert.deepEqual(next.capabilities.alpha.speed, ["fast", "ultrafast"]);
	assert.deepEqual((await getCatalog(cfg)).ids, ["alpha", "beta"]);
	assert.equal(requests.length, 5);
	clearModelCache();
	assert.equal(cachedCatalog(cfg), undefined);
	await getCatalog(cfg);
	assert.equal(requests.length, 6);
});

test("单项否定声明不误伤其他未知档位，明确空数组则不支持", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, [
		{ id: "claude", capabilities: { thinking: { types: { disabled: { supported: false } } } } },
		{ id: "manual", capabilities: { thinking: { types: { adaptive: { supported: false } } } } },
		{ id: "adaptive", capabilities: { thinking: { types: { adaptive: { supported: true } } } } },
		{ id: "invalid", capabilities: { thinking: { types: { adaptive: { supported: "false" } } } } },
		{ id: "partial", capabilities: { effort: { high: { supported: false } }, speed: { priority: false } } },
		{ id: "empty", effort: { supported_levels: [] }, service_tiers: [] },
		{ id: "none", capabilities: { effort: { supported: false }, thinking: { types: { disabled: { supported: true } } } } },
		{ id: "unknown", capabilities: { effort: { supported: true }, speed: { supported: true } } },
	]));
	assert.deepEqual((await getCatalog(cfg)).capabilities, {
		claude: { unsupportedEffort: ["none"] },
		manual: { adaptive: false },
		partial: { unsupportedEffort: ["high"], unsupportedSpeed: ["fast"] },
		empty: { effort: [], speed: [] },
		none: { effort: ["none"] },
	});
	assert.deepEqual(cachedCatalog(cfg).capabilities.manual, { adaptive: false });
});

test("目录或索引写入失败时保留旧目录、时间和验证结果，首次写入失败不留下孤立记录", async t => {
	let list = ["alpha"];
	const { cfg } = await setup(t, (_, res) => reply(res, list));
	await getCatalog(cfg);
	saveVerification(cfg, { ...mode, accepted: false });
	const previous = cachedCatalog(cfg);
	const stored = new Map(surge.store);
	list = ["beta", "gamma"];
	const write = globalThis.$persistentStore.write;
	let blocked;
	t.mock.method(globalThis.$persistentStore, "write", (value, key) => {
		if (!key.startsWith(blocked)) return write(value, key);
		return false;
	});
	for (blocked of ["SiriLLMModelIndex", "SiriLLMModels_"]) {
		const result = await getCatalog(cfg, { force: true });
		assert.equal(result.status, "stale");
		assert.deepEqual(cachedCatalog(cfg), previous);
		await assert.rejects(getCatalog({ ...cfg, key: "other" }), /保存模型缓存/);
		assert.deepEqual(surge.store, stored);
	}
});

test("模型目录和实测记录区分服务商、接口、凭据、请求头及 Azure 版本", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, ["alpha"]));
	await getCatalog(cfg);
	saveVerification(cfg, mode);
	for (const patch of [
		{ provider: "custom:other" }, { format: "responses" }, { key: "other" }, { baseURL: cfg.baseURL + "/other" },
		{ apiVersion: "1" }, { headers: { "X-Tenant": "other" } }, { userAgent: "other" },
	]) {
		assert.equal(cachedCatalog({ ...cfg, ...patch }), undefined);
		assert.deepEqual(readVerifications({ ...cfg, ...patch }), []);
	}
	assert.deepEqual(cachedCatalog({ ...cfg, headers: { "x-tenant": "tenant-token" } }).ids, ["alpha"]);
});

test("大小写不同的重复认证头以后者为准，调换顺序时目录和验证结果同时隔离", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, ["alpha"]));
	const first = { ...cfg, headers: { "X-Api-Key": "tenant-a", "x-api-key": "tenant-b" } };
	const second = { ...cfg, headers: { "x-api-key": "tenant-b", "X-Api-Key": "tenant-a" } };
	assert.equal(buildModelsRequest(first).headers["x-api-key"], "tenant-b");
	assert.equal(buildModelsRequest(second).headers["X-Api-Key"], "tenant-a");
	await getCatalog(first);
	saveVerification(first, mode);
	assert.equal(cachedCatalog(second), undefined);
	assert.deepEqual(readVerifications(second), []);
	assert.deepEqual(cachedCatalog({ ...cfg, headers: { "X-Api-Key": "tenant-b" } }).ids, ["alpha"]);
});

test("缓存内容结构损坏时不向设置页传递无效能力，下次主动获取可修复", async t => {
	const { cfg, requests } = await setup(t, (_, res) => reply(res, ["alpha"]));
	const data = await getCatalog(cfg);
	const key = [...surge.store.keys()].find(name => name.startsWith("SiriLLMModels_"));
	for (const patch of [
		{ ids: [42] }, { ids: ["bad model"] },
		{ capabilities: { alpha: { speed: {} } } }, { capabilities: { alpha: { effort: ["unknown"] } } },
		{ capabilities: { alpha: { adaptive: "false" } } }, { capabilities: { alpha: { thinking: 1 } } },
		{ capabilities: { alpha: { vision: "true" } } }, { capabilities: { alpha: { tools: 1 } } },
		{ capabilities: { alpha: { image: [] } } }, { capabilities: { alpha: { imageOnly: "true" } } }, { capabilities: { alpha: { created: "1700000000000" } } },
		{ capabilities: { alpha: { created: 0 } } }, { capabilities: { alpha: { created: 1.5 } } },
	]) {
		surge.store.set(key, JSON.stringify({ ...data, ...patch }));
		assert.equal(cachedCatalog(cfg), undefined);
	}
	assert.equal(requests.length, 1);
	assert.deepEqual((await getCatalog(cfg)).ids, ["alpha"]);
	assert.equal(requests.length, 2);
});

test("实测按实际模型、手选规格、工具和参数组合记录，刷新只清除已拒绝的组合", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, ["alpha"]));
	saveVerification(cfg, { ...mode, reportedSpeed: "standard", reportedEffort: "test-key", content: "tenant-token" });
	saveVerification(cfg, { ...mode, tools: true, accepted: false });
	saveVerification(cfg, { ...mode, effort: "high", accepted: false });
	for (const patch of [{ model: "beta" }, { body: { model: "beta" } }, { profile: "deepseek" }]) {
		assert.deepEqual(readVerifications({ ...cfg, ...patch }), []);
	}
	const all = readVerifications({ ...cfg, model: "other", body: { model: "alpha" } });
	assert.equal(all.length, 3);
	assert.equal(all[2].reportedSpeed, "standard");
	assert.equal(all[2].reportedEffort, undefined);
	assert.doesNotMatch(JSON.stringify([...surge.store]), /test-key|tenant-token/);
	saveVerification(cfg, { ...mode, tools: true });
	assert.equal(readVerifications(cfg).length, 3);
	await getCatalog(cfg, { force: true });
	const remaining = readVerifications(cfg);
	assert.equal(remaining.length, 2);
	assert.ok(remaining.every(item => item.accepted));
	clearModelCache();
	assert.deepEqual(readVerifications(cfg), []);
});

test("实测记录写入抛错时仍返回回答和降档回执，拒绝参数时保留上游错误", async t => {
	surge.reset();
	const cfg = { ...source, baseURL: "https://example.test/v1", speed: "fast", system: "hello", timeout: 20 };
	const write = globalThis.$persistentStore.write;
	t.mock.method(globalThis.$persistentStore, "write", (value, key) => {
		if (key === "SiriLLMModelChecks") throw new Error("存储空间不足");
		return write(value, key);
	});
	const requests = stubHttp(t, "post", (_, done, count) => {
		const success = { choices: [{ message: { content: "pong" } }], service_tier: "default" };
		const failure = { error: { message: "unsupported service_tier" } };
		done(null, { status: count === 1 ? 200 : 400 }, JSON.stringify(count === 1 ? success : failure));
	});
	const metrics = {};
	assert.equal((await callModel(cfg, [], { metrics, trial: true })).text, "pong");
	assert.equal(metrics.mode.reportedSpeed, "standard");
	assert.equal(metrics.storage, "verification");
	await assert.rejects(callModel(cfg, [], { trial: true }), /不支持.*service_tier/);
	assert.equal(requests.length, 2);
	assert.deepEqual(readVerifications(cfg), []);
});

test("模型目录容量受限时先淘汰最早使用的来源，实测结果独立限量", async t => {
	const { cfg } = await setup(t, (_, res) => reply(res, ["alpha"]));
	const account = i => ({ ...cfg, key: "account-" + i });
	for (let i = 0; i < 26; i++) await getCatalog(account(i));
	assert.ok(cachedCatalog(account(0)));
	await getCatalog(account(26));
	assert.equal(cachedCatalog(account(1)), undefined);
	assert.ok(cachedCatalog(account(0)));
	for (let i = 0; i <= 100; i++) saveVerification(account(i), mode);
	assert.deepEqual(readVerifications(account(0)), []);
	assert.equal(readVerifications(account(100)).length, 1);
	assert.equal(clearModelCache(), true);
	const clearedAt = onlyClearTime();
	for (let i = 0; i < 100; i++) saveVerification(account(i), mode, clearedAt + 1);
	assert.equal(readVerifications(account(0)).length, 1);
	assert.equal(readVerifications(account(99)).length, 1);
	saveVerification(account(0), { ...mode, accepted: false }, clearedAt - 1);
	assert.equal(readVerifications(account(0))[0].accepted, true);
});

test("连续正式请求的相同回执不重复落盘，上游改档时保留新回执", async t => {
	surge.reset();
	const cfg = resolveConfig({ Provider: "openai", OpenAIKey: "test-key", OpenAISpeed: "fast" });
	const writes = t.mock.method(globalThis.$persistentStore, "write");
	stubHttp(t, "post", (_, done, count) => done(null, { status: 200 }, JSON.stringify({
		output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }],
		service_tier: count === 3 ? "default" : "fast",
	})));
	for (const expected of [1, 1, 2]) {
		assert.equal((await callModel(cfg, [])).text, "pong");
		assert.equal(writes.mock.calls.filter(call => call.arguments[1] === "SiriLLMModelChecks").length, expected);
	}
	assert.equal(readVerifications(cfg)[0].reportedSpeed, "standard");
});

test("目录索引更新失败保留有效缓存，不额外联网，损坏数据可清除", async t => {
	surge.reset();
	const cfg = { ...source, baseURL: "https://local.test/v1" };
	const catalog = { ids: ["alpha"], capabilities: {}, t: 1 };
	saveCatalog(cfg, catalog);
	saveCatalog({ ...cfg, key: "other" }, catalog);
	const calls = stubHttp(t, "get", (_, done) => done("unexpected"));
	const write = globalThis.$persistentStore.write;
	t.mock.method(globalThis.$persistentStore, "write", (value, key) => {
		if (value && key === "SiriLLMModelIndex") throw new Error("写入失败");
		return write(value, key);
	});
	assert.deepEqual((await getCatalog(cfg)).ids, ["alpha"]);
	assert.equal(calls.length, 0);
	const key = [...surge.store.keys()].find(name => name.startsWith("SiriLLMModels_"));
	for (const change of [{ ids: [cfg.key] }, { labels: { alpha: "Bearer hidden-value" } }, { labels: { alpha: "tenant-token" } }]) {
		surge.store.set(key, JSON.stringify({ ...catalog, ...change }));
		assert.equal(cachedCatalog(cfg), undefined);
	}
	surge.store.set(key, "{");
	surge.store.set("SiriLLMModelChecks", "{");
	assert.equal(clearModelCache(), true);
	onlyClearTime();
});

test("清理检测记录时宿主拒绝删除或保存清理时间都不得报告成功", t => {
	const { write } = $persistentStore;
	let rejectDelete;
	t.mock.method($persistentStore, "write", (value, key) => {
		if (key === "SiriLLMModelChecks" && (value === null) === rejectDelete) return false;
		return write(value, key);
	});
	for (rejectDelete of [true, false]) {
		surge.reset();
		surge.store.set("SiriLLMModelChecks", "[]");
		assert.equal(clearModelCache(), false);
	}
});

test("同一目录的两次刷新倒序完成，显示和存储均保留新结果", async t => {
	surge.reset();
	const cfg = { ...source, baseURL: "https://local.test/v1" };
	const replies = [];
	stubHttp(t, "get", (_, done) => replies.push(done));
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const older = getCatalog(cfg, { force: true });
	now += 10;
	const newer = getCatalog(cfg, { force: true });
	replies[1](null, { status: 200 }, '["new"]');
	assert.deepEqual((await newer).ids, ["new"]);
	now += 20;
	replies[0](null, { status: 200 }, '["old"]');
	assert.deepEqual((await older).ids, ["new"]);
	assert.deepEqual(cachedCatalog(cfg).ids, ["new"]);
});

test("清理后迟到的目录和档位都不能重新落盘，后续刷新或试测可正常保存", async t => {
	const args = { Provider: "relay", RelayURL: "https://local.test/v1", RelayModel: "alpha", RelaySpeed: "fast" };
	const cfg = resolveConfig(args);
	const replies = {};
	for (const method of ["get", "post"]) stubHttp(t, method, (_, done) => { replies[method] = done; });
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	for (const action of ["clear-model-cache", "clear-all"]) {
		surge.reset();
		setInput({ argument: JSON.stringify(args) });
		const directory = getCatalog(cfg, { force: true });
		const trial = handleApi("test", "{}");
		now += 5;
		await handleApi(action, "{}");
		now += 5;
		replies.get(null, { status: 200 }, '["old"]');
		replies.post(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}],"service_tier":"priority"}');
		await trial;
		assert.deepEqual(readVerifications(cfg), []);
		assert.deepEqual((await directory).ids, []);
		assert.equal(cachedCatalog(cfg), undefined);
		const next = getCatalog(cfg, { force: true });
		const check = handleApi("test", "{}");
		replies.get(null, { status: 200 }, '["new"]');
		replies.post(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}],"service_tier":"priority"}');
		assert.deepEqual((await next).ids, ["new"]);
		assert.equal((await check).pending, undefined);
		assert.equal(readVerifications(cfg)[0].reportedSpeed, "fast");
		assert.deepEqual(cachedCatalog(cfg).ids, ["new"]);
	}
});
