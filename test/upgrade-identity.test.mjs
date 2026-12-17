import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { configId } from "../src/llm/request.mjs";
import { cachedCatalog, readVerifications, saveCatalog, saveVerification } from "../src/models/model-cache.mjs";
import { checkModes } from "../src/models/mode-view.mjs";
import { conversationScope, recallConversation, rememberConversation } from "../src/siri/session.mjs";

const relay = { Provider: "relay", RelayURL: "https://example.org/v1", RelayKey: "sample-key", RelayModel: "super-chat", RelayEffort: "high" };
const custom = {
	Provider: "custom:abc", CustomIds: "abc", Custom_abc_URL: relay.RelayURL, Custom_abc_Key: relay.RelayKey,
	Custom_abc_Model: relay.RelayModel, Custom_abc_Effort: "high",
};
const connection = cfg => configId(cfg, { connectionOnly: true });
const mode = { tools: false, effort: "high", accepted: true, reportedEffort: "high" };
const previous = [{ role: "user", parts: [{ type: "text", text: "原问题" }] }, { role: "assistant", parts: [{ type: "text", text: "原回答" }] }];

// 用旧版相同配置实际生成的摘要。旧账号、模型和会话摘要均未包含自定义 Body。
const legacy = {
	relay: {
		account: "0059c1e521719f42f64345b7abc575054569a7f296bb9cccf27ac3719556c0de",
		scope: "e99d37f6404cc93b6e6819930aa5cf4f682dfb30d84adef1b76097e6375680b5",
	},
	"custom:abc": {
		account: "34ddabb91f857450e91e070ee8ada6c4b33a8dec98432c8a1a46cd1955c30bb2",
		scope: "dbec37cf4dfca877ec02564f3b9cccb91f927aeab42b4c7e553657d1cbf439f8",
	},
};

function restore(cfg, id) {
	surge.reset();
	const { account, scope } = legacy[cfg.provider];
	const t = Date.now();
	const model = "5c972068b33bbad8e23760d4799703f93d0358d4f74d8589af21fa4d276d1750";
	const catalog = JSON.stringify({ ids: [cfg.model], capabilities: {}, t });
	surge.store.set("SiriLLMModelIndex", JSON.stringify([{ id: account, size: catalog.length }]));
	surge.store.set("SiriLLMModels_" + account, catalog);
	surge.store.set("SiriLLMModelChecks", JSON.stringify([false, true].map(tools => ({ ...mode, account, model, tools, t }))));
	if (id) surge.store.set("SiriLLM", JSON.stringify({ connections: [{ provider: cfg.provider, id }] }));
	assert.ok(rememberConversation("old", previous, scope, t));
}

test("升级后移除请求体凭据，不可读回归属不明的旧文字、目录和档位", () => {
	const withAuth = resolveConfig({ ...custom, Custom_abc_Body: '{"auth":{"token":"value"}}' });
	const cfg = resolveConfig(custom);
	restore(withAuth, "93ad7c48e2929ac6a9156f5a47ef6b1d7678f5b1a6fde57b9d0ccb7e78e50b2c");
	for (const next of [cfg, withAuth]) {
		assert.deepEqual(recallConversation("old", conversationScope(next)), []);
		assert.equal(cachedCatalog(next), undefined);
	}
	assert.deepEqual(readVerifications(cfg), []);
	assert.match(checkModes(cfg, false).pending, /待验证/);
	assert.deepEqual(checkModes(withAuth, false), {});
	assert.match(checkModes(withAuth, true).pending, /待验证/);
	assert.ok(saveCatalog(cfg, { ids: ["new"], capabilities: {}, t: Date.now() }));
	assert.ok(rememberConversation("new", previous, conversationScope(cfg)));
	assert.deepEqual(cachedCatalog(cfg).ids, ["new"]);
	assert.deepEqual(recallConversation("new", conversationScope(cfg)), previous);
	assert.equal(cachedCatalog(withAuth), undefined);
	assert.deepEqual(recallConversation("new", conversationScope(withAuth)), []);
});

test("旧普通档位只匹配同一连接的实际请求，移除参数或缺少连接依据后不得放行", () => {
	for (const [args, patch, id] of [
		[relay, { Policy: "proxyA" }, "5ba84cf811a1e034b19f0b8e1c7f69acd23913e34aaeeb643df66cbe6924e43f"],
		[relay, { MaxTokens: "512" }, "4186d973311315b864e670f21e2b6f019541ad37c4f9e6f1360899d4d1a60a10"],
		[custom, { Custom_abc_Body: '{"temperature":0.1}' }, "9e60a7c75090ba98352506fd5e001d69ceeccbf790fa8d0bfe52ef79cfd3fbd4"],
	]) {
		const cfg = resolveConfig({ ...args, ...patch });
		const removed = resolveConfig(args);
		restore(cfg, id);
		assert.equal(connection(cfg), id);
		assert.deepEqual(readVerifications(removed), []);
		assert.deepEqual(checkModes(cfg, false), {});
		assert.match(checkModes(cfg, true).pending, /待验证/);
		surge.store.delete("SiriLLM");
		assert.deepEqual(readVerifications(cfg), []);
		assert.ok(saveVerification(cfg, mode));
		assert.deepEqual(checkModes(cfg, false), {});
		assert.match(checkModes(removed, false).pending, /待验证/);
	}
});

test("内置副本和普通中转保留旧身份，已有新版实测时不读取历史状态", t => {
	const copy = resolveConfig({ ...custom, Custom_abc_Builtin: "openai" });
	assert.equal(conversationScope(copy), "655ea455a1d3aea590f76aa20cb55ce3a261cdae40cc20f7822294d3871d11ee");
	const cfg = resolveConfig(relay);
	restore(cfg, "13bc93bb9b8f957629412a395db52d9e29cd3b0bbadd1e13fed62da03c48a936");
	assert.deepEqual(recallConversation("old", conversationScope(cfg)), previous);
	assert.deepEqual(cachedCatalog(cfg).ids, [cfg.model]);
	assert.deepEqual(checkModes(cfg, false), {});
	assert.ok(saveVerification(cfg, { ...mode, accepted: false }));
	const read = t.mock.method($persistentStore, "read");
	assert.match(checkModes(cfg, false).conflict, /拒绝/);
	assert.equal(read.mock.calls.some(call => call.arguments[0] === "SiriLLM"), false);
});

test("同一次预览不能把旧版档位转给其他连接，也不接受待验证或晚于最近测试的旧回执", () => {
	const cfg = resolveConfig(relay);
	const id = connection(cfg);
	restore(cfg, id);
	const cache = {};
	assert.equal(readVerifications(cfg, cache).length, 1);
	assert.deepEqual(readVerifications({ ...cfg, timeout: cfg.timeout + 1 }, cache), []);
	const t = readVerifications(cfg, cache)[0].t;
	for (const patch of [{ pending: true }, { t: t - 1 }]) {
		const test = { t, ok: true, ms: 1, provider: cfg.provider, model: cfg.model, ...patch };
		surge.store.set("SiriLLM", JSON.stringify({ test, connections: [{ provider: cfg.provider, id }] }));
		assert.deepEqual(readVerifications(cfg), []);
	}
});

test("中转旧版 DeepSeek 同名模型未选档位时连接指纹稳定，不扩大自动参数识别", () => {
	const cfg = resolveConfig({ ...relay, RelayModel: "deepseek-r1", RelayEffort: "" });
	assert.equal(cfg.profile, "openai");
	assert.equal(connection(cfg), "af18b400d242e009ca5cecc347c3cdd3a3905c9a2fbefee8465afe842c557f4c");
	const manual = resolveConfig({ ...relay, RelayModel: "deepseek-r1", RelayEffort: "", RelayProfile: "openai" });
	assert.equal(connection(manual), "e511229c0f385cb0a64f98012903563e4670723eb524d984afa4a4d1e9aa1392");
	assert.notEqual(connection({ ...cfg, effort: "high" }), connection({ ...cfg, profile: "deepseek", effort: "high" }));
});
