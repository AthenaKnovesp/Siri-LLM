import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { getSecret } from "./vault-fixtures.mjs";
import { bytesToBase64 } from "../src/core/bytes.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { configId } from "../src/llm/request.mjs";
import { recordTest } from "../src/core/state.mjs";
import { FORMATS, TEMPLATES } from "../src/config/custom.mjs";
import { PROVIDERS } from "../src/config/providers.mjs";
import { readSettings, saveSettings } from "../src/config/settings.mjs";
import { buildView } from "../src/web/web-api.mjs";
import { fakePng, startFakeProvider, stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";

/**
 * 设置面板里的自定义服务商：从配置列表或下拉框的「添加供应商」选模板，到编辑、保存、删除。
 * 面板里的一切改动先是草稿，点「保存」才写入；新建的服务商也一样。
 */

const GROK = { Provider: "grok", GrokKey: "xai-abcdefghijkl" };
// 删除当前配置时会明确询问改用 Grok，面板需要核对该目标已通过连接测试。
const testedGrok = () => recordTest({ ok: true, ms: 10, provider: "grok", connectionId: configId(resolveConfig(GROK), { connectionOnly: true }) });
const CARD = "模型供应商";
const TASKS = "任务分配";
const MAIN_FIELDS = ["供应商", "调用协议", "地址", "密钥", "模型", "思考强度", "响应速度"];
const BUILTIN_FIELDS = MAIN_FIELDS.filter(name => !["调用协议", "地址"].includes(name));
const protocolSelect = panel => panel.select(CARD, "调用协议");
const selectedProtocol = panel => protocolSelect(panel).value;
const ADD = "__add__";
const GROK_NAME = PROVIDERS.grok.model;
const groups = panel => panel.section(CARD).findAll(element => element.hasClass("provider-group"));
function providerRows(panel, id) {
	const rows = [];
	for (const group of groups(panel)) {
		group.click();
		const items = panel.sheet().findAll(el => el.hasClass("provider"));
		const selected = items.find(item => item.getAttribute("data-id") === id);
		if (selected) return selected;
		rows.push(...items);
		panel.button("关闭").click();
	}
	return rows;
}
const configNames = panel => providerRows(panel).map(element => element.querySelector(".l1").textContent);
const deleteButton = (panel, id) => providerRows(panel, id).parent.querySelector(".delete-provider");

function checkRelayInputs(panel) {
	const address = panel.input(CARD, "地址");
	const key = panel.input(CARD, "密钥");
	assert.match(address.type ?? address.attrs.type, /^(text|url)$/);
	assert.equal(key.type ?? key.attrs.type, "password");
}

function openConfig(panel, id) {
	const row = providerRows(panel, id);
	assert.ok(row.click, "配置列表中缺少 " + id);
	panel.button("关闭").click();
	panel.choose(panel.select(CARD, "供应商"), id);
	assert.equal(panel.select(CARD, "供应商").value, id);
}

function finish(panel) {
	const selected = panel.select(CARD, "供应商").value;
	panel.button("完成").click();
	assert.equal(panel.section(CARD).querySelector(".editor-mask"), null);
	return selected;
}

/** 从配置列表的「添加供应商」选模板。 */
async function addFrom(panel, template) {
	panel.cardButton(CARD, "添加供应商").click();
	panel.pickTemplate(template);
	await panel.settle();
}

/** 只有分配任务才会启用正在编辑的配置。 */
function assign(panel, task, value) {
	panel.expand(TASKS);
	const select = panel.select(TASKS, task);
	assert.ok(select.children.some(option => option.value === value), `「${task}」未提供配置 ${value}`);
	panel.choose(select, value);
}

const taskOptions = (panel, task) => panel.select(TASKS, task).children.map(option => option.textContent);
const pong = { choices: [{ message: { content: "pong" } }] };

/** 只替换上游 HTTP 响应，面板和后端仍走实际的连接测试、参数校验和缓存逻辑。 */
function stubProvider(t) {
	return stubHttp(t, "post", ({ url, body: request }, done) => {
		let body = request.includes("7319") ? { choices: [{ message: { content: "7319" } }] } : pong;
		if (url.endsWith("/responses")) body = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] };
		if (url.endsWith("/messages")) body = { content: [{ type: "text", text: "pong" }] };
		if (url.endsWith("/images/generations")) body = { data: [{ b64_json: bytesToBase64(fakePng(32, 32)) }] };
		done(null, { status: 200 }, JSON.stringify(body));
	});
}

async function verifyConnection(panel) {
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	const result = panel.section(CARD).querySelector(".result");
	assert.ok(result?.hasClass("good"), result?.textContent || "未显示连接测试结果");
}

async function draw(panel) {
	panel.expand(TASKS);
	panel.row(TASKS, "绘图").querySelector("button").click();
	await panel.settle();
	assert.equal(panel.row(TASKS, "绘图").querySelector(".badge").textContent, "通过");
	assert.ok(panel.section(TASKS).querySelector(".result").hasClass("good"));
}

/** 下拉框里某个名字对应的值（自定义服务商的值是 custom:<随机编号>，测试里只知道名字） */
const optionValue = (select, name) => select.children.find(option => option.textContent === name).value;

/** 保存后读出新建的那一份的编号 */
const savedId = () => readSettings().CustomIds.split(",").at(-1);
const field = (id, name) => readSettings()[`Custom_${id}_${name}`];

test("服务商下拉框最后一项是「+ 添加供应商……」：选它不算一次修改，弹出模板列表，下拉框退回原来的选择", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	const options = panel.select(CARD, "供应商").children.map(option => [option.value, option.textContent]);
	assert.deepEqual(options.at(-1), [ADD, "+ 添加供应商……"]);

	assert.equal(panel.sheet(), null);
	panel.choose(panel.select(CARD, "供应商"), ADD);
	assert.ok(panel.sheet(), "弹出了模板列表");
	assert.equal(panel.barShown(), false, "选「添加」本身不改任何设置");
	assert.equal(panel.select(CARD, "供应商").value, "grok", "下拉框退回原来的选择");
	assert.equal(panel.value(CARD, "供应商"), "Grok");

	panel.button("取消").click();
	assert.equal(panel.sheet(), null);
	assert.equal(panel.barShown(), false);
});

test("添加供应商按 ASCII 升序排列品牌及各组模板，不重复展示品牌或供应商下拉框", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	panel.cardButton(CARD, "添加供应商").click();
	const sheet = panel.sheet();
	assert.equal(sheet.findAll(el => el.tagName === "SELECT").length, 0);
	assert.equal(sheet.findAll(el => el.hasClass("label") && el.textContent === "供应商").length, 0);
	assert.doesNotMatch(sheet.textContent, /选择内置服务/);
	const brands = sheet.querySelector(".brands").children;
	const names = brands.map(item => item.textContent);
	assert.deepEqual(names, ["Claude", "DeepSeek", "GPT", "Gemini", "Grok", "中转"]);
	for (const item of brands) {
		assert.equal(item.tagName, "BUTTON");
		assert.equal(item.querySelector("use").getAttribute("href"), "#ic-" + item.getAttribute("data-id"));
	}
	assert.ok(panel.templateItems().every(([name]) => !names.includes(name)));
	const label = id => FORMATS.find(item => item.id === id).label;
	const groups = ["通用", "常用服务", "本机"];
	const expected = groups.flatMap(group => TEMPLATES.filter(t => t.group === group).map(t => t.name).sort());
	const items = panel.templateItems();
	assert.deepEqual(items.map(([name]) => name), expected);
	const hints = new Map(items);
	for (const item of TEMPLATES) {
		const format = label(item.format);
		assert.equal(hints.get(item.name), [item.name !== format && format, item.note || item.url.replace(/^https?:\/\//, "")].filter(Boolean).join(" · "));
	}
	assert.deepEqual(
		panel.sheet().findAll(element => element.hasClass("group-title")).map(element => element.textContent),
		groups,
	);
	assert.deepEqual(panel.templateItems().find(([name]) => name === "OpenRouter"), ["OpenRouter", "OpenAI 兼容 · 一个密钥用很多家的模型"]);
	assert.deepEqual(panel.templateItems().find(([name]) => name === "Mistral"), ["Mistral", "OpenAI 兼容 · api.mistral.ai/v1"]);
	assert.deepEqual(panel.templateItems().find(([name]) => name === "MiniMax（Claude 格式）"), ["MiniMax（Claude 格式）", "Claude 格式 · 国内，用 Claude 格式"]);
	assert.deepEqual(panel.templateItems().find(([name]) => name === "OpenAI Responses"), ["OpenAI Responses", "走 /responses 接口"], "名字和格式名一样时，说明里不重复写格式");
});

test("添加供应商只显示基础字段，取消和完成并排在标题右侧，保留原有任务分配", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenRouter");
	assert.equal(panel.sheet(), null, "选完就收起");
	assert.deepEqual(panel.labels(CARD), MAIN_FIELDS);
	assert.ok(panel.cardButton(CARD, "测试连接"));
	assert.equal(panel.hasRow(CARD, "接口格式"), false);
	assert.equal(panel.value(CARD, "供应商"), "OpenRouter");
	assert.equal(panel.input(CARD, "地址").value, "https://openrouter.ai/api/v1");
	assert.equal(panel.input(CARD, "模型").value, "");
	assert.equal(panel.input(CARD, "模型").attrs.placeholder, "必填");
	assert.equal(panel.input(CARD, "密钥").attrs.placeholder, "没有可以留空");
	assert.equal(panel.barCount(), "4 项未保存", "编号清单、模板、格式、地址");
	const dialog = panel.section(CARD).querySelector(".editor-mask");
	const head = dialog.querySelector(".sheet-head");
	assert.equal(head.children[0].textContent, "配置供应商");
	assert.deepEqual(head.children[1].children.map(button => button.textContent), ["取消", "完成"]);
	assert.equal(dialog.querySelector(".foot"), null);
	assert.doesNotMatch(dialog.textContent, /高级选项|获取能力|刷新能力|当前模型|预计发送|名称留空|额外收费/);
	finish(panel);
	assert.deepEqual(configNames(panel), [GROK_NAME, "OpenRouter"]);
	assert.equal(panel.section(TASKS).querySelector(".card-head").getAttribute("aria-expanded"), "true");
	assert.ok(panel.cardButton(TASKS, "一键测试"));
	assert.equal(panel.value(TASKS, "对话"), GROK_NAME);
	assert.deepEqual(taskOptions(panel, "对话"), [], "原有绑定只显示在行右侧，未测试的配置不可选");
	assert.deepEqual(taskOptions(panel, "写作"), ["跟随对话"]);
	assert.deepEqual(taskOptions(panel, "识图"), ["跟随对话"]);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	assert.deepEqual(readSettings(), {}, "还没保存");
});

test("填好模型和密钥并测试后再分配任务，概览显示型号和档位，密钥始终遮住", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubProvider(t);
	panel.go("模型");
	await addFrom(panel, "OpenRouter");
	panel.type(panel.input(CARD, "模型"), "openai/gpt-5");
	panel.type(panel.input(CARD, "密钥"), "sk-or-secret-0123456789abcdef");
	const name = "openai/gpt-5";
	const selected = finish(panel);
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "对话"), []);
	openConfig(panel, selected);
	await verifyConnection(panel);
	finish(panel);
	assert.deepEqual(taskOptions(panel, "对话"), [name]);
	assert.deepEqual(taskOptions(panel, "写作"), ["跟随对话", name]);
	assert.deepEqual(taskOptions(panel, "识图"), ["跟随对话", name]);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	assign(panel, "对话", selected);
	panel.button("保存").click();
	await panel.settle();

	const id = savedId();
	assert.match(id, /^[a-z0-9]{6}$/);
	const save = panel.calls.find(call => call.action === "save");
	assert.deepEqual(Object.keys(save.body.set).sort(), ["CustomIds", "Provider", ...["Format", "Key", "Model", "Template", "URL"].map(key => "Custom_" + id + "_" + key)].sort());
	assert.deepEqual([field(id, "Template"), field(id, "Format"), field(id, "URL"), field(id, "Model"), readSettings().Provider], ["openrouter", "openai", "https://openrouter.ai/api/v1", "openai/gpt-5", "custom:" + id]);
	assert.equal(field(id, "Name"), undefined);
	assert.equal(panel.barShown(), false);

	assert.equal(requests.length, 1, "只在点击测试时调用模型");
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "对话"), [name], "保存后仍可分配");
	assert.equal(panel.input(CARD, "密钥").attrs.placeholder, "已填写");
	assert.equal(panel.input(CARD, "密钥").value, "");
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 默认 · 响应 默认");
	assert.equal(panel.hero().querySelector(".big").textContent, "openai/gpt-5");
	assert.doesNotMatch(panel.hero().textContent, /sk-o|密钥来源|恢复服务商/);
	assert.equal(panel.hero().querySelector(".hero").children[0].querySelector(".badge"), null);
	assert.deepEqual(panel.pill(), { text: "已接管", tone: "good" });
	assert.equal(panel.app.querySelector(".sub").textContent, panel.page());
	for (const name of panel.tabNames()) {
		panel.go(name);
		assert.ok(!panel.dump().includes("0123456789abcdef"), `「${name}」页里出现了密钥`);
	}
});

test("还没填模型时仍能保存配置，但不能分配任务，也不改变当前对话供应商", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "Groq");
	const selected = finish(panel);
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "对话"), []);
	panel.choose(panel.select(TASKS, "对话"), selected);
	assert.equal(panel.value(TASKS, "对话"), GROK_NAME);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.toast().textContent, "已保存");
	assert.equal(field(savedId(), "Name"), undefined);
	assert.equal(field(savedId(), "Template"), "groq");
	assert.deepEqual(configNames(panel), [GROK_NAME, "Groq"]);
	assert.equal(readSettings().Provider, undefined);
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "对话"), []);
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 Low · 响应 默认");
});

test("旧版已绑定的配置没有填模型时仍在概览提示未配置", async () => {
	const panel = await openPanel({
		args: GROK,
		seed: () => saveSettings({ set: { Provider: "custom:legacy", CustomIds: "legacy", Custom_legacy_Template: "groq", Custom_legacy_URL: "https://groq.test/v1" } }),
	});
	assert.doesNotMatch(panel.hero().textContent, /模型名称没填/);
	assert.deepEqual(panel.pill(), { text: "未配置", tone: "bad" });
	assert.equal(panel.hasHeroRow("密钥"), false);
});

test("修改已验证的模型后立即取消可选资格，还原模型可复用结果，原连接复测失败则必须重新通过", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubHttp(t, "post", (_, done, count) => {
		if (count === 2) return done(null, { status: 401 }, '{"error":{"message":"invalid key"}}');
		done(null, { status: 200 }, JSON.stringify(pong));
	});
	panel.go("模型");
	await addFrom(panel, "OpenRouter");
	panel.type(panel.input(CARD, "模型"), "model-a");
	await verifyConnection(panel);
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "对话"), ["model-a"]);
	panel.type(panel.input(CARD, "模型"), "model-b");
	assert.deepEqual(taskOptions(panel, "对话"), []);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	panel.type(panel.input(CARD, "模型"), "model-a");
	panel.input(CARD, "模型").dispatch("change");
	await panel.settle();
	assert.deepEqual(taskOptions(panel, "对话"), ["model-a"]);
	assert.equal(requests.length, 1, "还原时只读本地记录");
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	assert.ok(panel.section(CARD).querySelector(".result").hasClass("bad"));
	assert.deepEqual(taskOptions(panel, "对话"), []);
	assert.deepEqual(taskOptions(panel, "写作"), ["跟随对话"]);
	await verifyConnection(panel);
	assert.deepEqual(taskOptions(panel, "对话"), ["model-a"]);
	assert.equal(requests.length, 3);
});

test("同一配置 A 保存并测通，草稿 B 也测通后取消，A 可直接分配且重开仍有效", async t => {
	const panel = await openPanel({ seed: () => saveSettings({ set: {
		Provider: "relay", RelayURL: "https://relay.example/v1", RelayKey: "sample", RelayModel: "model-a",
	} }) });
	const requests = stubProvider(t);
	panel.go("模型");
	openConfig(panel, "relay");
	await verifyConnection(panel);
	finish(panel);
	await panel.settle();
	assert.deepEqual(taskOptions(panel, "对话"), ["model-a"]);
	openConfig(panel, "relay");
	panel.type(panel.input(CARD, "模型"), "model-b");
	await verifyConnection(panel);
	assert.deepEqual(taskOptions(panel, "对话"), ["model-b"]);
	panel.button("取消").click();
	await panel.settle();
	assert.equal(panel.barShown(), false);
	assert.equal(readSettings().RelayModel, "model-a");
	assert.deepEqual(taskOptions(panel, "对话"), ["model-a"]);
	assign(panel, "写作", "relay");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.toast().textContent, "已保存");
	assert.equal(readSettings().ComposeProvider, "relay");
	assert.equal(panel.value(TASKS, "写作"), "model-a");
	const snapshot = new Map(surge.store);
	const reopened = await openPanel({ seed: () => {
		for (const [key, value] of snapshot) surge.store.set(key, value);
	} });
	assert.deepEqual(taskOptions(reopened, "对话"), ["model-a"]);
	assert.equal(reopened.value(TASKS, "写作"), "model-a");
	assert.deepEqual(requests.map(r => JSON.parse(r.body).model), ["model-a", "model-b"]);
});

test("同一个模板添加几次：名字重复就加序号（二、三……），方便分辨", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	const expected = [GROK_NAME, "OpenAI 兼容", "OpenAI 兼容 2", "OpenAI 兼容 3"];
	for (let i = 1; i <= 3; i++) {
		await addFrom(panel, "OpenAI 兼容");
		finish(panel);
		assert.deepEqual(configNames(panel), expected.slice(0, i + 1));
	}
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().CustomIds.split(",").length, 3);
	assert.deepEqual(configNames(panel), expected, "保存后自动名称及序号保持不变");
	for (const id of readSettings().CustomIds.split(",")) {
		assert.equal(field(id, "Template"), "blank-openai");
		assert.equal(field(id, "Name"), undefined, "自动序号不写成手动名称");
	}
});

test("供应商按品牌 ASCII 升序，修改型号后保留品牌顺序和原任务绑定", async () => {
	const panel = await openPanel({ args: { ...GROK, GeminiKey: "gemini", ClaudeKey: "claude", RelayModel: "relay", DeepSeekKey: "deepseek", OpenAIKey: "test", ComposeProvider: "claude" } });
	panel.go("模型");
	const models = [PROVIDERS.claude.model, PROVIDERS.deepseek.model, PROVIDERS.openai.model, PROVIDERS.gemini.model, GROK_NAME, "relay"];
	assert.deepEqual(groups(panel).map(group => group.querySelector(".l1").textContent), ["Claude", "DeepSeek", "GPT", "Gemini", "Grok", "中转"]);
	assert.deepEqual(configNames(panel), models);
	panel.openModel();
	panel.type(panel.input(CARD, "模型"), "Alpha");
	panel.cardButton(CARD, "完成").click();
	models[4] = "Alpha";
	assert.deepEqual(configNames(panel), models);
	assert.equal(panel.value(TASKS, "对话"), "Alpha");
	assert.equal(panel.value(TASKS, "写作"), PROVIDERS.claude.model);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(configNames(panel), models);
	assert.deepEqual(readSettings(), { GrokModel: "Alpha" });
});

test("首次和再次添加中转可分别命名，同名模型按中转区分，名称不发给上游", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubProvider(t);
	for (const name of ["团队 A", "团队 B"]) {
		panel.cardButton(CARD, "添加供应商").click();
		panel.button("中转").click();
		assert.deepEqual(panel.labels(CARD), ["供应商", "中转名称", ...MAIN_FIELDS.slice(1)]);
		assert.equal(panel.input(CARD, "中转名称").value, "");
		panel.type(panel.input(CARD, "中转名称"), " " + name + " ");
		panel.type(panel.input(CARD, "地址"), "https://relay.test/v1");
		panel.type(panel.input(CARD, "模型"), "demo");
		await verifyConnection(panel);
		finish(panel);
		panel.button("保存").click();
		await panel.settle();
		assert.equal(panel.barShown(), false, panel.toast().textContent);
	}
	assert.equal(readSettings().RelayDisplayName, "团队 A");
	assert.equal(field(savedId(), "DisplayName"), "团队 B");
	assert.deepEqual(groups(panel).map(group => group.querySelector(".l1").textContent), ["Grok", "团队 A", "团队 B"]);
	assert.deepEqual(taskOptions(panel, "对话"), ["demo · 团队 A", "demo · 团队 B"]);
	assert.deepEqual(requests.map(r => JSON.parse(r.body).model), ["demo", "demo"]);
	assert.doesNotMatch(JSON.stringify(requests), /团队/);
});

test("收费确认同时显示中转供应商、实际请求型号和同名配置的序号", async () => {
	const panel = await openPanel({ args: {
		Provider: "relay", RelayURL: "https://first.test", RelayDisplayName: "工作室", RelayModel: "same",
		ComposeProvider: "custom:abc", CustomIds: "abc", Custom_abc_Template: "relay", Custom_abc_DisplayName: "工作室",
		Custom_abc_URL: "https://second.test", Custom_abc_Model: "same", Custom_abc_Body: '{"model":"actual"}',
		ImageProvider: "relay", ImageModel: "artist",
	} });
	for (const [card, button] of [["任务模型", "测试连接"], [TASKS, "一键测试"]]) {
		panel.cardButton(card, button).click();
		await panel.settle();
		const message = panel.dialog().textContent;
		assert.match(message, /对话.*工作室.*same/);
		assert.match(message, /绘图.*工作室.*artist/);
		assert.match(message, /写作.*工作室.*actual.*same 2/);
		assert.match(message, /识图.*工作室.*same/);
		panel.answer("取消");
		await panel.settle();
	}
	assert.deepEqual(surge.calls, []);
});

test("刷新诊断同步其他页面保存的品牌、图标、型号、档位及测试资格，保留本页草稿", async () => {
	const panel = await openPanel({ args: GROK, seed: testedGrok });
	panel.type(panel.input("通用", "等待秒数"), "83");
	const set = { Provider: "openai", OpenAIKey: "new-test-key", OpenAIModel: "gpt-6-luna", OpenAIEffort: "high", OpenAISpeed: "fast" };
	saveSettings({ set });
	recordTest({ ok: true, ms: 12, provider: "openai", connectionId: configId(resolveConfig({ ...set, Timeout: "83" }), { connectionOnly: true }) });
	panel.expand("诊断");
	panel.cardButton("诊断", "刷新诊断").click();
	await panel.settle();
	assert.equal(panel.input("通用", "等待秒数").value, "83");
	assert.equal(panel.barCount(), "1 项未保存");
	const row = panel.hero().querySelector(".hero").children[0];
	assert.equal(row.querySelector(".chip").getAttribute("aria-label"), "GPT");
	assert.equal(row.querySelector("use").getAttribute("href"), "#ic-openai");
	assert.equal(row.querySelector(".big").textContent, "gpt-6-luna");
	assert.equal(row.querySelector(".eyebrow").textContent, "思考 High · 响应 Fast");
	assert.equal(panel.value(TASKS, "对话"), "gpt-6-luna · High · Fast");
	assert.ok(taskOptions(panel, "对话").includes("gpt-6-luna · High · Fast"));
	assert.equal(panel.input(CARD, "模型").value, "gpt-6-luna");
	assert.deepEqual(surge.calls, []);
});

test("其他页面改址后不能把原地址的密钥草稿保存到新中转，刷新只清理失去绑定的密钥", async () => {
	const panel = await openPanel({ seed: () => saveSettings({ set: {
		Provider: "relay", RelayURL: "https://one.test/v1", RelayKey: "old-key", RelayModel: "model",
	} }) });
	groups(panel)[0].click();
	panel.button("编辑").click();
	panel.type(panel.input(CARD, "密钥"), "draft-for-one");
	panel.cardButton(CARD, "完成").click();
	await panel.settle();
	panel.type(panel.input("通用", "等待秒数"), "73");
	saveSettings({ set: { RelayURL: "https://two.test/v1", RelayKey: "new-key" } });
	panel.button("保存").click();
	await panel.settle();
	assert.match(panel.toast().textContent, /刷新/);
	assert.equal(panel.barCount(), "2 项未保存");
	assert.equal(readSettings().RelayKey, "new-key");
	assert.equal(readSettings().Timeout, undefined);
	panel.openModel();
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.doesNotMatch(panel.sheet().textContent, /核对中转地址/);
	assert.match(panel.cardButton(CARD, "测试连接").parent.parent.textContent, /刷新/);
	assert.deepEqual(surge.calls, [], "不会用原地址的密钥请求新中转的模型目录");
	panel.button("取消").click();
	panel.cardButton(CARD, "取消").click();
	panel.button("关闭").click();
	panel.expand("诊断");
	panel.cardButton("诊断", "刷新诊断").click();
	await panel.settle();
	assert.equal(panel.barCount(), "1 项未保存");
	assert.equal(panel.input("通用", "等待秒数").value, "73");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false);
	assert.equal(readSettings().Timeout, "73");
	assert.equal(readSettings().RelayKey, "new-key");
	assert.deepEqual(surge.calls, []);
});

test("两页分别新增模型，刷新诊断再保存同时保留另一页的配置和本页草稿", async () => {
	const panel = await openPanel({ args: GROK });
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("Grok").click();
	panel.type(panel.input(CARD, "模型"), "local");
	const local = finish(panel).slice("custom:".length);
	saveSettings({ set: { CustomIds: "other", Custom_other_Builtin: "grok", Custom_other_Model: "remote", Custom_other_Key: "remote-key" } });
	panel.expand("诊断");
	panel.cardButton("诊断", "刷新诊断").click();
	await panel.settle();
	assert.deepEqual(configNames(panel), [GROK_NAME, "local", "remote"]);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false, panel.toast().textContent);
	assert.equal(field(local, "Model"), "local");
	assert.equal(field("other", "Model"), "remote");
	assert.equal(field("other", "Key"), "remote-key");
});

test("编辑中转名称同步本组模型，可撤销和清空，保留测试资格", async t => {
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "first" } });
	const requests = stubProvider(t);
	providerRows(panel, "relay").click();
	await verifyConnection(panel);
	panel.cardButton(CARD, "完成").click();
	const rename = async (name, value, cancel = false) => {
		groups(panel)[0].click();
		panel.button("编辑").click();
		assert.equal(panel.input(CARD, "中转名称").value, name);
		panel.type(panel.input(CARD, "中转名称"), value);
		panel.cardButton(CARD, cancel ? "取消" : "完成").click();
		if (cancel) panel.button("关闭").click();
		await panel.settle();
	};
	await rename("", "工作");
	groups(panel)[0].click();
	panel.button("添加模型").click();
	assert.equal(panel.hasRow(CARD, "中转名称"), false);
	panel.type(panel.input(CARD, "模型"), "second");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(field(savedId(), "DisplayName"), "工作");
	await rename("工作", "已取消", true);
	assert.equal(panel.barShown(), false);
	await rename("工作", "日常");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(groups(panel).length, 1);
	assert.equal(groups(panel)[0].querySelector(".l1").textContent, "日常");
	assert.equal(field(savedId(), "DisplayName"), "日常");
	assert.equal(readSettings().RelayDisplayName, "日常");
	await rename("日常", "");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(groups(panel)[0].querySelector(".l1").textContent, "中转");
	assert.deepEqual(taskOptions(panel, "对话"), ["first"]);
	assert.equal(requests.length, 1);
});

test("添加中转时切换供应商不保存空模板，填写再清空也一样", async () => {
	const panel = await openPanel({ args: { ...GROK, RelayModel: "first", RelayURL: "https://relay.test/v1" } });
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	const picker = panel.select(CARD, "供应商");
	assert.equal(optionValue(picker, "中转 · first"), "relay");
	panel.type(panel.input(CARD, "密钥"), "temporary");
	panel.type(panel.input(CARD, "密钥"), "");
	panel.choose(picker, "deepseek");
	panel.type(panel.input(CARD, "模型"), "second");
	finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { DeepSeekModel: "second" });
});

test("地址校验错误重新打开对应的供应商，允许直接修正", async () => {
	const panel = await openPanel({ args: { ...GROK, RelayModel: "first" } });
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	panel.type(panel.input(CARD, "地址"), "invalid");
	panel.type(panel.input(CARD, "模型"), "second");
	const id = finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.ok(panel.section(CARD).querySelector(".editor-mask"));
	assert.equal(panel.select(CARD, "供应商").value, id);
	assert.equal(panel.input(CARD, "地址").value, "invalid");
	panel.type(panel.input(CARD, "地址"), "https://new.test/v1");
	finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(field(savedId(), "Model"), "second");
});

test("删除后重新添加中转，清空临时密钥及多选都不能恢复旧密钥", async t => {
	const url = "https://relay.test/v1";
	const panel = await openPanel({ args: { ...GROK, RelayModel: "old", RelayURL: url, RelayKey: "old-key" } });
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '["alpha","beta"]'));
	panel.go("模型");
	deleteButton(panel, "relay").click();
	panel.answer("删除");
	await panel.settle();
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	panel.type(panel.input(CARD, "地址"), url);
	panel.type(panel.input(CARD, "密钥"), "temporary");
	panel.type(panel.input(CARD, "密钥"), "");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.equal(gets[0].headers.Authorization, undefined);
	for (const text of ["多选", "alpha", "beta", "完成"]) panel.button(text).click();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().RelayKey, "");
	assert.equal(field(savedId(), "Key"), undefined);
	assert.equal(field(savedId(), "Model"), "beta");
	assert.equal(field(savedId(), "URL"), url);
});

test("删除免密中转后在新地址多选，不复制旧地址", async t => {
	const panel = await openPanel({ args: { ...GROK, RelayModel: "old", RelayURL: "https://old.test/v1" } });
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '["alpha","beta"]'));
	panel.go("模型");
	deleteButton(panel, "relay").click();
	panel.answer("删除");
	await panel.settle();
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	panel.type(panel.input(CARD, "地址"), "https://new.test/v1");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	for (const text of ["多选", "alpha", "beta", "完成"]) panel.button(text).click();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.toast().textContent, "已保存");
	assert.equal(readSettings().RelayURL, "https://new.test/v1");
	assert.equal(field(savedId(), "URL"), readSettings().RelayURL);
});

test("再次添加中转使用独立配置，同一地址的两个模型互不覆盖", async t => {
	const args = { Provider: "relay", RelayURL: "https://relay.test/v1", RelayKey: "first-key", RelayModel: "first" };
	const panel = await openPanel({ args });
	const requests = stubProvider(t);
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	assert.equal(panel.value(CARD, "供应商"), "中转");
	assert.equal(panel.input(CARD, "地址").value, "");
	assert.equal(panel.input(CARD, "密钥").attrs.placeholder, "没有可以留空");
	assert.equal(panel.input(CARD, "模型").value, "");
	panel.type(panel.input(CARD, "地址"), args.RelayURL);
	panel.type(panel.input(CARD, "密钥"), "second-key");
	checkRelayInputs(panel);
	panel.type(panel.input(CARD, "模型"), "second");
	await verifyConnection(panel);
	const second = finish(panel);
	assert.match(second, /^custom:/);
	assign(panel, "写作", second);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(groups(panel).length, 2);
	assert.notEqual(groups(panel)[0].querySelector(".l2").textContent, groups(panel)[1].querySelector(".l2").textContent);
	assert.match(groups(panel)[0].querySelector(".l2").textContent, /^https:\/\/r\*\*\* · [a-f0-9]{6}$/);
	assert.deepEqual(groups(panel).map(group => group.querySelector(".badge").textContent), ["1 个模型", "1 个模型"]);
	assert.doesNotMatch(panel.section(CARD).textContent, /first|second|relay\.test/);
	assert.deepEqual(configNames(panel), ["first", "second"]);
	assert.equal(panel.value(TASKS, "对话"), "first");
	assert.equal(panel.value(TASKS, "写作"), "second");
	openConfig(panel, "relay");
	await verifyConnection(panel);
	assert.deepEqual(requests.map(r => [JSON.parse(r.body).model, r.headers.Authorization]), [
		["second", "Bearer second-key"], ["first", "Bearer first-key"],
	]);
});

test("旧中转的配置名称不再显示，概览、模型列表和任务分配都使用实际型号", async t => {
	const model = "gemini-3.5-flash-lite";
	const original = {
		Provider: "custom:abc", CustomIds: "abc", Custom_abc_Template: "relay",
		Custom_abc_Name: "aaaa", Custom_abc_URL: "https://relay.test/v1", Custom_abc_Model: model,
	};
	const panel = await openPanel({ seed: () => surge.store.set("SiriLLMSettings", JSON.stringify(original)) });
	const calls = stubProvider(t);
	assert.equal(panel.hero().querySelector(".big").textContent, model);
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 默认 · 响应 默认");
	assert.equal(panel.hero().querySelector(".chip").querySelector("use").getAttribute("href"), "#ic-relay");
	assert.doesNotMatch(panel.hero().textContent, /aaaa/);
	assert.deepEqual(configNames(panel), [model]);
	assert.equal(panel.value(TASKS, "对话"), model);
	panel.openModel();
	assert.equal(panel.hasRow(CARD, "配置名称"), false);
	await verifyConnection(panel);
	panel.cardButton(CARD, "完成").click();
	await panel.settle();
	assert.deepEqual(taskOptions(panel, "对话"), [model]);
	assert.equal(panel.select(TASKS, "对话").value, original.Provider);
	assert.equal(panel.barShown(), false);
	assert.equal(JSON.parse(calls[0].body).model, model);
});

test("二级编辑只更新当前供应商的连接，合并引用并保留各模型配置，删除来源后仍可测试", async t => {
	const original = {
		...GROK, RelayURL: "https://before.test/v1", RelayKey: "before-key", RelayModel: "first",
		CustomIds: "second,other,third", Custom_second_Template: "relay", Custom_second_URL: "https://before.test/v1",
		Custom_second_Key: "before-key", Custom_second_Model: "second", Custom_second_DrawModel: "second",
		Custom_other_Template: "relay", Custom_other_URL: "https://before.test/v1", Custom_other_Key: "other-key", Custom_other_Model: "other",
		Custom_third_Template: "relay", Custom_third_URL: "https://before.test/v1", Custom_third_Key: "other-key", Custom_third_Model: "third",
	};
	const panel = await openPanel({ seed: () => saveSettings({ set: original }) });
	const requests = stubProvider(t);
	const edit = () => {
		providerRows(panel, "relay");
		panel.button("编辑").click();
		assert.deepEqual(panel.labels(CARD), ["中转名称", "调用协议", "地址", "密钥"]);
		assert.equal(panel.input(CARD, "密钥").value, "");
		assert.equal(panel.input(CARD, "地址").value, "");
	};
	edit();
	panel.type(panel.input(CARD, "密钥"), "discard");
	panel.cardButton(CARD, "取消").click();
	panel.button("关闭").click();
	assert.equal(panel.barShown(), false);
	edit();
	panel.type(panel.input(CARD, "地址"), "https://after.test/v1");
	panel.type(panel.input(CARD, "密钥"), "new-key");
	panel.cardButton(CARD, "完成").click();
	await panel.settle();
	assert.deepEqual(readSettings(), original);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false, panel.toast().textContent);
	const raw = JSON.parse(surge.store.get("SiriLLMSettings"));
	assert.deepEqual(raw.references, { Custom_second_: "Relay" });
	assert.equal(raw.Custom_second_URL, undefined);
	assert.doesNotMatch(JSON.stringify(raw), /new-key|other-key|before-key/);
	const credentials = getSecret(surge.store, "SiriLLMSettings");
	assert.equal(credentials.Custom_second_Key, undefined);
	assert.equal(credentials.Custom_other_Key.value, "other-key");
	assert.equal(credentials.Custom_third_Key.value, "other-key");
	assert.equal(raw.Custom_second_Model, "second");
	assert.equal(raw.Custom_second_DrawModel, "second");
	assert.equal(raw.RelayModel, "first");
	assert.equal(raw.RelayDrawModel, undefined);
	assert.equal(raw.RelayURL, "https://after.test/v1");
	assert.doesNotMatch(panel.dump(), /after\.test|new-key|before-key|other-key/);
	deleteButton(panel, "relay").click();
	panel.answer("删除");
	await panel.settle();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false, panel.toast().textContent);
	providerRows(panel, "custom:second").click();
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	assert.equal(requests.length, 3);
	assert.equal(requests.filter(req => JSON.parse(req.body).tools).length, 1);
	for (const req of requests) {
		assert.match(req.url, /^https:\/\/after\.test\/v1\//);
		assert.equal(req.headers.Authorization, "Bearer new-key");
		assert.equal(JSON.parse(req.body).model, "second");
	}
});

test("二级编辑官方服务只显示密钥，固定地址不变", async () => {
	const panel = await openPanel({ args: GROK });
	groups(panel)[0].click();
	panel.button("编辑").click();
	assert.deepEqual(panel.labels(CARD), ["密钥"]);
	panel.type(panel.input(CARD, "密钥"), "replacement");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { GrokKey: "replacement" });
});

test("任务绘图通过后同步到当前供应商，同名型号不共用结果，修改配置后清除", async t => {
	const model = "MiniMax-H3-Image-Highspeed";
	const panel = await openPanel({ args: {
		...GROK, ImageProvider: "relay", RelayURL: "https://first.test", RelayModel: model,
		CustomIds: "other", Custom_other_Template: "relay", Custom_other_URL: "https://second.test", Custom_other_Model: model,
	} });
	const requests = stubProvider(t);
	panel.row(TASKS, "绘图").querySelector(".check-action").click();
	providerRows(panel, "relay");
	await panel.settle();
	assert.equal(panel.sheet().querySelector(".badge").textContent, "本次绘图通过");
	panel.sheet().querySelector(".provider").click();
	panel.cardButton(CARD, "取消").click();
	await panel.settle();
	assert.equal(panel.sheet().querySelector(".badge").textContent, "本次绘图通过");
	panel.button("关闭").click();
	assert.doesNotMatch(panel.row(TASKS, "绘图").textContent, /需要重新测试/);
	assert.equal(providerRows(panel, "custom:other").querySelector(".badge").textContent, "未测试");
	panel.button("关闭").click();
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图", model]);
	assert.deepEqual(buildView().testedProviders, ["relay"]);
	assert.deepEqual(taskOptions(panel, "对话"), []);
	providerRows(panel, "relay").click();
	panel.type(panel.input(CARD, "模型"), "gpt-image-2");
	panel.cardButton(CARD, "完成").click();
	await panel.settle();
	assert.equal(providerRows(panel, "relay").querySelector(".badge").textContent, "未测试");
	assert.equal(requests.length, 1);
});

test("供应商和任务交替复测绘图时显示最新结果，不清除其他型号的任务结果", async t => {
	const panel = await openPanel({ args: {
		...GROK, ImageProvider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "gpt-image-2",
	} });
	let fail = false;
	stubHttp(t, "post", ({ url }, done) => {
		if (!url.endsWith("/images/generations")) return done(null, { status: 200 }, '{"choices":[{"message":{"content":"7319"}}]}');
		if (fail) return done(null, { status: 400 }, "{}");
		done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: bytesToBase64(fakePng(32, 32)) }] }));
	});
	const retest = async () => {
		providerRows(panel, "relay").click();
		panel.cardButton(CARD, "测试绘图").click();
		await panel.settle();
		panel.cardButton(CARD, "完成").click();
		await panel.settle();
	};
	panel.row(TASKS, "对话").querySelector(".check-action").click();
	await panel.settle();
	await draw(panel);
	fail = true;
	await retest();
	assert.equal(providerRows(panel, "relay").querySelector(".badge").textContent, "未通过");
	panel.button("关闭").click();
	assert.equal(panel.row(TASKS, "绘图").querySelector(".badge").textContent, "通过", "保留独立的任务测试结果");
	assert.equal(panel.row(TASKS, "对话").querySelector(".badge").textContent, "通过");
	fail = false;
	await retest();
	fail = true;
	panel.row(TASKS, "绘图").querySelector(".check-action").click();
	await panel.settle();
	assert.equal(providerRows(panel, "relay").querySelector(".badge").textContent, "本次绘图未通过");
	assert.deepEqual(buildView().testedProviders, ["grok", "relay"]);
});

test("三级添加未声明能力的型号，开启图片生成后测试连接同时验证文本、绘图工具和实际出图，按型号保存", async t => {
	const args = { Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "chat" };
	const panel = await openPanel({ args });
	const requests = stubProvider(t);
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify([
		{ id: "alias" }, { id: "reader", output_modalities: ["text"] }, { id: "both", output_modalities: ["text", "image"] },
	])));
	const toggle = () => panel.row(CARD, "图片生成").querySelector("button");
	const select = async name => {
		panel.cardButton(CARD, "选择").click();
		await panel.settle();
		panel.button(name).click();
		await panel.settle();
	};
	groups(panel)[0].click();
	panel.button("添加模型").click();
	for (const name of ["reader", "both"]) {
		await select(name);
		assert.ok(!panel.hasRow(CARD, "图片生成"));
	}
	await select("alias");
	assert.deepEqual(panel.labels(CARD), ["模型", "思考强度", "响应速度", "图片生成"]);
	assert.equal(toggle().getAttribute("role"), "switch");
	assert.equal(toggle().getAttribute("aria-checked"), "false");
	toggle().click();
	await panel.settle();
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.ok(!panel.hasButton("测试绘图"));
	assert.ok(!panel.hasButton("测试工具组合"));
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	assert.equal(requests.length, 0);
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	assert.deepEqual(requests.map(r => new URL(r.url).pathname).sort(), ["/v1/chat/completions", "/v1/chat/completions", "/v1/images/generations"]);
	assert.equal(requests.filter(r => JSON.parse(r.body).tools?.[0].function.name === "generate_image").length, 1);
	assert.ok(requests.every(r => JSON.parse(r.body).model === "alias"));
	assert.match(panel.section(CARD).textContent, /绘图通过/);
	assert.match(panel.section(CARD).textContent, /绘图工具调用未通过/);
	assert.ok(panel.section(CARD).querySelector(".view-image"));
	panel.cardButton(CARD, "完成").click();
	await panel.settle();
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图", "alias"]);
	assert.deepEqual(taskOptions(panel, "对话"), ["alias"]);
	const id = panel.select(TASKS, "绘图").children[1].value;
	assign(panel, "绘图", id);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().ImageProvider, id);
	assert.equal(buildView().config.image.model, "alias");
	providerRows(panel, id).click();
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	toggle().click();
	await panel.settle();
	assert.ok(panel.hasButton("测试连接"));
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	panel.cardButton(CARD, "取消").click();
	await panel.settle();
	panel.button("关闭").click();
	providerRows(panel, id).click();
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	panel.type(panel.input(CARD, "模型"), "another");
	assert.equal(toggle().getAttribute("aria-checked"), "false");
	assert.ok(panel.hasButton("测试连接"));
});

test("图片生成和文本独立决定任务资格，文字失败静默，绘图失败明确提示", async t => {
	const panel = await openPanel({ args: { ...GROK, RelayURL: "https://relay.test/v1", RelayModel: "alias" } });
	let text = true, image = false;
	const requests = stubHttp(t, "post", ({ url, body }, done) => {
		if (JSON.parse(body).tools) return done(null, { status: 200 }, JSON.stringify(pong));
		const draw = url.endsWith("/images/generations");
		if (!(draw ? image : text)) return done(null, { status: 400 }, JSON.stringify({ error: { message: draw ? "image unavailable" : "text unavailable" } }));
		done(null, { status: 200 }, JSON.stringify(draw ? { data: [{ b64_json: bytesToBase64(fakePng(32, 32)) }] } : pong));
	});
	providerRows(panel, "relay").click();
	panel.row(CARD, "图片生成").querySelector("button").click();
	await panel.settle();
	const check = async () => {
		panel.cardButton(CARD, "测试连接").click();
		await panel.settle();
		assert.ok(!panel.hasButton("测试绘图"));
		for (const task of ["对话", "写作", "识图"]) assert.equal(taskOptions(panel, task).includes("alias"), text);
		assert.equal(taskOptions(panel, "绘图").includes("alias"), image);
		assert.doesNotMatch(panel.section(CARD).textContent, /text unavailable/);
		assert.equal(panel.section(CARD).textContent.includes("绘图未通过"), !image);
	};
	await check();
	text = false;
	image = true;
	await check();
	assert.ok(panel.section(CARD).querySelector(".view-image"));
	image = false;
	await check();
	assert.equal(requests.length, 9);
	panel.row(CARD, "图片生成").querySelector("button").click();
	await panel.settle();
	text = true;
	await verifyConnection(panel);
	assert.equal(requests.length, 10);
	assert.equal(JSON.parse(requests.at(-1).body).tools, undefined);
});

test("二级添加模型沿用已保存的中转连接，取消不留草稿，多选不覆盖原模型和任务", async t => {
	const original = { Provider: "relay", RelayURL: "https://relay.test/v1", RelayKey: "stored-relay-key", RelayModel: "first" };
	const panel = await openPanel({ seed: () => saveSettings({ set: original }) });
	const requests = stubProvider(t);
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '["beta","alpha","first"]'));
	const add = () => {
		groups(panel)[0].click();
		panel.button("添加模型").click();
		assert.deepEqual(panel.labels(CARD), ["模型", "思考强度", "响应速度"]);
		assert.equal(panel.input(CARD, "模型").value, "");
	};
	add();
	panel.type(panel.input(CARD, "模型"), "discard");
	panel.cardButton(CARD, "取消").click();
	await panel.settle();
	assert.equal(panel.barShown(), false);
	assert.equal(panel.sheet().querySelector(".provider").querySelector(".l1").textContent, "first");
	assert.equal(panel.sheet().findAll(el => el.hasClass("provider")).length, 1);
	panel.button("关闭").click();
	assert.deepEqual(configNames(panel), ["first"]);
	add();
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.equal(gets.length, 1);
	assert.equal(gets[0].url, original.RelayURL + "/models");
	assert.equal(gets[0].headers.Authorization, "Bearer stored-relay-key");
	for (const text of ["多选", "alpha", "beta", "完成"]) panel.button(text).click();
	await panel.settle();
	const names = ["alpha", "beta", "first"];
	assert.deepEqual(configNames(panel), names);
	assert.deepEqual(readSettings(), original);
	assert.equal(requests.length, 0);
	const [alpha, beta] = providerRows(panel).map(row => row.getAttribute("data-id"));
	providerRows(panel, alpha).click();
	await verifyConnection(panel);
	panel.cardButton(CARD, "完成").click();
	assert.deepEqual(taskOptions(panel, "对话"), ["alpha"]);
	assign(panel, "写作", alpha);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false, panel.toast().textContent);
	assert.doesNotMatch(JSON.stringify(buildView()), /stored-relay-key|relay\.test/);
	assert.doesNotMatch(panel.dump() + JSON.stringify(panel.calls), /stored-relay-key|relay\.test/);
	const refs = JSON.parse(surge.store.get("SiriLLMSettings")).references;
	assert.deepEqual(Object.values(refs), ["Relay", "Relay"]);
	const snapshot = new Map(surge.store);
	const reopened = await openPanel({ seed: () => {
		for (const [key, value] of snapshot) surge.store.set(key, value);
	} });
	assert.deepEqual(configNames(reopened), names);
	assert.equal(reopened.value(TASKS, "对话"), "first");
	assert.equal(reopened.value(TASKS, "写作"), "alpha");
	assert.deepEqual(taskOptions(reopened, "对话"), ["alpha"]);
	providerRows(reopened, beta).click();
	await verifyConnection(reopened);
	assert.deepEqual(requests.map(r => [r.url, r.headers.Authorization, JSON.parse(r.body).model]), [
		[original.RelayURL + "/chat/completions", "Bearer stored-relay-key", "alpha"],
		[original.RelayURL + "/chat/completions", "Bearer stored-relay-key", "beta"],
	]);
});

test("在连接中更换密钥后立即添加模型，沿用脱敏地址和新密钥", async t => {
	const url = "https://private-relay.test/v1";
	const panel = await openPanel({ seed: () => saveSettings({ set: {
		Provider: "relay", RelayURL: url, RelayKey: "old-key", RelayModel: "first",
	} }) });
	const requests = stubProvider(t);
	openConfig(panel, "relay");
	checkRelayInputs(panel);
	panel.type(panel.input(CARD, "密钥"), "new-key");
	finish(panel);
	await panel.settle();
	groups(panel)[0].click();
	panel.button("添加模型").click();
	panel.type(panel.input(CARD, "模型"), "second");
	await verifyConnection(panel);
	assert.equal(requests[0].url, url + "/chat/completions");
	assert.equal(requests[0].headers.Authorization, "Bearer new-key");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.doesNotMatch(panel.dump() + JSON.stringify(panel.calls), /old-key|private-relay/);
	assert.equal(field(savedId(), "URL"), url);
	assert.equal(field(savedId(), "Key"), "new-key");
	assert.deepEqual(configNames(panel), ["first", "second"]);
});

test("同一地址有多份配置时二级添加模型使用选中的密钥，手填型号不会改动来源配置", async t => {
	const url = "https://relay.test/v1";
	const panel = await openPanel({ seed: () => saveSettings({ set: {
		Provider: "relay", RelayURL: url, RelayKey: "first-key", RelayModel: "first", ComposeProvider: "custom:second",
		CustomIds: "second", Custom_second_Template: "relay", Custom_second_Format: "openai",
		Custom_second_URL: url, Custom_second_Key: "second-key", Custom_second_Model: "second",
	} }) });
	const requests = stubProvider(t);
	assert.equal(groups(panel).length, 2);
	groups(panel)[1].click();
	panel.button("添加模型").click();
	assert.equal(panel.sheet(), null);
	panel.type(panel.input(CARD, "模型"), "third");
	await verifyConnection(panel);
	assert.equal(requests[0].headers.Authorization, "Bearer second-key");
	assert.equal(JSON.parse(requests[0].body).model, "third");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.doesNotMatch(panel.dump() + JSON.stringify(panel.calls), /first-key|second-key|relay\.test/);
	assert.deepEqual(configNames(panel), ["first", "second", "third"]);
	assert.equal(readSettings().ComposeProvider, "custom:second");
	assert.equal(field("second", "Model"), "second");
	assert.equal(field(savedId(), "Model"), "third");
	assert.equal(field(savedId(), "Key"), "second-key");
});

test("新增中转多选模型，搜索和取消不丢草稿，每份配置单独验证和分配", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubProvider(t);
	const url = "https://relay.test/v1";
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '["alpha","beta","gamma"]'));
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	panel.type(panel.input(CARD, "地址"), url);
	panel.type(panel.input(CARD, "密钥"), "batch-key");
	checkRelayInputs(panel);
	const start = async () => {
		panel.cardButton(CARD, "选择").click();
		await panel.settle();
		panel.button("多选").click();
		panel.button("alpha").click();
	};
	await start();
	panel.button("取消").click();
	assert.equal(panel.input(CARD, "模型").value, "");
	await start();
	const search = panel.sheet().querySelector("input");
	panel.type(search, "bet");
	panel.button("beta").click();
	panel.type(search, "");
	assert.equal(panel.button("alpha").getAttribute("aria-pressed"), "true");
	panel.button("gamma").click();
	panel.button("gamma").click();
	panel.button("完成").click();
	await panel.settle();
	assert.deepEqual(configNames(panel), [GROK_NAME, "alpha", "beta"]);
	assert.deepEqual(readSettings(), {});
	assert.equal(requests.length, 0);
	const second = providerRows(panel).at(-1).getAttribute("data-id");
	openConfig(panel, "relay");
	panel.choose(panel.select(CARD, "思考强度"), "none");
	await verifyConnection(panel);
	finish(panel);
	assert.deepEqual(taskOptions(panel, "写作"), ["跟随对话", "alpha · None"]);
	openConfig(panel, second);
	panel.choose(panel.select(CARD, "响应速度"), "fast");
	await verifyConnection(panel);
	finish(panel);
	assign(panel, "对话", "relay");
	assign(panel, "写作", second);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual([readSettings().Provider, readSettings().ComposeProvider], ["relay", second]);
	assert.deepEqual(requests.map(r => {
		const { model, reasoning_effort, service_tier } = JSON.parse(r.body);
		return [r.url, r.headers.Authorization, model, reasoning_effort, service_tier];
	}), [
		[url + "/chat/completions", "Bearer batch-key", "alpha", "none", undefined],
		[url + "/chat/completions", "Bearer batch-key", "beta", undefined, "fast"],
	]);
});

test("同一家官方服务可保存多份配置，对话和写作按型号和档位分配，测试时各用自己的模型、密钥和档位", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubProvider(t);
	panel.go("模型");
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("GPT").click();
	await panel.settle();
	assert.equal(panel.select(CARD, "供应商").value, "openai");
	assert.deepEqual(panel.labels(CARD), ["供应商", "密钥", "接口格式", "模型", "思考强度", "响应速度"]);
	assert.equal(panel.select(CARD, "接口格式").value, "responses");
	panel.choose(panel.select(CARD, "接口格式"), "openai");
	panel.type(panel.input(CARD, "模型"), "gpt-6-luna");
	panel.type(panel.input(CARD, "密钥"), "sk-daily-00000000001");
	panel.choose(panel.select(CARD, "思考强度"), "low");
	panel.choose(panel.select(CARD, "响应速度"), "fast");
	const dailyLabel = "gpt-6-luna · Low · Fast";
	await verifyConnection(panel);
	finish(panel);
	assert.deepEqual(configNames(panel), ["gpt-6-luna", GROK_NAME]);
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("GPT").click();
	await panel.settle();
	assert.equal(panel.input(CARD, "密钥").value, "", "新配置不复制上一份密钥");
	assert.equal(panel.hasRow(CARD, "地址"), false);
	assert.equal(panel.select(CARD, "响应速度").value, "original", "新配置不会自动开启旧版全局 Fast");
	const writingLabel = "gpt-6.1-terra · High";
	panel.type(panel.input(CARD, "模型"), "gpt-6.1-terra");
	panel.type(panel.input(CARD, "密钥"), "sk-writing-00000002");
	panel.choose(panel.select(CARD, "思考强度"), "high");
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "对话"), GROK_NAME);
	assert.deepEqual(taskOptions(panel, "写作"), ["跟随对话", dailyLabel], "同品牌另一份草稿尚未测试");
	await verifyConnection(panel);
	finish(panel);
	assert.deepEqual(configNames(panel), ["gpt-6-luna", "gpt-6.1-terra", GROK_NAME]);
	assert.deepEqual(taskOptions(panel, "写作"), ["跟随对话", dailyLabel, writingLabel]);
	const daily = optionValue(panel.select(TASKS, "对话"), dailyLabel);
	const writing = optionValue(panel.select(TASKS, "写作"), writingLabel);
	assert.notEqual(daily, writing);
	assign(panel, "对话", daily);
	assign(panel, "写作", writing);
	panel.button("保存").click();
	await panel.settle();

	const { Provider, ComposeProvider, CustomIds } = readSettings();
	assert.match(CustomIds, /^[a-z0-9]{6}$/, "首次选择使用内置配置，第二份单独保留");
	assert.deepEqual([Provider, ComposeProvider], [daily, writing]);
	assert.deepEqual([daily, writing], ["openai", "custom:" + CustomIds]);
	assert.equal(field(CustomIds, "Builtin"), "openai");
	assert.equal(field(CustomIds, "Template"), undefined);
	assert.deepEqual([readSettings().OpenAIEffort, readSettings().OpenAISpeed, field(CustomIds, "Effort")], ["low", "fast", "high"]);
	assert.equal(field(CustomIds, "Speed"), undefined);
	assert.equal(requests.length, 2, "仅两次主动测试，保存不会自动调用模型");
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "对话"), [dailyLabel, writingLabel]);
	for (const id of [writing, daily]) {
		openConfig(panel, id);
		await panel.settle();
		assert.equal(panel.barShown(), false, "切换编辑对象不会修改任务分配");
		assert.doesNotMatch(panel.dump(), /00000000001|00000002/);
		await verifyConnection(panel);
		finish(panel);
	}
	const dailyRequest = ["https://api.openai.com/v1/chat/completions", "Bearer sk-daily-00000000001", "gpt-6-luna", "low", "fast", undefined];
	const writingRequest = ["https://api.openai.com/v1/responses", "Bearer sk-writing-00000002", "gpt-6.1-terra", "high", undefined, false];
	assert.deepEqual(requests.map(({ url, headers, body }) => {
		const { model, reasoning, reasoning_effort, service_tier, store } = JSON.parse(body);
		return [url, headers.Authorization, model, reasoning?.effort ?? reasoning_effort, service_tier, store];
	}), [dailyRequest, writingRequest, writingRequest, dailyRequest]);

	deleteButton(panel, daily).click();
	panel.answer("删除");
	await panel.settle();
	assign(panel, "对话", writing);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false, panel.toast().textContent);
	assert.deepEqual(configNames(panel), ["gpt-6.1-terra", GROK_NAME]);
	assert.equal(panel.value(TASKS, "写作"), writingLabel);
	assert.equal(field(CustomIds, "Key"), "sk-writing-00000002");
	assert.equal(readSettings().OpenAIKey, "");
});

test("供应商模板预选调用协议，Azure 只填部署名，Claude 和 Responses 可选模型", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	for (const [template, format, url] of [
		["Azure OpenAI", "azure", "https://资源名.openai.azure.com"],
		["Claude 格式", "anthropic", "https://example.com/v1"],
		["OpenAI Responses", "responses", "https://api.openai.com/v1"],
	]) {
		await addFrom(panel, template);
		const azure = format === "azure";
		assert.equal(selectedProtocol(panel), format);
		assert.equal(panel.input(CARD, "地址").attrs.placeholder, url);
		assert.equal(panel.hasRow(CARD, "部署名"), azure);
		assert.equal(panel.hasRow(CARD, "模型"), !azure);
		assert.equal(panel.hasButton("选择"), !azure);
		assert.equal(panel.hasRow(CARD, "接口格式"), false);
		panel.type(panel.input(CARD, "地址"), "https://example.com/v1/chat/completions");
		assert.equal(selectedProtocol(panel), format);
		const id = finish(panel).slice("custom:".length);
		panel.button("保存").click();
		await panel.settle();
		assert.equal(field(id, "Format"), format);
	}
});

test("新增通用供应商根据地址预选协议，手选优先，切换不打断输入或跨站沿用密钥", async () => {
	const panel = await openPanel({ args: GROK });
	await addFrom(panel, "OpenAI 兼容");
	assert.equal(panel.row(CARD, "调用协议").className, panel.row(CARD, "思考强度").className);
	assert.equal(panel.value(CARD, "调用协议"), "OpenAI 兼容");
	assert.deepEqual(protocolSelect(panel).children.map(option => option.textContent),
		["OpenAI 兼容", "OpenAI Responses", "Anthropic 兼容", "Gemini 原生", "Azure OpenAI"]);
	const address = panel.input(CARD, "地址");
	panel.type(panel.input(CARD, "模型"), "demo");
	for (const [url, format] of [
		["https://api.openai.com/v1", "responses"],
		["https://example.test/v1/messages/?x=y", "anthropic"],
		["https://example.test/v1/responses", "responses"],
		["https://example.test/v1?path=/messages", "openai"],
		["https://api.anthropic.com/v1", "anthropic"],
		["https://example.test/openai/deployments/demo/chat/completions", "azure"],
		["https://example.test/models/demo:generateContent", "gemini"],
		["https://example.openai.azure.com", "azure"],
		["https://generativelanguage.googleapis.com/v1beta/openai", "openai"],
		["https://generativelanguage.googleapis.com/v1beta", "gemini"],
	]) {
		panel.type(address, url);
		assert.equal(panel.input(CARD, "地址"), address);
		assert.equal(selectedProtocol(panel), format, url);
		assert.equal(panel.input(CARD, format === "azure" ? "部署名" : "模型").value, "demo");
		assert.equal(panel.hasButton("选择"), format !== "azure");
	}
	panel.type(panel.input(CARD, "密钥"), "draft-token");
	assert.equal(panel.value(CARD, "调用协议"), "Gemini 原生");
	panel.choose(protocolSelect(panel), "openai");
	panel.choose(protocolSelect(panel), "gemini");
	panel.type(panel.input(CARD, "地址"), "https://generativelanguage.googleapis.com/v1beta/openai");
	assert.equal(selectedProtocol(panel), "gemini");
	panel.choose(protocolSelect(panel), "responses");
	await panel.settle();
	assert.equal(panel.input(CARD, "地址").value, "https://generativelanguage.googleapis.com/v1beta/openai");
	assert.equal(panel.input(CARD, "密钥").value, "draft-token");
	panel.type(panel.input(CARD, "地址"), "https://other.test/v1/messages");
	assert.equal(panel.input(CARD, "密钥").value, "");
	assert.equal(selectedProtocol(panel), "responses");
});

test("中转手选协议后重新计算档位，已测连接失效，新请求和保存均使用所选协议", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubProvider(t);
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	panel.type(panel.input(CARD, "地址"), "https://relay.test/v1/messages");
	assert.equal(selectedProtocol(panel), "anthropic");
	panel.type(panel.input(CARD, "地址"), "https://relay.test/v1");
	panel.type(panel.input(CARD, "模型"), "demo");
	await verifyConnection(panel);
	assert.equal(requests[0].url, "https://relay.test/v1/chat/completions");
	panel.choose(protocolSelect(panel), "anthropic");
	await panel.settle();
	assert.equal(panel.section(CARD).querySelector(".result"), null);
	assert.equal(panel.select(CARD, "思考强度").children.find(item => item.value === "minimal").disabled, true);
	await verifyConnection(panel);
	assert.equal(requests[1].url, "https://relay.test/v1/messages");
	panel.choose(protocolSelect(panel), "responses");
	await panel.settle();
	assert.equal(panel.select(CARD, "思考强度").children.find(item => item.value === "minimal").disabled, false);
	await verifyConnection(panel);
	assert.equal(requests[2].url, "https://relay.test/v1/responses");
	finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().RelayFormat, "responses");
});

test("编辑供应商时保留混合协议，手选后统一整组，取消可撤销，新增模型继承新协议", async () => {
	const original = {
		...GROK, RelayURL: "https://api.example/v1", RelayKey: "saved-key", RelayModel: "first",
		CustomIds: "second", Custom_second_Template: "relay", Custom_second_URL: "https://api.example/v1",
		Custom_second_Key: "saved-key", Custom_second_Model: "second", Custom_second_Format: "anthropic",
	};
	const panel = await openPanel({ seed: () => saveSettings({ set: original }) });
	providerRows(panel, "relay");
	panel.button("编辑").click();
	assert.equal(selectedProtocol(panel), "");
	assert.equal(panel.value(CARD, "调用协议"), "多种协议，选择后统一");
	assert.equal(protocolSelect(panel).children[0].disabled, true);
	panel.choose(protocolSelect(panel), "gemini");
	assert.equal(selectedProtocol(panel), "gemini");
	panel.cardButton(CARD, "取消").click();
	assert.equal(panel.barShown(), false);
	panel.button("编辑").click();
	assert.equal(selectedProtocol(panel), "");
	panel.choose(protocolSelect(panel), "gemini");
	panel.cardButton(CARD, "完成").click();
	await panel.settle();
	providerRows(panel, "relay");
	panel.button("添加模型").click();
	panel.type(panel.input(CARD, "模型"), "third");
	panel.cardButton(CARD, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false, panel.toast().textContent);
	assert.deepEqual([readSettings().RelayFormat, field("second", "Format"), field(savedId(), "Format")], ["gemini", "gemini", "gemini"]);
	assert.doesNotMatch(panel.dump() + JSON.stringify(panel.calls), /saved-key|api\.example/);
});

test("本机模板（Ollama）：地址是空的，要自己填电脑的局域网地址；格式是 OpenAI 兼容，密钥不用填", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "Ollama");
	assert.equal(panel.input(CARD, "地址").value, "");
	assert.equal(panel.input(CARD, "密钥").attrs.placeholder, "没有可以留空");
	assert.equal(panel.barCount(), "3 项未保存", "模板没给地址就不算一项");
	finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(field(savedId(), "Format"), "openai");
});

test("旧配置的接口参数不在弹窗展示，修改基础信息后仍会保留并按原值请求", async t => {
	const original = {
		CustomIds: "legacy", Custom_legacy_Format: "openai", Custom_legacy_URL: "https://example.test/v1",
		Custom_legacy_Model: "abc", Custom_legacy_Key: "sk-legacy", Custom_legacy_Vision: "no",
		Custom_legacy_UserAgent: "Claude-Code/1.0", Custom_legacy_Headers: "X-Title: Siri",
		Custom_legacy_Body: '{"enable_thinking":false}', Custom_legacy_TokensField: "max_completion_tokens",
		Custom_legacy_BalanceURL: "https://example.test/balance", Custom_legacy_BalancePath: "data.balance",
	};
	const panel = await openPanel({ args: { ...GROK, MaxTokens: "512" }, seed: () => saveSettings({ set: original }) });
	const requests = stubProvider(t);
	openConfig(panel, "custom:legacy");
	assert.deepEqual(panel.labels(CARD), MAIN_FIELDS);
	const dialog = panel.section(CARD).querySelector(".editor-mask");
	assert.equal(dialog.querySelector("textarea"), null);
	assert.doesNotMatch(dialog.textContent, /高级选项|当前模型|预计发送|上次验证|清除密钥|删除这个服务商|X-Title|enable_thinking|data.balance/);
	panel.type(panel.input(CARD, "模型"), "next");
	await verifyConnection(panel);
	const { url, headers, body } = requests[0];
	assert.equal(url, "https://example.test/v1/chat/completions");
	assert.equal(headers["X-Title"], "Siri");
	assert.equal(headers["User-Agent"], original.Custom_legacy_UserAgent);
	const sent = JSON.parse(body);
	assert.equal(sent.model, "next");
	assert.equal(sent.enable_thinking, false);
	assert.equal(sent.max_completion_tokens, 512);
	assert.equal(sent.max_tokens, undefined);
	finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { ...original, Custom_legacy_Model: "next" });
});

test("自定义地址不合法时整批不保存，改正后能保存", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenAI 兼容");
	panel.type(panel.input(CARD, "地址"), "invalid");
	const selected = finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.doesNotMatch(panel.toast().textContent, /服务商地址/);
	assert.match(panel.cardButton(CARD, "测试连接").parent.parent.textContent, /服务商地址/);
	assert.equal(panel.barShown(), true);
	assert.deepEqual(readSettings(), {});
	openConfig(panel, selected);
	assert.equal(panel.input(CARD, "地址").value, "invalid");
	panel.type(panel.input(CARD, "地址"), "https://example.test/v1");
	finish(panel);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.toast().textContent, "已保存");
});

test("整组删除中转及新增草稿需确认，取消保留草稿，确认后重置相关任务，保留同址另一密钥的模型", async () => {
	const url = "https://shared.test/v1";
	const original = {
		Provider: "custom:writer", ComposeProvider: "relay", VisionProvider: "custom:other", ImageProvider: "custom:writer", ImageModel: "old-img",
		RelayURL: url, RelayKey: "first-key", RelayModel: "first",
		CustomIds: "writer,other", Custom_writer_Template: "relay", Custom_writer_Format: "openai",
		Custom_writer_Key: "first-key", Custom_writer_URL: url, Custom_writer_Model: "writer",
		Custom_other_Template: "relay", Custom_other_Format: "openai",
		Custom_other_Key: "second-key", Custom_other_URL: url, Custom_other_Model: "other",
	};
	const panel = await openPanel({ seed: () => saveSettings({ set: original }) });
	for (const action of ["放弃", "保存"]) {
		assert.equal(groups(panel).length, 2);
		groups(panel).find(g => g.querySelector(".badge").textContent === "2 个模型").click();
		assert.deepEqual(panel.sheet().querySelector(".sheet-head").findAll(el => el.tagName === "BUTTON").map(el => el.textContent), ["关闭", "编辑", "删除", "添加模型"]);
		panel.button("添加模型").click();
		assert.equal(panel.sheet(), null);
		panel.type(panel.input(CARD, "模型"), "extra");
		panel.cardButton(CARD, "完成").click();
		await panel.settle();
		groups(panel).find(g => g.querySelector(".badge").textContent === "3 个模型").click();
		const count = panel.barCount();
		panel.button("删除").click();
		assert.equal(panel.dialog().querySelector("h3").textContent, "删除供应商");
		assert.match(panel.dialog().textContent, /中转.*3 个模型.*对话需重新配置.*绘图关闭.*写作跟随对话/s);
		assert.doesNotMatch(panel.dialog().textContent, /识图|first-key|second-key|shared\.test/);
		panel.answer("取消");
		await panel.settle();
		assert.equal(panel.barCount(), count);
		assert.deepEqual(panel.sheet().findAll(el => el.hasClass("provider")).map(el => el.querySelector(".l1").textContent), ["extra", "first", "writer"]);
		assert.equal(panel.value(TASKS, "对话"), "writer");
		assert.equal(panel.value(TASKS, "写作"), "first");
		panel.button("删除").click();
		panel.answer("删除");
		await panel.settle();
		assert.equal(panel.dialog(), null);
		assert.equal(panel.sheet(), null);
		assert.deepEqual(configNames(panel), ["other"]);
		assert.equal(panel.value(TASKS, "对话"), "请选择");
		assert.equal(panel.value(TASKS, "绘图"), "不画图");
		assert.equal(panel.value(TASKS, "写作"), "跟随对话");
		assert.equal(panel.value(TASKS, "识图"), "other");
		assert.deepEqual(readSettings(), original);
		panel.button(action).click();
		await panel.settle();
		assert.equal(panel.barShown(), false, panel.toast().textContent);
	}
	const saved = readSettings();
	assert.equal(saved.CustomIds, "other");
	assert.equal(saved.Custom_other_Key, "second-key");
	assert.equal(saved.VisionProvider, "custom:other");
	assert.equal(saved.ImageModel, "");
	assert.doesNotMatch(JSON.stringify(saved), /first-key|Custom_writer|extra/);
	assert.deepEqual(configNames(panel), ["other"]);
});

test("列表删除中转：单独确认、可撤销，保存后清除密钥和任务覆盖，保留其他供应商", async () => {
	const panel = await openPanel({ seed: testedGrok, args: {
		...GROK, Provider: "relay", RelayKey: "sk-delete-me", RelayURL: "https://example.org/v1",
		RelayModel: "m", RelayFormat: "anthropic", RelayEffort: "low", RelaySpeed: "fast",
		ComposeProvider: "relay", ImageProvider: "relay", ImageModel: "img", VisionProvider: "grok",
	} });
	panel.go("模型");
	const remove = deleteButton(panel, "relay");
	assert.equal(remove.getAttribute("aria-label"), "删除m · Low · Fast");
	remove.click();
	assert.equal(panel.section(CARD).querySelector(".editor-mask"), null);
	assert.match(panel.dialog().textContent, /m · Low · Fast.*对话.*绘图.*写作/s);
	panel.answer("取消");
	await panel.settle();
	assert.deepEqual(configNames(panel), [GROK_NAME, "m"]);
	assert.equal(panel.barShown(), false);
	for (const action of ["放弃", "保存"]) {
		deleteButton(panel, "relay").click();
		panel.answer("删除");
		await panel.settle();
		assert.deepEqual(configNames(panel), [GROK_NAME]);
		assert.equal(panel.value(TASKS, "对话"), GROK_NAME);
		assert.equal(panel.value(TASKS, "写作"), "跟随对话");
		assert.equal(panel.value(TASKS, "识图"), GROK_NAME);
		assert.equal(panel.value(TASKS, "绘图"), "不画图");
		assert.deepEqual(readSettings(), {});
		panel.button(action).click();
		await panel.settle();
	}
	assert.deepEqual(configNames(panel), [GROK_NAME]);
	const saved = readSettings();
	for (const field of ["RelayKey", "RelayURL", "RelayModel", "RelayEffort", "RelaySpeed", "ImageModel"]) assert.equal(saved[field], "", field);
	assert.equal(saved.RelayFormat, "openai");
	assert.equal(saved.GrokKey, undefined);
});

test("列表删除最后一份内置配置后显示空列表，重新添加时不再沿用旧密钥", async () => {
	const panel = await openPanel({ args: { ...GROK, GrokModel: "old", GrokImageModel: "old-img" } });
	panel.go("模型");
	deleteButton(panel, "grok").click();
	panel.answer("删除");
	await panel.settle();
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(configNames(panel), []);
	assert.equal(panel.value(TASKS, "对话"), "请选择");
	assert.equal(readSettings().GrokKey, "");
	assert.equal(readSettings().GrokImageModel, "");
	assert.equal(readSettings().VisionModel, undefined);
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("Grok").click();
	assert.equal(panel.input(CARD, "密钥").attrs.placeholder, "必填");
	assert.equal(panel.input(CARD, "模型").value, PROVIDERS.grok.model);
});

test("删除：先确认，点取消什么都不变；新建还没保存的删掉后回到原样（没有未保存的修改，服务商退回 Grok）", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenRouter");
	const selected = finish(panel);
	deleteButton(panel, selected).click();
	assert.equal(panel.dialog().querySelector("h3").textContent, "删除模型配置");
	assert.match(panel.dialog().textContent, /删除「OpenRouter」及其密钥？\n保存后生效，放弃可恢复。/);
	panel.answer("取消");
	assert.deepEqual(configNames(panel), [GROK_NAME, "OpenRouter"]);
	assert.equal(panel.barCount(), "4 项未保存");

	deleteButton(panel, selected).click();
	panel.answer("删除");
	await panel.settle();
	assert.equal(panel.barShown(), false, "新建的没保存过，删掉就什么都没留下");
	assert.equal(panel.section(CARD).querySelector(".editor-mask"), null);
	assert.deepEqual(configNames(panel), [GROK_NAME]);
	openConfig(panel, "grok");
	assert.equal(panel.value(CARD, "供应商"), "Grok");
	assert.deepEqual(panel.labels(CARD), BUILTIN_FIELDS);
});

test("删除已经保存的：只改草稿，点「放弃」能恢复，点「保存」才真的删（设置和密钥都清掉，选用的服务商退回 Grok，指向它的绘图也取消）", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: pong }), other: () => ({ body: [{ id: "m1", output_modalities: ["text", "image"] }] }) });
	t.after(() => up.close());
	const panel = await openPanel({ seed: testedGrok, args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenAI 兼容");
	panel.type(panel.input(CARD, "地址"), up.url);
	panel.type(panel.input(CARD, "模型"), "m1");
	panel.type(panel.input(CARD, "密钥"), "sk-delete-me-0123456789");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	panel.button("m1").click();
	await verifyConnection(panel);
	const selected = finish(panel);
	assign(panel, "对话", selected);
	assign(panel, "绘图", selected);
	panel.button("保存").click();
	await panel.settle();
	const id = savedId();
	assert.equal(readSettings().ImageProvider, `custom:${id}`);

	deleteButton(panel, selected).click();
	panel.answer("删除");
	await panel.settle();
	assert.equal(panel.section(CARD).querySelector(".editor-mask"), null);
	assert.deepEqual(configNames(panel), [GROK_NAME]);
	assert.equal(panel.value(TASKS, "对话"), GROK_NAME);
	assert.equal(panel.value(TASKS, "绘图"), "不画图");
	assert.equal(panel.barCount(), "3 项未保存", "编号清单、选用的服务商、绘图服务商");
	assert.equal(readSettings().CustomIds, id, "还没保存，原来的还在");

	panel.button("放弃").click();
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "对话"), "m1", "放弃就恢复了");
	assert.equal(panel.value(TASKS, "绘图"), "m1");

	deleteButton(panel, selected).click();
	panel.answer("删除");
	await panel.settle();
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { Provider: "grok", ImageProvider: "" });
	assert.equal(panel.value(CARD, "供应商"), "Grok");
	assert.ok(!panel.dump().includes("delete-me"));
	assert.deepEqual(
		panel.select(CARD, "供应商").children.map(option => option.textContent),
		["Grok", "Claude", "GPT", "Gemini", "DeepSeek", "中转", "+ 添加供应商……"],
	);
});

test("Provider 指向已删除的自定义服务商时提示重选，切换编辑对象不会改对话，重新分配任务后恢复", async t => {
	const panel = await openPanel({ args: { ...GROK, Provider: "custom:zzzzzz", ClaudeKey: "sk-test-claude" } });
	stubProvider(t);
	assert.equal(panel.heroValue("对话"), "未配置");
	assert.doesNotMatch(panel.hero().textContent, /找不到这个自定义服务商/);
	assert.equal(panel.hasHeroRow("密钥"), false, "没有这个服务商，也就没有密钥这一行");
	panel.go("模型");
	assert.deepEqual(providerRows(panel).map(row => row.getAttribute("data-id")), ["claude", "grok"]);
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "对话"), "已删除的供应商");
	openConfig(panel, "claude");
	assert.deepEqual(panel.labels(CARD), BUILTIN_FIELDS);
	assert.equal(panel.barShown(), false);
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "对话"), "已删除的供应商");
	assert.deepEqual(taskOptions(panel, "对话"), []);
	await verifyConnection(panel);
	finish(panel);
	assign(panel, "对话", "claude");
	assert.equal(panel.value(TASKS, "对话"), PROVIDERS.claude.model);
	assert.equal(panel.barCount(), "1 项未保存");
});

test("多份自定义服务商切换后草稿互不影响，修改型号同步更新任务分配", async t => {
	const panel = await openPanel({ args: GROK });
	stubProvider(t);
	panel.go("模型");
	await addFrom(panel, "OpenRouter");
	panel.type(panel.input(CARD, "模型"), "model-a");
	finish(panel);
	await addFrom(panel, "硅基流动");
	panel.type(panel.input(CARD, "模型"), "model-b");
	assert.equal(panel.input(CARD, "地址").value, "https://api.siliconflow.cn/v1");
	finish(panel);
	panel.go("设置");
	panel.go("模型");
	assert.deepEqual(configNames(panel), [GROK_NAME, "model-a", "model-b"]);
	assert.equal(panel.input(CARD, "模型").value, "model-b", "换页回来，草稿还在");

	const first = optionValue(panel.select(CARD, "供应商"), "OpenRouter");
	panel.choose(panel.select(CARD, "供应商"), first);
	assert.equal(panel.input(CARD, "模型").value, "model-a");
	assert.equal(panel.input(CARD, "地址").value, "https://openrouter.ai/api/v1");

	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "对话"), GROK_NAME);
	await verifyConnection(panel);
	finish(panel);
	assign(panel, "对话", first);
	openConfig(panel, first);
	panel.type(panel.input(CARD, "模型"), "model-c");
	assert.equal(panel.value(CARD, "供应商"), "OpenRouter");
	assert.equal(panel.value(TASKS, "对话"), "model-c");
	await verifyConnection(panel);
	finish(panel);
	assert.deepEqual(configNames(panel), [GROK_NAME, "model-c", "model-b"]);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().CustomIds.split(",").length, 2);
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 默认 · 响应 默认");
	assert.equal(panel.hero().querySelector(".big").textContent, "model-c");
});

test("绘图只列出测试通过且支持绘图的供应商，Claude 格式和 Azure 即使测试通过也不能画图", async t => {
	const panel = await openPanel({ args: { ...GROK, OpenAIKey: "sk-test", GeminiKey: "gemini-test", RelayURL: "https://relay.test/v1", RelayModel: "model" } });
	stubProvider(t);
	panel.go("模型");
	panel.expand(TASKS);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	for (const id of ["grok", "openai", "gemini", "relay"]) {
		openConfig(panel, id);
		await verifyConnection(panel);
		finish(panel);
	}
	const templates = ["OpenAI 兼容", "Claude 格式", "Azure OpenAI", "OpenAI Responses"];
	for (const name of templates) {
		await addFrom(panel, name);
		panel.type(panel.input(CARD, "地址"), "https://example.test");
		panel.type(panel.input(CARD, name === "Azure OpenAI" ? "部署名" : "模型"), "model");
		await verifyConnection(panel);
		finish(panel);
	}
	panel.expand(TASKS);
	const builtins = [GROK_NAME, PROVIDERS.openai.model, PROVIDERS.gemini.model];
	const sorted = [...builtins, ...["中转", ...templates].map(brand => "model · " + brand)].sort();
	assert.deepEqual(taskOptions(panel, "对话"), sorted);
	for (const task of ["写作", "识图"]) assert.deepEqual(taskOptions(panel, task), ["跟随对话", ...sorted]);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	const chat = panel.select(TASKS, "对话");
	assert.equal(chat.findAll(el => el.hasClass("option-provider")).length, 5);
	assert.equal(panel.row(TASKS, "对话").querySelector(".value").querySelector(".option-provider"), null);
	const selected = optionValue(chat, "model · Claude 格式");
	assign(panel, "对话", selected);
	assert.equal(panel.value(TASKS, "对话"), "model · Claude 格式");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().Provider, selected);
	assert.equal(panel.value(TASKS, "对话"), "model · Claude 格式");
});

test("按任务区分同名型号，档位不同也显示供应商，识图排除不支持的配置后隐藏供应商", async t => {
	const model = "gpt-6-luna";
	const panel = await openPanel({ args: {
		Provider: "openai", OpenAIKey: "daily-key", OpenAIModel: model, OpenAIEffort: "low", OpenAISpeed: "fast",
		CustomIds: "relay", Custom_relay_Template: "relay", Custom_relay_Model: model,
		Custom_relay_URL: "https://relay.test/v1", Custom_relay_Vision: "no",
	} });
	stubProvider(t);
	const summary = panel.hero().querySelector(".eyebrow").textContent;
	assert.equal(summary, "思考 Low · 响应 Fast");
	assert.equal(providerRows(panel, "openai").querySelector(".provider-modes").textContent, summary);
	panel.button("关闭").click();
	for (const id of ["openai", "custom:relay"]) {
		openConfig(panel, id);
		await verifyConnection(panel);
		finish(panel);
	}
	const selected = model + " · Low · Fast";
	assert.deepEqual(taskOptions(panel, "对话"), [model + " · 中转", selected + " · GPT"]);
	assert.equal(panel.value(TASKS, "对话"), selected + " · GPT");
	assert.deepEqual(taskOptions(panel, "识图"), ["跟随对话", selected]);
});

test("同一中转多选后复用图片输出声明，纯绘图别名、双模和识图配置各自测试，保存后保持筛选", async t => {
	const panel = await openPanel({ args: GROK });
	const requests = stubProvider(t);
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [
		{ id: "vision", input_modalities: ["image"], output_modalities: ["text"] },
		{ id: "paint", architecture: { output_modalities: ["image"] } },
		{ id: "Dual", output_modalities: ["text", "image"] },
		{ id: "flux-2-pro", capabilities: { image_generation: false } },
		{ id: "seedream-5-5" },
	] })));
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("中转").click();
	panel.type(panel.input(CARD, "地址"), "https://relay.test/v1");
	panel.type(panel.input(CARD, "密钥"), "batch-key");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	panel.button("多选").click();
	for (const id of ["vision", "paint", "Dual", "seedream-5-5"]) panel.button(id).click();
	panel.button("完成").click();
	await panel.settle();
	const configs = Object.fromEntries(providerRows(panel).map(item => [item.querySelector(".l1").textContent, item.getAttribute("data-id")]));
	assert.deepEqual(Object.keys(configs), [GROK_NAME, "Dual", "paint", "seedream-5-5", "vision"]);
	assert.equal(requests.length, 0);
	for (const id of ["vision", "Dual", "paint", "seedream-5-5"]) {
		openConfig(panel, configs[id]);
		if (id === "vision" || id === "Dual") await verifyConnection(panel);
		else {
			assert.equal(panel.hasRow(CARD, "思考强度"), false);
			panel.cardButton(CARD, "测试绘图").click();
			await panel.settle();
			assert.ok(panel.section(CARD).querySelector(".view-image"));
		}
		assert.equal(JSON.parse(requests.at(-1).body).model, id);
		finish(panel);
	}
	const expected = ["不画图", "Dual", "paint", "seedream-5-5"];
	assert.deepEqual(taskOptions(panel, "绘图"), expected);
	assert.deepEqual(taskOptions(panel, "对话"), ["Dual", "vision"]);
	assert.equal(gets.length, 1);
	assert.doesNotMatch(panel.section(TASKS).textContent, /识别|推荐/);
	for (const id of ["Dual", "paint"]) {
		assign(panel, "绘图", configs[id]);
		await draw(panel);
		assert.equal(JSON.parse(requests.at(-1).body).model, id);
	}
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().ImageProvider, configs["paint"]);
	assert.deepEqual(taskOptions(panel, "绘图"), expected);
	assert.equal(panel.value(TASKS, "绘图"), "paint");
	assert.equal(gets.length, 1);
});

test("目录明确禁用图片输出优先于内置型号，刷新后不再列入绘图任务", async t => {
	const panel = await openPanel({ args: { ...GROK, RelayURL: "https://relay.test/v1", RelayModel: "flux-2-pro" } });
	const requests = stubProvider(t);
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify([{ id: "flux-2-pro", output_modalities: ["text"] }])));
	openConfig(panel, "relay");
	panel.cardButton(CARD, "测试绘图").click();
	await panel.settle();
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图", "flux-2-pro"]);
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	panel.button("取消").click();
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	assert.equal(requests.length, 1);
});

test("同品牌同型号绘图配置在二级列表分别测试，按序号区分并使用各自密钥", async t => {
	const panel = await openPanel({ args: {
		...GROK, OpenAIKey: "daily-key", OpenAIModel: "gpt-image-2",
		CustomIds: "second", Custom_second_Builtin: "openai",
		Custom_second_Key: "second-key", Custom_second_Model: "gpt-image-2",
	} });
	const requests = stubProvider(t);
	for (const id of ["openai", "custom:second"]) {
		openConfig(panel, id);
		panel.cardButton(CARD, "测试绘图").click();
		await panel.settle();
		finish(panel);
	}
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图", "gpt-image-2 · GPT", "gpt-image-2 2 · GPT"]);
	assign(panel, "绘图", "custom:second");
	await draw(panel);
	assert.equal(requests.at(-1).headers.Authorization, "Bearer second-key");
});

test("已绑定的独立绘图型号保持可用，复用对话配置的密钥与请求头", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: pong }), image: () => ({ body: { data: [{ b64_json: bytesToBase64(fakePng(64, 48, 100)) }] } }) });
	t.after(() => up.close());
	const panel = await openPanel({
		args: GROK,
		seed: () => saveSettings({ set: {
			ImageProvider: "custom:legacy", CustomIds: "legacy", Custom_legacy_Template: "blank-openai", Custom_legacy_Format: "openai", Custom_legacy_URL: up.url,
			Custom_legacy_Model: "m1", Custom_legacy_Key: "sk-draw-1", Custom_legacy_Headers: "X-A: 1",
			Custom_legacy_ImageModel: "img-1",
		} }),
	});
	openConfig(panel, "custom:legacy");
	await verifyConnection(panel);
	const selected = finish(panel);
	assign(panel, "对话", selected);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	const tasks = panel.section(TASKS);
	assert.deepEqual(tasks.findAll(el => el.tagName === "SELECT").map(el => el.getAttribute("aria-label")), ["对话", "绘图", "写作", "识图"]);
	assert.equal(tasks.querySelector("input"), null, "每个任务只选择供应商，不用再填一遍密钥");
	assert.equal(panel.value(TASKS, "绘图"), "img-1");
	assert.equal(tasks.querySelector("textarea"), null, "检测使用内置样例");
	await draw(panel);
	const result = panel.section(TASKS).querySelector(".result");
	assert.match(result.querySelector(".meta").textContent, /^通过 · \d+\.\d 秒 · OpenAI 兼容 · img-1 · 64×48/);
	assert.deepEqual(up.requests.map(req => req.url), ["/v1/chat/completions", "/v1/images/generations"]);
	for (const request of up.requests) {
		assert.equal(request.headers.authorization, "Bearer sk-draw-1");
		assert.equal(request.headers["x-a"], "1");
	}
	assert.equal(up.requests[1].body.model, "img-1");
	assert.equal(up.requests[1].body.prompt, "a baby penguin on an ice floe, flat illustration");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(field(savedId(), "ImageModel"), "img-1");
});

test("切换绘图任务清除模块指定型号，不迁移到原配置", async t => {
	const panel = await openPanel({ args: {
		...GROK, ImageProvider: "grok", ImageModel: "image-legacy", OpenAIKey: "sk-second", OpenAIModel: "gpt-image-2",
	} });
	const requests = stubProvider(t);
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "绘图"), "image-legacy");
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	openConfig(panel, "openai");
	panel.cardButton(CARD, "测试绘图").click();
	await panel.settle();
	finish(panel);
	assign(panel, "绘图", "openai");
	await draw(panel);
	assert.equal(JSON.parse(requests.at(-1).body).model, "gpt-image-2");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().GrokImageModel, undefined);
	assert.equal(readSettings().ImageModel, "");
});

test("选择模型（自定义服务商）：嵌入和语音默认直接显示，可搜索并选用", async t => {
	const up = await startFakeProvider({ other: () => ({ body: { data: [{ id: "gpt-5" }, { id: "b-model" }, { id: "text-embedding-3-small" }, { id: "whisper-1" }] } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenAI 兼容");
	panel.type(panel.input(CARD, "地址"), up.url);
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	const request = panel.calls.find(call => call.action === "models").body;
	assert.equal(request.values.Provider, undefined);
	assert.match(request.editingProvider, /^custom:[a-z0-9]{6}$/);
	assert.equal(request.target, "chat");

	assert.deepEqual(panel.sheetItems(), ["b-model", "gpt-5", "text-embedding-3-small", "whisper-1"]);
	assert.equal(panel.sheet().querySelector(".link-row"), null);

	panel.type(panel.sheet().querySelector("input"), "whisper");
	assert.deepEqual(panel.sheetItems(), ["whisper-1"]);
	panel
		.sheet()
		.findAll(element => element.hasClass("pick"))[0]
		.click();
	assert.equal(panel.input(CARD, "模型").value, "whisper-1");
	assert.equal(panel.sheet(), null);
});

test("选择模型：只有嵌入和绘图模型时仍展示完整列表，选择后不自动启用绘图", async t => {
	const up = await startFakeProvider({ other: () => ({ body: { data: [{ id: "text-embedding-3-small" }, { id: "gpt-image-1" }] } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenAI 兼容");
	panel.type(panel.input(CARD, "地址"), up.url);
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.deepEqual(panel.sheetItems(), ["gpt-image-1", "text-embedding-3-small"]);
	assert.equal(panel.sheet().querySelector(".link-row"), null);
	panel.sheet().findAll(element => element.hasClass("pick"))[0].click();
	assert.equal(panel.input(CARD, "模型").value, "gpt-image-1");
	assert.equal(panel.hasRow(CARD, "绘图模型"), false);
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "绘图"), "不画图");
});

test("GPT 副本：目录只有 ID 时提供能力图标，纯绘图测试只授权绘图，保存后仍使用所选模型", async t => {
	const panel = await openPanel({ args: { Provider: "openai", OpenAIKey: "chat-key", OpenAIModel: "gpt-5.5" } });
	const requests = stubProvider(t);
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [
		{ id: "gpt-5.5", created: 1700000000 }, { id: "gpt-5.4-mini" }, { id: "gpt-4o-mini-tts" }, { id: "gpt-image-2" },
	] })));
	panel.go("模型");
	panel.cardButton(CARD, "添加供应商").click();
	panel.button("GPT").click();
	panel.type(panel.input(CARD, "密钥"), "draw-key");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	const rows = panel.sheet().findAll(el => el.hasClass("pick"));
	const icons = id => rows.find(el => el.textContent === id).findAll(el => el.hasClass("cap")).map(el => el.getAttribute("aria-label"));
	assert.deepEqual(icons("gpt-5.5"), ["视觉", "思考", "工具", "加速"]);
	assert.deepEqual(icons("gpt-5.4-mini"), icons("gpt-5.5"));
	assert.deepEqual(icons("gpt-4o-mini-tts"), []);
	assert.deepEqual(icons("gpt-image-2"), ["绘图"]);
	rows.find(el => el.textContent === "gpt-image-2").click();
	await panel.settle();
	assert.equal(panel.hasRow(CARD, "思考强度"), false);
	assert.equal(panel.hasRow(CARD, "响应速度"), false);
	assert.doesNotMatch(panel.section(CARD).textContent, /仅限绘图|可能收费/);
	assert.ok(!panel.hasButton("识别绘图模型"));
	assert.equal(requests.length, 0);
	assert.deepEqual(taskOptions(panel, "绘图"), ["不画图"]);
	panel.cardButton(CARD, "测试绘图").click();
	await panel.settle();
	assert.ok(panel.section(CARD).querySelector(".view-image"));
	assert.equal(panel.value(TASKS, "绘图"), "不画图");
	const id = finish(panel);
	for (const task of ["对话", "写作", "识图"]) assert.ok(!taskOptions(panel, task).includes("gpt-image-2"));
	assign(panel, "绘图", id);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().ImageProvider, id);
	assert.deepEqual(panel.hero().findAll(el => el.hasClass("big")).slice(0, 2).map(el => el.textContent), ["gpt-5.5", "gpt-image-2"]);
	await draw(panel);
	assert.equal(gets.length, 1);
	assert.equal(requests.length, 2);
	for (const req of requests) {
		assert.equal(req.url, "https://api.openai.com/v1/images/generations");
		assert.equal(req.headers.Authorization, "Bearer draw-key");
		assert.equal(JSON.parse(req.body).model, "gpt-image-2");
	}
});

test("单独测试未分配的绘图配置，保留概览中的对话测试结果", async t => {
	const panel = await openPanel({ args: { ...GROK, EnableCompose: "0", EnableVision: "0", OpenAIKey: "draw-key", OpenAIModel: "gpt-image-2" } });
	stubProvider(t);
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	const summary = panel.heroValue("最近测试");
	assert.match(summary, /1\/1 通过/);
	panel.go("模型");
	openConfig(panel, "openai");
	panel.cardButton(CARD, "测试绘图").click();
	await panel.settle();
	finish(panel);
	panel.go("概览");
	assert.equal(panel.heroValue("最近测试"), summary);
});

test("手填绘图型号切换测试按钮，切回文本恢复原档位，不自动发送任何请求", async t => {
	const panel = await openPanel({ args: { ...GROK, OpenAIKey: "draw-key", OpenAISpeed: "fast" } });
	const requests = stubProvider(t);
	panel.go("模型");
	openConfig(panel, "openai");
	panel.type(panel.input(CARD, "模型"), "gpt-image-2");
	assert.ok(panel.cardButton(CARD, "测试绘图"));
	panel.type(panel.input(CARD, "模型"), "gpt-5.5");
	assert.ok(panel.cardButton(CARD, "测试连接"));
	assert.equal(panel.select(CARD, "响应速度").value, "fast");
	assert.equal(requests.length, 0);
});

test("测试连接：自定义 Responses 模板默认使用 /responses，不增加额外请求头", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: { status: "completed", error: null, output: [{ type: "message", content: [{ type: "output_text", text: "来自 Responses 的回答" }] }] } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenAI Responses");
	panel.type(panel.input(CARD, "地址"), up.url);
	panel.type(panel.input(CARD, "模型"), "gpt-x");
	panel.type(panel.input(CARD, "密钥"), "sk-test-1");
	panel.cardButton(CARD, "测试连接").click();
	await panel.settle();
	const result = panel.section(CARD).querySelector(".result");
	assert.ok(result.hasClass("good"));
	assert.match(result.querySelector(".meta").textContent, /^测试通过，保存后生效 · \d+\.\d 秒$/);
	assert.equal(result.querySelector("details").querySelector(".hint").textContent, "OpenAI Responses · gpt-x");
	assert.equal(result.querySelector(".reply").textContent, "来自 Responses 的回答");
	assert.equal(up.requests[0].url, "/v1/responses");
	assert.equal(up.requests[0].headers["x-title"], undefined);
	assert.deepEqual(readSettings(), {}, "测试不保存");
});

test("概览：选用自定义服务商后，顶部显示型号和档位，允许空密钥的配置不标红", async t => {
	const panel = await openPanel({ args: GROK });
	stubProvider(t);
	panel.go("模型");
	await addFrom(panel, "Ollama");
	panel.type(panel.input(CARD, "地址"), "http://192.168.1.5:11434/v1");
	panel.type(panel.input(CARD, "模型"), "llama3.2");
	await verifyConnection(panel);
	assign(panel, "对话", finish(panel));
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 默认 · 响应 默认");
	assert.equal(panel.hero().querySelector(".big").textContent, "llama3.2");
	assert.equal(panel.hasHeroRow("密钥"), false);
	assert.equal(panel.hero().querySelector(".badge"), null);
	assert.equal(panel.hero().findAll(element => element.hasClass("value") && element.hasClass("bad")).length, 0);
});

test("维护：隐藏配置统计，恢复为模块参数时保留自定义服务商并选回原供应商", async t => {
	const panel = await openPanel({ args: { ...GROK, Timeout: "60" } });
	stubProvider(t);
	panel.go("模型");
	await addFrom(panel, "Groq");
	panel.type(panel.input(CARD, "模型"), "llama-3.3-70b-versatile");
	panel.type(panel.input("通用", "等待秒数"), "70");
	await verifyConnection(panel);
	assign(panel, "对话", finish(panel));
	panel.button("保存").click();
	await panel.settle();
	assert.doesNotMatch(panel.section("维护").textContent, /配置|已保存|自定义/);

	panel.cardButton("维护", "恢复为模块参数").click();
	panel.answer("恢复");
	await panel.settle();
	panel.expand(TASKS);
	assert.equal(panel.value(TASKS, "对话"), GROK_NAME, "退回模块参数里的服务商");
	assert.equal(panel.input("通用", "等待秒数").value, "60");
	assert.deepEqual(
		panel.select(CARD, "供应商").children.map(option => option.textContent),
		["Grok", "Claude", "GPT", "Gemini", "DeepSeek", "中转", "Groq", "+ 添加供应商……"],
		"自定义服务商还在",
	);
	assert.doesNotMatch(panel.section("维护").textContent, /配置|当前使用|自定义/);
	assert.equal(panel.hasButton("恢复为模块参数"), false);
});

test("多选按剩余配置数限制，取消不会写入部分模型", async t => {
	const ids = Array.from({ length: 18 }, (_, i) => "old" + i);
	const panel = await openPanel({ args: GROK, seed: () => saveSettings({ set: { CustomIds: ids.join(",") } }) });
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '["model-2","model-10","Model-3"]'));
	await addFrom(panel, "OpenRouter");
	panel.type(panel.input(CARD, "密钥"), "test-key");
	panel.cardButton(CARD, "选择").click();
	await panel.settle();
	assert.deepEqual(panel.sheetItems(), ["Model-3", "model-10", "model-2"]);
	panel.button("多选").click();
	assert.equal(panel.button("完成").disabled, true);
	for (const model of panel.sheetItems()) panel.button(model).click();
	assert.match(panel.toast().textContent, /最多可选 2 个模型/);
	assert.equal(panel.button("model-2").getAttribute("aria-pressed"), "false");
	panel.button("取消").click();
	panel.button("取消").click();
	assert.equal(panel.barShown(), false);
	assert.equal(readSettings().CustomIds, ids.join(","));
});

test("最多 20 个自定义服务商：再添加会提示，不会多出一份", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	for (let index = 0; index < 20; index++) {
		await addFrom(panel, "Groq");
		finish(panel);
	}
	const count = panel.barCount();
	panel.cardButton(CARD, "添加供应商").click();
	panel.pickTemplate("Groq");
	assert.equal(panel.toast().textContent, "最多添加 20 个自定义供应商。");
	assert.ok(panel.toast().hasClass("bad"));
	assert.equal(panel.barCount(), count);
	assert.equal(panel.sheet(), null);
	groups(panel).find(group => group.querySelector(".l1").textContent === "Grok").click();
	panel.button("添加模型").click();
	assert.equal(panel.toast().textContent, "已达配置数量上限。");
	assert.equal(panel.barCount(), count);
	assert.equal(panel.section(CARD).querySelector(".editor-mask"), null);
});

test("自定义服务商的页面里，外来的文字（地址、模型）都当文字显示，不会被当成网页代码", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("模型");
	await addFrom(panel, "OpenAI 兼容");
	panel.type(panel.input(CARD, "地址"), "https://a.test/v1<script>1</script>");
	const model = "<b>X</b><img src=x onerror=alert(1)>";
	panel.type(panel.input(CARD, "模型"), model);
	const id = finish(panel);
	assert.equal(providerRows(panel, id).querySelector(".l1").textContent, model);
	assert.equal(panel.count("IMG"), 0);
	assert.equal(panel.count("SCRIPT"), 0);
	assert.equal(panel.count("B"), 0);
});

test("识图能力默认自动，修改型号后保留已保存的识图设置", async () => {
	const panel = await openPanel({
		args: GROK,
		seed: () => saveSettings({ set: { CustomIds: "legacy", Custom_legacy_Vision: "yes" } }),
	});
	openConfig(panel, "custom:legacy");
	panel.type(panel.input(CARD, "模型"), "vision-model");
	finish(panel);
	await addFrom(panel, "OpenAI 兼容");
	const id = finish(panel).slice("custom:".length);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(field("legacy", "Vision"), "yes");
	assert.equal(field(id, "Vision"), undefined);
});

test("概览顶部显示的是已保存的服务商，不随还没保存的修改变", async t => {
	const panel = await openPanel({ args: { ...GROK, ClaudeKey: "sk-test-claude" } });
	stubProvider(t);
	panel.go("模型");
	openConfig(panel, "claude");
	await verifyConnection(panel);
	finish(panel);
	assign(panel, "对话", "claude");
	assert.equal(panel.barCount(), "1 项未保存");
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 Low · 响应 默认");
	assert.equal(panel.hero().querySelector(".chip").querySelector("use").getAttribute("href"), "#ic-grok");
	assert.doesNotMatch(panel.hero().textContent, /xai-/);
});

test("接口格式没存过（旧数据、手写的设置）：按 OpenAI 兼容显示，模型一栏叫「模型」，有「选择」", async () => {
	const panel = await openPanel({
		args: GROK,
		seed: () => saveSettings({ set: { CustomIds: "ab12cd", Custom_ab12cd_URL: "https://r.test", Custom_ab12cd_Model: "m", Provider: "custom:ab12cd" } }),
	});
	assert.equal(panel.hero().querySelector(".badge"), null);
	assert.equal(panel.hero().querySelector(".big").textContent, "m");
	panel.go("模型");
	assert.equal(panel.input(CARD, "地址").value, "");
	assert.match(panel.input(CARD, "地址").attrs.placeholder, /^https:\/\/r\*\*\* · [a-f0-9]{6}$/);
	assert.doesNotMatch(panel.dump(), /r\.test/);
	assert.equal(panel.hasRow(CARD, "模型"), true);
	assert.equal(panel.hasRow(CARD, "部署名"), false);
	assert.equal(panel.hasButton("选择"), true);
});

test("删除当前唯一的自定义或中转配置后可以保存空列表，清除密钥并提示重新配置", async () => {
	for (const settings of [
		{ CustomIds: "abc", Custom_abc_URL: "https://example.org/v1", Custom_abc_Key: "retire-key", Custom_abc_Model: "m", Provider: "custom:abc" },
		{ RelayURL: "https://example.org/v1", RelayKey: "retire-key", RelayModel: "m", Provider: "relay" },
	]) {
		const panel = await openPanel({ seed: () => saveSettings({ set: { ...settings, VisionProvider: settings.Provider } }) });
		panel.go("模型");
		deleteButton(panel, settings.Provider).click();
		assert.match(panel.dialog().textContent, /对话需重新配置/);
		panel.answer("删除");
		await panel.settle();
		panel.button("保存").click();
		await panel.settle();
		assert.equal(panel.toast().textContent, "已保存");
		assert.deepEqual(configNames(panel), []);
		assert.doesNotMatch(JSON.stringify(readSettings()), /retire-key|custom:abc|example.org/);
		assert.equal(panel.heroValue("对话"), "未配置");
		assert.deepEqual(surge.calls, []);
	}
});
