import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { createQuantumultX } from "./platform-env.mjs";
import { client } from "../src/web/web-client.mjs";
import { getSecret, putSecret, seedVault } from "./vault-fixtures.mjs";

// 面板测试台会安装 Surge 环境。先注入 QX，以便共用真实的账号读取、草稿校验和连接测试。
const qx = createQuantumultX();
const { $task, $prefs } = qx.globals;
// 模拟发布版注入的版本，用同一份真实状态检查放行记录和面板诊断。
Object.assign(globalThis, { $task, $prefs, __SIRI_LLM_VERSION__: "1.2.3" });
const { openPanel } = await import("./panel-harness.mjs");
delete globalThis.__SIRI_LLM_VERSION__;
const { recordPass } = await import("../src/core/state.mjs");
const { buildView, handleApi } = await import("../src/web/web-api.mjs");
const { fakePng } = await import("./helpers.mjs");
const { readSettings, saveSettings } = await import("../src/config/settings.mjs");
const CARD = "模型供应商";
const account = {
	scope: "openid offline_access chatgpt.tokens.use.direct",
	id: "a".repeat(32), label: "u***@example.org", sub: "user", clientId: "demo", secret: "b".repeat(64),
	expiresAt: Date.now() + 3600_000, accessToken: "mock-access-token", refreshToken: "mock-refresh-token",
};
const saveAccounts = (...accounts) => putSecret(qx.store, "SiriLLMOAuthAccounts", accounts);
const settings = { Provider: "openai", OpenAIAuthType: "chatgpt", OpenAIAccountId: account.id, OpenAIModel: "gpt-z" };
const addGPT = panel => {
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("GPT").click();
	panel.button("ChatGPT 账号").click();
};
const openChatGPTGroup = panel => {
	const groups = panel.section(CARD).findAll(el => el.hasClass("provider-group") && el.querySelector(".l1").textContent === "ChatGPT");
	assert.equal(groups.length, 1);
	assert.doesNotMatch(groups[0].textContent, /gpt-/i);
	assert.deepEqual(groups[0].findAll(el => el.hasClass("provider-account")).map(el => el.textContent), [account.label]);
	groups[0].click();
	assert.doesNotMatch(panel.sheet().textContent, /@example|ChatGPT ·/);
	return panel.sheet().findAll(el => el.hasClass("provider"));
};
const addImage = panel => {
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("GPT").click();
	panel.type(panel.input(CARD, "模型"), "gpt-image-2");
};

test("QX 账号名默认使用对话供应商和脱敏邮箱，设置页列出账号变量", async () => {
	qx.reset();
	saveAccounts(account);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: settings }) });
	assert.equal(panel.input("通用", "账号名").value, "{provider} · {account} · {balance}");
	assert.match(panel.section("通用").textContent, /\{account\} ChatGPT 脱敏邮箱/);
	const help = panel.section("通用").querySelector(".account-variables");
	assert.deepEqual(help.children.slice(0, -1).map(line => [line.tagName, line.textContent]), [
		["DIV", "{provider} 供应商"], ["DIV", "{account} ChatGPT 脱敏邮箱"],
		["DIV", "{model} 模型"], ["DIV", "{balance} 余额"], ["DIV", "{status} 状态"],
		["DIV", "{latency} 最近成功耗时"], ["DIV", "{count} 累计请求数"],
	]);
});

test("QX 票据损坏时拒绝换发并提示完整备份", async () => {
	qx.reset();
	saveAccounts(account);
	const name = "SiriLLMOAuthTicket";
	const invalid = qx.store.get("SiriLLMOAuthAccounts");
	qx.store.set(name, invalid);
	await assert.rejects(handleApi("oauth", JSON.stringify({ ticket: "a".repeat(64) })), /完整备份/);
	assert.equal(qx.store.get(name), invalid);
});

test("QX 登录只传短期票据，返回时刷新账号并保留草稿，取消不修改原配置", async () => {
	qx.reset();
	seedVault(qx.store);
	const browser = new EventTarget();
	browser.scrollTo = () => {};
	const panel = await openPanel({
		app: "Quantumult X",
		runner({ token, app, document, fetch }) {
			vm.runInNewContext(`(${client})(${JSON.stringify({ token, app })})`, { document, fetch, window: browser, crypto: webcrypto, setTimeout, clearTimeout });
		},
	});
	addGPT(panel);
	assert.ok(!panel.hasRow(CARD, "密钥"));
	assert.deepEqual(panel.select(CARD, "响应速度").children.map(option => option.value), ["original", "fast"]);
	assert.ok(panel.cardButton(CARD, "测试连接").disabled);
	panel.choose(panel.select(CARD, "响应速度"), "fast");
	panel.button("Continue with ChatGPT").click();
	await panel.settle();
	const { ticket } = getSecret(qx.store, "SiriLLMOAuthTicket");
	assert.ok(!qx.store.get("SiriLLMOAuthTicket").includes(ticket));
	assert.match(ticket, /^[0-9a-f]{64}$/);
	const link = panel.sheet().querySelector("a");
	assert.equal(link.getAttribute("href"), "http://127.0.0.1:9999/siri-llm/oauth/#" + ticket);
	assert.equal(link.getAttribute("rel"), "noopener noreferrer");
	assert.equal(link.getAttribute("target"), "_blank");
	link.click();
	saveAccounts(account);
	browser.dispatchEvent(new Event("focus"));
	await panel.settle();
	assert.equal(panel.select(CARD, "响应速度").value, "fast");
	panel.choose(panel.select(CARD, "账号"), account.id);
	assert.equal(panel.value(CARD, "账号"), account.label);
	assert.ok(!panel.cardButton(CARD, "测试连接").disabled);
	assert.doesNotMatch(panel.dump(), /mock-access-token|mock-refresh-token/);
	panel.button("API Key").click();
	assert.ok(panel.hasRow(CARD, "密钥") && panel.hasRow(CARD, "响应速度"));
	panel.button("取消").click();
	assert.equal(panel.barShown(), false);
	assert.deepEqual(readSettings(), {});
});

function unrefTimers(t) {
	const timer = globalThis.setTimeout;
	t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
		const timeout = timer(fn, ms, ...args);
		return ms > 100 ? timeout.unref() : timeout;
	});
}

test("QX 账号填入绘图专用模型时提示更换，不提供对话或绘图测试，改回对话模型后保留 Fast", async t => {
	qx.reset();
	saveAccounts(account);
	const mock = t.mock.method($task, "fetch", async () => assert.fail("切换模型不应请求上游"));
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({
		set: { ...settings, OpenAIAccountSpeed: "fast" },
	}) });
	panel.type(panel.input(CARD, "模型"), "gpt-image-2.6-flare");
	await panel.settle();
	assert.match(panel.section(CARD).textContent, /对话模型.*API Key.*中转/);
	assert.ok(!panel.hasButton("测试连接") && !panel.hasButton("测试绘图"));
	assert.ok(!panel.hasRow(CARD, "思考强度") && !panel.hasRow(CARD, "响应速度"));
	panel.button("API Key").click();
	assert.ok(panel.hasButton("测试绘图"));
	panel.button("ChatGPT 账号").click();
	assert.ok(!panel.hasButton("测试绘图") && !panel.hasButton("测试连接"));
	panel.type(panel.input(CARD, "模型"), "gpt-6-luna");
	await panel.settle();
	assert.equal(panel.value(CARD, "响应速度"), "Fast");
	assert.ok(!panel.cardButton(CARD, "测试连接").disabled);
	assert.equal(mock.mock.callCount(), 0);
});

test("QX GPT 副本按显示名称 ASCII 升序排列，传递 slug 和 Fast，测试后允许对话但不允许分配绘图", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	const mock = t.mock.method($task, "fetch", async ({ url }) => {
		if (url.endsWith("/models")) return {
			statusCode: 200, headers: {}, body: JSON.stringify({ models: [
				{ slug: "gpt-a", display_name: "second", visibility: "list" },
				{ slug: "gpt-image-2.6-flare", display_name: "Image", visibility: "list" },
				{ slug: "gpt-z", display_name: "First", visibility: "list", service_tiers: [{ id: "priority" }] },
			] }),
		};
		const response = { status: "completed", service_tier: "priority", output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] };
		return { statusCode: 200, headers: { "Content-Type": "text/event-stream" }, body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" };
	});
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: { OpenAIKey: "original-key" } }) });
	addGPT(panel);
	const provider = panel.select(CARD, "供应商").value;
	assert.match(provider, /^custom:/);
	panel.choose(panel.select(CARD, "账号"), account.id);
	panel.button("选择").click();
	await panel.settle();
	assert.deepEqual(panel.sheetItems(), ["First", "second"]);
	panel.type(panel.sheet().querySelector("input"), "first");
	assert.deepEqual(panel.sheetItems(), ["First"]);
	panel.button("First").click();
	assert.equal(panel.input(CARD, "模型").value, "gpt-z");
	await panel.settle();
	panel.choose(panel.select(CARD, "响应速度"), "fast");
	await panel.settle();
	assert.match(panel.value(CARD, "响应速度"), /Fast · 上游声明/);
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	const sent = JSON.parse(mock.mock.calls.at(-1).arguments[0].body);
	assert.equal(sent.model, "gpt-z");
	assert.equal(sent.service_tier, "priority");
	assert.match(panel.section(CARD).querySelector(".result").querySelector("details").textContent, /速度：发送 Fast$/);
	assert.doesNotMatch(panel.section(CARD).textContent, /priority|档位不一致|上游降档/);
	assert.match(panel.value(CARD, "响应速度"), /Fast · 实测通过/);
	panel.button("完成").click();
	const entry = openChatGPTGroup(panel).find(el => el.getAttribute("data-id") === provider);
	assert.equal(entry.querySelector(".l1").textContent, "gpt-z");
	assert.equal(entry.querySelector(".provider-account"), null);
	const meta = entry.querySelector(".provider-meta");
	assert.equal(meta.querySelector(".provider-modes").textContent, "思考 默认 · 响应 Fast");
	assert.equal(meta.querySelector(".badge").textContent, "对话通过");
	entry.click();
	const dialog = panel.section(CARD).querySelector(".editor-mask");
	assert.equal(dialog.querySelector(".sheet-head").querySelector("strong").textContent, "模型设置");
	assert.deepEqual(panel.labels(CARD), ["模型", "思考强度", "响应速度"]);
	assert.doesNotMatch(dialog.textContent, /认证方式|管理账号|刷新账号|额度|API Key|hotmail/);
	assert.equal(panel.input(CARD, "模型").value, "gpt-z");
	assert.match(panel.value(CARD, "响应速度"), /Fast · 实测通过/);
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.deepEqual(panel.sheetItems(), ["First", "second"]);
	assert.equal(panel.hasButton("多选"), false);
	panel.button("second").click();
	assert.equal(panel.input(CARD, "模型").value, "gpt-a");
	panel.cardButton(CARD, "取消").click();
	await panel.settle();
	const options = task => panel.select("任务分配", task).children.map(item => item.value);
	assert.ok(options("对话").includes(provider));
	assert.ok(!options("绘图").includes(provider));
	panel.choose(panel.select("任务分配", "对话"), provider);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().Provider, provider);
	assert.equal(readSettings()[`Custom_${provider.slice(7)}_AccountSpeed`], "fast");
	assert.equal(readSettings().OpenAIKey, "original-key");
	assert.equal(readSettings()[`Custom_${provider.slice(7)}_AccountId`], account.id);
});

test("QX 二级添加模型沿用原 ChatGPT 账号，保留原型号和任务", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: settings }) });
	openChatGPTGroup(panel);
	panel.button("添加模型").click();
	assert.deepEqual(panel.labels(CARD), ["模型", "思考强度", "响应速度"]);
	panel.type(panel.input(CARD, "模型"), "gpt-b");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	const saved = readSettings();
	const prefix = `Custom_${saved.CustomIds}_`;
	assert.equal(saved[prefix + "AccountId"], account.id);
	assert.equal(saved[prefix + "AuthType"], "chatgpt");
	assert.equal(saved[prefix + "Model"], "gpt-b");
	assert.equal(saved.OpenAIModel, "gpt-z");
	assert.equal(saved.Provider, "openai");
	assert.deepEqual(openChatGPTGroup(panel).map(row => row.querySelector(".l1").textContent), ["gpt-b", "gpt-z"]);
});

test("QX 多选 ChatGPT 模型只查询目录，保存后各配置共用账号并保留各自的 slug", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	const fetch = t.mock.method($task, "fetch", async () => ({
		statusCode: 200, headers: {}, body: JSON.stringify({ models: [
			{ slug: "gpt-z", display_name: "First", visibility: "list" },
			{ slug: "gpt-a", display_name: "Second", visibility: "list" },
		] }),
	}));
	const original = { OpenAIKey: "original-key" };
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: original }) });
	addGPT(panel);
	panel.choose(panel.select(CARD, "账号"), account.id);
	panel.button("选择").click();
	await panel.settle();
	panel.button("多选").click();
	panel.button("First").click();
	panel.button("Second").click();
	panel.button("完成").click();
	await panel.settle();
	assert.equal(panel.sheet(), null);
	assert.equal(panel.section(CARD).querySelector(".editor-mask"), null);
	const models = openChatGPTGroup(panel).map(el => el.querySelector(".l1").textContent);
	assert.deepEqual(models.sort(), ["gpt-a", "gpt-z"]);
	panel.button("关闭").click();
	assert.deepEqual(readSettings(), original);
	panel.button("保存").click();
	await panel.settle();
	const saved = readSettings();
	const ids = saved.CustomIds.split(",");
	assert.equal(new Set(ids).size, 2);
	assert.deepEqual(ids.map(id => saved[`Custom_${id}_Model`]).sort(), ["gpt-a", "gpt-z"]);
	for (const id of ids) {
		assert.equal(saved[`Custom_${id}_Builtin`], "openai");
		assert.equal(saved[`Custom_${id}_AuthType`], "chatgpt");
		assert.equal(saved[`Custom_${id}_AccountId`], account.id);
	}
	assert.equal(fetch.mock.callCount(), 1);
	assert.match(fetch.mock.calls[0].arguments[0].url, /\/models$/);
});

test("QX 对话选 Gemini、绘图选 MiniMax 时，不要求其他 ChatGPT 型号加测工具，普通测试通过后可以切换保存", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	saveSettings({ set: {
		...settings, Provider: "relay", RelayURL: "https://chat.example/v1", RelayModel: "gemini-3.5-flash-lite",
		OpenAIModel: "gpt-6-luna", OpenAIAccountSpeed: "fast", CustomIds: "terra,paint",
		Custom_terra_Builtin: "openai", Custom_terra_AuthType: "chatgpt", Custom_terra_AccountId: account.id,
		Custom_terra_Model: "gpt-6.1-terra", Custom_terra_Effort: "low", Custom_terra_AccountSpeed: "fast",
		ImageProvider: "custom:paint", Custom_paint_URL: "https://paint.example/v1", Custom_paint_Model: "MiniMax-H3-Image-Highspeed",
	} });
	const calls = t.mock.method($task, "fetch", async () => {
		const response = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] };
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" };
	});
	for (const editingProvider of ["openai", "custom:terra"]) {
		assert.ok((await handleApi("test", JSON.stringify({ editingProvider }))).ok);
	}
	const panel = await openPanel({ app: "Quantumult X" });
	const chat = () => panel.row("任务分配", "对话");
	assert.equal(panel.value("任务分配", "对话"), "gemini-3.5-flash-lite");
	assert.doesNotMatch(chat().textContent, /绘图工具|关闭绘图/);
	for (const id of ["openai", "custom:terra"]) {
		panel.choose(panel.select("任务分配", "对话"), id);
		await panel.settle();
		assert.equal(chat().querySelector(".task-target"), null);
		panel.button("保存").click();
		await panel.settle();
		assert.equal(readSettings().Provider, id);
		assert.equal(buildView().modes.chat.verification, undefined, "不伪造带工具的实测记录");
	}
	assert.deepEqual(calls.mock.calls.map(c => JSON.parse(c.arguments[0].body).tools), [undefined, undefined]);
});

test("QX 清缓存后一键测试恢复对应型号的连接和档位，刷新保留资格，任务失败不撤销通过记录", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	saveSettings({ set: {
		...settings, OpenAIModel: "gpt-6-luna", OpenAIEffort: "none", OpenAIAccountSpeed: "fast",
		CustomIds: "terra", Custom_terra_Builtin: "openai", Custom_terra_Model: "gpt-6.1-terra",
		Custom_terra_AuthType: "chatgpt", Custom_terra_AccountId: account.id, Custom_terra_AccountSpeed: "fast",
		ComposeProvider: "custom:terra", VisionProvider: "custom:terra",
	} });
	let fail = false;
	const mock = t.mock.method($task, "fetch", async ({ body }) => {
		if (fail) return { statusCode: 400, headers: {}, body: '{"error":{"message":"test failed"}}' };
		const text = body.includes("input_image") ? "红色" : body.includes("7319") ? "7319" : body.includes("周末问候") ? "周末快乐\n@@@\n一\n二\n三" : "pong";
		const response = { status: "completed", reasoning: JSON.parse(body).reasoning, service_tier: "priority", output: [{ type: "message", content: [{ type: "output_text", text }] }] };
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" };
	});
	const open = () => openPanel({ app: "Quantumult X" });
	const statuses = page => page.hero().querySelector(".hero").children.map(row => row.querySelector(".badge")?.textContent);
	const chatStatus = page => {
		const chat = openChatGPTGroup(page).find(el => el.getAttribute("data-id") === "openai");
		page.button("关闭").click();
		return chat.querySelector(".badge").textContent;
	};
	const panel = await open();
	panel.cardButton("维护", "模型缓存").click();
	panel.answer("清除");
	await panel.settle();
	panel.go("概览");
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.deepEqual(statuses(panel), ["测试通过", undefined, "测试通过", "测试通过"]);
	assert.deepEqual(mock.mock.calls.map(call => JSON.parse(call.arguments[0].body).model), ["gpt-6-luna", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.1-terra"]);
	const fresh = await open();
	assert.deepEqual(statuses(fresh), Array(4).fill(undefined));
	assert.equal(fresh.hasHeroRow("最近测试"), false);
	assert.equal(chatStatus(fresh), "对话通过");
	const { testedProviders } = buildView();
	assert.deepEqual(testedProviders, ["openai", "custom:terra"]);
	const reopened = await open();
	assert.doesNotMatch(reopened.hero().textContent, /测试通过|最近测试/);
	assert.equal(chatStatus(reopened), "对话通过");
	fail = true;
	fresh.go("概览");
	fresh.button("测试连接").click();
	await fresh.approveBatch();
	await fresh.settle();
	assert.equal(statuses(fresh)[0], "未通过");
	const restored = await open();
	assert.deepEqual(statuses(restored), Array(4).fill(undefined));
	assert.equal(restored.hasHeroRow("最近测试"), false);
	assert.equal(chatStatus(restored), "对话通过");
	assert.equal(restored.section("任务分配").querySelector(".check-feedback"), null);
});

test("QX 按账号分开显示 ChatGPT，确认删除供应商只移除当前账号下的模型", async t => {
	qx.reset();
	const other = { ...account, id: "c".repeat(32), sub: "other", label: "v***@example.org" };
	saveAccounts(account, other);
	unrefTimers(t);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: {
		...settings, CustomIds: "second", Custom_second_Builtin: "openai", Custom_second_Model: "gpt-a",
		Custom_second_AuthType: "chatgpt", Custom_second_AccountId: other.id,
	} }) });
	const groups = () => panel.section(CARD).findAll(el => el.hasClass("provider-group"));
	const selectOther = () => groups().find(el => el.querySelector(".provider-account").textContent === other.label).click();
	assert.equal(groups().length, 2);
	selectOther();
	assert.doesNotMatch(panel.sheet().textContent, /@example|gpt-z|连接/);
	panel.button("添加模型").click();
	panel.type(panel.input(CARD, "模型"), "gpt-b");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	const id = readSettings().CustomIds.split(",")[1];
	assert.equal(readSettings()[`Custom_${id}_AccountId`], other.id);
	selectOther();
	assert.deepEqual(panel.sheet().findAll(el => el.hasClass("provider")).map(el => el.querySelector(".l1").textContent), ["gpt-a", "gpt-b"]);
	panel.button("删除").click();
	assert.equal(panel.dialog().querySelector("h3").textContent, "删除供应商");
	assert.match(panel.dialog().textContent, /ChatGPT.*v\*{3}@example\.org.*2 个模型.*账号会保留/);
	assert.doesNotMatch(panel.dialog().textContent, /密钥|mock-access-token|u\*{3}@example/);
	panel.answer("取消");
	await panel.settle();
	assert.ok(panel.sheet());
	assert.equal(panel.barShown(), false);
	panel.button("删除").click();
	panel.answer("删除");
	await panel.settle();
	assert.equal(groups().length, 1);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), settings);
	assert.equal(openChatGPTGroup(panel)[0].querySelector(".l1").textContent, "gpt-z");
	assert.equal(buildView().accounts.length, 2);
});

test("QX 多个 ChatGPT 账号配置均不出现在绘图下拉框，默认不画图", async () => {
	qx.reset();
	saveAccounts(account);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: {
		...settings, CustomIds: "abc123", Custom_abc123_Builtin: "openai", Custom_abc123_Model: "gpt-a",
		Custom_abc123_AuthType: "chatgpt", Custom_abc123_AccountId: account.id,
	} }) });
	const select = panel.select("任务分配", "绘图");
	assert.deepEqual(select.children.map(item => item.textContent), ["不画图"]);
	assert.equal(panel.value("任务分配", "绘图"), "不画图");
	assert.equal(select.value, "");
	assert.equal(panel.barShown(), false);
});

test("QX 绘图行不显示添加按钮，从供应商列表添加独立配置，取消不改草稿，测试只发送绘图密钥", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	const fetch = t.mock.method($task, "fetch", async () => ({
		statusCode: 200, headers: {}, body: JSON.stringify({ data: [{ b64_json: Buffer.from(fakePng(32, 32)).toString("base64") }] }),
	}));
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: settings }) });
	const draw = () => panel.row("任务分配", "绘图");
	assert.doesNotMatch(draw().textContent, /添加|识别/);
	assert.equal(draw().querySelector(".check-action").disabled, true);
	addImage(panel);
	panel.button("取消").click();
	assert.equal(panel.barShown(), false);
	addImage(panel);
	const id = panel.select(CARD, "供应商").value;
	panel.type(panel.input(CARD, "密钥"), "image-key");
	assert.equal(fetch.mock.callCount(), 0);
	panel.cardButton(CARD, "测试绘图").click();
	await panel.settle();
	const [sent] = fetch.mock.calls[0].arguments;
	assert.equal(sent.url, "https://api.openai.com/v1/images/generations");
	assert.equal(sent.headers.Authorization, "Bearer image-key");
	assert.doesNotMatch(JSON.stringify(sent), /mock-access-token/);
	panel.button("完成").click();
	assert.doesNotMatch(draw().textContent, /添加|识别/);
	assert.deepEqual(panel.select("任务分配", "绘图").children.map(item => item.value), ["", id]);
	panel.choose(panel.select("任务分配", "绘图"), id);
	assert.equal(draw().querySelector(".check-action").disabled, false);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().Provider, "openai");
	assert.equal(readSettings().OpenAIAuthType, "chatgpt");
	assert.equal(readSettings().ImageProvider, id);
});

test("QX 从普通模型列表选择绘图型号，查询和测试均使用独立密钥", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	const fetch = t.mock.method($task, "fetch", async ({ method }) => ({
		statusCode: 200, headers: {}, body: JSON.stringify({ data: method === "GET" ? [
			{ id: "gpt-image-1" }, { id: "gpt-image-2" }, { id: "vision", input_modalities: ["image"] },
			{ id: "alias", output_modalities: ["image"] },
		] : [{ b64_json: Buffer.from(fakePng(32, 32)).toString("base64") }] }),
	}));
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: settings }) });
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("GPT").click();
	panel.type(panel.input(CARD, "密钥"), "image-key");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.deepEqual(panel.sheetItems(), ["alias", "gpt-image-1", "gpt-image-2", "vision"]);
	assert.ok(!panel.hasButton("使用推荐"));
	panel.button("gpt-image-2").click();
	await panel.settle();
	assert.equal(panel.input(CARD, "模型").value, "gpt-image-2");
	assert.ok(!panel.hasButton("识别绘图模型"));
	assert.equal(fetch.mock.callCount(), 1);
	panel.cardButton(CARD, "测试绘图").click();
	await panel.settle();
	assert.ok(panel.section(CARD).querySelector(".view-image"));
	const requests = fetch.mock.calls.map(call => call.arguments[0]);
	assert.deepEqual(requests.map(r => r.url), ["https://api.openai.com/v1/models", "https://api.openai.com/v1/images/generations"]);
	assert.equal(JSON.parse(requests[1].body).model, "gpt-image-2");
	assert.ok(requests.every(r => r.headers.Authorization === "Bearer image-key"));
	assert.doesNotMatch(JSON.stringify(requests), /mock-access-token/);
	panel.button("取消").click();
	assert.equal(panel.barShown(), false);
});

test("QX 账号失效后刷新面板，模型测试不可用，切换 API Key 仍可编辑", async () => {
	qx.reset();
	saveAccounts(account);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: settings }) });
	assert.equal(panel.value(CARD, "账号"), account.label);
	saveAccounts({ id: account.id, label: account.label });
	panel.button("刷新账号").click();
	await panel.settle();
	assert.equal(panel.value(CARD, "账号"), "需重新授权");
	assert.ok(panel.cardButton(CARD, "测试连接").disabled);
	panel.button("API Key").click();
	assert.equal(panel.input(CARD, "模型").value, settings.OpenAIModel);
	assert.ok(panel.hasRow(CARD, "密钥"));
});

test("QX 旧 GPT 绘图配置切换账号模式后需重新选择绘图供应商，取消恢复旧配置", async () => {
	qx.reset();
	saveAccounts(account);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({
		set: { Provider: "openai", OpenAIKey: "original-key", ImageProvider: "openai", OpenAISpeed: "fast" },
	}) });
	panel.select(CARD, "供应商");
	await panel.settle();
	assert.equal(panel.value(CARD, "响应速度"), "Fast · 官方文档");
	panel.button("ChatGPT 账号").click();
	panel.choose(panel.select(CARD, "账号"), account.id);
	assert.match(panel.section(CARD).textContent, /回答长度上限不生效/);
	assert.equal(panel.value(CARD, "响应速度"), "默认");
	panel.button("完成").click();
	assert.doesNotMatch(panel.value("任务分配", "对话"), /Fast/);
	assert.equal(panel.value("任务分配", "绘图"), "请选择");
	panel.button("放弃").click();
	assert.match(panel.value("任务分配", "绘图"), /gpt-image/);
	panel.openModel();
	assert.equal(panel.value(CARD, "响应速度"), "Fast · 官方文档");
	assert.equal(readSettings().OpenAIKey, "original-key");
});

test("QX 关闭对话后仅允许改选与账号冲突的绘图配置", async () => {
	qx.reset();
	saveAccounts(account);
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({
		set: { Provider: "openai", OpenAIKey: "original-key", OpenAIModel: "gpt-z", ImageProvider: "openai", EnableChat: "0" },
	}) });
	assert.equal(panel.select("任务分配", "绘图"), null);
	panel.cardButton(CARD, "ChatGPT 账号").click();
	panel.choose(panel.select(CARD, "账号"), account.id);
	panel.button("完成").click();
	const draw = panel.select("任务分配", "绘图");
	assert.ok(draw);
	assert.equal(panel.select("任务分配", "对话"), null);
	panel.choose(draw, "");
	assert.equal(panel.select("任务分配", "绘图"), null);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().OpenAIAuthType, "chatgpt");
	assert.equal(readSettings().ImageProvider, "");
	assert.equal(readSettings().EnableChat, "0");
});

test("QX 切换为 ChatGPT 账号时丢弃未保存的密钥输入，保留原密钥", async () => {
	for (const [prefix, key, provider] of [["OpenAI", "new-key", "openai"], ["Custom_gpt_", "bad key", "custom:gpt"]]) {
		qx.reset();
		saveAccounts(account);
		const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: {
			Provider: provider, [prefix + "Key"]: "original-key", [prefix + "Model"]: "gpt-z",
			...(provider === "custom:gpt" && { CustomIds: "gpt", Custom_gpt_Builtin: "openai" }),
		} }) });
		panel.type(panel.input(CARD, "密钥"), key);
		panel.button("ChatGPT 账号").click();
		panel.choose(panel.select(CARD, "账号"), account.id);
		panel.button("完成").click();
		panel.button("保存").click();
		await panel.settle();
		assert.equal(readSettings()[prefix + "AuthType"], "chatgpt");
		assert.equal(readSettings()[prefix + "Key"], "original-key");
	}
});

test("QX 首次登录选择与 API 预设同名的模型，模型名仍会进入账号草稿", async () => {
	qx.reset();
	saveAccounts(account);
	const panel = await openPanel({ app: "Quantumult X" });
	addGPT(panel);
	panel.choose(panel.select(CARD, "账号"), account.id);
	const input = panel.input(CARD, "模型");
	assert.equal(input.value, "");
	panel.type(input, "gpt-6-luna");
	panel.button("完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().OpenAIModel, "gpt-6-luna");
});

test("QX 面板一次读取账号，订阅同名模型不继承 API 档位，退出后重新检查", t => {
	qx.reset();
	saveAccounts(account);
	saveSettings({ set: { ...settings, OpenAIModel: "gpt-6-luna", OpenAIEffort: "high", OpenAIAccountSpeed: "fast" } });
	const read = t.mock.method($prefs, "valueForKey");
	const view = buildView();
	assert.equal(read.mock.calls.filter(call => call.arguments[0] === "SiriLLMOAuthAccounts").length, 1);
	assert.match(view.modes.chat.pending, /high.*fast/);
	assert.doesNotMatch(JSON.stringify(view), /mock-access-token|mock-refresh-token/);
	saveAccounts();
	assert.equal(buildView().config.ok, false);
});

test("QX 的 Luna 请求 Fast 收到 Standard 时，响应速度保留 Fast，测试详情显示实际速度", async t => {
	qx.reset();
	saveAccounts(account);
	unrefTimers(t);
	const fetch = t.mock.method($task, "fetch", async () => {
		const response = { status: "completed", reasoning: { effort: "none" }, service_tier: "default",
			output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] };
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n" };
	});
	const set = { ...settings, OpenAIModel: "gpt-6-luna", OpenAIEffort: "none", OpenAIAccountSpeed: "fast" };
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set }) });
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(panel.value(CARD, "思考强度"), "None · 实测通过");
	assert.equal(panel.value(CARD, "响应速度"), "Fast · 实测通过");
	assert.deepEqual(panel.select(CARD, "响应速度").children.map(option => option.textContent), ["默认", "Fast · 实测通过"]);
	assert.match(panel.section(CARD).textContent, /测试通过/);
	const details = panel.section(CARD).querySelector(".result").querySelector("details");
	assert.deepEqual(details.textContent.split("\n").slice(-2), [
		"思考：发送 None",
		"速度：发送 Fast · 实际 Standard · 上游降档",
	]);
	assert.doesNotMatch(panel.section(CARD).textContent, /档位未确认|速度 fast 待验证/);
	assert.deepEqual(buildView().testedProviders, ["openai"]);
	assert.equal(readSettings().OpenAIAccountSpeed, "fast");
});

test("QX 诊断默认折叠，隐藏账号详情，刷新时保留草稿并检查本机后端与版本", async t => {
	qx.reset();
	saveAccounts({ ...account, paused: true });
	const calls = [];
	let version = "1.2.3";
	t.mock.method($task, "fetch", async request => {
		calls.push(request.url);
		return { statusCode: 200, body: JSON.stringify({ ok: true, version }) };
	});
	const panel = await openPanel({ app: "Quantumult X", seed: () => {
		saveSettings({ set: settings });
		qx.store.set("SiriLLM", JSON.stringify({
			history: [{ ok: false, ms: 750, t: new Date("2026-12-16T08:09:10").getTime(), feature: "chat", model: "gpt-z", metrics: { version: "1.2.1", stage: "network", category: "network_timeout", calls: 1 } }],
			lastAccount: { name: "上次名称", t: new Date("2026-12-17T03:04:05").getTime(), version: "1.2.2" },
		}));
	} });
	assert.equal(panel.section("诊断").querySelector(".card-head").getAttribute("aria-expanded"), "false");
	panel.type(panel.input("通用", "等待秒数"), "97");
	const section = panel.expand("诊断");
	assert.deepEqual(calls, []);
	const removed = /ChatGPT|用量暂停|账号名预览|上次账号响应|上次名称|请更新/;
	assert.doesNotMatch(section.textContent, removed);
	assert.match(section.textContent, /宿主网络超时/);
	assert.match(panel.value("诊断", "请求脚本"), /^1\.2\.1 · 与面板不同\s*上次请求 12-16 08:09$/);
	assert.match(panel.value("诊断", "账号脚本"), /^1\.2\.2 · 与面板不同\s*上次响应 12-17 03:04:05$/);
	assert.match(panel.value("诊断", "OAuth 后端"), /刷新/);
	for (const [next, expected] of [
		["1.2.3", /^已就绪 · 1\.2\.3$/],
		["1.1.1", /^已就绪 · 1\.1\.1 · 与面板不同$/],
		["invalid", /^未就绪/],
	]) {
		version = next;
		panel.cardButton("诊断", "刷新诊断").click();
		await panel.settle();
		assert.match(panel.value("诊断", "OAuth 后端"), expected);
		assert.equal(panel.hasRow("诊断", "OAuth 已就绪"), false);
	}
	assert.deepEqual(calls, Array(3).fill("http://127.0.0.1:9999/siri-llm/oauth/status"));
	assert.doesNotMatch(panel.section("诊断").textContent, removed);
	assert.equal(panel.input("通用", "等待秒数").value, "97");
	assert.ok(panel.barShown());
	assert.doesNotMatch(panel.section("诊断").textContent, /mock-access-token|mock-refresh-token|clientId|undefined/);
});

test("QX 凭证加密紧随本地存储，区分账号读取失败、未登录和后端离线", async t => {
	qx.reset();
	const key = seedVault(qx.store);
	const backend = t.mock.method($task, "fetch", async () => ({ statusCode: 503, body: "{}" }));
	const panel = await openPanel({ app: "Quantumult X" });
	panel.expand("诊断");
	assert.deepEqual(panel.labels("诊断").slice(-2), ["本地存储", "凭证加密"]);
	assert.equal(panel.value("诊断", "凭证加密"), "已启用");
	assert.deepEqual(panel.calls.map(call => call.action), ["state"]);
	panel.type(panel.input("通用", "等待秒数"), "81");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.value("诊断", "凭证加密"), "已启用");
	assert.equal(backend.mock.callCount(), 0);
	qx.store.set("SiriLLMOAuthAccounts", "invalid-json");
	for (const label of ["已启用 · 账号凭证读取失败", "已启用"]) {
		panel.cardButton("诊断", "刷新诊断").click();
		await panel.settle();
		assert.equal(panel.value("诊断", "凭证加密"), label);
		assert.match(panel.value("诊断", "OAuth 后端"), /未就绪/);
		assert.ok(!panel.dump().includes(key));
		qx.store.delete("SiriLLMOAuthAccounts");
	}
	assert.equal(backend.mock.callCount(), 2);
});

test("QX 诊断只读最新请求或放行，缺版本不能沿用旧版本，刷新保留草稿", async t => {
	qx.reset();
	const send = t.mock.method($task, "fetch", async () => ({ statusCode: 503, body: "{}" }));
	const panel = await openPanel({ app: "Quantumult X" });
	panel.expand("诊断");
	assert.equal(panel.value("诊断", "请求脚本"), "暂无记录");
	assert.equal(panel.value("诊断", "账号脚本"), "暂无记录");
	panel.type(panel.input("通用", "等待秒数"), "97");
	const old = { ok: true, t: new Date("2026-12-05T11:22:33").getTime(), ms: 300, feature: "chat", metrics: { version: "0.9.0" } };
	const recent = new Date("2026-12-18T20:21:22").getTime();
	for (const [record, expected] of [
		[{ ok: true, ms: 20, metrics: { calls: 1 } }, /^未记录版本\s*上次请求 12-18 20:21$/],
		[{ pass: true }, /^未记录版本\s*上次放行 12-18 20:21$/],
		[{ pass: true, metrics: { version: "1.2.3" } }, /^1\.2\.3\s*上次放行 12-18 20:21$/],
	]) {
		qx.store.set("SiriLLM", JSON.stringify({
			last: old, history: [{ ...record, feature: "chat", t: recent }, old],
			lastAccount: { name: "旧版账号名", t: recent },
		}));
		panel.cardButton("诊断", "刷新诊断").click();
		await panel.settle();
		assert.match(panel.value("诊断", "请求脚本"), expected);
		assert.match(panel.value("诊断", "账号脚本"), /^未记录版本\s*上次响应 12-18 20:21:22$/);
		assert.doesNotMatch(panel.section("诊断").textContent, /0\.9\.0|旧版账号名|请更新/);
	}
	assert.equal(send.mock.callCount(), 3);
	for (const call of send.mock.calls) assert.equal(call.arguments[0].url, "http://127.0.0.1:9999/siri-llm/oauth/status");
	assert.equal(panel.input("通用", "等待秒数").value, "97");
	assert.ok(panel.barShown());
});

test("QX 新版放行记录带请求脚本版本，最近请求不显示模型调用详情", async t => {
	qx.reset();
	t.mock.method(Date, "now", () => new Date("2026-12-18T20:21:22").getTime());
	recordPass("vision", true);
	assert.deepEqual(JSON.parse(qx.store.get("SiriLLM")).history[0].metrics, { version: "1.2.3" });
	const panel = await openPanel({ app: "Quantumult X" });
	const row = panel.section("最近请求").querySelector(".log");
	assert.match(row.textContent, /原样交给百度/);
	assert.doesNotMatch(row.textContent, /模型调用|调用次数|未发送模型请求/);
	assert.ok(!row.querySelector("details"));
	panel.expand("诊断");
	assert.match(panel.value("诊断", "请求脚本"), /^1\.2\.3\s*上次放行 12-18 20:21$/);
	assert.equal(qx.calls.length, 0);
});
