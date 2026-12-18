import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { run as account } from "../src/panel/account.mjs";
import { run as request } from "../src/siri/main.mjs";
import { runPanel } from "../src/panel/panel.mjs";
import { clearSettings, loadArgs, persistSettings, readSettings, saveSettings, settingsSnapshot } from "../src/config/settings.mjs";
import { argString, joinDeltas, parseFrames, reply, siriBody, startUpstream } from "./helpers.mjs";
import { getSecret } from "./vault-fixtures.mjs";

const KEY = "SiriLLMSettings";
const saveRaw = value => surge.store.set(KEY, typeof value === "string" ? value : JSON.stringify(value));

test("readSettings：空存储返回空对象，只读取普通字段中的文字", () => {
	surge.reset();
	assert.deepEqual(readSettings(), {});
	saveRaw("");
	assert.deepEqual(readSettings(), {});
	saveRaw({ GrokModel: "grok-4", SystemPrompt: "你好" });
	assert.deepEqual(readSettings(), { GrokModel: "grok-4", SystemPrompt: "你好" });
	saveRaw({ A: "ok", B: 5, C: null, D: { x: 1 }, E: [], F: "" });
	assert.deepEqual(readSettings(), { A: "ok", F: "" });
});

test("设置 JSON 损坏或容器类型错误时不回退到模块密钥，也不覆盖原内容", () => {
	surge.reset();
	globalThis.$argument = argString({ GrokKey: "module-key" });
	for (const garbage of ["not json", "123", "null", "[1,2]", '"text"']) {
		saveRaw(garbage);
		for (const action of [readSettings, loadArgs, saveSettings, clearSettings]) assert.throws(action, /完整备份/);
		assert.equal(surge.store.get(KEY), garbage);
	}
	globalThis.$argument = undefined;
});

test("loadArgs：模块参数在下，面板里保存的在上；保存的空字符串也算数（用来关掉模块参数里开着的项）", () => {
	surge.reset();
	globalThis.$argument = argString({ Provider: "grok", GrokKey: "module-key", ImageProvider: "grok", Timeout: "60" });
	assert.deepEqual(loadArgs(), { Provider: "grok", GrokKey: "module-key", ImageProvider: "grok", Timeout: "60" });
	saveSettings({ set: { Provider: "claude", ImageProvider: "" } });
	assert.deepEqual(loadArgs(), { Provider: "claude", GrokKey: "module-key", ImageProvider: "", Timeout: "60" });
	// 没有模块参数时（比如在脚本编辑器里手动试跑）只有保存的
	globalThis.$argument = undefined;
	assert.deepEqual(loadArgs(), { Provider: "claude", ImageProvider: "" });
	clearSettings();
	assert.deepEqual(loadArgs(), {});
});

test("saveSettings：合并写入、删掉指定项、全部删光后清掉存储；返回保存后的全部设置", () => {
	surge.reset();
	assert.deepEqual(saveSettings({ set: { A: "1", B: "2" } }), { A: "1", B: "2" });
	assert.deepEqual(saveSettings({ set: { B: "3", C: "4" }, remove: ["A"] }), { B: "3", C: "4" });
	assert.deepEqual(readSettings(), { B: "3", C: "4" });
	assert.deepEqual(saveSettings({ remove: ["nope"] }), { B: "3", C: "4" }, "删一个不存在的项不出错");
	assert.deepEqual(saveSettings({ remove: ["B", "C"] }), {});
	assert.equal(surge.store.has(KEY), false, "删光之后不留空对象");
	assert.deepEqual(saveSettings(), {});
	assert.equal(surge.store.has(KEY), false);
});

test("saveSettings：同一项既要写入又要删除时，以删除为准", () => {
	surge.reset();
	assert.deepEqual(saveSettings({ set: { A: "1" }, remove: ["A"] }), {});
});

test("共享连接只合并指定组，删除来源后由同组剩余模型接手，独立参数不变", () => {
	surge.reset();
	globalThis.$argument = undefined;
	const set = { CustomIds: "aaa,bbb,ccc,ddd,eee" };
	for (const id of set.CustomIds.split(",")) {
		set[`Custom_${id}_URL`] = "https://relay.test/v1";
		set[`Custom_${id}_Key`] = "test-key";
		set[`Custom_${id}_Model`] = id;
	}
	set.Custom_bbb_Speed = "fast";
	set.Custom_ccc_Headers = "X-Route: own";
	const record = () => JSON.parse(surge.store.get(KEY));
	persistSettings(settingsSnapshot({ set }), [["Custom_aaa_", "Custom_bbb_", "Custom_ccc_"]]);
	assert.deepEqual(readSettings(), set);
	assert.doesNotMatch(surge.store.get(KEY), /test-key|X-Route/);
	assert.deepEqual(record().references, { Custom_bbb_: "Custom_aaa_", Custom_ccc_: "Custom_aaa_" });
	assert.equal(record().Custom_bbb_URL, undefined);
	assert.equal(getSecret(surge.store, KEY).Custom_ccc_Key, undefined);
	assert.equal(getSecret(surge.store, KEY).Custom_ccc_Headers.value, "X-Route: own");
	assert.equal(record().Custom_ddd_URL, set.Custom_ddd_URL);
	assert.equal(getSecret(surge.store, KEY).Custom_eee_Key.value, "test-key");
	saveSettings({ set: { Timeout: "70" } });
	assert.equal(record().references.Custom_ccc_, "Custom_aaa_");
	saveSettings({ set: { CustomIds: "bbb,ccc,ddd,eee" } });
	assert.deepEqual(record().references, { Custom_ccc_: "Custom_bbb_" });
	assert.equal(getSecret(surge.store, KEY).Custom_bbb_Key.value, "test-key");
	assert.equal(loadArgs().Custom_ccc_URL, set.Custom_aaa_URL);
	assert.equal(loadArgs().Custom_bbb_Speed, "fast");
	assert.throws(() => saveSettings({ set: { Custom_ccc_URL: "https://elsewhere.test" } }), /重新填写密钥/);
	assert.throws(() => saveSettings({ set: { Custom_bbb_URL: "https://elsewhere.test" } }), /重新填写密钥/);
	saveSettings({ set: { Custom_bbb_Key: "different" } });
	assert.equal(loadArgs().Custom_ccc_Key, "different");
	assert.equal(record().references.Custom_ccc_, "Custom_bbb_");
	saveSettings({ set: { Custom_ccc_Key: "independent" } });
	assert.equal(record().references, undefined);
	assert.equal(loadArgs().Custom_bbb_Key, "different");
	assert.equal(loadArgs().Custom_ccc_Key, "independent");
});

test("模块连接按来源读取，保留自定义配置时转交给组内模型", () => {
	surge.reset();
	const set = { CustomIds: "aaa,bbb", Custom_aaa_Model: "foo", Custom_bbb_Model: "bar" };
	const first = { RelayURL: "https://first.test/v1", RelayKey: "first-key" };
	globalThis.$argument = argString(first);
	for (const id of ["aaa", "bbb"]) {
		set[`Custom_${id}_URL`] = first.RelayURL;
		set[`Custom_${id}_Key`] = first.RelayKey;
	}
	persistSettings(settingsSnapshot({ set }), [["Custom_aaa_", "Relay", "Custom_bbb_"]]);
	assert.doesNotMatch(surge.store.get(KEY), /first-key|first\.test/);
	assert.deepEqual(readSettings(), set);
	globalThis.$argument = argString({ RelayURL: "https://second.test/v1", RelayKey: "second-key" });
	assert.equal(loadArgs().Custom_aaa_Key, "second-key");
	assert.equal(loadArgs().Custom_bbb_URL, "https://second.test/v1");
	saveSettings({ set: { RelayURL: "https://new.test/v1", RelayKey: "new-key" } });
	assert.equal(loadArgs().Custom_aaa_URL, "https://new.test/v1");
	assert.equal(loadArgs().Custom_bbb_Key, "new-key");
	assert.equal(JSON.parse(surge.store.get(KEY)).references.Custom_aaa_, "Relay");
	saveSettings({ remove: ["RelayKey", "RelayURL"] });
	assert.equal(loadArgs().Custom_bbb_Key, "second-key");
	assert.equal(loadArgs().Custom_aaa_URL, "https://second.test/v1");
	saveSettings({ set: { RelayURL: "", RelayKey: "" } });
	assert.equal(loadArgs().Custom_aaa_Key, "second-key");
	clearSettings({ keepCustom: true });
	globalThis.$argument = undefined;
	assert.equal(loadArgs().Custom_bbb_Key, "second-key");
	assert.deepEqual(JSON.parse(surge.store.get(KEY)).references, { Custom_bbb_: "Custom_aaa_" });
	clearSettings();
	assert.equal(surge.store.has(KEY), false);
});

test("只接受存在的同品牌单层引用，不展开跨品牌、循环或畸形记录", () => {
	surge.reset();
	globalThis.$argument = argString({ OpenAIKey: "only-for-gpt" });
	const data = { CustomIds: "aaa,bbb", Custom_aaa_Builtin: "openai" };
	for (const references of [
		{ Custom_bbb_: "OpenAI" }, { Custom_aaa_: ["OpenAI"] }, { Custom_aaa_: "Custom_missing_" },
		{ Custom_aaa_: "Custom_bbb_", Custom_bbb_: "Custom_aaa_" }, { OpenAI: "OpenAI", Custom_aaa_: "OpenAI" },
	]) {
		saveRaw({ ...data, references });
		assert.deepEqual(readSettings(), data);
	}
	saveRaw({ ...data, references: { Custom_aaa_: "OpenAI" } });
	assert.equal(loadArgs().Custom_aaa_Key, "only-for-gpt");
	globalThis.$argument = undefined;
});

test("clearSettings：清掉全部保存项，没有保存过时也不出错", () => {
	surge.reset();
	clearSettings();
	saveSettings({ set: { A: "1" } });
	clearSettings();
	assert.deepEqual(readSettings(), {});
});

const messages = text => siriBody([{ type: "text", text }]);
const contentOf = response => joinDeltas(parseFrames(response.body)).json.content;

test("请求脚本读的是合并后的配置：模块参数没配好，面板里保存的设置就能让它跑起来；模块参数里的其余项照常生效", async t => {
	const up = await startUpstream((_, res) => reply(res, { choices: [{ message: { content: "来自面板设置的回答" } }] }));
	t.after(() => up.close());
	surge.reset();
	// 模块参数：选了 Grok 却没填密钥；面板里改成了中转
	const moduleArgs = argString({ Provider: "grok", Timeout: "30", SystemPrompt: "模块里的提示词" });
	setInput({ body: messages("你好"), argument: moduleArgs });
	await request();
	assert.match(contentOf(surge.done[0].response), /还没配置好/);
	assert.equal(up.requests.length, 0);

	saveSettings({ set: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "panel-model", RelayKey: "panel-key" } });
	surge.done.length = 0;
	setInput({ body: messages("你好"), argument: moduleArgs });
	await request();
	assert.equal(contentOf(surge.done[0].response), "来自面板设置的回答");
	assert.equal(up.requests[0].body.model, "panel-model");
	assert.equal(up.requests[0].headers.authorization, "Bearer panel-key");
	assert.ok(up.requests[0].body.messages[0].content.startsWith("模块里的提示词"), "没在面板里改的项，仍然用模块参数");
	// 「最多等待」是共用的预算，发请求时已经用掉了几毫秒，所以是 29 或 30
	assert.ok(surge.calls[0].timeout >= 29 && surge.calls[0].timeout <= 30, `等待时间应该来自模块参数的 30 秒：${surge.calls[0].timeout}`);
});

test("面板里改的系统提示词，下一次 Siri 提问就用上；改回内置（保存空字符串）后，模块参数里的也被盖住", async t => {
	const up = await startUpstream((_, res) => reply(res, { choices: [{ message: { content: "ok" } }] }));
	t.after(() => up.close());
	surge.reset();
	const moduleArgs = argString({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m", SystemPrompt: "模块里的提示词" });
	const ask = async () => {
		surge.done.length = 0;
		setInput({ body: messages("你好"), argument: moduleArgs });
		await request();
		return up.requests.at(-1).body.messages[0].content;
	};
	assert.ok((await ask()).startsWith("模块里的提示词"));
	saveSettings({ set: { SystemPrompt: '面板里的提示词，有"引号"\n和换行' } });
	assert.ok((await ask()).startsWith('面板里的提示词，有"引号"\n和换行'));
	saveSettings({ set: { SystemPrompt: "" } });
	assert.ok((await ask()).startsWith("你是 iPhone 上 Siri 背后的智能助手"), "空字符串表示用内置的");
});

test("账号信息脚本和 Surge 面板脚本也读合并后的配置", async () => {
	surge.reset();
	const moduleArgs = argString({ Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "module-model" });
	saveSettings({ set: { RelayModel: "panel-model", AccountText: "{provider} 用 {model}" } });

	setInput({ url: "https://oauth2-open.qianwen.com/gateway/oauth2/me", argument: moduleArgs });
	await account();
	assert.equal(JSON.parse(surge.done[0].response.body).name, "中转 用 panel-model");

	setInput({ argument: moduleArgs, trigger: "auto-interval" });
	await runPanel();
	assert.match(surge.done[1].content, /对话 {2}中转 · panel-model/);
});
