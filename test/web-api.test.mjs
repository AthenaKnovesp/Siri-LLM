import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { bytesToBase64 } from "../src/core/bytes.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "../src/features/compose.mjs";
import { DEFAULT_VISION_PROMPT } from "../src/features/vision.mjs";
import { TIMEOUT, defaultSystemPrompt, resolveConfig, resolveImageConfig } from "../src/config/config.mjs";
import { OAUTH_HOST, PANEL_PATH } from "../src/core/constants.mjs";
import { isEnabled } from "../src/features/features.mjs";
import { MAX_IMAGE_BYTES } from "../src/features/image.mjs";
import { configId } from "../src/llm/index.mjs";
import { cachedCatalog, readVerifications, saveCatalog, saveVerification } from "../src/models/model-cache.mjs";
import { loadArgs, readSettings } from "../src/config/settings.mjs";
import { readImageTests, readState } from "../src/core/state.mjs";
import { matchingTest } from "../src/models/test-model.mjs";
import { describeTest } from "../src/panel/panel.mjs";
import { imageConnectionId } from "../src/web/api-common.mjs";
import { ACTION_NAMES, ApiError, buildView, handleApi } from "../src/web/web-api.mjs";
import { issueToken } from "../src/security/web-auth.mjs";
import { run } from "../src/web/web.mjs";
import { argString, fakePng, reply, startFakeProvider, startUpstream, stubHttp } from "./helpers.mjs";

/** 调一次面板接口；body 是对象时先转成 JSON 文本 */
const api = (action, body) => handleApi(action, body === undefined ? undefined : JSON.stringify(body));
/** 设置「模块参数」（相当于用户在 Surge 里填的） */
const moduleArgs = args => {
	globalThis.$argument = argString(args);
};
const fresh = args => {
	surge.reset();
	moduleArgs(args);
};

// 保留对本机测试记录及配置指纹的验证。网页概览不再接收这些历史结果。
const latestTest = () => matchingTest(resolveConfig(loadArgs()), readState().test);

const rejects = (promise, status, pattern) =>
	assert.rejects(promise, error => {
		assert.ok(error instanceof ApiError, `应该是 ApiError：${error}`);
		assert.equal(error.status, status);
		assert.match(error.message, pattern);
		return true;
	});

test("凭证加密诊断只读取安装状态，未初始化和迁移中不标为已启用", () => {
	fresh({});
	const name = "SiriLLMStorageKey";
	const ready = JSON.parse(surge.store.get(name));
	for (const record of [undefined, { ...ready, ready: false }, ready]) {
		if (record) surge.store.set(name, JSON.stringify(record));
		else surge.store.delete(name);
		const before = new Map(surge.store);
		const state = buildView();
		assert.equal(state.diagnostics.encryptionReady, record === ready);
		assert.ok(!JSON.stringify(state).includes(ready.key));
		assert.deepEqual(surge.store, before);
	}
});

test("state：值来自模块参数，密钥只给「有没有填」和遮住的样子（太短的连样子也不给）", async () => {
	fresh({ Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890abcdef", GrokKey: "short", ImageProvider: "grok", Timeout: "45" });
	const view = await api("state");
	assert.equal(view.ok, true);
	assert.equal(view.values.Provider, "deepseek");
	assert.equal(view.values.ImageProvider, "grok");
	assert.equal(view.values.Timeout, "45");
	assert.equal(view.values.DeepSeekModel, "deepseek-flash", "模块参数没给的项显示默认值");
	assert.deepEqual(view.secrets.DeepSeekKey, { hint: "" });
	assert.deepEqual(view.secrets.GrokKey, { hint: "" });
	assert.equal(view.secrets.ClaudeKey, null);
	assert.ok(!("DeepSeekKey" in view.values), "密钥不在普通设置值里");
	assert.ok(!JSON.stringify(view).includes("1234567890abcdef"), "密钥不会出现在响应里");
	assert.ok(!JSON.stringify(view).includes('"short"'));
	assert.deepEqual(view.saved, []);
	assert.deepEqual(view.limits, { timeout: TIMEOUT, custom: 20 });
	assert.deepEqual(view.builtin, { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT });
	assert.equal(view.values.ComposePrompt, "", "创作提示词默认留空，用内置的");
	assert.notEqual(view.builtin.plain, view.builtin.draw);
});

test("state：服务商清单包含每家的默认模型、能不能画图、能不能查余额", async () => {
	fresh({});
	const { providers } = await api("state");
	assert.deepEqual(
		providers.map(item => item.id),
		["grok", "claude", "openai", "gemini", "deepseek", "relay"],
	);
	const by = id => providers.find(item => item.id === id);
	assert.deepEqual(by("grok"), { id: "grok", label: "Grok", arg: "Grok", model: "grok-4.7", format: "openai", relay: false, balance: false, image: { model: "grok-imagine-image-2.0" } });
	assert.equal(by("claude").format, "anthropic");
	assert.equal(by("deepseek").balance, true);
	assert.equal(by("deepseek").image, null);
	assert.equal(by("claude").image, null);
	assert.equal(by("relay").relay, true);
	assert.equal(by("relay").model, "");
	assert.equal(by("relay").image.model, "");
});

test("state：同品牌副本按任务读取独立配置", async () => {
	fresh({ Provider: "openai", OpenAIKey: "original-key" });
	const set = {
		OpenAIEffort: "low", OpenAISpeed: "original", OpenAIImageModel: "image-a",
		CustomIds: "abc", Custom_abc_Builtin: "openai", Custom_abc_Key: "second-secret",
		Custom_abc_Effort: "high", Custom_abc_Speed: "fast", Custom_abc_ImageModel: "image-b", ComposeProvider: "custom:abc",
	};
	await api("save", { set });
	const view = await api("state");
	for (const [name, value] of Object.entries(set)) {
		if (name !== "Custom_abc_Key") assert.equal(view.values[name], value, name);
	}
	assert.equal(view.providers.find(item => item.id === "openai").label, "GPT");
	assert.equal(view.values.ClaudeSpeed, "");
	assert.ok(!("ClaudeImageModel" in view.values));
	assert.ok(!JSON.stringify(view).includes("second-secret"));
	assert.equal(view.modes.chat.preview.effort, "low");
	assert.deepEqual(view.modes.compose.preview, { format: "responses", tools: false, selectedEffort: "high", selectedSpeed: "fast", effort: "high", speed: "fast" });
});

test("旧配置名称不参与显示或保存，原有任务绑定和模型仍然生效", async () => {
	fresh({ Provider: "openai", OpenAIKey: "original-key" });
	const names = { OpenAIName: "旧主账号", Custom_abc_Name: "旧写作" };
	const settings = {
		...names, ComposeProvider: "custom:abc", CustomIds: "abc", Custom_abc_Template: "relay",
		Custom_abc_URL: "https://relay.test/v1", Custom_abc_Model: "writer",
	};
	surge.store.set("SiriLLMSettings", JSON.stringify(settings));
	const view = await api("state");
	assert.equal(view.modes.chat.label, "GPT");
	assert.deepEqual([view.modes.compose.label, view.modes.compose.model], ["中转", "writer"]);
	assert.ok(!view.customFields.includes("Name"));
	for (const name of Object.keys(names)) {
		assert.ok(!(name in view.values) && !view.saved.includes(name));
		await rejects(api("save", { set: { [name]: "新名称", Provider: "grok" } }), 400, /不认识的设置项/);
	}
	assert.deepEqual(readSettings(), settings);
});

test("中转名称只用于中转供应商，不能给官方副本或其他模板改名", async () => {
	fresh({});
	const set = {
		Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "chat", RelayDisplayName: "对话线路",
		ComposeProvider: "custom:abc", CustomIds: "abc", Custom_abc_Template: "relay", Custom_abc_DisplayName: "写作线路",
		Custom_abc_URL: "https://relay.test/v1", Custom_abc_Model: "writer",
	};
	const view = await api("save", { set });
	assert.equal(view.modes.chat.label, "对话线路");
	assert.equal(view.modes.compose.label, "写作线路");
	for (const change of [{ Custom_abc_Template: "openrouter" }, { Custom_abc_Builtin: "openai" }]) {
		await rejects(api("save", { set: change }), 400, /中转名称/);
	}
	assert.deepEqual(readSettings(), set);
});

test("共用连接的中转单独改名后不再跟随原供应商更换密钥", async () => {
	fresh({});
	await api("save", { set: {
		RelayDisplayName: "原线路", RelayURL: "https://relay.test/v1", RelayKey: "first", RelayModel: "chat",
		CustomIds: "abc", Custom_abc_Template: "relay", Custom_abc_DisplayName: "原线路",
		Custom_abc_URL: "https://relay.test/v1", Custom_abc_Key: "first", Custom_abc_Model: "writer",
	} });
	assert.equal(JSON.parse(surge.store.get("SiriLLMSettings")).references.Custom_abc_, "Relay");
	await api("save", { set: { Custom_abc_DisplayName: "独立线路" } });
	await api("save", { set: { RelayKey: "second" } });
	assert.equal(loadArgs().RelayKey, "second");
	assert.equal(loadArgs().Custom_abc_Key, "first");
});

test("新增模型：草稿沿用已保存的连接，保存后可解析凭据和新型号，面板只返回脱敏地址", async () => {
	fresh({});
	const original = {
		Provider: "relay", RelayURL: "https://relay-private.test/tenant", RelayKey: "secret-relay", RelayModel: "chat",
		CustomIds: "abc", Custom_abc_URL: "https://relay-other.test/tenant", Custom_abc_Key: "secret-other", Custom_abc_Model: "old",
		Custom_abc_Headers: "X-Project: secret-header", Custom_abc_Body: '{"model":"old","access_token":"secret-body","temperature":0.5}',
	};
	const initial = await api("save", { set: original });
	const set = {
		CustomIds: "abc,one,two", Custom_one_From: "relay", Custom_one_Model: "writer",
		Custom_two_From: "custom:abc", Custom_two_Model: "reader",
	};
	const draft = await api("model-capabilities", { values: set, editingProvider: "custom:two", cacheOnly: true });
	assert.equal(draft.model, "reader");
	assert.deepEqual(readSettings(), original);
	const saved = await api("save", { set, panel: true });
	const state = await api("state");
	for (const view of [initial, draft, saved, state]) {
		assert.doesNotMatch(JSON.stringify(view), /relay-private|relay-other|tenant|secret-(?:relay|other|header|body)/);
		assert.match(view.addresses.relay, /r\*{3}/);
		assert.notEqual(view.addresses.relay, view.addresses["custom:abc"]);
		if (view !== initial) {
			assert.equal(view.addresses["custom:one"], view.addresses.relay);
			assert.equal(view.addresses["custom:two"], view.addresses["custom:abc"]);
		}
	}
	assert.deepEqual(readSettings(), {
		...original, CustomIds: set.CustomIds,
		Custom_one_Model: "writer", Custom_one_URL: original.RelayURL, Custom_one_Key: original.RelayKey,
		Custom_two_Model: "reader", Custom_two_URL: original.Custom_abc_URL, Custom_two_Key: original.Custom_abc_Key,
		Custom_two_Headers: original.Custom_abc_Headers, Custom_two_Body: '{"access_token":"secret-body","temperature":0.5}',
	});
});

test("连接引用按界面品牌隔离，旧模板和等价地址合并后批量测试摘要不变", async () => {
	fresh({});
	const set = { CustomIds: "aaa,bbb,ccc" };
	for (const id of set.CustomIds.split(",")) {
		set[`Custom_${id}_Model`] = id;
		set[`Custom_${id}_URL`] = id === "aaa" ? "https://relay.test" : "https://relay.test/v1/";
		set[`Custom_${id}_Key`] = "shared-key";
	}
	set.Custom_bbb_Template = "blank-openai";
	set.Custom_ccc_Format = "anthropic";
	const saved = await api("save", { set });
	assert.deepEqual(JSON.parse(surge.store.get("SiriLLMSettings")).references, { Custom_bbb_: "Custom_aaa_" });
	assert.equal(saved.testRevision, buildView().testRevision);
	await api("save", { set: { Custom_aaa_Key: "changed" } });
	assert.equal(loadArgs().Custom_bbb_Key, "changed");
	assert.equal(loadArgs().Custom_ccc_Key, "shared-key");
});

for (const format of ["gemini", "azure"]) {
	test(`${format}：连接分组只合并等价地址，保存前后请求目标一致，改址使旧批次失效`, async t => {
		fresh({});
		const root = "https://example.test";
		const set = { CustomIds: "one,two,three" };
		const equivalent = format === "gemini" ? "/v1beta/" : "/openai/v1";
		for (const [id, path] of [["one", ""], ["two", "/v1"], ["three", equivalent]]) {
			set[`Custom_${id}_Format`] = format;
			set[`Custom_${id}_Model`] = id;
			set[`Custom_${id}_URL`] = root + path;
			set[`Custom_${id}_Key`] = "shared-key";
		}
		const body = format === "gemini" ? { candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] }
			: { choices: [{ message: { content: "pong" } }] };
		const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify(body)));
		const check = async values => {
			for (const id of set.CustomIds.split(",")) {
				const result = await api("test", { values, editingProvider: "custom:" + id });
				assert.equal(result.ok, true, result.error);
				const base = root + (id === "two" ? "/v1" : format === "gemini" ? "/v1beta" : "");
				const path = format === "gemini" ? `/models/${id}:generateContent` : `/openai/deployments/${id}/chat/completions?api-version=2024-10-21`;
				assert.equal(requests.at(-1).url, base + path);
			}
		};
		await check(set);
		const saved = await api("save", { set, panel: true });
		await check();
		assert.notEqual(saved.addresses["custom:one"], saved.addresses["custom:two"]);
		assert.equal(saved.addresses["custom:one"], saved.addresses["custom:three"]);
		assert.deepEqual(JSON.parse(surge.store.get("SiriLLMSettings")).references, { Custom_three_: "Custom_one_" });
		assert.equal(saved.testRevision, (await api("state")).testRevision);
		await api("save", { set: { Custom_two_URL: root } });
		assert.equal((await api("test", { batch: saved.testRevision, temporary: true })).changed, true);
		assert.equal(requests.length, 6);
	});
}

test("Azure：保留名为 openai 的主机和各连接的 api-version", async t => {
	fresh({ RelayFormat: "AZURE" });
	const set = {
		RelayURL: "https://openai", RelayModel: "model", RelayKey: "shared-key",
		CustomIds: "one", Custom_one_Template: "relay", Custom_one_Format: "azure",
		Custom_one_URL: "https://openai/openai?api-version=other", Custom_one_Model: "model", Custom_one_Key: "shared-key",
	};
	const saved = await api("save", { set });
	assert.notEqual(saved.addresses.relay, saved.addresses["custom:one"]);
	const requests = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	for (const editingProvider of ["relay", "custom:one"]) assert.equal((await api("test", { editingProvider })).ok, true);
	assert.deepEqual(requests.map(r => r.url), ["2024-10-21", "other"].map(version => "https://openai/openai/deployments/model/chat/completions?api-version=" + version));
});

test("免密连接新增模型与整组改址可一起保存，不携带原站凭据", async () => {
	fresh({});
	await api("save", { set: { CustomIds: "aaa", Custom_aaa_URL: "https://old.test", Custom_aaa_Model: "a" } });
	const url = "https://new.test/v1";
	const set = { CustomIds: "aaa,bbb", Custom_aaa_URL: url, Custom_bbb_From: "custom:aaa", Custom_bbb_URL: url, Custom_bbb_Model: "b" };
	await api("save", { set });
	assert.equal(loadArgs().Custom_bbb_URL, url);
	assert.equal(loadArgs().Custom_bbb_Key, undefined);
	assert.deepEqual(JSON.parse(surge.store.get("SiriLLMSettings")).references, { Custom_bbb_: "Custom_aaa_" });
});

test("新增模型：草稿和保存均拒绝无效来源、已有目标、跨站及更换品牌，失败不写入", async () => {
	fresh({});
	const original = {
		RelayURL: "https://relay-private.test/v1", RelayKey: "secret-relay", RelayModel: "chat",
		CustomIds: "old", Custom_old_URL: "https://other.test", Custom_old_Key: "secret-old", Custom_old_Model: "existing",
	};
	await api("save", { set: original });
	const copy = { CustomIds: "old,new", Custom_new_From: "relay", Custom_new_Model: "writer" };
	for (const set of [
		{ ...copy, Custom_new_From: "custom:missing" }, { ...copy, Custom_new_From: ["relay"] },
		{ ...copy, CustomIds: "old" }, { CustomIds: "old", Custom_old_From: "relay" },
		{ ...copy, Custom_new_URL: "https://other.test/v1" }, { ...copy, Custom_new_Builtin: "openai" },
	]) {
		await rejects(api("model-capabilities", { values: set, cacheOnly: true }), 400, /连接|地址/);
		await rejects(api("save", { set }), 400, /连接|地址/);
		assert.deepEqual(readSettings(), original);
	}
});

test("save：内置副本只允许 GPT 手动指定两种官方格式，自定义服务商不受影响", async () => {
	fresh({});
	const save = (builtin, format) => api("save", { set: { CustomIds: "abc", Custom_abc_Builtin: builtin, Custom_abc_Format: format } });
	for (const [brand, format] of [["claude", "anthropic"], ["gemini", "openai"], ["openai", "azure"]]) {
		await assert.rejects(save(brand, format), { providerId: "custom:abc", message: /接口格式/ });
	}
	assert.deepEqual(readSettings(), {});
	await save("deepseek", "");
	await assert.rejects(api("save", { set: { ImageProvider: "custom:abc" } }), { providerId: "custom:abc", task: "image", message: /不支持绘图/ });
	await assert.rejects(api("save", { set: { Custom_abc_ImageModel: "image" } }), { providerId: "custom:abc", message: /不支持绘图/ });
	await assert.rejects(api("save", { set: { Custom_abc_Format: "responses" } }), { providerId: "custom:abc", message: /接口格式/ });
	for (const [brand, format] of [["claude", ""], ["openai", ""], ["openai", "openai"], ["openai", "responses"], ["", "anthropic"]]) {
		assert.equal((await save(brand, format)).values.Custom_abc_Format, format);
	}
});

test("save：关闭对话后独立分配绘图，重新开启对话时校验绘图工具兼容性", async () => {
	fresh({ Provider: "deepseek", DeepSeekKey: "key", DeepSeekEffort: "high", GrokKey: "draw-key", EnableChat: "0" });
	const save = set => api("save", { set });
	const view = await save({ ImageProvider: "grok" });
	assert.equal(view.config.image.ok, true);
	assert.equal(view.values.ImageProvider, "grok");
	assert.equal(view.modes.chat.preview.tools, false);
	const caps = await api("model-capabilities", { editingProvider: "deepseek", cacheOnly: true });
	assert.equal(caps.preview.tools, false);
	assert.equal(caps.conflict, undefined);
	await assert.rejects(save({ EnableChat: "1" }), { task: "chat", message: /绘图/ });
	assert.equal(readSettings().ImageProvider, "grok");
	assert.equal((await save({ EnableChat: "1", ImageProvider: "" })).values.EnableChat, "1");
});

test("save：未分配的服务商按无工具连接校验，未填密钥可以先保存；旧冲突不阻碍修改其他服务商", async () => {
	fresh({ Provider: "grok", GrokKey: "grok-key", GrokSpeed: "fast", ImageProvider: "grok" });
	const save = set => api("save", { set });
	assert.equal((await save({ DeepSeekSpeed: "fast" })).values.DeepSeekSpeed, "fast");
	await assert.rejects(save({ DeepSeekKey: "new-key" }), { providerId: "deepseek", task: undefined, message: /fast/ });
	assert.equal(readSettings().DeepSeekKey, undefined);
	await save({ DeepSeekKey: "new-key", DeepSeekSpeed: "original", DeepSeekEffort: "high" });
	await save({ VisionProvider: "deepseek", ClaudeKey: "other", ClaudeEffort: "low" });
	await assert.rejects(save({ Provider: "deepseek" }), { providerId: "deepseek", task: "chat", message: /绘图/ });
	await assert.rejects(save({ CustomIds: "abc", Custom_abc_Builtin: "claude", Custom_abc_Key: "third", Custom_abc_Effort: "minimal" }), { providerId: "custom:abc", task: undefined });
});

test("save：HTTP 错误只回传冲突服务商和受影响任务，未分配时省略任务", async () => {
	fresh({});
	const post = async set => {
		setInput({ url: `https://${OAUTH_HOST}${PANEL_PATH}api/save`, headers: { "x-siri-token": issueToken() }, body: { set } });
		await run();
		const { response } = surge.done.at(-1);
		assert.equal(response.status, 400);
		return JSON.parse(response.body);
	};
	const values = { ClaudeEffort: "minimal", ClaudeKey: "secret" };
	const idle = await post(values);
	assert.match(idle.error, /Minimal/);
	assert.deepEqual(idle, { ok: false, error: idle.error, providerId: "claude" });
	const inUse = await post({ ...values, ComposeProvider: "claude" });
	assert.match(inUse.error, /写作.*Minimal/);
	assert.deepEqual(inUse, { ...idle, error: inUse.error, task: "compose" });
	assert.deepEqual(readSettings(), {});
});

test("models、model-capabilities 和 test：编辑同品牌另一份配置时沿用其官方地址和默认模型，保留原分配", async t => {
	fresh({ Provider: "openai", OpenAIKey: "primary", OpenAIModel: "daily" });
	const values = {
		Provider: "custom:abc", CustomIds: "abc", Custom_abc_Builtin: "openai",
		Custom_abc_Key: "second", Custom_abc_Effort: "high", Custom_abc_Speed: "fast", Custom_abc_URL: "https://other.test/v1",
	};
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"gpt-6-luna"}]}'));
	const posts = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}'));
	assert.deepEqual((await api("models", { values })).models, ["gpt-6-luna"]);
	assert.equal(gets[0].url, "https://api.openai.com/v1/models");
	assert.equal(gets[0].headers.Authorization, "Bearer second");
	const caps = await api("model-capabilities", { values });
	assert.deepEqual([caps.model, caps.format, caps.preview.effort, caps.preview.speed], ["gpt-6-luna", "responses", "high", "fast"]);
	assert.equal(gets.length, 1);
	assert.equal((await api("test", { values })).reply, "ok");
	assert.equal(posts[0].url, "https://api.openai.com/v1/responses");
	assert.equal(posts[0].headers.Authorization, "Bearer second");
	const body = JSON.parse(posts[0].body);
	assert.deepEqual([body.model, body.reasoning.effort, body.service_tier], ["gpt-6-luna", "high", "fast"]);
	assert.equal((await api("models", { values: { ...values, ImageProvider: "custom:abc" }, target: "image", force: true })).ok, true);
	assert.equal(gets[1].headers.Authorization, "Bearer second");
	assert.equal(buildView().values.Provider, "openai");
	assert.deepEqual(readSettings(), {});
});

test("state：别名和大小写规范成面板下拉里的写法；没有模块参数时有合理的默认", async () => {
	fresh({ Provider: "XAI", ImageProvider: "OpenAI", RelayFormat: "Claude" });
	const view = await api("state");
	assert.equal(view.values.Provider, "grok");
	assert.equal(view.values.ImageProvider, "openai");
	assert.equal(view.values.RelayFormat, "anthropic");

	surge.reset();
	globalThis.$argument = undefined;
	const empty = await api("state");
	assert.equal(empty.values.Provider, "grok");
	assert.equal(empty.values.RelayFormat, "openai");
	assert.equal(empty.values.Timeout, "60");
	assert.equal(empty.values.AccountText, "{model} · {balance}");
	assert.equal(empty.values.LogLevel, "WARN");
});

test("state：配置不完整时给出原因，原因里没有模块参数名的括号，账号名显示简短原因", async () => {
	fresh({ Provider: "grok" });
	const view = await api("state");
	assert.equal(view.config.ok, false);
	assert.equal(view.config.error, "Grok 的密钥没填。");
	assert.equal(view.config.label, "Grok");
	assert.equal(view.status.accountName, "Grok · 缺少密钥");
	assert.equal(view.status.balanceSupported, false);

	fresh({ Provider: "relay" });
	assert.equal((await api("state")).config.error, "中转地址没填，或不是以 http:// 或 https:// 开头。");
	fresh({ Provider: "relay", RelayURL: "https://a.com/v1" });
	assert.equal((await api("state")).config.error, "中转 的模型名称没填。");
});

test("state：绘图配置的问题单独说明，不受对话配置是否完整的影响", async () => {
	fresh({ Provider: "grok", ImageProvider: "openai" });
	let view = await api("state");
	assert.equal(view.config.ok, false);
	assert.deepEqual(view.config.image, { ok: false, error: "GPT 的密钥没填，画图要用它。" });

	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl", ImageProvider: "grok" });
	view = await api("state");
	assert.deepEqual(view.config.image, { ok: true, label: "Grok", model: "grok-imagine-image-2.0" });

	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl" });
	assert.equal((await api("state")).config.image, null);
});

test("临时测试标记只接受布尔值，错误输入不会发送请求", async () => {
	fresh({ Provider: "openai", OpenAIKey: "test", ImageProvider: "openai" });
	for (const action of ["test", "draw"]) await rejects(api(action, { temporary: "false" }), 400, /布尔值/);
	for (const body of [{ chatPassed: true }, { temporary: true, capability: "context", chatPassed: "false" }, { temporary: true, capability: "vision", chatPassed: true }]) {
		await rejects(api("test", body), 400, /普通对话/);
	}
	assert.equal(surge.calls.length, 0);
});

test("state：匹配的历史失败保留在本机，不回显到网页概览", async () => {
	fresh({ Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "m" });
	const T = new Date("2026-11-05T03:12:00").getTime();
	const id = configId(resolveConfig(loadArgs()));
	surge.store.set("SiriLLM", JSON.stringify({ ok: 3, fail: 1, test: { ok: false, t: T, ms: 800, provider: "relay", model: "m", configId: id, error: "超时" } }));
	const { status } = await api("state");
	assert.equal(describeTest(latestTest()), "失败 · 11-05 03:12 · 0.8 秒 · 超时");
	assert.deepEqual(Object.keys(status).sort(), ["accountName", "balance", "balanceSupported", "lastAccount"], "请求和累计次数改由 stats / history 给，状态里不再重复");

	moduleArgs({ Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "other-model" });
	assert.equal(latestTest(), null, "更换模型后测试失效");
	moduleArgs({ Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "m" });
	surge.store.set("SiriLLM", JSON.stringify({ test: { ok: true, t: T, ms: 800, provider: "relay", model: "m" } }));
	assert.equal(latestTest(), null, "没有配置指纹的旧结果不作为当前配置的测试结果");
});

test("state：供应商的通过记录只用于供应商，任务不能继承", async () => {
	const args = { Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "m", RelayKey: "test" };
	fresh(args);
	const id = configId(resolveConfig(args), { connectionOnly: true });
	surge.store.set("SiriLLM", JSON.stringify({ connections: [{ provider: "relay", id }] }));
	const view = await api("state");
	assert.deepEqual(view.testedProviders, ["relay"]);
	moduleArgs({ ...args, ComposeModel: "other", VisionSpeed: "fast" });
	assert.deepEqual((await api("state")).testedProviders, ["relay"]);
	moduleArgs({ ...args, RelayKey: "new" });
	assert.deepEqual((await api("state")).testedProviders, []);
});

test("state：账号响应只给出名称和时间，旧版缺失或记录损坏时不冒充预览值", async () => {
	fresh({ Provider: "openai", OpenAIKey: "test" });
	const t = new Date("2026-12-16T10:04:57").getTime();
	for (const lastAccount of [undefined, null, { name: " ", t }, { name: {}, t }, { name: "旧名", t: "昨天" }, { name: "旧名", t: 0 }, { name: "旧名", t: Number.MAX_SAFE_INTEGER }]) {
		surge.store.set("SiriLLM", JSON.stringify({ lastAccount }));
		assert.equal((await api("state")).status.lastAccount, null);
	}
	surge.store.set("SiriLLM", JSON.stringify({ lastAccount: { name: "旧名", t, extra: "不要传到页面" } }));
	const { status } = await api("state");
	assert.equal(status.accountName, "gpt-6-luna");
	assert.deepEqual(status.lastAccount, { name: "旧名", when: "12-16 10:04:57" });
});

test("state：version 没打包时是空字符串（面板显示「开发版」）；打包后由 esbuild 换成 package.json 里的版本号", async () => {
	fresh({});
	assert.equal((await api("state")).version, "");
});

test("save：写入后立刻生效；多次保存合并；返回最新的面板信息；已保存的密钥不会被返回", async () => {
	fresh({ Provider: "grok", GrokKey: "module-grok-key-123456" });
	let view = await api("save", { set: { Provider: "claude", ClaudeKey: "sk-ant-secret-0123456789", ClaudeModel: "claude-opus-5-5", SystemPrompt: '你是"小助手"\n回答要短' } });
	assert.equal(view.ok, true);
	assert.equal(view.values.Provider, "claude");
	assert.equal(view.values.ClaudeModel, "claude-opus-5-5");
	assert.equal(view.values.SystemPrompt, '你是"小助手"\n回答要短');
	assert.deepEqual(view.secrets.ClaudeKey, { hint: "" });
	assert.equal(view.config.ok, true);
	assert.equal(view.config.model, "claude-opus-5-5");
	assert.deepEqual([...view.saved].sort(), ["ClaudeKey", "ClaudeModel", "Provider", "SystemPrompt"]);
	assert.ok(!JSON.stringify(view).includes("sk-ant-secret"));
	assert.ok(!JSON.stringify(view).includes("module-grok-key"));

	view = await api("save", { set: { Timeout: "90" } });
	assert.equal(view.values.Timeout, "90");
	assert.equal(view.values.Provider, "claude", "之前保存的还在");
	assert.equal(view.saved.length, 5);
	assert.equal(readSettings().ClaudeKey, "sk-ant-secret-0123456789", "密钥存下来了，只是不会发回面板");
});

test("save：校验时整批拒绝，一项都不保存；错误说明列出每一项", async () => {
	fresh({ Provider: "grok" });
	await api("save", { set: { GrokModel: "grok-3" } });
	await rejects(api("save", { set: { GrokModel: "grok-4", Timeout: "5", GrokKey: "有 空格", Nope: "x" } }), 400, /最多等待的秒数要填 10 到 110[\s\S]*Grok 的密钥里有空格或中文[\s\S]*不认识的设置项：Nope/);
	assert.deepEqual(readSettings(), { GrokModel: "grok-3" }, "已有的保存不受影响");
	await rejects(api("save", { set: "oops" }), 400, /提交的内容格式不对/);
	await rejects(api("save", { set: ["a"] }), 400, /提交的内容格式不对/);
});

test("save：remove 删掉保存项，这一项重新用模块参数；remove 不是数组或含未知名称时拒绝", async () => {
	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl", GrokModel: "module-model" });
	await api("save", { set: { GrokModel: "panel-model", Timeout: "80" } });
	assert.equal((await api("state")).values.GrokModel, "panel-model");
	const view = await api("save", { remove: ["GrokModel"] });
	assert.equal(view.values.GrokModel, "module-model");
	assert.equal(view.values.Timeout, "80");
	assert.deepEqual(view.saved, ["Timeout"]);
	await rejects(api("save", { remove: ["Nope"] }), 400, /要恢复的设置项不对/);
	await rejects(api("save", { remove: "GrokModel" }), 400, /要恢复的设置项不对/);
	await rejects(api("save", { remove: [["GrokModel"]] }), 400, /要恢复的设置项不对/);
	await rejects(api("save", { remove: ["toString"] }), 400, /要恢复的设置项不对/);
	assert.deepEqual(readSettings(), { Timeout: "80" });
});

test("save：保存的空字符串盖住模块参数（关掉绘图、改回内置提示词）；密钥保存空字符串就是清除", async () => {
	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl", ImageProvider: "grok", SystemPrompt: "模块提示词" });
	assert.equal((await api("state")).config.image.ok, true);
	const view = await api("save", { set: { ImageProvider: "", SystemPrompt: "", GrokKey: "" } });
	assert.equal(view.values.ImageProvider, "");
	assert.equal(view.config.image, null);
	assert.equal(view.values.SystemPrompt, "");
	assert.equal(view.secrets.GrokKey, null);
	assert.equal(view.config.ok, false);
	assert.equal(view.config.error, "Grok 的密钥没填。");
});

test("save：保存时把值整理成规范写法（别名、补 /v1、去 Bearer）", async () => {
	fresh({});
	await api("save", { set: { Provider: "xai", RelayURL: " https://example.com ", RelayFormat: "Claude", GrokKey: "Bearer xai-abcdefghijkl" } });
	assert.deepEqual(readSettings(), { Provider: "grok", RelayURL: "https://example.com/v1", RelayFormat: "anthropic", GrokKey: "xai-abcdefghijkl" });
});

/** 一个假的 OpenAI 兼容服务，记录收到的对话请求 */
async function chatServer(t, content = "pong 的回答") {
	const up = await startFakeProvider({ chat: () => ({ body: { choices: [{ message: { content } }] } }) });
	t.after(() => up.close());
	return up;
}

test("test：用草稿里的设置问一句，不保存；带上系统提示词和当前时间；结果记下来（保存同样的设置后能看到）", async t => {
	const up = await chatServer(t, "你好，我是测试里的模型。");
	fresh({ Provider: "grok" });
	const draft = { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "draft-model", RelayKey: "draft-key", SystemPrompt: "你是测试助手" };
	const result = await api("test", { values: draft, prompt: "你好吗" });
	assert.equal(result.ok, true);
	assert.equal(result.label, "中转");
	assert.equal(result.model, "draft-model");
	assert.equal(result.reply, "你好，我是测试里的模型。");
	assert.ok(result.ms >= 0 && result.ms < 5000);

	const sent = up.requests[0];
	assert.equal(sent.headers.authorization, "Bearer draft-key");
	assert.equal(sent.body.model, "draft-model");
	assert.ok(sent.body.messages[0].content.startsWith("你是测试助手\n\n当前时间："), "系统提示词后面附着当前时间");
	assert.deepEqual(sent.body.messages[1], { role: "user", content: "你好吗" });
	assert.deepEqual(readSettings(), {}, "测试不会保存草稿");

	assert.deepEqual((await api("state")).testedProviders, [], "保存的配置和测的不一样，不显示这次测试");
	await api("save", { set: draft });
	const { testedProviders } = await api("state");
	assert.deepEqual(testedProviders, ["relay"]);
	assert.match(describeTest(latestTest()), /^成功 · \d\d-\d\d \d\d:\d\d · \d+\.\d 秒$/);
	assert.ok(!JSON.stringify(readState()).includes("你好，我是测试里的模型"), "模型的回答不存进状态");
});

test("test：不写问题就问「只回复：pong」；问题太长会截断；只有空白也当没写", async t => {
	const up = await chatServer(t);
	fresh({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m" });
	await api("test", {});
	await api("test", { prompt: "   " });
	await api("test", { prompt: "长".repeat(5000) });
	const asked = up.requests.map(request => request.body.messages.at(-1).content);
	assert.equal(asked[0], "只回复：pong");
	assert.equal(asked[1], "只回复：pong");
	assert.equal(asked[2].length, 2000);
});

test("任务候选只包含当前配置测试通过的供应商，草稿、保存和失败复测互不串用", async t => {
	fresh({ Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "daily", RelayEffort: "low", GrokKey: "grok", ImageProvider: "grok" });
	const requests = stubHttp(t, "post", (_, done, n) => {
		if (n >= 3) return done(null, { status: 401 }, '{"error":{"message":"bad key"}}');
		done(null, { status: 200 }, '{"reasoning_effort":"low","choices":[{"message":{"content":"pong"}}]}');
	});
	const draft = {
		CustomIds: "abc,def", Custom_abc_Model: "writer", Custom_abc_URL: "https://api.test/v1", Custom_abc_Key: "credential-writer",
		Custom_def_Model: "writer", Custom_def_URL: "https://api.test/v1", Custom_def_Key: "credential-writer",
	};
	const caps = values => api("model-capabilities", { editingProvider: "custom:abc", values, cacheOnly: true });
	const both = ["relay", "custom:abc"];
	assert.deepEqual(buildView().testedProviders, []);
	assert.equal((await api("test")).ok, true);
	const preview = await caps(draft);
	assert.deepEqual(preview.testedProviders, ["relay"]);
	assert.equal(preview.model, "writer");
	assert.equal(preview.preview.tools, false);
	assert.equal(preview.preview.effort, undefined);
	const testDraft = () => api("test", { values: { ...draft, Provider: "custom:abc", ImageProvider: "" } });
	const result = await testDraft();
	assert.equal(result.ok, true);
	assert.deepEqual((await caps(draft)).testedProviders, both);
	assert.deepEqual(buildView().testedProviders, ["relay"], "未保存的供应商不出现在已保存候选中");
	assert.deepEqual((await api("save", { set: draft })).testedProviders, both);
	assert.deepEqual((await api("save", { set: { ImageProvider: "", SystemPrompt: "新提示词" } })).testedProviders, both);
	const before = await api("state");
	assert.deepEqual(before.testedProviders, both);
	const cleared = await api("clear-stats");
	assert.deepEqual(cleared.toolProviders, before.toolProviders);
	assert.deepEqual(cleared.testedProviders, both);
	assert.deepEqual((await api("state")).testedProviders, both);
	assert.doesNotMatch(JSON.stringify([buildView(), result, await caps({})]), /credential-writer|connectionId|configId|connections/);
	assert.doesNotMatch(JSON.stringify(readState()), /credential-writer|pong/);
	for (const [name, value] of Object.entries({ Model: "new", Key: "other", URL: "https://api.test/v2", Format: "responses", Headers: "X-Api: other", Effort: "high", Speed: "fast", Body: '{"temperature":0.1}' })) {
		assert.deepEqual((await caps({ ["Custom_abc_" + name]: value })).testedProviders, ["relay"], name);
	}
	assert.equal(requests.length, 2, "读取和保存不触发测试");
	await api("test", { values: { Provider: "custom:abc", Custom_abc_Key: "temporary" } });
	assert.deepEqual(buildView().testedProviders, both, "临时换密钥测试失败，已保存配置的有效结果应保留");
	assert.equal((await testDraft()).ok, false);
	assert.deepEqual((await caps({})).testedProviders, ["relay"]);
	assert.deepEqual((await api("clear-stats")).testedProviders, ["relay"]);
});

test("单条历史测试不能替代连接指纹", async t => {
	const args = { Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "daily", GrokKey: "key" };
	fresh(args);
	const old = { provider: "relay", ok: true, t: Date.now(), ms: 5, configId: configId(resolveConfig(args)) };
	surge.store.set("SiriLLM", JSON.stringify({ test: old }));
	assert.deepEqual(buildView().testedProviders, []);
	assert.deepEqual((await api("model-capabilities", { cacheOnly: true, values: { RelayModel: "other" } })).testedProviders, []);
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	await api("test", { values: { Provider: "grok" } });
	assert.deepEqual(buildView().testedProviders, ["grok"]);
	assert.equal(latestTest(), null, "旧版最近测试仍然只看最后一次");
	assert.deepEqual((await api("save", { set: { RelayModel: "other" } })).testedProviders, ["grok"]);
});

test("能力预览拒绝无效、已删除或非对话任务中的编辑对象", async () => {
	fresh({});
	for (const editingProvider of [null, 0, "", {}, ["grok"], "__proto__", "bad", "custom:abc"]) {
		await rejects(api("model-capabilities", { editingProvider }), 400, /供应商无效/);
	}
	await rejects(api("model-capabilities", { editingProvider: "grok", target: "compose" }), 400, /供应商无效/);
});

test("test：同一服务商和模型换了密钥或请求配置，最近测试必须重新匹配", async t => {
	const up = await chatServer(t);
	const args = { Provider: "relay", RelayURL: up.url, RelayModel: "m", RelayKey: "old-key" };
	fresh(args);
	const draft = { RelayKey: "Bearer secret-draft-key" };
	const tested = await api("test", { values: draft });
	assert.equal(tested.ok, true);
	assert.ok(!("configId" in tested));
	assert.equal(latestTest(), null);
	assert.ok(!JSON.stringify(readState()).includes("secret-draft-key"));
	const saved = await api("save", { set: draft });
	assert.deepEqual(saved.testedProviders, ["relay"]);
	assert.equal(up.requests.length, 1, "保存不重发测试");
	await api("save", { set: { RelayURL: up.url + "/v1/chat/completions", AccountText: "{status}" } });
	assert.equal(latestTest()?.ok, true, "实际接口和请求未变");
	assert.equal((await api("state")).status.accountName, "已配置", "测试成功不算真实请求");
	for (const change of [{ RelayKey: "new-key" }, { RelayURL: up.url + "/v2" }, { RelayFormat: "anthropic" }, { Policy: "DIRECT" }, { Timeout: "30" }, { MaxTokens: "80" }, { SystemPrompt: "新提示" }]) {
		await api("save", { set: change });
		assert.equal(latestTest(), null, JSON.stringify(change));
		await api("save", { set: draft, remove: Object.keys(change).filter(name => name !== "RelayKey") });
		assert.equal(latestTest()?.ok, true);
	}
});

test("test：自定义服务商的额外请求头、请求体及接口版本参与匹配", () => {
	const args = { Provider: "custom:abc", CustomIds: "abc", Custom_abc_Format: "azure", Custom_abc_URL: "https://example.com", Custom_abc_Model: "m", Custom_abc_Key: "key" };
	const id = configId(resolveConfig(args));
	for (const change of [{ Custom_abc_Headers: "X-Project: a" }, { Custom_abc_Body: '{"temperature":0.3}' }, { Custom_abc_URL: "https://example.com?api-version=2025-01-01" }, { Custom_abc_UserAgent: "my-app" }]) {
		assert.notEqual(configId(resolveConfig({ ...args, ...change })), id);
	}
});

test("test：空回复、纯空格、只有思考过程，与 Siri 一样判失败", async t => {
	for (const text of ["", "   ", "<think>过程</think>\n "]) {
		const up = await chatServer(t, text);
		fresh({ Provider: "relay", RelayURL: up.url, RelayModel: "m" });
		const result = await api("test", {});
		assert.equal(result.ok, false);
		assert.equal(result.error, "模型没有返回内容。");
		assert.equal(latestTest()?.ok, false);
		assert.equal((await api("state")).stats.total, 0);
	}
});

test("test：上游报错、无结束标记或回答截断时撤销当前连接资格，不记为档位验证通过", async t => {
	fresh({ Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "daily", RelayEffort: "low" });
	const partial = 'data: {"choices":[{"delta":{"content":"po"}}]}\n\n';
	let body;
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, body));
	const cfg = resolveConfig(loadArgs());
	for (const [invalid, expected] of [
		[partial, /没有返回完整回答/],
		[partial + 'data: {"error":{"code":429,"message":"限流"},"choices":[{"delta":{},"finish_reason":"error"}]}\n\ndata: [DONE]\n\n', /上游报错：请求频率受限/],
		['{"choices":[{"message":{"content":"半句"},"finish_reason":"length"}]}', /没有返回完整回答/],
	]) {
		body = partial + 'data: {"reasoning_effort":"low","choices":[{"delta":{"content":"ng"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
		assert.equal((await api("test")).ok, true);
		assert.deepEqual(buildView().testedProviders, ["relay"]);
		const checks = readVerifications(cfg);
		assert.equal(checks[0].accepted, true);
		body = invalid;
		const result = await api("test");
		assert.equal(result.ok, false);
		assert.match(result.error, expected);
		assert.equal(result.metrics.mode.accepted, undefined);
		assert.deepEqual(readVerifications(cfg), checks);
		assert.deepEqual(buildView().testedProviders, []);
	}
});

test("test：模型出错时返回原因并记为失败；配置不完整时不发请求；草稿不合规矩时 400", async t => {
	const up = await startFakeProvider({ chat: () => ({ status: 401, body: { error: { message: "密钥无效" } } }) });
	t.after(() => up.close());
	fresh({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m" });
	const failed = await api("test", {});
	assert.equal(failed.ok, false);
	assert.match(failed.error, /上游返回 401：密钥无效/);
	assert.equal(failed.model, "m");
	assert.equal(up.requests.length, 1);
	assert.equal(latestTest()?.ok, false);
	assert.match(describeTest(latestTest()), /^失败 · .* · 上游返回 401：密钥无效$/);

	fresh({ Provider: "grok" });
	const incomplete = await api("test", {});
	assert.deepEqual(incomplete, { ok: false, error: "Grok 的密钥没填。" });
	assert.equal(surge.calls.length, 0);

	await rejects(api("test", { values: { Timeout: "1" } }), 400, /最多等待的秒数/);
	await rejects(api("test", { values: "oops" }), 400, /提交的内容格式不对/);
});

test("test：测试的等待时间不超过 50 秒（浏览器等不过一分钟），也不超过设置里的最多等待", async t => {
	const up = await chatServer(t);
	fresh({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m", Timeout: "110" });
	await api("test", {});
	assert.equal(surge.calls[0].timeout, 50);
	surge.reset();
	moduleArgs({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m", Timeout: "20" });
	await api("test", {});
	assert.equal(surge.calls[0].timeout, 20);
});

/** 一个假服务：模型列表、余额等放在 other 里 */
async function listServer(t, ids, status = 200) {
	const up = await startFakeProvider({ other: () => (status === 200 ? { body: { data: ids.map(id => ({ id })) } } : { status, body: { error: { message: "没有权限" } } }) });
	t.after(() => up.close());
	return up;
}

test("models：用草稿里的地址和密钥列出模型（去重排序）；自建中转还没填模型名也能列", async t => {
	const up = await listServer(t, ["gpt-b", "models/gpt-a", "gpt-b"]);
	fresh({ Provider: "grok" });
	const result = await api("models", { values: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayKey: "list-key" }, target: "chat" });
	assert.deepEqual(result, { ok: true, models: ["gpt-a", "gpt-b"], hidden: [], cache: { t: result.cache.t, count: 2, status: "fresh" } });
	assert.ok(Number.isSafeInteger(result.cache.t));
	assert.equal(up.requests[0].url, "/v1/models");
	assert.equal(up.requests[0].headers.authorization, "Bearer list-key");
	assert.equal(surge.calls[0].timeout, 15);
	assert.deepEqual(readSettings(), {});
});

test("models：官方目录只有 ID 时按精确型号补全能力，未知用途不猜测", async () => {
	const args = { Provider: "openai", OpenAIKey: "sample-key", OpenAIModel: "gpt-5.5" };
	fresh(args);
	const cfg = resolveConfig(args);
	const ids = ["chat-latest", "gpt-4o-mini-2024-07-18", "gpt-4o-transcribe", "gpt-5.5", "gpt-image-2", "unknown"];
	const capabilities = { "gpt-5.5": { created: 1700000000000 } };
	saveCatalog(cfg, { ids, capabilities, t: Date.now() });
	const result = await api("models", {});
	assert.equal(result.cache.status, "cached");
	assert.deepEqual(result.features, {
		"chat-latest": ["vision", "tools"],
		"gpt-4o-mini-2024-07-18": ["vision", "tools", "fast"],
		"gpt-5.5": ["vision", "thinking", "tools", "fast"],
		"gpt-image-2": ["image"],
	});
	assert.deepEqual(cachedCatalog(cfg).capabilities, capabilities);
	const info = await api("model-capabilities", { cacheOnly: true });
	assert.equal(info.speed.find(entry => entry.value === "fast").status, "documented");
	assert.equal(surge.calls.length, 0);
});

test("models：读取 Magpie 目录字段，明确否定优先，异常字段不用于能力判断", async t => {
	const data = [
		{ id: "openai/gpt-5.5", capabilities: { vision: false, tools: false, thinking: false }, service_tiers: ["default"] },
		{ id: "openai/gpt-4o", modalities: { input: ["text"] }, service_tiers: ["default"] },
		{ id: "demo", modalities: { input: ["text", "image"] }, tool_call: true, supported_reasoning_levels: [{ effort: "high" }], service_tiers: [{ id: "priority" }] },
		{ id: "draw", kind: "image" },
		{ id: "ark", modalities: { input_modalities: ["text"], output_modalities: ["image"] } },
		{ id: "bad", modalities: ["image", {}], tools: "true", reasoning: 1, service_tiers: [{ id: "other" }], supported_reasoning_levels: [{ effort: 3 }] },
	];
	fresh({ Provider: "openai", OpenAIKey: "sample-key" });
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data })));
	const expected = { "openai/gpt-4o": ["tools"], demo: ["vision", "thinking", "tools", "fast"], draw: ["image"], ark: ["image"] };
	assert.deepEqual((await api("models", {})).features, expected);
	assert.deepEqual((await api("models", {})).features, expected);
	assert.equal(gets.length, 1);
});

test("models：上游声明的能力在隐藏项、绘图列表与缓存中保留相同标注", async t => {
	const data = [
		{ id: "full", capabilities: { vision: true, tools: { supported: true }, effort: ["high"], speed: ["standard", "fast"] }, output_modalities: ["image"] },
		{ id: "gpt-image-1", capabilities: { thinking: { supported: true } }, output_modalities: ["image"] },
		{ id: "inputs", architecture: { input_modalities: ["image", "text"] }, supported_parameters: ["tools"], service_tiers: ["priority"] },
		{ id: "flags", input_modalities: ["image"], capabilities: { vision: { supported: false }, tools: true, thinking: false, effort: ["high"] } },
		{ id: "basic", capabilities: { effort: ["none"], speed: ["standard"] } },
		"vision-image-fast",
	];
	const up = await startUpstream((_, res) => reply(res, { data }));
	t.after(() => up.close());
	fresh({ Provider: "relay", ImageProvider: "relay", RelayURL: up.url + "/v1", RelayModel: "full" });
	const expected = {
		full: ["vision", "thinking", "tools", "fast", "image"],
		"gpt-image-1": ["thinking", "image"],
		inputs: ["vision", "tools", "fast"],
		flags: ["tools"],
	};
	const chat = await api("models", {});
	assert.deepEqual(chat.features, expected);
	assert.deepEqual(chat.hidden, ["gpt-image-1"]);
	const image = await api("models", { target: "image" });
	assert.deepEqual(image.features, expected);
	assert.ok(image.models.includes("gpt-image-1"));
	assert.equal(up.requests.length, 1);
});

test("models：Claude 格式的中转用 x-api-key；官方服务商缺密钥时说清楚，不发请求", async t => {
	const up = await listServer(t, ["claude-x"]);
	fresh({});
	const result = await api("models", { values: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayFormat: "anthropic", RelayKey: "k", RelayModel: "m" } });
	assert.deepEqual(result.models, ["claude-x"]);
	assert.equal(up.requests[0].url, "/v1/models?limit=1000");
	assert.equal(up.requests[0].headers["x-api-key"], "k");

	surge.reset();
	const missing = await api("models", { values: { Provider: "claude" } });
	assert.deepEqual(missing, { ok: false, error: "Claude 的密钥没填。" });
	assert.equal(surge.calls.length, 0);
});

test("models：给绘图列模型时用绘图服务商的地址和密钥（OpenAI 写法），绘图模型名没填也能列；没选绘图服务商时说明", async t => {
	const up = await listServer(t, ["img-2", "img-1"]);
	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl" });
	const result = await api("models", { target: "image", values: { ImageProvider: "relay", RelayURL: `${up.url}/v1`, RelayKey: "img-key" } });
	assert.deepEqual(result.models, ["img-1", "img-2"]);
	assert.equal(up.requests[0].headers.authorization, "Bearer img-key");

	assert.deepEqual(await api("models", { target: "image" }), { ok: false, error: "还没有选绘图的服务商。" });
	assert.deepEqual(await api("models", { target: "image", values: { ImageProvider: "openai" } }), { ok: false, error: "GPT 的密钥没填，画图要用它。" });
});

test("models：绘图返回完整目录和通用能力图标，不再筛选或推荐型号", async t => {
	const data = [
		"openai/gpt-image-2.10-mini", "gpt-image-2.9", "gpt-image-2.10-flare", "gpt-image-2.10-sunburst", "gpt-image-2.10",
		"black-forest-labs/FLUX.1-dev", "grok-imagine-video", { id: "sdxl", capabilities: { image_generation: false } },
		{ id: "gpt-image-3", capabilities: { image_generation: false } },
		{ id: "gpt-image-4", output_modalities: ["text"] },
		{ id: "eye", input_modalities: ["image", "text"] }, { id: "unknown", capabilities: { image_generation: "true" } },
		{ id: "artist", output_modalities: ["image"] }, { id: "paint", capabilities: { image_generation: { supported: true } } },
	];
	const up = await startUpstream((_, res) => reply(res, { data }));
	t.after(() => up.close());
	fresh({ ImageProvider: "relay", RelayURL: up.url + "/v1" });
	const result = await api("models", { target: "image" });
	assert.ok(!Object.hasOwn(result, "imageModels"));
	assert.deepEqual(Object.keys(result.features).filter(id => result.features[id].includes("image")), [
		"artist", "black-forest-labs/FLUX.1-dev", "gpt-image-2.10", "gpt-image-2.10-flare", "gpt-image-2.10-sunburst", "gpt-image-2.9", "openai/gpt-image-2.10-mini", "paint",
	]);
	assert.deepEqual(result.models, data.map(item => item.id ?? item).sort());
	assert.deepEqual((await api("models", { target: "image" })).models, result.models);
	assert.deepEqual(up.requests.map(req => req.url), ["/v1/models"]);
	assert.deepEqual(readSettings(), {});
});

test("多选副本只复用相同接口和凭据的图片输出声明，不继承测试资格", async t => {
	const args = { Provider: "relay", RelayURL: "https://relay.test/v1", RelayKey: "shared-key", RelayModel: "reader" };
	fresh(args);
	const source = resolveConfig(args);
	saveCatalog(source, { ids: ["alias", "reader"], capabilities: { alias: { image: true, imageOnly: true }, reader: { vision: true, image: false } }, t: Date.now() });
	const draft = { CustomIds: "paint", Custom_paint_Model: "alias", Custom_paint_URL: args.RelayURL, Custom_paint_Key: args.RelayKey };
	const preview = patch => api("model-capabilities", { values: { ...draft, ...patch }, cacheOnly: true });
	const view = await preview();
	assert.deepEqual(view.imageProviders, { "custom:paint": { model: "alias", only: true } });
	assert.deepEqual(view.testedProviders, []);
	for (const patch of [{ Key: "different-key" }, { URL: "https://another.test/v1" }, { Format: "responses" }, { Headers: "X-Route: other" }, { Body: '{"tenant":"other"}' }]) {
		const [[key, value]] = Object.entries(patch);
		assert.deepEqual((await preview({ ["Custom_paint_" + key]: value })).imageProviders, {});
	}
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	assert.ok((await api("test", {})).ok);
	await rejects(api("save", { panel: true, set: { ImageProvider: "relay", RelayImageModel: "reader" } }), 400, /不支持绘图/);
	assert.equal(readSettings().ImageProvider, undefined);
});

test("同组目录隐藏图片生成开关后，旧开关值不会要求对话型号验证绘图工具", async t => {
	const args = {
		Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "alias", RelaySpeed: "fast", RelayDrawModel: "alias",
		CustomIds: "copy", Custom_copy_Model: "other", Custom_copy_URL: "https://relay.test/v1",
		ImageProvider: "openai", OpenAIKey: "image-key", OpenAIModel: "gpt-image-2",
	};
	fresh(args);
	saveCatalog(resolveConfig({ ...args, Provider: "custom:copy" }), { t: Date.now(), ids: ["alias"], capabilities: { alias: { image: false } } });
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"7319"}}]}'));
	assert.equal(buildView().declaredImages.relay, "alias");
	assert.equal(buildView().targets.chat.checkTools, undefined);
	assert.ok((await api("test", { temporary: true })).ok);
	assert.ok((await api("test", { temporary: true, chatPassed: true, capability: "context" })).ok);
	assert.deepEqual(calls.map(r => JSON.parse(r.body).tools), [undefined, undefined]);
	assert.deepEqual(buildView().toolProviders, ["relay"]);
	assert.equal(buildView().targets.chat.issue, undefined);
});

test("公开绘图型号清单支持厂商前缀和版本，不将图片编辑、视频、自动路由或识图模型列为绘图", async t => {
	const supported = ["black-forest-labs/flux-3-1-image", "google/gemini-3.1-flash-lite-image", "bytedance-seed/seedream-5-5", "qwen/qwen-image-3-pro",
		"microsoft/mai-image-2.7-flash", "minimax/minimax-h3-image", "recraft/recraft-v4.1", "tencent/hy-image-v3.5-preview", "meta/muse-image-2"];
	const other = ["openrouter/auto", "qwen/qwen-image-edit-2511", "grok-imagine-video", "gpt-6-luna", "gemini-3.5-flash-lite", "openai/gpt-image-2.6-flare:batch"];
	fresh({ Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "chat" });
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify([...supported, ...other])));
	const { features } = await api("models", {});
	for (const id of supported) assert.ok(features[id]?.includes("image"), id);
	for (const id of other) assert.ok(!features[id]?.includes("image"), id);
});

test("models：原生 Gemini 绘图保留完整目录，按名称升序展示各版本", async t => {
	fresh({ ImageProvider: "gemini", GeminiKey: "gemini-secret" });
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ models: [
		{ name: "models/imagen-4", output_modalities: ["image"] },
		{ name: "models/gemini-nano-banana-2" }, { name: "models/gemini-nano-banana-3" },
	] })));
	const result = await api("models", { target: "image" });
	assert.deepEqual(result.models, ["gemini-nano-banana-2", "gemini-nano-banana-3", "imagen-4"]);
});

test("models：ChatGPT 账号不能查询绘图目录，保留的 API Key 不会自动发出", async () => {
	fresh({ Provider: "openai", OpenAIKey: "saved-secret" });
	await rejects(api("models", { target: "image", values: { ImageProvider: "openai", OpenAIAuthType: "chatgpt" } }), 400, /ChatGPT/);
	assert.equal(surge.calls.length, 0);
});

test("models：上游报错时返回原因；策略来自草稿", async t => {
	const up = await listServer(t, [], 403);
	fresh({});
	const result = await api("models", { values: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m", Policy: "MyProxy" } });
	assert.equal(result.ok, false);
	assert.match(result.error, /上游返回 403：没有权限/);
	assert.equal(surge.calls[0].policy, "MyProxy");
});

/** 一个假的画图服务 */
async function imageServer(t, bytes) {
	const up = await startFakeProvider({ image: () => ({ body: { data: [{ b64_json: bytesToBase64(bytes) }] } }) });
	t.after(() => up.close());
	return up;
}
const imageDraft = up => ({ ImageProvider: "relay", ImageModel: "img-model", RelayURL: `${up.url}/v1`, RelayKey: "k" });

test("纯绘图配置：GPT 副本独立测试和分配使用同一绘图模型，不占用对话连接", async t => {
	fresh({ Provider: "openai", OpenAIFormat: "openai", OpenAIKey: "daily-key", OpenAIModel: "gpt-4o", ImageProvider: "grok", GrokKey: "old-key" });
	const editingProvider = "custom:paint";
	const values = {
		CustomIds: "paint", Custom_paint_Builtin: "openai",
		Custom_paint_Key: "paint-secret", Custom_paint_Model: "gpt-image-2", Custom_paint_ImageModel: "old",
	};
	const png = bytesToBase64(fakePng(64, 48));
	let failed = false;
	const posts = stubHttp(t, "post", (request, done) => {
		if (request.url.endsWith("/chat/completions")) return done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}');
		if (failed) return done(null, { status: 404 }, '{"error":{"message":"not available"}}');
		done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: png }] }));
	});
	assert.ok((await api("test", {})).ok);
	const previous = readState().test;
	assert.match((await api("test", { values, editingProvider })).error, /绘图/);
	assert.equal(posts.length, 1, "纯绘图配置不能发文本请求");
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"gpt-4o"},{"id":"gpt-image-2"}]}'));
	assert.ok((await api("models", { values, editingProvider })).ok);
	assert.equal(gets[0].headers.Authorization, "Bearer paint-secret");
	const set = { ...values, ImageProvider: editingProvider };
	await rejects(api("save", { set }), 400, /测试/);
	const result = await api("draw", { values, editingProvider });
	assert.deepEqual([result.ok, result.model, result.b64], [true, "gpt-image-2", png]);
	assert.deepEqual(readSettings(), {});
	assert.equal(buildView().values.ImageProvider, "grok");
	assert.deepEqual(readState().test, previous);
	assert.ok(!JSON.stringify(readState()).includes("paint-secret"));
	const tested = async patch => (await api("model-capabilities", { editingProvider, cacheOnly: true, values: { ...values, ...patch } })).testedProviders;
	assert.deepEqual(await tested(), ["openai", editingProvider]);
	for (const patch of [{ Custom_paint_Key: "new" }, { Custom_paint_Model: "gpt-image-1" }, { Custom_paint_Model: "gpt-4o" }, { Policy: "other" }]) {
		assert.ok(!(await tested(patch)).includes(editingProvider));
	}
	const view = await api("save", { set });
	assert.deepEqual(view.testedProviders, ["openai", editingProvider]);
	assert.equal(view.config.image.model, "gpt-image-2");
	assert.equal(resolveConfig(loadArgs()).image.model, "gpt-image-2");
	assert.ok((await api("draw", {})).ok);
	for (const request of posts.slice(1)) {
		assert.equal(request.url, "https://api.openai.com/v1/images/generations");
		assert.equal(request.headers.Authorization, "Bearer paint-secret");
		const body = JSON.parse(request.body);
		assert.deepEqual([body.model, body.output_format], ["gpt-image-2", "jpeg"]);
	}
	assert.equal(posts.length, 3);
	failed = true;
	assert.match((await api("draw", { temporary: true })).error, /404/);
	assert.deepEqual(buildView().testedProviders, ["openai", editingProvider], "任务绘图失败不撤销供应商资格");
	assert.match((await api("draw", { editingProvider })).error, /404/);
	assert.deepEqual(buildView().testedProviders, ["openai"]);
	assert.deepEqual(readState().test, previous);
});

test("绘图任务匹配真实型号和连接，清除目录后仍保留别名的绘图资格，不授予文本资格", async t => {
	const args = { Provider: "grok", GrokKey: "key", ImageProvider: "relay", RelayModel: "alias", RelayImageModel: "alias", RelayURL: "https://image.test/v1" };
	fresh(args);
	const cfg = resolveConfig({ ...args, Provider: "relay" });
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: bytesToBase64(fakePng(32, 32)) }] })));
	saveCatalog(cfg, { t: Date.now(), ids: ["alias"], capabilities: { alias: { image: true } } });
	assert.ok((await api("draw", { temporary: true })).ok);
	assert.deepEqual(buildView().testedProviders, ["relay"]);
	await api("clear-model-cache");
	assert.deepEqual(buildView().testedProviders, ["relay"]);
	assert.equal(buildView().imageProviders.relay.only, true);
	await rejects(api("save", { set: { ComposeProvider: "relay" }, panel: true }), 400, /绘图/);
	for (const patch of [{ RelayModel: "other" }, { RelayKey: "another" }]) {
		moduleArgs({ ...args, ...patch });
		assert.deepEqual(buildView().testedProviders, []);
	}
	assert.equal(calls.length, 1);
});

test("纯绘图配置：自定义 Responses 保留独立的地址、请求头和模型，未指定任务或编辑对象的绘图不授予资格", async t => {
	const up = await imageServer(t, fakePng(128, 64));
	const editingProvider = "custom:paint";
	const args = {
		Provider: "grok", GrokKey: "key", CustomIds: "paint", Custom_paint_Format: "responses",
		Custom_paint_URL: up.url, Custom_paint_Model: "gpt-image-2", Custom_paint_Headers: "X-Route: blue",
		Custom_paint_ImageModel: "other", ImageModel: "legacy",
	};
	fresh(args);
	assert.ok((await api("draw", { values: { ImageProvider: editingProvider } })).ok);
	assert.deepEqual(buildView().testedProviders, []);
	assert.ok((await api("draw", { editingProvider })).ok);
	assert.deepEqual(buildView().testedProviders, [editingProvider]);
	for (const request of up.requests) {
		assert.equal(request.url, "/v1/images/generations");
		assert.equal(request.headers["x-route"], "blue");
		assert.equal(request.body.model, "gpt-image-2");
	}
	moduleArgs({ ...args, Custom_paint_Headers: "X-Route: red" });
	assert.deepEqual(buildView().testedProviders, []);
});

test("纯绘图配置：拒绝无效测试目标和对话、写作、识图分配，旧配置仍可改回文本", async () => {
	fresh({ Provider: "grok", GrokKey: "key", OpenAIKey: "paint-key", OpenAIModel: "gpt-image-2" });
	for (const id of ["custom:missing", "grok", null, 1, ["openai"]]) await rejects(api("draw", { editingProvider: id }), 400, /供应商|绘图/);
	for (const field of ["Provider", "ComposeProvider", "VisionProvider"]) {
		await rejects(api("save", { set: { [field]: "openai" } }), 400, /绘图/);
	}
	for (const field of ["ComposeModel", "VisionModel"]) {
		await rejects(api("save", { set: { [field]: "gpt-image-2" } }), 400, /不认识/);
	}
	await rejects(api("save", { set: { GrokModel: "grok-imagine-image-2.0" } }), 400, /绘图/);
	assert.equal(surge.calls.length, 0);
	fresh({ Provider: "openai", OpenAIKey: "key", OpenAIModel: "gpt-image-2" });
	assert.equal(resolveConfig(loadArgs()).ok, false);
	assert.ok((await api("save", { set: { Timeout: "45" } })).ok);
	assert.ok((await api("save", { set: { OpenAIModel: "gpt-4o" } })).config.ok);
});

test("draw：同一账号的对话和绘图独立记录，失败、改密钥、换型号、清除统计不串用结果", async t => {
	const args = { Provider: "openai", OpenAIKey: "chat-key", OpenAIModel: "gpt-6-luna", ImageProvider: "openai" };
	fresh(args);
	const png = bytesToBase64(fakePng(40, 40));
	let fail = false;
	stubHttp(t, "post", ({ url }, done) => {
		if (url.endsWith("/images/generations")) {
			if (fail) return done(null, { status: 429 }, '{"error":{"message":"You have no credits remaining. Add credits to continue using the API"}}');
			return done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: png }] }));
		}
		done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}');
	});
	assert.ok((await api("test", {})).ok);
	const chat = readState().test;
	const status = () => {
		const current = loadArgs();
		const id = imageConnectionId(resolveImageConfig(current), current.Policy);
		return readImageTests(readState()).find(entry => entry.id === id)?.ok;
	};
	assert.equal(status(), undefined);
	assert.ok((await api("draw", { editingProvider: "openai", values: { OpenAIModel: "gpt-image-2" } })).ok);
	assert.deepEqual(buildView().testedProviders, ["openai"], "编辑同一配置的绘图草稿不会覆盖原对话资格");
	assert.equal(status(), undefined);
	assert.ok((await api("draw", {})).ok);
	assert.equal(status(), true);
	assert.equal(buildView().config.image.testOk, undefined);
	assert.deepEqual(readState().test, chat);
	assert.deepEqual(buildView().testedProviders, ["openai"]);
	moduleArgs({ ...args, OpenAIImageModel: "gpt-image-2" });
	assert.equal(status(), true, "显式指定与刚才绘图草稿相同的请求时复用绘图测试");
	for (const patch of [{ OpenAIKey: "other" }, { OpenAIImageModel: "gpt-image-2.6-sunburst" }, { Policy: "other" }]) {
		moduleArgs({ ...args, ...patch });
		assert.equal(status(), undefined);
	}
	moduleArgs(args);
	fail = true;
	await api("draw", { values: { OpenAIKey: "other" } });
	assert.equal(status(), true);
	assert.match((await api("draw", {})).error, /429.*余额不足/);
	assert.equal(status(), false);
	assert.deepEqual(readState().test, chat);
	assert.deepEqual(buildView().testedProviders, ["openai"]);
	assert.ok((await api("test", {})).ok);
	assert.equal(status(), false);
	assert.ok(!JSON.stringify(readState()).includes(png));
	assert.ok(!JSON.stringify(readState()).includes(args.OpenAIKey));
	assert.deepEqual((await api("clear-stats", {})).testedProviders, ["openai"]);
	assert.equal(status(), false);
});

test("draw：用草稿画一张图，返回图片内容、格式、尺寸、大小；请求里是你写的描述；不保存", async t => {
	const png = fakePng(640, 480, 2000);
	const up = await imageServer(t, png);
	fresh({ Provider: "grok" });
	const result = await api("draw", { values: imageDraft(up), prompt: "a red fox" });
	assert.equal(result.ok, true);
	assert.deepEqual([result.label, result.model, result.mime, result.width, result.height, result.size], ["中转", "img-model", "image/png", 640, 480, png.length]);
	assert.equal(result.b64, bytesToBase64(png));
	assert.equal(up.requests[0].body.prompt, "a red fox");
	assert.equal(up.requests[0].body.model, "img-model");
	assert.equal(up.requests[0].headers.authorization, "Bearer k");
	assert.deepEqual(readSettings(), {});
	assert.equal(readState().images, undefined, "测试画的图不占用 Siri 的本地图片存储");
});

test("draw：不写描述就画小企鹅；等待时间固定不超过 55 秒；对话配置不完整也能测绘图", async t => {
	const up = await imageServer(t, fakePng(64, 64));
	fresh({ Provider: "claude" });
	await api("draw", { values: imageDraft(up) });
	assert.match(up.requests[0].body.prompt, /baby penguin/);
	assert.equal(surge.calls[0].timeout, 55);
});

test("draw：图片太大、格式认不出、上游报错、没选绘图服务商、绘图配置有问题，都说清楚原因", async t => {
	fresh({ Provider: "grok" });
	const huge = await imageServer(t, fakePng(64, 64, MAX_IMAGE_BYTES));
	const tooBig = await api("draw", { values: imageDraft(huge) });
	assert.equal(tooBig.ok, false);
	assert.match(tooBig.error, /图片太大（9\.1 MB）/);
	assert.equal(tooBig.model, "img-model");

	const junk = await imageServer(t, Uint8Array.from([1, 2, 3, 4, 5]));
	assert.match((await api("draw", { values: imageDraft(junk) })).error, /图片格式不支持/);

	const broken = await startFakeProvider({ image: () => ({ status: 500, body: { error: { message: "画图服务挂了" } } }) });
	t.after(() => broken.close());
	assert.match((await api("draw", { values: imageDraft(broken) })).error, /上游返回 500：服务异常，请稍后再试。$/);

	assert.deepEqual(await api("draw", {}), { ok: false, error: "还没有选绘图的服务商。" });
	assert.deepEqual(await api("draw", { values: { ImageProvider: "grok" } }), { ok: false, error: "Grok 的密钥没填，画图要用它。" });
	await rejects(api("draw", { values: { ImageProvider: "claude" } }), 400, /绘图只支持/);
});

test("balance：默认使用缓存，手动刷新忽略缓存并给出新的账号名，不能查余额的服务商返回 null", async t => {
	let amount = "88.80";
	const up = await startFakeProvider({ other: () => ({ body: { is_available: true, balance_infos: [{ currency: "CNY", total_balance: amount }] } }) });
	t.after(() => up.close());
	fresh({ Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890abcdef" });
	surge.route = url => url.replace("https://api.deepseek.com", up.url);

	const { balanceInfo, ...first } = await api("balance");
	assert.deepEqual(first, { ok: true, balance: "¥88.80", accountName: "deepseek-flash · ¥88.80" });
	assert.equal(balanceInfo.status, "fresh");
	assert.equal(balanceInfo.updatedAt, readState().balance.t);
	assert.match(balanceInfo.when, /^\d\d-\d\d \d\d:\d\d:\d\d$/);
	assert.equal((await api("state")).status.balance, "¥88.80", "state 只读缓存，不发请求");
	assert.equal(up.requests.length, 1);
	amount = "66.00";
	assert.equal((await api("balance")).balance, "¥88.80");
	assert.equal((await api("balance", { force: false })).balance, "¥88.80");
	for (const force of ["false", 0, null, {}, [true]]) await rejects(api("balance", { force }), 400, /布尔/);
	assert.equal(up.requests.length, 1, "自动查询和无效参数都不会触发额外请求");
	const { balanceInfo: refreshed, ...second } = await api("balance", { force: true });
	assert.deepEqual(second, { ok: true, balance: "¥66.00", accountName: "deepseek-flash · ¥66.00" });
	assert.equal(refreshed.status, "fresh");
	assert.equal(up.requests.length, 2, "手动刷新请求一次");
	surge.route = url => url;

	fresh({ Provider: "claude", ClaudeKey: "sk-ant-abcdefghijk" });
	assert.deepEqual(await api("balance"), { ok: true, balance: null });
	fresh({ Provider: "grok" });
	assert.deepEqual(await api("balance"), { ok: true, balance: null });
	assert.equal(surge.calls.length, 0);
});

test("reset 清掉面板里保存的全部设置，改回用模块参数；clear-stats 只清统计，不动设置", async () => {
	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl" });
	await api("save", { set: { Provider: "claude", ClaudeKey: "sk-ant-abcdefghijk" } });
	surge.store.set("SiriLLM", JSON.stringify({ ok: 2, fail: 1, last: { ok: true, kind: "text", t: 1, ms: 1, chars: 1 }, balance: { id: "x", text: "¥1.00", t: 1 }, images: ["a".repeat(32)] }));

	let view = await api("clear-stats");
	assert.deepEqual(view.stats, { ok: 0, fail: 0, passed: 0, total: 0, rate: null, average: "" });
	assert.deepEqual(view.history, []);
	assert.equal(view.values.Provider, "claude", "设置还在");
	const state = readState();
	assert.deepEqual([state.ok, state.fail, state.last, state.test], [0, 0, undefined, undefined]);
	assert.deepEqual(state.balance, { id: "x", text: "¥1.00", t: 1 }, "余额缓存和图片不动");
	assert.deepEqual(state.images, [{ id: "a".repeat(32), n: 1 }]);

	view = await api("reset");
	assert.equal(view.values.Provider, "grok");
	assert.deepEqual(view.saved, []);
	assert.deepEqual(readSettings(), {});
});

test("clear-all：一并清理追问文字与照片、请求统计和模型缓存，保留设置与生成的图片", async () => {
	fresh({ Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "m" });
	const set = { RelayKey: "secret", Timeout: "70" };
	await api("save", { set });
	const cfg = resolveConfig(loadArgs());
	saveCatalog(cfg, { ids: ["m"], capabilities: {}, t: 1 });
	saveVerification(cfg, { effort: "low", tools: false, accepted: true });
	assert.ok(cachedCatalog(cfg));
	assert.equal(readVerifications(cfg).length, 1);
	const image = JSON.stringify({ mime: "image/png", b64: bytesToBase64(fakePng(32, 32)) });
	surge.store.set("SiriLLMImage_" + "a".repeat(32), image);
	surge.store.set("SiriLLMSessions", JSON.stringify({ sid: ["hello"] }));
	surge.store.set("SiriLLMPhotos", JSON.stringify({ sid: ["photo"] }));
	surge.store.set("SiriLLM", JSON.stringify({
		ok: 1, fail: 2, passed: 3, images: ["a".repeat(32)], history: [{ t: 1, pass: true, feature: "chat" }],
		lastAccount: { name: "m", t: 1 },
		imageTests: [{ id: "a".repeat(64), ok: true, provider: "relay" }],
		test: { ok: true, provider: "relay", model: "m", configId: configId(cfg), t: 1, ms: 100 },
		connections: [{ provider: "relay", id: configId(cfg, { connectionOnly: true }) }],
	}));

	const view = await api("clear-all");
	assert.deepEqual(view, buildView());
	assert.deepEqual([view.stats.total, view.stats.passed, view.history, view.testedProviders], [0, 0, [], []]);
	const state = readState();
	assert.deepEqual([state.test, state.connections, state.imageTests, state.lastAccount], [undefined, undefined, undefined, undefined]);
	assert.equal(surge.store.get("SiriLLMSessions"), "{}");
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
	assert.equal(cachedCatalog(cfg), undefined);
	assert.deepEqual(readVerifications(cfg), []);
	assert.deepEqual(readSettings(), set);
	assert.deepEqual(readState().images, [{ id: "a".repeat(32), n: 1 }]);
	assert.equal(surge.store.get("SiriLLMImage_" + "a".repeat(32)), image);
});

test("handleApi：不存在的操作 404；请求体不是 JSON / 不是对象时 400；空请求体当作空对象", async () => {
	fresh({});
	await rejects(api("nope"), 404, /没有这个操作/);
	await rejects(handleApi("toString", "{}"), 404, /没有这个操作/);
	await rejects(handleApi("__proto__", "{}"), 404, /没有这个操作/);
	await rejects(handleApi("state", "{oops"), 400, /不是 JSON/);
	await rejects(handleApi("state", "[]"), 400, /格式不对/);
	await rejects(handleApi("state", "null"), 400, /格式不对/);
	await rejects(handleApi("state", '"text"'), 400, /格式不对/);
	assert.equal((await handleApi("state", "")).ok, true);
	assert.equal((await handleApi("state", undefined)).ok, true);
	assert.deepEqual(ACTION_NAMES, ["state", "oauth", "save", "test", "models", "model-capabilities", "clear-model-cache", "draw", "balance", "reset", "clear-stats", "clear-conversations", "clear-all"]);
});

test("密钥只进不出：不管调哪个接口、成功还是失败，响应里都不会出现已保存或刚提交的密钥", async t => {
	const secret = "sk-TOP-SECRET-0123456789abcdef";
	const up = await startFakeProvider({
		chat: () => ({ status: 401, body: { error: { message: "密钥无效" } } }),
		image: () => ({ body: { data: [{ b64_json: bytesToBase64(fakePng(32, 32)) }] } }),
		other: () => ({ body: { data: [{ id: "m1" }] } }),
	});
	t.after(() => up.close());
	fresh({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m", RelayKey: secret, ImageProvider: "relay", ImageModel: "i" });
	const responses = [
		await api("state"),
		await api("save", { set: { RelayKey: `${secret}-new`, Timeout: "70" } }),
		await api("test", { prompt: "hi" }),
		await api("test", { values: { RelayKey: `${secret}-draft` } }),
		await api("models", { values: { RelayKey: `${secret}-draft2` } }),
		await api("models", { target: "image" }),
		await api("draw", {}),
		await api("balance"),
		await api("clear-stats"),
		await api("clear-all"),
		buildView(),
		await api("save", { set: { RelayKey: "k".repeat(401) } }).catch(error => ({ error: error.message })),
		await api("save", { set: { RelayKey: `${secret} 带空格` } }).catch(error => ({ error: error.message })),
		await api("reset"),
	];
	const text = JSON.stringify(responses);
	assert.ok(text.length > 1000);
	assert.ok(!text.includes("TOP-SECRET"), "响应里出现了密钥");
	assert.ok(!text.includes("0123456789abcdef"), "响应里出现了密钥的一部分");
});

test("save：创作提示词保存后立刻生效，保存空字符串就是改回内置的（盖住模块参数里填的）", async () => {
	fresh({ Provider: "grok", GrokKey: "xai-abcdefghijkl", ComposePrompt: "模块里的创作提示词" });
	assert.equal((await api("state")).values.ComposePrompt, "模块里的创作提示词");
	assert.equal(resolveConfig(loadArgs()).composePrompt, "模块里的创作提示词");

	let view = await api("save", { set: { ComposePrompt: "面板里的\"创作\"提示词\n第二行" } });
	assert.equal(view.values.ComposePrompt, "面板里的\"创作\"提示词\n第二行");
	assert.equal(resolveConfig(loadArgs()).composePrompt, "面板里的\"创作\"提示词\n第二行");
	assert.deepEqual(view.saved, ["ComposePrompt"]);

	view = await api("save", { set: { ComposePrompt: "" } });
	assert.equal(view.values.ComposePrompt, "");
	assert.equal(resolveConfig(loadArgs()).composePrompt, DEFAULT_COMPOSE_PROMPT);

	view = await api("save", { remove: ["ComposePrompt"] });
	assert.equal(view.values.ComposePrompt, "模块里的创作提示词", "删掉保存项后又用模块参数");
	await rejects(api("save", { set: { ComposePrompt: "x".repeat(8001) } }), 400, /创作提示词太长了/);
});

test("state：接管项清单（名字、说明、识别依据、开没开）；开关的值统一成 1 / 0；没填、填错都是打开", async () => {
	fresh({ Provider: "grok", EnableCompose: "0", EnableChat: "乱写" });
	const view = await api("state");
	assert.deepEqual(
		view.features.map(item => [item.id, item.enabled]),
		[
			["vision", true],
			["compose", false],
			["chat", true],
			["account", true],
		],
	);
	assert.deepEqual([view.values.EnableChat, view.values.EnableCompose, view.values.EnableVision, view.values.EnableAccount], ["1", "0", "1", "1"]);
	assert.equal(view.features[0].basis, "请求的 User-Agent 以 VisualIntelligence 或 SearchPartnerInferenceProvider 开头");
	assert.equal(view.features[0].on, "打开：「询问」和「搜索」都把照片交给你设置的识图模型。");
	for (const item of view.features) assert.ok(!(item.arg in view.secrets), "开关不是密钥");
	assert.equal(view.values.VisionPrompt, "");
});

test("save：保存开关后立刻生效（面板里关掉的，请求脚本就放行）；「关」也认，存成 0；乱填拒绝，一项都不保存", async () => {
	fresh({});
	let view = await api("save", { set: { EnableVision: "关", EnableAccount: "off" } });
	assert.deepEqual(readSettings(), { EnableVision: "0", EnableAccount: "0" });
	assert.equal(view.features.find(item => item.id === "vision").enabled, false);
	assert.equal(isEnabled(loadArgs(), "vision"), false);
	assert.equal(isEnabled(loadArgs(), "chat"), true);
	await rejects(api("save", { set: { EnableChat: "maybe", Timeout: "70" } }), 400, /开关只能填 1/);
	assert.deepEqual(readSettings(), { EnableVision: "0", EnableAccount: "0" }, "整批拒绝，Timeout 也没存");

	view = await api("save", { set: { EnableVision: "打开" } });
	assert.equal(view.values.EnableVision, "1");
	assert.equal(isEnabled(loadArgs(), "vision"), true);
	view = await api("save", { remove: ["EnableAccount"] });
	assert.equal(view.features.find(item => item.id === "account").enabled, true, "删掉保存项后又用模块参数（默认打开）");
});

test("save：面板里的开关盖住模块参数：模块参数关着，面板里能打开", async () => {
	fresh({ EnableChat: "0" });
	assert.equal((await api("state")).features.find(item => item.id === "chat").enabled, false);
	const view = await api("save", { set: { EnableChat: "1" } });
	assert.equal(view.features.find(item => item.id === "chat").enabled, true);
});

test("save：视觉智能提示词保存后立刻生效，空字符串表示改回内置的", async () => {
	fresh({ VisionPrompt: "模块里的识图提示词" });
	assert.equal(resolveConfig({ ...loadArgs(), Provider: "grok", GrokKey: "k" }).visionPrompt, "模块里的识图提示词");
	let view = await api("save", { set: { VisionPrompt: "面板里的\"识图\"提示词\n第二行" } });
	assert.equal(view.values.VisionPrompt, "面板里的\"识图\"提示词\n第二行");
	view = await api("save", { set: { VisionPrompt: "" } });
	assert.equal(resolveConfig({ ...loadArgs(), Provider: "grok", GrokKey: "k" }).visionPrompt, DEFAULT_VISION_PROMPT);
	await rejects(api("save", { set: { VisionPrompt: "x".repeat(8001) } }), 400, /视觉智能提示词太长了/);
});

test("state：统计和请求记录——成功率、放行次数、平均耗时（只算成功的）、最近的记录（整理成面板要的样子）", async () => {
	fresh({ Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "m" });
	const T = new Date("2026-11-05T03:12:00").getTime();
	surge.store.set(
		"SiriLLM",
		JSON.stringify({
			ok: 3,
			fail: 1,
			passed: 2,
			history: [
				{ t: T, ok: true, kind: "text", feature: "compose", ms: 2000, chars: 80, label: "中转", model: "m" },
				{ t: T - 1000, pass: true, feature: "vision" },
				{ t: T - 2000, ok: false, kind: "text", feature: "chat", ms: 500, chars: 30, error: "超时", label: "中转", model: "m" },
				{ t: T - 3000, ok: true, kind: "image", chars: 5, ms: 4000 },
			],
		}),
	);
	const view = await api("state");
	assert.deepEqual(view.stats, { ok: 3, fail: 1, passed: 2, total: 4, rate: 75, average: "3.0 秒" });
	assert.deepEqual(
		view.history.map(entry => [entry.feature, entry.pass, entry.ok, entry.kind]),
		[
			["compose", false, true, "text"],
			["vision", true, false, "text"],
			["chat", false, false, "text"],
			["chat", false, true, "image"],
		],
	);
	assert.deepEqual(view.history[0], { when: "11-05 03:12", feature: "compose", pass: false, ok: true, kind: "text", seconds: "2.0 秒", chars: 80, label: "中转", model: "m", error: "" });
	assert.deepEqual(view.history[1], { when: "11-05 03:11", feature: "vision", pass: true, ok: false, kind: "text", seconds: "", chars: 0, label: "", model: "", error: "" });
	assert.equal(view.history[2].error, "超时");
	assert.equal(view.history[3].feature, "chat", "没记功能的老记录当作 Siri 对话");
});

test("state：一条请求都没有时，成功率是 null，平均耗时是空，请求记录是空数组", async () => {
	fresh({});
	const view = await api("state");
	assert.deepEqual(view.stats, { ok: 0, fail: 0, passed: 0, total: 0, rate: null, average: "" });
	assert.deepEqual(view.history, []);
	surge.store.set("SiriLLM", JSON.stringify({ ok: 0, fail: 2, history: "坏掉的" }));
	const bad = await api("state");
	assert.deepEqual([bad.stats.rate, bad.history], [0, []], "记录坏了也不报错；全失败时成功率是 0");
});

test("clear-stats：连放行次数和请求记录也一起清掉", async () => {
	fresh({});
	surge.store.set("SiriLLM", JSON.stringify({ ok: 2, fail: 1, passed: 4, history: [{ t: 1, ok: true, kind: "text", ms: 1, chars: 1 }, { t: 2, pass: true, feature: "chat" }] }));
	const view = await api("clear-stats");
	assert.deepEqual([view.stats.passed, view.stats.total, view.history.length], [0, 0, 0]);
});

test("恢复旧记录时不向历史、账号名与统计详情发送当前连接的凭据", async () => {
	const rawKey = "demo-credential-value";
	const cookie = "example-cookie-value", extra = "example-tenant-secret";
	fresh({ Provider: "custom:abc", CustomIds: "abc", Custom_abc_Model: "m", Custom_abc_URL: "https://local.test/v1",
		Custom_abc_Key: rawKey, Custom_abc_Headers: "Cookie: session=" + cookie,
		Custom_abc_Body: JSON.stringify({ nested: { access_token: extra } }) });
	const t = Date.now();
	const history = [{ ok: false, t, ms: 42, label: rawKey, model: cookie, error: extra, metrics: { chatModel: rawKey, calls: 1, stage: "network", category: "network" } }];
	surge.store.set("SiriLLM", JSON.stringify({ history, lastAccount: { name: "旧名 " + rawKey, t } }));
	const view = await api("state");
	assert.equal(view.history.length, 1);
	assert.equal(view.performance.length, 1);
	for (const secret of [rawKey, cookie, extra]) assert.equal(JSON.stringify(view).includes(secret), false);
});

test("Claude 协议的旧中转绘图绑定提示不可用，不能再用于绘图，保存其他设置不会抹掉旧绑定", async () => {
	fresh({ Provider: "relay", RelayFormat: "anthropic", RelayURL: "https://local.test/v1", RelayModel: "m", RelayImageModel: "image-id", ImageProvider: "relay" });
	const saved = await api("save", { set: { Timeout: "27" }, panel: true });
	assert.equal(saved.values.ImageProvider, "relay");
	assert.match(saved.targets.draw.issue, /不能画图|不支持绘图/);
	assert.match((await api("draw", {})).error, /不能画图|不支持绘图/);
	assert.deepEqual(surge.calls, []);
});

test("保存后不再读取可能失败的存储，拒写和抛错时不返回已保存", async t => {
	fresh({});
	const { read, write } = globalThis.$persistentStore;
	let written = false, failure = "";
	t.mock.method(globalThis.$persistentStore, "read", key => {
		if (written) throw new Error("读取失败");
		return read(key);
	});
	t.mock.method(globalThis.$persistentStore, "write", (value, key) => {
		if (key === "SiriLLMSettings") {
			if (failure === "throw") throw new Error("write-body " + value);
			if (failure === "reject") return false;
			written = true;
		}
		return write(value, key);
	});
	const saved = await api("save", { set: { Timeout: "27" } });
	assert.equal(saved.values.Timeout, "27");
	written = false;
	for (failure of ["throw", "reject"]) {
		await assert.rejects(api("save", { set: { Timeout: "32", OpenAIKey: "secret-data" } }), { message: "设置保存失败，请检查本地存储。" });
		assert.deepEqual(readSettings(), { Timeout: "27" });
	}
});

test("测试资格、统计与清理分别反映宿主拒写或异常，重新读取不会看见虚构的通过状态", async t => {
	fresh({ Provider: "relay", RelayURL: "https://local.test/v1", RelayModel: "m" });
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content: "pong" } }] })));
	const { write } = globalThis.$persistentStore;
	let blocked, throwing;
	t.mock.method(globalThis.$persistentStore, "write", (value, key) => {
		if (key !== blocked) return write(value, key);
		if (throwing) throw new Error("private-host-error");
		return false;
	});
	for (throwing of [false, true]) {
		blocked = "SiriLLM";
		const test = await api("test");
		assert.equal(test.ok, true);
		assert.equal(test.metrics.storage, "test");
		assert.deepEqual((await api("state")).testedProviders, []);
		await rejects(api("clear-stats"), 500, /清除/);
		assert.ok((await api("state")).diagnostics.storageIssue);
		blocked = "SiriLLMPhotos";
		await rejects(api("clear-conversations"), 500, /清除/);
		blocked = "SiriLLMModelChecks";
		surge.store.set(blocked, "[]");
		await rejects(api("clear-model-cache"), 500, /清除/);
	}
});

test("其他页面更换中转地址后，旧密钥草稿不能请求新地址或覆盖配置", async t => {
	fresh({});
	const first = await api("save", { set: {
		Provider: "relay", RelayURL: "https://first.test", RelayModel: "model", ImageProvider: "relay", ImageModel: "img",
	} });
	const credentials = { RelayKey: "draft-secret" };
	const preview = await api("model-capabilities", { testRevision: first.testRevision, values: credentials, cacheOnly: true });
	const current = await api("save", { set: { RelayURL: "https://second.test" } });
	const before = new Map(surge.store);
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"model"}]}'));
	const posts = stubHttp(t, "post", (request, done) => {
		const result = request.url.endsWith("/generations") ? { data: [{ b64_json: bytesToBase64(fakePng(64, 48)) }] }
			: { choices: [{ message: { content: "pong" } }] };
		done(null, { status: 200 }, JSON.stringify(result));
	});
	const actions = ["models", "model-capabilities", "test", "draw", "save"];
	const submit = (action, testRevision) => api(action, { testRevision, [action === "save" ? "set" : "values"]: credentials });
	for (const action of actions) {
		for (const invalid of [null, 1, [current.testRevision], "x".repeat(64), ""]) {
			await rejects(submit(action, invalid), 400, /无效/);
		}
		await rejects(submit(action, first.testRevision), 400, /刷新诊断/);
	}
	for (const action of ["test", "draw"]) {
		const stale = await api(action, { testRevision: first.testRevision, values: credentials, temporary: true, batch: preview.testRevision });
		assert.equal(stale.ok, false);
		assert.equal(stale.changed, true, "版本冲突应停止整批检测");
	}
	assert.deepEqual(surge.store, before);
	assert.deepEqual([...gets, ...posts], []);
	for (const action of actions) assert.equal((await submit(action, current.testRevision)).ok, true, action);
	assert.equal(loadArgs().RelayKey, credentials.RelayKey);
	assert.equal(posts.length, 2);
	assert.equal(gets.length, 1);
	for (const request of [...gets, ...posts]) {
		assert.equal(new URL(request.url).origin, "https://second.test");
		assert.equal(request.headers.Authorization, "Bearer " + credentials.RelayKey);
	}
});

test("批量检测须使用确认时的配置，不能绕过关闭的任务", async () => {
	fresh({ Provider: "relay", RelayURL: "https://local.test/v1", RelayModel: "m", ImageProvider: "relay", ImageModel: "img", EnableChat: "0" });
	const { testRevision: batch } = await api("state");
	assert.match(batch, /^[a-f0-9]{64}$/);
	for (const action of ["test", "draw"]) {
		for (const invalid of [true, false, null, {}, ["a".repeat(64)], "", "example"]) {
			await rejects(api(action, { batch: invalid, temporary: true }), 400, /批量/);
		}
		await rejects(api(action, { batch }), 400, /批量/);
		await rejects(api(action, { batch, temporary: true, editingProvider: "relay" }), 400, /批量/);
		const stale = await api(action, { batch, temporary: true, values: { EnableChat: "1" } });
		assert.equal(stale.changed, true);
		const off = await api(action, { batch, temporary: true });
		assert.equal(off.ok, false);
		assert.equal(off.changed, true);
	}
	assert.deepEqual(surge.calls, []);
});

test("面板改选未配置的默认服务商，不能当成删除当前配置", async () => {
	fresh({ Provider: "claude" });
	await rejects(api("save", { panel: true, set: { Provider: "grok" } }), 400, /密钥/);
	assert.deepEqual(readSettings(), {});
});
