import assert from "node:assert/strict";
import { fakePng } from "../test/helpers.mjs";
import { surge } from "../test/surge-global.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { configId, parseResponse } from "../src/llm/index.mjs";
import { saveCatalog } from "../src/models/model-cache.mjs";
import * as sessions from "../src/siri/session.mjs";
import { saveSettings } from "../src/config/settings.mjs";
import { recordTest } from "../src/core/state.mjs";
import { buildView } from "../src/web/web-api.mjs";

// 离线运行，使用与单元测试相同的内存存储。
const scope = "bench";
const message = (role, text) => ({ role, parts: [{ type: "text", text }] });
const turns = Array.from({ length: 24 }, (_, i) => message(i % 2 ? "assistant" : "user", "问题与回答".repeat(100)));
const photo = [{ role: "user", parts: [{ type: "image", mime: "image/png", data: Buffer.from(fakePng(256, 256, 1_500_000)).toString("base64") }] }];
const event = "data: " + JSON.stringify({ choices: [{ delta: { content: "你好" } }] }) + "\n\n";
const stream = event.repeat(10000) + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' + "data: [DONE]\n\n";

function measure(label, run, count) {
	const samples = [];
	for (let round = 0; round < 36; round++) {
		const start = performance.now();
		for (let i = 0; i < count; i++) run();
		if (round >= 5) samples.push((performance.now() - start) / count);
	}
	const median = samples.sort((a, b) => a - b)[15];
	console.log(label, median.toFixed(4), "ms");
}

function conversation(label, messages, otherPhoto = false) {
	surge.reset();
	if (otherPhoto) assert.ok(sessions.rememberConversation("photo", photo, scope));
	assert.ok(sessions.rememberConversation("chat", messages, scope));
	measure(label, () => {
		const history = sessions.recallConversation("chat", scope);
		assert.equal(history.length, messages.length);
		assert.ok(sessions.rememberConversation("chat", history, scope));
	}, messages === photo || otherPhoto ? 2 : 100);
	assert.deepEqual(sessions.recallConversation("chat", scope), messages);
	if (otherPhoto) assert.deepEqual(sessions.recallConversation("photo", scope), photo);
}

conversation("文字", turns.slice(0, 2));
conversation("多轮", turns);
conversation("大图", photo);
conversation("其他会话有大图时的文字", turns.slice(0, 2), true);

// 计数与计时分开，避免统计开销改变中位数。
function photoAccess() {
	surge.reset();
	assert.ok(sessions.rememberConversation("photo", photo, scope));
	const { read, write } = $persistentStore;
	let reads = 0, writes = 0;
	try {
		$persistentStore.read = key => {
			if (key === "SiriLLMPhotos") reads++;
			return read(key);
		};
		$persistentStore.write = (data, key) => {
			if (key === "SiriLLMPhotos") writes++;
			return write(data, key);
		};
		const history = sessions.recallConversation("photo", scope);
		assert.deepEqual(history, photo);
		assert.ok(sessions.rememberConversation("photo", [...history, ...turns.slice(0, 2)], scope));
	} finally {
		Object.assign($persistentStore, { read, write });
	}
	console.log("带图会话文字追问，照片存储读取", reads, "次，写入", writes, "次");
}

photoAccess();
measure("SSE 10000 个事件", () => assert.equal(parseResponse(200, stream).text.length, 20000), 3);

surge.reset();
const args = { Provider: "grok", GrokKey: "bench" };
const cfg = resolveConfig(args);
const fingerprint = configId(cfg);
measure("配置指纹", () => assert.equal(configId(cfg), fingerprint), 100);
saveSettings({ set: args });
measure("面板状态", () => assert.ok(buildView().config.ok), 20);
const ids = Array.from({ length: 500 }, (_, i) => i ? "model-" + i : cfg.model);
const capabilities = Object.fromEntries(ids.map(id => [id, { vision: true, tools: true, effort: ["low", "high"] }]));
assert.ok(saveCatalog(cfg, { ids, capabilities, t: Date.now() }));
measure("面板状态（3 个任务共用 500 个模型）", () => assert.equal(buildView().modes.chat.cache.count, 500), 5);

surge.reset();
const accounts = Array.from({ length: 20 }, (_, i) => "cfg" + i);
const settings = { Provider: "custom:cfg0", CustomIds: accounts.join(",") };
for (const id of accounts) {
	const prefix = "Custom_" + id + "_";
	settings[prefix + "URL"] = "https://bench.test/v1";
	settings[prefix + "Model"] = "model-" + id;
	settings[prefix + "Key"] = "bench-" + id;
	const config = resolveConfig({ ...settings, Provider: "custom:" + id });
	assert.ok(config.ok);
	recordTest({ ok: true, ms: 50, provider: config.provider, connectionId: configId(config, { connectionOnly: true }) });
}
saveSettings({ set: settings });
measure("面板状态（20 份已测试的自定义配置）", () => assert.equal(buildView().testedProviders.length, 20), 5);
