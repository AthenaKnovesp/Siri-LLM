import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { OAUTH_HOST, PANEL_PATH } from "../src/core/constants.mjs";
import { issueToken } from "../src/security/web-auth.mjs";
import { runApi } from "../src/web/api-route.mjs";
import { buildView } from "../src/web/web-api.mjs";
import { bytesToBase64 } from "../src/core/bytes.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "../src/features/compose.mjs";
import { defaultSystemPrompt, resolveConfig } from "../src/config/config.mjs";
import { configId } from "../src/llm/index.mjs";
import { readSettings, saveSettings } from "../src/config/settings.mjs";
import { readState, recordAccount, recordPass, recordRequest, recordTest } from "../src/core/state.mjs";
import { DEFAULT_VISION_PROMPT } from "../src/features/vision.mjs";
import { client } from "../src/web/web-client.mjs";
import { fakePng, startFakeProvider, stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";
import { createDocument, runClient } from "./fake-dom.mjs";

/**
 * 网页端程序的行为测试（测试台见 test/panel-harness.mjs）。
 * 面板一次只画当前这一页，测试台按卡片标题找东西时会自动翻页。
 */

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const RELAY = { Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "m1" };
const GROK = { Provider: "grok", GrokKey: "xai-abcdefghijkl" };

/** 一条请求记录（默认是 Grok 的一次成功的对话） */
const record = (feature, extra) => ({ ok: true, kind: "text", feature, provider: "grok", label: "Grok", model: "grok-4.7", ms: 2000, chars: 100, ...extra });

/** 面板打开前先放进去的记录：三次真实请求（对话成功 / 创作成功 / 视觉智能失败）+ 一次放行，从旧到新 */
const seedHistory = () => {
	recordRequest(record("chat", { ms: 2000, chars: 168 }));
	recordRequest(record("compose", { ms: 4000, chars: 300 }));
	recordRequest(record("vision", { ok: false, ms: 1000, chars: 0, error: "上游返回 429：请求太频繁" }));
	recordPass("vision");
};

/** 卡片里被按下的分段按钮（内置 / 自定义） */
const pressed = (panel, title) => panel.section(title).findAll(element => element.getAttribute("aria-pressed") === "true").map(element => element.textContent);

const openOnlyProvider = panel => {
	panel.section("模型供应商").querySelector(".provider-group").click();
	return panel.sheet().querySelector(".provider");
};

// ---------- 启动与概览 ----------

test("启动：先取一次状态（带令牌、不带 cookie），画出概览页和四个导航标签；密钥只显示填写状态，每一页里都没有明文", async () => {
	const secret = "sk-secret-0123456789abcdef";
	const panel = await openPanel({ args: { ...RELAY, RelayKey: secret } });
	assert.deepEqual(panel.tabNames(), ["概览", "模型", "提示词", "设置"]);
	assert.equal(panel.page(), "概览");
	assert.deepEqual(panel.titles(), ["任务模型", "统计数据", "最近请求"]);
	assert.equal(panel.app.querySelector("h1").textContent, "概览");
	assert.equal(panel.calls.length, 1, "中转查不了余额，只发一次请求");
	assert.deepEqual(panel.calls[0], { action: "state", url: "api/state", body: {}, headers: { "Content-Type": "application/json", "X-Siri-Token": "abc123" }, method: "POST", credentials: "omit" });
	assert.equal(panel.input("模型供应商", "密钥").attrs.placeholder, "已填写");
	assert.equal(panel.input("模型供应商", "密钥").value, "");
	assert.equal(panel.input("模型供应商", "密钥").attrs.type, "password");
	assert.equal(panel.input("模型供应商", "密钥").attrs.autocomplete, "off");
	for (const name of panel.tabNames()) {
		panel.go(name);
		assert.ok(!panel.dump().includes("0123456789abcdef"), `「${name}」页里出现了密钥`);
	}
	assert.equal(panel.barShown(), false);
});

test("概览：任务模型直接显示测试入口，未测试的模型不显示通过标记", async () => {
	const panel = await openPanel({ args: GROK });
	const hero = panel.hero();
	assert.equal(hero.querySelector("details"), null);
	assert.equal(hero.querySelector(".connection"), null);
	assert.equal(panel.hasButton("测试连接"), true);
	for (const name of ["服务商来源", "密钥", "密钥来源", "账号名预览", "上次账号响应", "对话参数"]) {
		assert.equal(panel.hasHeroRow(name), false, name);
	}
	assert.doesNotMatch(hero.textContent, /对话连接与账号|xai-…ijkl|刷新记录/);
	assert.deepEqual(hero.querySelector(".hero").findAll(e => e.hasClass("big")).map(e => e.textContent), Array(3).fill("grok-4.7"));
	assert.equal(hero.querySelector(".eyebrow").textContent, "思考 Low · 响应 默认");
	assert.equal(hero.querySelector(".big").textContent, "grok-4.7");
	assert.equal(hero.querySelector(".badge"), null);
	assert.equal(hero.querySelector(".banner"), null);
	assert.equal(panel.heroValue("绘图"), "未启用");
	assert.equal(panel.hasHeroRow("余额"), false, "Grok 查不了余额");
	assert.equal(panel.hasHeroRow("最近测试"), false, "还没测过");
	assert.deepEqual(panel.pill(), { text: "已接管", tone: "good" });
	assert.equal(panel.app.querySelector(".sub").textContent, panel.page());
});

test("概览：任务显示型号、供应商图标和思考与响应档位，绘图不显示档位，不额外查询模型列表", async () => {
	const panel = await openPanel({ args: {
		...GROK, ComposeProvider: "gpt", OpenAIKey: "key", OpenAIName: "长文", OpenAIEffort: "high", OpenAISpeed: "fast",
		OpenAIModel: "writer", VisionProvider: "custom:ab12cd", CustomIds: "ab12cd", Custom_ab12cd_Name: "相机",
		Custom_ab12cd_Builtin: "gemini", Custom_ab12cd_Key: "secret", Custom_ab12cd_Model: "eye",
		ImageProvider: "relay", RelayURL: RELAY.RelayURL, RelayImageModel: "painter",
	} });
	const rows = panel.hero().querySelector(".hero").children;
	assert.deepEqual(rows.map(r => r.querySelector(".label").textContent), ["对话", "绘图", "写作", "识图"]);
	assert.deepEqual(rows.map(r => r.querySelector(".big").textContent), ["grok-4.7", "painter", "writer", "eye"]);
	assert.deepEqual(rows.map(r => r.querySelector(".eyebrow")?.textContent), ["思考 Low · 响应 默认", undefined, "思考 High · 响应 Fast", "思考 默认 · 响应 默认"]);
	assert.deepEqual(rows.map(r => r.querySelector("use").getAttribute("href")), ["#ic-grok", "#ic-relay", "#ic-openai", "#ic-gemini"]);
	assert.deepEqual(rows.map(r => r.querySelector(".chip").getAttribute("aria-label")), ["Grok", "中转", "GPT", "Gemini"]);
	assert.deepEqual(panel.calls.map(c => c.action), ["state"]);
});

test("概览：保留不支持识图的模型分配，能力限制只显示在具体型号测试区", async () => {
	const panel = await openPanel({ args: { ...GROK, VisionProvider: "deepseek", DeepSeekKey: "key", DeepSeekModel: "deepseek-v4-pro" } });
	const vision = panel.row("任务模型", "识图");
	assert.equal(vision.querySelector(".big").textContent, "deepseek-v4-pro");
	assert.doesNotMatch(vision.textContent, /不支持识图/);
	assert.doesNotMatch(panel.section("任务分配").textContent, /不支持识图/);
	panel.section("模型供应商").findAll(el => el.hasClass("provider-group") && el.textContent.includes("DeepSeek"))[0].click();
	assert.doesNotMatch(panel.sheet().textContent, /不支持识图/);
	panel.sheet().querySelector(".provider").click();
	await panel.settle();
	assert.equal(panel.cardButton("模型供应商", "测试连接").parent.parent.querySelector(".reply").textContent, "当前模型不支持识图");
});

test("识图分配不会把明确不支持图片的对话模型列为可跟随的选项", async () => {
	const args = { ...GROK, Provider: "deepseek", DeepSeekKey: "test", DeepSeekModel: "deepseek-v4-pro", VisionProvider: "grok" };
	const panel = await openPanel({ args, seed: () => {
		for (const provider of ["grok", "deepseek"]) {
			const cfg = resolveConfig({ ...args, Provider: provider });
			recordTest({ ok: true, ms: 1, provider, connectionId: configId(cfg, { connectionOnly: true }) });
		}
	} });
	const options = panel.select("任务分配", "识图").children;
	assert.deepEqual(options.filter(o => !o.disabled).map(o => o.value), ["grok"]);
	assert.equal(options.find(o => o.value === "").textContent, "跟随对话");
	assert.equal(panel.barShown(), false);
	assert.deepEqual(surge.calls.map(call => call.url), ["https://api.deepseek.com/user/balance"]);
});

test("概览：关闭对话后绘图只显示跟随对话，重新开启恢复原模型", async () => {
	const panel = await openPanel({ args: { ...GROK, EnableChat: "0", OpenAIKey: "test", OpenAIModel: "writer", ComposeProvider: "openai", VisionProvider: "claude", ImageProvider: "grok" } });
	const rows = panel.hero().querySelector(".hero").children;
	assert.deepEqual(rows.map(r => r.querySelector(".value")?.textContent || r.querySelector(".big").textContent), ["由千问处理", "跟随对话", "writer", "未配置"]);
	assert.equal(rows[1].textContent, "绘图跟随对话");
	assert.equal(rows[1].querySelector("svg"), null);
	panel.toggle("Siri 对话");
	assert.equal(panel.row("任务模型", "绘图").querySelector(".big").textContent, "grok-imagine-image-2.0");
	panel.toggle("Siri 对话");
	assert.equal(panel.heroValue("绘图"), "跟随对话");
	assert.equal(panel.barShown(), false);
});

test("概览：账号记录和草稿不会替代已保存的任务模型", async () => {
	const panel = await openPanel({ app: "Quantumult X", seed: () => {
		saveSettings({ set: { Provider: "openai", OpenAIKey: "test" } });
		recordAccount("Grok · 缺少密钥");
	} });
	panel.type(panel.input("模型供应商", "模型"), "draft-model");
	panel.go("概览");
	assert.equal(panel.hero().querySelector(".big").textContent, "gpt-6-luna");
	assert.doesNotMatch(panel.hero().textContent, /draft-model|Grok · 缺少密钥|下方为已生效的模型/);
	assert.equal(panel.hasButton("刷新记录"), false);
	assert.equal(surge.calls.length, 0);
	assert.equal(panel.input("模型供应商", "模型").value, "draft-model");
});

test("概览：缺少密钥时任务行和右上角都只标明未配置", async () => {
	const panel = await openPanel({ args: { Provider: "claude" } });
	const hero = panel.hero();
	assert.equal(hero.querySelector(".badge"), null);
	assert.equal(panel.heroValue("对话"), "未配置");
	assert.doesNotMatch(hero.textContent, /密钥没填/);
	assert.ok(hero.findAll(element => element.hasClass("value") && element.hasClass("bad")).length > 0);
	assert.deepEqual(panel.pill(), { text: "未配置", tone: "bad" });
	assert.equal(panel.app.querySelector(".sub").textContent, panel.page());
});

test("概览：未填密钥的可用中转正常列出模型，不标红", async () => {
	const panel = await openPanel({ args: RELAY });
	assert.equal(panel.hero().querySelector(".big").textContent, RELAY.RelayModel);
	assert.equal(panel.hero().querySelector(".banner"), null);
	assert.equal(panel.hero().querySelector(".badge"), null);
});

test("概览：其他服务商有密钥时不在概览报错或自动切换", async () => {
	const panel = await openPanel({ app: "Quantumult X", seed: () => saveSettings({ set: { ClaudeKey: "hidden-key" } }) });
	assert.equal(panel.page(), "概览");
	assert.equal(panel.hero().querySelector(".banner"), null);
	panel.button("模型设置").click();
	assert.equal(panel.page(), "模型");
	assert.equal(panel.value("模型供应商", "供应商"), "Grok");
	assert.equal(panel.barShown(), false);
	assert.equal(surge.calls.length, 0);
});

test("概览：覆盖模块参数后仍隐藏来源、密钥和单项恢复操作", async () => {
	const panel = await openPanel({
		args: { ...GROK, ClaudeKey: "sk-ant-module-0123456789" },
		seed: () => saveSettings({ set: { Provider: "claude", ClaudeKey: "sk-ant-panel-0123456789" } }),
	});
	assert.equal(panel.hero().querySelector(".eyebrow").textContent, "思考 默认 · 响应 默认");
	assert.doesNotMatch(panel.hero().textContent, /sk-a|6789|服务商来源|密钥来源/);
	assert.equal(panel.hasButton("恢复密钥"), false);
	assert.equal(panel.hasButton("恢复服务商"), false);
	assert.deepEqual(panel.calls.map(c => c.action), ["state"]);
});

test("概览：「统计数据」显示成功率（带进度条和颜色）、请求数、平均耗时；「最近请求」从新到旧，放行的标灰、失败的只标记状态", async () => {
	const panel = await openPanel({ args: GROK, seed: seedHistory });
	const tiles = panel.tiles();
	assert.deepEqual(Object.keys(tiles), ["成功率", "请求", "余额", "平均耗时"]);
	assert.equal(tiles["成功率"].value, "67%");
	assert.equal(tiles["成功率"].note, "成功 2 次 · 失败 1 次");
	assert.equal(tiles["成功率"].meter.getAttribute("aria-label"), "成功率 67%");
	const [track, fill] = tiles["成功率"].meter.findAll(element => element.tagName === "RECT");
	assert.equal(track.getAttribute("width"), "100%");
	assert.equal(fill.getAttribute("width"), "67%");
	assert.ok(fill.hasClass("warn"), "60% 到 90% 之间是橙色");
	assert.equal(tiles["请求"].value, "3");
	assert.equal(tiles["请求"].note, "已放行 1 次");
	assert.equal(tiles["余额"].value, "—");
	assert.equal(tiles["余额"].note, "这家供应商查不了");
	assert.equal(tiles["平均耗时"].value, "3.0 秒", "只算成功的：(2 秒 + 4 秒) ÷ 2");

	const log = panel.log();
	assert.deepEqual(
		log.map(item => [item.title, item.badge, item.tone]),
		[
			["视觉智能", "放行", "muted"],
			["视觉智能", "失败", "bad"],
			["写作工具", "成功", "good"],
			["Siri 对话", "成功", "good"],
		],
	);
	assert.match(log[0].detail, /^\d\d-\d\d \d\d:\d\d · 原样交给千问$/);
	assert.match(log[1].detail, /^\d\d-\d\d \d\d:\d\d · 1\.0 秒$/);
	assert.equal(log[1].error, "");
	assert.doesNotMatch(panel.section("最近请求").textContent, /上游返回 429/);
	assert.match(log[3].detail, /^\d\d-\d\d \d\d:\d\d · 2\.0 秒 · 168 字$/);
	assert.equal(log[2].error, "");
	const recent = panel.section("最近请求");
	assert.equal(recent.querySelector("details"), null, "无诊断数据时不显示空的详情");
	assert.match(recent.textContent, /Siri 对话 · grok-4\.7/);
});

test("概览：最近请求区分百度搜图和视觉智能询问，放行显示原服务商", async () => {
	const panel = await openPanel({ args: GROK, seed: () => {
		recordPass("vision");
		recordRequest(record("vision", { baidu: true }));
		recordPass("vision", true);
	} });
	const log = panel.log();
	assert.deepEqual(log.map(item => [item.title, item.badge]), [["百度搜图", "放行"], ["百度搜图", "成功"], ["视觉智能", "放行"]]);
	assert.match(log[0].detail, /原样交给百度$/);
	assert.match(log[2].detail, /原样交给千问$/);
	assert.match(panel.section("最近请求").textContent, /百度搜图 · grok-4\.7/);
	assert.equal(panel.tiles()["请求"].note, "已放行 2 次");
});

test("概览：成功率的颜色——90% 以上绿色、60% 以下红色；还没有请求时没有进度条", async () => {
	const rate = async (ok, fail) => {
		const panel = await openPanel({
			args: GROK,
			seed: () => {
				for (let i = 0; i < ok; i++) recordRequest(record("chat"));
				for (let i = 0; i < fail; i++) recordRequest(record("chat", { ok: false, error: "超时" }));
			},
		});
		const { meter, value, note } = panel.tiles()["成功率"];
		return { value, note, tone: meter ? ["good", "warn", "bad"].find(name => meter.findAll(element => element.hasClass("fill"))[0].hasClass(name)) : null };
	};
	assert.deepEqual(await rate(9, 1), { value: "90%", note: "成功 9 次 · 失败 1 次", tone: "good" });
	assert.deepEqual(await rate(1, 1), { value: "50%", note: "成功 1 次 · 失败 1 次", tone: "bad" });
	assert.deepEqual(await rate(0, 0), { value: "—", note: "还没有请求", tone: null });
});

test("概览：最近请求保留失败状态和耗时，不展示模型报错原文", async () => {
	const panel = await openPanel({
		args: GROK,
		seed: () => recordRequest(record("chat", { ok: false, metrics: { calls: 1, modelMs: 500 }, error: "<img src=x onerror=alert(1)><script>1</script>" })),
	});
	const details = panel.section("最近请求").querySelector("details");
	assert.equal(details.getAttribute("open"), null);
	assert.equal(details.querySelector(".err"), null);
	assert.match(details.querySelector(".check-body").textContent, /调用 1 次 · 模型 500 ms/);
	assert.equal(panel.log()[0].error, "");
	assert.equal(panel.log()[0].badge, "失败");
	assert.equal(panel.count("IMG"), 0);
	assert.equal(panel.count("SCRIPT"), 0);
});

test("概览：绘图的请求在名字后面标「绘图」；没有记录时显示怎么才会有记录，没有「清除」", async () => {
	const empty = await openPanel({ args: GROK });
	assert.equal(empty.log().length, 0);
	assert.match(empty.section("最近请求").textContent, /还没有请求用 Siri、写作工具或视觉智能问一次，这里就会有记录。/);
	assert.equal(
		empty.section("最近请求").findAll(element => element.tagName === "BUTTON").length,
		0,
	);

	const panel = await openPanel({ args: GROK, seed: () => recordRequest(record("chat", { kind: "image", ms: 8600, chars: 0 })) });
	assert.equal(panel.log()[0].title, "Siri 对话 · 绘图");
	assert.match(panel.log()[0].detail, /^\d\d-\d\d \d\d:\d\d · 8\.6 秒$/);
	assert.match(panel.section("最近请求").textContent, /Siri 对话 · 绘图 · grok-4\.7/);
});

test("概览：「最近请求」只列最近的 8 条（记录里最多存 20 条）", async () => {
	const panel = await openPanel({
		args: GROK,
		seed: () => {
			for (let i = 1; i <= 25; i++) recordRequest(record("chat", { chars: i }));
		},
	});
	const log = panel.log();
	assert.equal(log.length, 8);
	assert.match(log[0].detail, /25 字/, "最新的在最上面");
	assert.match(log[7].detail, /18 字/);
	assert.doesNotMatch(panel.section("最近请求").textContent, /最近 8 条/);
	assert.equal(panel.tiles()["请求"].value, "25", "「请求」是累计次数，不受记录条数限制");
});

test("概览：接管草稿同步锁定分配、测试、提示词与账号名，放弃后保留原配置", async () => {
	const panel = await openPanel({ args: { ...GROK, ComposeProvider: "claude", ClaudeKey: "k", ComposePrompt: "写作草稿", AccountText: "账号" } });
	panel.toggle("写作工具");
	panel.toggle("设置页账号名");
	panel.go("模型");
	assert.equal(panel.select("任务分配", "写作"), null);
	assert.equal(panel.row("任务分配", "写作").textContent, "写作接管已关闭");
	assert.ok(!panel.row("任务分配", "写作").querySelector(".check-action"));
	assert.ok(panel.row("任务分配", "识图").querySelector(".check-action"));
	panel.go("提示词");
	const locked = panel.section("写作工具提示词");
	assert.match(locked.textContent, /接管已关闭/);
	assert.ok(!locked.querySelector("button") && !locked.querySelector("textarea"));
	panel.go("设置");
	assert.equal(panel.input("通用", "账号名").disabled, true);
	panel.button("放弃").click();
	assert.ok(!panel.input("通用", "账号名").disabled);
	assert.equal(panel.input("通用", "账号名").value, "账号");
	panel.go("模型");
	assert.equal(panel.select("任务分配", "写作").disabled, false);
	assert.equal(panel.value("任务分配", "写作"), "claude-sonnet-5-5");
	panel.go("提示词");
	panel.expand("写作工具提示词");
	assert.equal(panel.area("写作工具提示词").value, "写作草稿");
});

test("概览：按页面顺序测试对话、绘图、写作和识图，分别标记并汇总", async t => {
	const panel = await openPanel({ args: {
		...RELAY, RelayKey: "chat-key", ComposeProvider: "claude", ClaudeKey: "write-key", ClaudeModel: "writer",
		VisionProvider: "gemini", GeminiKey: "eye-key", GeminiModel: "eye", ImageProvider: "grok", GrokKey: "draw-key",
	} });
	const calls = stubHttp(t, "post", (request, done) => {
		const { model } = JSON.parse(request.body);
		const reply = model === "writer" ? { content: [{ type: "text", text: "周末快乐\n@@@\n第一\n第二\n第三" }] } :
			model === "grok-imagine-image-2.0" ? { data: [{ b64_json: bytesToBase64(fakePng(64, 48)) }] } :
			{ choices: [{ message: { content: model === "eye" ? "红色" : request.body.includes("7319") ? "7319" : "pong" } }] };
		done(null, { status: 200 }, JSON.stringify(reply));
	});
	assert.match(panel.hero().textContent, /含实际绘图，可能收费/);
	panel.button("测试连接").click();
	await panel.approveBatch();
	assert.equal(panel.button("测试连接").disabled, true);
	assert.match(panel.hero().textContent, /检测中/);
	await panel.settle();
	assert.deepEqual(calls.map(c => JSON.parse(c.body).model), ["m1", "m1", "grok-imagine-image-2.0", "writer", "eye"]);
	assert.match(calls[0].body, /只回复：pong/);
	assert.match(calls[1].body, /只回复刚才的数字/);
	assert.match(calls[2].url, /\/images\/generations$/);
	assert.match(calls[3].body, /写一句周末问候/);
	assert.match(calls[4].body, /data:image\/png;base64/);
	for (const task of panel.hero().querySelector(".hero").children) {
		const meta = task.querySelector(".provider-meta");
		assert.equal(!!meta.querySelector(".eyebrow"), task.querySelector(".label").textContent !== "绘图");
		assert.equal(meta.querySelector(".badge").textContent, "测试通过");
	}
	assert.match(panel.heroValue("最近测试"), /^4\/4 通过\n\d\d-\d\d \d\d:\d\d · \d+\.\d\u00a0秒$/);
	const lastTest = panel.hero().querySelector(".last-test");
	assert.equal(lastTest.parent.children[0].textContent, "测试连接");
	assert.equal(lastTest.parent.children[1], lastTest);
	assert.ok(lastTest.querySelector(".value").hasClass("good"));
	const chat = panel.hero().querySelector(".hero").children[0];
	assert.equal(chat.querySelector(".badge").textContent, "测试通过");
	assert.ok(chat.querySelector(".badge").hasClass("good"));
	assert.equal(panel.hero().querySelector(".connection"), null);
	assert.equal(panel.button("测试连接").disabled, false);
	const { test, connections, imageTests } = readState();
	assert.equal(test, undefined);
	assert.deepEqual(connections.map(entry => entry.provider).sort(), ["claude", "gemini", "relay"]);
	assert.deepEqual(imageTests.map(entry => [entry.provider, entry.ok]), [["grok", true]]);
	panel.button("模型设置").click();
	assert.equal(panel.page(), "模型");
});

test("概览：「最近请求」的「清除」先确认，只清空请求统计和记录，保留账号响应和供应商资格", async () => {
	const panel = await openPanel({
		args: GROK,
		seed: () => {
			seedHistory();
			recordAccount("grok-4.7");
			recordTest({ ok: true, ms: 900, provider: "grok", model: "grok-4.7", configId: configId(resolveConfig(GROK)), connectionId: configId(resolveConfig(GROK), { connectionOnly: true }) });
		},
	});
	assert.equal(panel.log().length, 4);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.ok(readState().test.ok);

	panel.cardButton("最近请求", "清除").click();
	assert.equal(panel.dialog().querySelector("h3").textContent, "清除统计");
	assert.match(panel.dialog().textContent, /清除累计请求次数、成功率、耗时统计和最近请求记录？\n所有测试结果及其他数据均会保留。/);
	panel.answer("取消");
	assert.equal(panel.dialog(), null);
	assert.equal(panel.log().length, 4);
	assert.equal(readState().lastAccount.name, "grok-4.7");
	assert.ok(!panel.calls.some(call => call.action === "clear-stats"));

	panel.cardButton("最近请求", "清除").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(panel.calls.at(-1).action, "clear-stats");
	assert.equal(panel.toast().textContent, "已清除");
	assert.equal(panel.dialog(), null);
	assert.equal(panel.log().length, 0);
	assert.match(panel.section("最近请求").textContent, /还没有请求/);
	assert.equal(panel.tiles()["请求"].value, "0");
	assert.equal(panel.tiles()["成功率"].value, "—");
	assert.equal(panel.tiles()["成功率"].meter, null);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(panel.tiles()["平均耗时"].value, "—");
	assert.equal(readState().lastAccount.name, "grok-4.7");
	assert.ok(readState().test.ok);
	assert.equal(panel.hero().querySelector(".badge"), null);
	assert.equal(panel.select("任务分配", "对话").children.length, 1);
});

test("概览：关闭对话后跳过对话和绘图，其他任务也关闭时不发请求", async t => {
	const args = { ...RELAY, EnableChat: "0", EnableCompose: "0", ImageProvider: "relay", ImageModel: "image" };
	const panel = await openPanel({ args });
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"red"}}]}'));
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.equal(calls.length, 1);
	assert.match(calls[0].body, /图片的主要颜色/);
	assert.equal(panel.row("任务模型", "绘图").textContent, "绘图跟随对话");
	assert.match(panel.heroValue("最近测试"), /^1\/1 通过/);
	assert.doesNotMatch(panel.hero().textContent, /含实际绘图/);
	const off = await openPanel({ args: { ...args, EnableVision: "0" } });
	assert.equal(off.button("测试连接").disabled, true);
});

test("清除统计：概览、任务分配和供应商测试结果都保留，一键清除才删除", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: { choices: [{ message: { content: "pong" } }] } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1" } });
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.match(panel.heroValue("最近测试"), /^0\/3 通过/, "只返回 pong 无法通过多轮对话检测");
	const latest = panel.heroValue("最近测试");
	await testConnection(panel);
	const count = up.requests.length;
	panel.cardButton("维护", "请求统计").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(panel.heroValue("最近测试"), latest);
	assert.match(panel.row("任务分配", "对话").textContent, /未通过/);
	openOnlyProvider(panel).click();
	assert.equal(panel.section("模型供应商").querySelector(".reply").textContent, "pong");
	assert.equal(panel.select("任务分配", "对话").children.length, 1);
	assert.equal(up.requests.length, count);
	panel.cardButton("维护", "一键清除").click();
	panel.answer("清除");
	await panel.settle();
	openOnlyProvider(panel).click();
	assert.equal(panel.section("模型供应商").querySelector(".result"), null);
	assert.equal(panel.select("任务分配", "对话").children.length, 0);
	panel.go("概览");
	assert.equal(panel.hero().querySelector(".result"), null);
	assert.equal(panel.hero().querySelector(".hero").querySelector(".badge"), null);
	assert.equal(panel.hasHeroRow("最近测试"), false);
});

test("余额：DeepSeek 打开页面就自动查一次，点「刷新」再查（查的时候显示「查询中」）；「统计数据」里的余额同步；其余服务商没有这一行，也不查", async t => {
	const up = await startFakeProvider({ other: () => ({ body: { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "88.80" }] } }) });
	surge.route = url => url.replace("https://api.deepseek.com", up.url);
	t.after(async () => {
		surge.route = url => url;
		await up.close();
	});
	const panel = await openPanel({ args: { Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890abcdef" } });
	assert.deepEqual(
		panel.calls.map(call => call.action),
		["state", "balance"],
		"打开后自动查余额",
	);
	assert.equal(panel.heroValue("余额"), "¥88.80");
	assert.equal(panel.tiles()["余额"].value, "¥88.80");
	assert.equal(panel.tiles()["余额"].note, "在上面可以刷新");
	assert.equal(panel.hasHeroRow("账号名预览"), false);
	assert.deepEqual(panel.calls.at(-1).body, { force: false });
	panel.type(panel.input("通用", "账号名"), "{status} · {count} 次 · {balance}");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.heroValue("余额"), "¥88.80");
	assert.equal(up.requests.length, 1, "同一密钥保存模板时复用缓存");

	panel.button("刷新").click();
	assert.equal(panel.heroValue("余额"), "查询中……");
	await panel.settle();
	assert.equal(panel.calls.at(-1).action, "balance");
	assert.deepEqual(panel.calls.at(-1).body, { force: true });
	assert.equal(up.requests.length, 2, "点刷新是重新查，不读缓存");
	assert.equal(panel.heroValue("余额"), "¥88.80");
	panel.type(panel.input("模型供应商", "密钥"), "new-key");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(up.requests.length, 3);
	assert.equal(up.requests.at(-1).headers.authorization, "Bearer new-key");

	const claude = await openPanel({ args: { Provider: "claude", ClaudeKey: "sk-ant-abcdefghijk" } });
	assert.equal(claude.hasHeroRow("余额"), false);
	assert.deepEqual(
		claude.calls.map(call => call.action),
		["state"],
	);
});

// ---------- 模型页 ----------

const mockConnections = t => stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
async function testConnection(panel) {
	panel.cardButton("模型供应商", "测试连接").click();
	await panel.settle();
	assert.ok(panel.section("模型供应商").querySelector(".result").hasClass("good"));
}

test("未添加时显示空列表，弹窗可取消、完成和继续编辑，二级列表展示型号和档位", async () => {
	const panel = await openPanel();
	const title = "模型供应商";
	const card = () => panel.section(title);
	const add = () => {
		panel.cardButton(title, "添加供应商").click();
		panel.button("GPT").click();
	};
	assert.ok(card().querySelector(".empty"));
	assert.equal(card().querySelector("input"), null);
	add();
	panel.type(panel.input(title, "密钥"), "discard-this");
	panel.cardButton(title, "取消").click();
	assert.ok(card().querySelector(".empty"));
	assert.equal(panel.barShown(), false);
	add();
	assert.equal(panel.input(title, "密钥").value, "");
	panel.type(panel.input(title, "密钥"), "test-local");
	panel.type(panel.input(title, "模型"), "gpt-demo");
	panel.choose(panel.select(title, "响应速度"), "fast");
	panel.choose(panel.select(title, "思考强度"), "low");
	assert.equal(panel.hasRow(title, "配置名称"), false);
	panel.cardButton(title, "完成").click();
	assert.equal(card().querySelector("input"), null);
	assert.equal(card().querySelector(".provider-item"), null);
	const group = card().querySelector(".provider-group");
	assert.equal(group.querySelector(".l1").textContent, "GPT");
	assert.equal(group.querySelector(".badge").textContent, "1 个模型");
	assert.doesNotMatch(group.textContent, /gpt-demo|未测试/);
	const entry = openOnlyProvider(panel);
	assert.ok(entry.querySelector("svg"));
	assert.equal(entry.querySelector(".l1").textContent, "gpt-demo");
	const levels = () => panel.sheet().querySelector(".provider-modes").textContent;
	assert.equal(levels(), "思考 Low · 响应 Fast");
	assert.equal(entry.querySelector(".badge").textContent, "未测试");
	assert.equal(panel.select("任务分配", "对话").disabled, true);
	entry.click();
	panel.choose(panel.select(title, "响应速度"), "original");
	panel.cardButton(title, "完成").click();
	assert.equal(openOnlyProvider(panel).querySelector(".l1").textContent, "gpt-demo");
	assert.equal(levels(), "思考 Low · 响应 默认");
	panel.sheet().click();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(openOnlyProvider(panel).querySelector(".l1").textContent, "gpt-demo");
	assert.equal(levels(), "思考 Low · 响应 默认");
});

test("移动端模型页失焦后清除窗口残留滚动，切换输入框、缩放和其他页面不受影响", async () => {
	const viewport = Object.assign(new EventTarget(), { scale: 1 });
	const browser = Object.assign(new EventTarget(), {
		visualViewport: viewport, scrollY: 0,
		scrollTo(x, y) { this.scrollY = y; },
		getComputedStyle: () => ({ position: "fixed" }),
	});
	let doc;
	const panel = await openPanel({ args: RELAY, runner: env => {
		doc = env.document;
		runClient(client, { ...env, window: browser });
	} });
	const key = panel.input("模型供应商", "密钥");
	const shell = panel.app.querySelector(".shell");
	const body = panel.section("模型供应商").querySelector(".sheet-body");
	shell.scrollTop = 180;
	body.scrollTop = 75;
	browser.scrollY = 330;
	doc.activeElement = key;
	browser.dispatchEvent(new Event("scroll"));
	assert.equal(browser.scrollY, 330);
	browser.dispatchEvent(new Event("focusout"));
	doc.activeElement = panel.input("模型供应商", "模型");
	await panel.settle();
	assert.equal(browser.scrollY, 330, "切换输入框不移动页面");
	doc.documentElement = { clientHeight: 720 };
	viewport.height = 390;
	viewport.dispatchEvent(new Event("resize"));
	assert.equal(browser.scrollY, 330, "键盘仍在屏幕上");
	viewport.height = 720;
	viewport.dispatchEvent(new Event("resize"));
	assert.equal(browser.scrollY, 0, "收起键盘但保留焦点时也能归位");
	browser.scrollY = 330;
	doc.activeElement.blur = () => {
		doc.activeElement = null;
		browser.dispatchEvent(new Event("focusout"));
	};
	panel.section("模型供应商").querySelector(".sheet-head").click();
	await panel.settle();
	assert.equal(doc.activeElement, null, "点击标题栏空白处收起键盘");
	assert.equal(browser.scrollY, 0);
	assert.equal(shell.scrollTop, 180);
	assert.equal(body.scrollTop, 75);
	browser.scrollY = 120;
	viewport.dispatchEvent(new Event("resize"));
	assert.equal(browser.scrollY, 0, "键盘动画结束后仍能归位");
	browser.scrollY = 40;
	browser.dispatchEvent(new Event("scroll"));
	assert.equal(browser.scrollY, 0, "键盘收起后迟到的滚动也会复位");
	viewport.scale = 2;
	browser.scrollY = 80;
	browser.dispatchEvent(new Event("scroll"));
	assert.equal(browser.scrollY, 80);
	viewport.scale = 1;
	browser.getComputedStyle = () => ({ position: "static" });
	browser.dispatchEvent(new Event("scroll"));
	assert.equal(browser.scrollY, 80, "桌面宽屏正常滚动");
	panel.go("设置");
	browser.getComputedStyle = () => ({ position: "fixed" });
	browser.scrollY = 130;
	browser.dispatchEvent(new Event("scroll"));
	assert.equal(browser.scrollY, 130);
});

test("键盘收起后不沿用过期的视口高度或坐标，修改型号仍可调档、测试、取消和完成", async t => {
	const viewport = Object.assign(new EventTarget(), { pageTop: 90, height: 800 });
	const browser = Object.assign(new EventTarget(), { visualViewport: viewport, scrollTo() {} });
	const panel = await openPanel({
		args: { ...RELAY, RelayKey: "test-key" },
		runner: env => runClient(client, { ...env, window: browser }),
	});
	const calls = mockConnections(t);
	const card = "模型供应商";
	panel.openModel();
	const mask = panel.section(card).querySelector(".editor-mask");
	const check = sheet => {
		assert.equal(sheet.style.top, undefined);
		assert.equal(sheet.style.height, undefined);
	};
	check(mask);
	const input = panel.input(card, "模型");
	input.focus();
	viewport.height = 420;
	viewport.dispatchEvent(new Event("resize"));
	viewport.pageTop = 231;
	viewport.dispatchEvent(new Event("scroll"));
	check(mask);
	panel.type(input, "m2");
	input.dispatch("blur");
	// 模拟键盘收起后，visualViewport 仍返回键盘弹出时的值。
	browser.dispatchEvent(new Event("scroll"));
	check(mask);
	panel.choose(panel.select(card, "思考强度"), "none");
	await panel.settle();
	await testConnection(panel);
	assert.equal(JSON.parse(calls[0].body).reasoning_effort, "none");
	panel.cardButton(card, "取消").click();
	assert.equal(panel.sheet().querySelector(".l1").textContent, "m1");
	check(panel.sheet());
	panel.sheet().querySelector(".provider").click();
	panel.type(panel.input(card, "模型"), "m2");
	panel.cardButton(card, "完成").click();
	assert.equal(panel.section(card).querySelector(".editor-mask"), null);
	assert.equal(panel.value("任务分配", "对话"), "m2");
});

test("点模型可编辑型号、档位和图片生成，手填换型后仍用原中转地址和密钥，取消返回二级列表", async t => {
	const panel = await openPanel({ args: { ...RELAY, RelayKey: "original-key" } });
	const title = "模型供应商";
	const sent = mockConnections(t);
	openOnlyProvider(panel).click();
	assert.deepEqual(panel.labels(title), ["模型", "思考强度", "响应速度", "图片生成"]);
	assert.equal(panel.input(title, "模型").value, "m1");
	panel.type(panel.input(title, "模型"), "m2");
	await testConnection(panel);
	assert.equal(sent[0].url, RELAY.RelayURL + "/chat/completions");
	assert.equal(sent[0].headers.Authorization, "Bearer original-key");
	assert.equal(JSON.parse(sent[0].body).model, "m2");
	panel.cardButton(title, "完成").click();
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { RelayModel: "m2" });
	const row = openOnlyProvider(panel);
	assert.equal(row.parent.querySelector(".edit-provider"), null);
	assert.doesNotMatch(panel.sheet().textContent, /连接/);
	row.click();
	panel.type(panel.input(title, "模型"), "discard");
	panel.cardButton(title, "取消").click();
	assert.equal(panel.sheet().querySelector(".provider").querySelector(".l1").textContent, "m2");
	await panel.settle();
	assert.equal(panel.sheet().querySelector(".badge").textContent, "对话通过");
	assert.equal(panel.barShown(), false);
	panel.button("关闭").click();
	assert.equal(panel.sheet(), null);
	assert.equal(panel.input(title, "地址").value, "");
	assert.match(panel.input(title, "地址").attrs.placeholder, /1\*{3}/);
	assert.equal(panel.input(title, "密钥").attrs.placeholder, "已填写");
	assert.equal(panel.input(title, "模型").value, "m2");
});

test("模型供应商默认只显示常用项，中转显示地址，切换编辑对象不会切换对话", async t => {
	const panel = await openPanel({ args: { ...GROK, ...RELAY, RelayKey: "k" } });
	mockConnections(t);
	const groups = panel.section("模型供应商").findAll(el => el.hasClass("provider-group"));
	assert.deepEqual(groups.map(group => group.querySelector(".l1").textContent), ["Grok", "中转"]);
	assert.match(groups[1].querySelector(".l2").textContent, /^http:\/\/1\*{3} · [a-f0-9]{6}$/);
	const relayLabels = ["供应商", "中转名称", "调用协议", "地址", "密钥", "模型", "思考强度", "响应速度"];
	assert.deepEqual(panel.labels("模型供应商"), relayLabels);
	assert.equal(panel.section("任务分配").querySelector(".card-head").getAttribute("aria-expanded"), "true");
	assert.deepEqual(panel.titles(), ["模型供应商", "任务分配"]);
	assert.equal(panel.input("模型供应商", "地址").value, "");
	assert.doesNotMatch(panel.dump(), /127\.0\.0\.1/);
	assert.equal(panel.input("模型供应商", "模型").value, "m1");
	assert.equal(panel.input("模型供应商", "模型").attrs.placeholder, "必填");
	const editor = () => panel.section("模型供应商").querySelector(".editor-mask");
	assert.doesNotMatch(editor().textContent, /高级选项|接口格式|预计发送|当前模型|获取能力|清除密钥|名称留空|可能额外收费/);
	assert.equal(editor().querySelector(".foot"), null);
	await testConnection(panel);
	assert.equal(panel.barShown(), false);

	panel.choose(panel.select("模型供应商", "供应商"), "grok");
	assert.deepEqual(panel.labels("模型供应商"), ["供应商", "密钥", "模型", "思考强度", "响应速度"]);
	assert.doesNotMatch(editor().textContent, /高级选项|绘图模型|清除密钥|名称留空/);
	assert.equal(panel.input("模型供应商", "模型").value, "grok-4.7");
	assert.equal(panel.input("模型供应商", "密钥").attrs.placeholder, "已填写");
	assert.equal(panel.barShown(), false, "只切换编辑对象，没有需要保存的修改");
	await testConnection(panel);
	assert.equal(panel.value("模型供应商", "供应商"), "Grok");
	assert.deepEqual(
		panel.select("模型供应商", "供应商").children.map(option => option.textContent),
		["Grok", "Claude", "GPT", "Gemini", "DeepSeek", "中转", "+ 添加供应商……"],
	);
	panel.expand("任务分配");
	assert.equal(panel.value("任务分配", "对话"), "m1");
	panel.choose(panel.select("任务分配", "对话"), "grok");
	assert.equal(panel.barCount(), "1 项未保存");
	panel.choose(panel.select("模型供应商", "供应商"), "relay");
	assert.equal(panel.value("任务分配", "对话"), "grok-4.7");
	panel.choose(panel.select("任务分配", "对话"), "relay");
	assert.equal(panel.barShown(), false);
	assert.deepEqual(panel.labels("模型供应商"), relayLabels);
});

test("内置供应商忽略旧名称，任务候选随型号和档位更新", async t => {
	const panel = await openPanel({ args: { ...GROK, GrokName: "日常问答" } });
	const calls = mockConnections(t);
	const card = "模型供应商";
	const options = () => panel.select("任务分配", "对话").children.map(item => item.textContent);
	panel.expand("任务分配");
	assert.deepEqual(options(), []);
	assert.equal(panel.select("任务分配", "对话").disabled, true);
	await testConnection(panel);
	assert.deepEqual(options(), ["grok-4.7"]);
	assert.equal(panel.hasRow(card, "配置名称"), false);
	assert.equal(panel.value("任务分配", "对话"), "grok-4.7");
	assert.equal(calls.length, 1);
	panel.choose(panel.select(card, "响应速度"), "fast");
	await panel.settle();
	assert.deepEqual(options(), []);
	assert.equal(panel.value("任务分配", "对话"), "grok-4.7 · Fast");
	assert.equal(calls.length, 1, "更换档位不自动测试");
});

test("编辑和保存：只把改过的项交给保存；改回原值就不算修改；保存后栏收起、顶部和右上角刷新、提示「已保存」", async () => {
	const panel = await openPanel({ args: GROK });
	const model = panel.input("模型供应商", "模型");
	panel.type(model, "grok-3");
	assert.equal(panel.barCount(), "1 项未保存");
	panel.type(panel.input("模型供应商", "模型"), "grok-4.7");
	assert.equal(panel.barShown(), false, "改回原值，不再算修改");

	panel.type(panel.input("模型供应商", "模型"), "grok-3");
	panel.type(panel.input("通用", "等待秒数"), "90");
	assert.equal(panel.barCount(), "2 项未保存", "两项改动在不同的页面，草稿都在");
	panel.button("保存").click();
	await panel.settle();

	const save = panel.calls.find(call => call.action === "save");
	assert.deepEqual(save.body, { set: { GrokModel: "grok-3", Timeout: "90" } });
	assert.deepEqual(readSettings(), { GrokModel: "grok-3", Timeout: "90" });
	assert.equal(panel.barShown(), false);
	assert.equal(panel.toast().textContent, "已保存");
	assert.ok(panel.toast().hasClass("show") && !panel.toast().hasClass("bad"));
	assert.equal(panel.app.querySelector(".sub").textContent, panel.page());
	assert.equal(panel.hero().querySelector(".big").textContent, "grok-3");
	assert.equal(panel.input("通用", "等待秒数").value, "90");
	assert.doesNotMatch(panel.section("维护").textContent, /配置|已保存 2 项设置/);
});

test("保存失败（校验不过）：提示原因（红色）、栏不收起、草稿保留；改正后可以再保存", async () => {
	const panel = await openPanel({ args: GROK });
	panel.type(panel.input("通用", "等待秒数"), "5");
	panel.button("保存").click();
	await panel.settle();
	assert.match(panel.toast().textContent, /最多等待的秒数要填 10 到 110/);
	assert.ok(panel.toast().hasClass("bad"));
	assert.equal(panel.barShown(), true);
	assert.deepEqual(readSettings(), {});
	assert.equal(panel.input("通用", "等待秒数").value, "5", "填的内容还在");

	panel.type(panel.input("通用", "等待秒数"), "50");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.toast().textContent, "已保存");
	assert.deepEqual(readSettings(), { Timeout: "50" });
});

test("放弃：草稿清空，输入框回到已保存的值，栏收起；不发保存请求", async () => {
	const panel = await openPanel({ args: GROK });
	panel.type(panel.input("模型供应商", "模型"), "乱改的");
	panel.choose(panel.select("通用", "日志等级"), "DEBUG");
	assert.equal(panel.value("通用", "日志等级"), "调试", "选择后立即显示新选项");
	panel.toggle("视觉智能");
	assert.equal(panel.barCount(), "3 项未保存");
	panel.button("放弃").click();
	assert.equal(panel.barShown(), false);
	assert.equal(panel.input("模型供应商", "模型").value, "grok-4.7");
	assert.equal(panel.select("通用", "日志等级").value, "WARN");
	assert.equal(panel.value("通用", "日志等级"), "警告（默认）");
	assert.equal(panel.isOn("视觉智能"), true);
	assert.ok(!panel.calls.some(call => call.action === "save"));
});

test("密钥：已保存的只显示占位，不动它就不会提交，输入新的才提交，弹窗不再显示单独的清除按钮", async () => {
	const panel = await openPanel({ args: { Provider: "claude", ClaudeKey: "sk-ant-abcdefghijk" } });
	assert.equal(panel.input("模型供应商", "密钥").attrs.placeholder, "已填写");
	panel.type(panel.input("模型供应商", "模型"), "claude-opus-5-5");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(panel.calls.find(call => call.action === "save").body, { set: { ClaudeModel: "claude-opus-5-5" } }, "没动密钥，请求里就没有密钥");

	panel.type(panel.input("模型供应商", "密钥"), "sk-ant-NEW-000111222");
	assert.equal(panel.barCount(), "1 项未保存");
	assert.equal(panel.hasButton("清除密钥"), false);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.calls.filter(call => call.action === "save")[1].body.set.ClaudeKey, "sk-ant-NEW-000111222");
	assert.equal(panel.input("模型供应商", "密钥").attrs.placeholder, "已填写");
	assert.ok(!panel.dump().includes("NEW-000111222"), "保存后页面里不留明文");

	assert.equal(panel.hasButton("清除密钥"), false);
	assert.doesNotMatch(panel.section("模型供应商").querySelector(".editor-mask").textContent, /高级选项|当前模型|获取能力|预计发送|名称留空/);
	assert.equal(readSettings().ClaudeKey, "sk-ant-NEW-000111222");
});

test("密钥：同源路径调整保留草稿，换源立即清除，HTTP 地址提示明文风险", async () => {
	const panel = await openPanel({ args: { ...RELAY, RelayURL: "https://example.test/v1", RelayKey: "saved" } });
	const input = name => panel.input("模型供应商", name);
	panel.type(input("地址"), "https://example.test/v1");
	panel.type(input("密钥"), "new-secret");
	panel.type(input("地址"), "https://EXAMPLE.test:443/v2");
	assert.equal(input("密钥").value, "new-secret");
	assert.doesNotMatch(panel.app.textContent, /HTTP 明文/);
	panel.type(input("地址"), "http://example.test/v2");
	assert.match(panel.app.textContent, /HTTP 明文/);
	assert.equal(input("密钥").value, "");
	assert.match(input("密钥").attrs.placeholder, /重新填写/);
	input("地址").dispatch("change");
	await panel.settle();
	assert.equal(panel.calls.at(-1).body.values.RelayKey, undefined);
	panel.type(input("密钥"), "new-secret-2");
	panel.type(input("地址"), "https://other.example/v1");
	assert.equal(input("密钥").value, "");
	assert.doesNotMatch(panel.app.textContent, /HTTP 明文/);
});

test("密钥：首次填写地址时保留新配置中先输入的密钥", async () => {
	const panel = await openPanel({ args: GROK });
	panel.choose(panel.select("模型供应商", "供应商"), "relay");
	panel.type(panel.input("模型供应商", "密钥"), "first-secret");
	const address = panel.input("模型供应商", "地址");
	for (const part of ["https://e", "https://example", "https://example.test"]) panel.type(address, part);
	address.dispatch("change");
	await panel.settle();
	assert.equal(panel.input("模型供应商", "密钥").value, "first-secret");
	panel.type(address, "https://example.test:8443");
	assert.equal(panel.input("模型供应商", "密钥").value, "");
});

test("密钥：输入后又删空，等于没动", async () => {
	const panel = await openPanel({ args: { Provider: "grok" } });
	panel.type(panel.input("模型供应商", "密钥"), "xai-abc");
	assert.equal(panel.barShown(), true);
	panel.type(panel.input("模型供应商", "密钥"), "");
	assert.equal(panel.barShown(), false);
});

test("测试连接：把草稿交给 Surge 并使用内置问题，等待时按钮禁用并提示，结果显示耗时和模型的回答（当文字显示）；顶部卡片显示同一个结果", async t => {
	const up = await startFakeProvider({
		chat: () => ({ body: { choices: [{ message: { content: "测试回答 <b>粗体</b><script>1</script>" } }] } }),
	});
	t.after(() => up.close());
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1" } });
	panel.type(panel.input("模型供应商", "模型"), "draft-model");
	panel.expand("任务分配");
	assert.equal(panel.area("任务分配"), undefined);
	const before = panel.calls.length;
	panel.cardButton("模型供应商", "测试连接").click();
	assert.equal(panel.cardButton("模型供应商", "测试连接").disabled, true, "测试进行时按钮不能再点");
	assert.match(panel.section("模型供应商").textContent, /正在等待模型回答，最多 50 秒/);
	await panel.settle();

	const call = panel.calls[before];
	assert.equal(call.action, "test");
	assert.deepEqual(call.body, { values: { RelayModel: "draft-model" }, editingProvider: "relay" });
	assert.equal(panel.calls.at(-1).action, "state", "测试完重新取一次状态");
	assert.equal(panel.cardButton("模型供应商", "测试连接").disabled, false);
	const result = panel.section("模型供应商").querySelector(".result");
	assert.ok(result.hasClass("good"));
	assert.match(result.querySelector(".meta").textContent, /^测试通过，保存后生效 · \d+\.\d 秒$/);
	assert.equal(result.querySelector("details").querySelector(".hint").textContent, "中转 · draft-model");
	assert.equal(result.querySelector(".reply").textContent, "测试回答 <b>粗体</b><script>1</script>", "模型的回答原样当文字显示");
	assert.equal(panel.count("B"), 0);
	assert.equal(panel.count("SCRIPT"), 0);
	assert.equal(up.requests[0].body.model, "draft-model");
	assert.equal(up.requests[0].body.messages.at(-1).content, "只回复：pong");
	assert.deepEqual(readSettings(), {}, "测试不保存");
	assert.equal(panel.section("模型供应商").querySelector(".reply").textContent, "测试回答 <b>粗体</b><script>1</script>");
	assert.equal(panel.hasHeroRow("最近测试"), false, "测的是还没保存的模型，和现在用的不是同一个，所以不显示");
	assert.equal(panel.hero().querySelector(".badge"), null);
});

test("模型页只测当前供应商，概览独立判断各项，写作失败仍检测识图", async t => {
	const panel = await openPanel({ args: { ...GROK, ...RELAY, RelayKey: "relay-key", VisionProvider: "grok", ComposeProvider: "custom:abc", CustomIds: "abc", Custom_abc_Key: "relay-key", Custom_abc_URL: RELAY.RelayURL, Custom_abc_Model: "writer" } });
	const statuses = () => panel.hero().querySelector(".hero").children.map(r => r.querySelector(".badge")?.textContent);
	const calls = stubHttp(t, "post", (request, done) => {
		const model = JSON.parse(request.body).model;
		const content = request.body.includes("图片的主要颜色") ? "red" : request.body.includes("7319") ? "7319" : model;
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content } }] }));
	});
	panel.choose(panel.select("模型供应商", "供应商"), "grok");
	panel.cardButton("模型供应商", "测试连接").click();
	await panel.settle();
	assert.equal(panel.section("模型供应商").querySelector(".reply").textContent, "grok-4.7");
	assert.equal(panel.hero().querySelector(".result"), null);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.deepEqual(statuses(), Array(4).fill(undefined), "供应商连接成功不代表已测试识图");
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.deepEqual(statuses(), ["测试通过", undefined, "未通过", "测试通过"]);
	assert.doesNotMatch(panel.hero().textContent, /未收到正文和三条写作建议/);
	assert.match(panel.row("任务分配", "写作").textContent, /未收到正文和三条写作建议/);
	assert.match(panel.heroValue("最近测试"), /^2\/3 通过/);
	assert.ok(panel.hero().querySelector(".last-test").querySelector(".value").hasClass("bad"));
	assert.equal(panel.value("模型供应商", "供应商"), "Grok");
	assert.equal(panel.section("模型供应商").querySelector(".result"), null);
	assert.deepEqual(calls.map(call => call.headers.Authorization), ["Bearer " + GROK.GrokKey, "Bearer relay-key", "Bearer relay-key", "Bearer relay-key", "Bearer " + GROK.GrokKey]);
	assert.deepEqual(calls.map(call => JSON.parse(call.body).model), ["grok-4.7", "m1", "m1", "writer", "grok-4.7"]);
	assert.deepEqual(readSettings(), {});
});

test("测试连接：等待期间放弃了模型草稿，迟到的旧回答不会出现在已保存配置下", async t => {
	const panel = await openPanel({ args: RELAY });
	let respond;
	stubHttp(t, "post", (request, callback) => {
		assert.equal(JSON.parse(request.body).model, "draft-model");
		respond = callback;
	});
	panel.type(panel.input("模型供应商", "模型"), "draft-model");
	panel.go("概览");
	panel.button("测试连接").click();
	await panel.approveBatch();
	panel.button("放弃").click();
	await sleep(0);
	assert.equal(panel.hero().querySelector(".big").textContent, RELAY.RelayModel);
	respond(null, { status: 200, headers: { "content-type": "application/json" } }, JSON.stringify({ choices: [{ message: { content: "旧回答" } }] }));
	await panel.settle();
	assert.equal(panel.hero().querySelector(".result"), null);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(panel.button("测试连接").disabled, false);
});

test("供应商测试：失败原因只在编辑器显示；配置不完整时给出原因（不发请求到服务商）", async t => {
	const up = await startFakeProvider({ chat: () => ({ status: 401, body: { error: { message: "密钥无效 <img src=x>" } } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1" } });
	panel.cardButton("模型供应商", "测试连接").click();
	await panel.settle();
	let result = panel.section("模型供应商").querySelector(".result");
	assert.ok(result.hasClass("bad"));
	assert.match(result.querySelector(".meta").textContent, /^失败 · \d+\.\d 秒$/);
	assert.equal(result.querySelector("details").querySelector(".hint").textContent, "中转 · m1");
	assert.equal(result.querySelector("details").querySelector(".reply"), null, "错误原因直接可见");
	assert.match(result.querySelector(".reply").textContent, /^上游返回 401：密钥无效$/);
	assert.equal(panel.count("IMG"), 0);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(panel.hero().querySelector(".badge"), null);
	assert.deepEqual(panel.pill(), { text: "已接管", tone: "good" });

	panel.choose(panel.select("模型供应商", "供应商"), "claude");
	panel.cardButton("模型供应商", "测试连接").click();
	await panel.settle();
	result = panel.section("模型供应商").querySelector(".result");
	assert.equal(result.querySelector(".meta").textContent, "失败");
	assert.equal(result.querySelector(".reply").textContent, "Claude 的密钥没填。");
	assert.equal(up.requests.length, 1);
});

test("测试连接：只补密钥时也要保存才生效，更改草稿会清除上一次临时测试提示", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: { choices: [{ message: { content: "pong" } }] } }) });
	t.after(async () => {
		surge.route = url => url;
		await up.close();
	});
	surge.route = url => url.replace("https://api.x.ai", up.url);
	const panel = await openPanel();
	panel.type(panel.input("模型供应商", "密钥"), "test-key");
	panel.cardButton("模型供应商", "测试连接").click();
	await panel.settle();
	assert.match(panel.section("模型供应商").querySelector(".meta").textContent, /测试通过，保存后生效/);
	assert.equal(panel.hero().querySelector(".badge"), null);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(panel.pill().text, "未配置");
	panel.type(panel.input("模型供应商", "密钥"), "another-key");
	assert.equal(panel.section("模型供应商").querySelector(".result"), null);
	panel.type(panel.input("模型供应商", "密钥"), "test-key");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.hero().querySelector(".result"), null);
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(panel.pill().text, "已接管");
	assert.equal(panel.hero().querySelector(".hero").children[0].querySelector(".badge"), null);
	assert.equal(up.requests.length, 1);
	panel.type(panel.input("模型供应商", "密钥"), "another-key");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(panel.hero().querySelector(".badge"), null);
	assert.equal(panel.pill().text, "已接管");
});

test("选择模型：弹出列表（按字母排序），可以搜索，点一下填进模型栏并收起；服务商给的名字当文字显示", async t => {
	const up = await startFakeProvider({ other: () => ({ body: { data: [{ id: "model-b" }, { id: "model-a" }, { id: "<img src=x onerror=alert(1)>" }, { id: "<img>" }] } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1" } });
	panel.type(panel.input("模型供应商", "密钥"), "key-for-listing");
	const before = panel.calls.length;
	panel.cardButton("模型供应商", "选择").click();
	assert.ok(panel.sheet(), "马上弹出，先显示等待");
	assert.match(panel.sheet().textContent, /正在向供应商获取模型列表/);
	await panel.settle();

	assert.deepEqual(panel.calls[before], { action: "models", url: "api/models", body: { values: { RelayKey: "key-for-listing" }, target: "chat", editingProvider: "relay", testRevision: buildView().testRevision }, headers: panel.calls[before].headers, method: "POST", credentials: "omit" });
	assert.deepEqual(panel.sheetItems(), ["<img>", "model-a", "model-b"], "过滤不能保存的含空格名称，其他名称按文本展示");
	assert.equal(panel.count("IMG"), 0, "模型名里的网页代码没有被执行");

	let search = panel.sheet().querySelector("input");
	panel.type(search, "MODEL-A");
	assert.deepEqual(panel.sheetItems(), ["model-a"], "搜索不分大小写");
	panel.button("全部").click();
	panel.button("刷新模型").click();
	await panel.settle();
	search = panel.sheet().querySelector("input");
	assert.equal(search.value, "MODEL-A");
	assert.equal(panel.button("全部").getAttribute("aria-pressed"), "true");
	assert.deepEqual(panel.sheetItems(), ["model-a"]);
	panel.type(search, "没有这个");
	assert.deepEqual(panel.sheetItems(), []);
	assert.match(panel.sheet().textContent, /没有匹配的模型/);
	panel.type(search, "model-");
	panel
		.sheet()
		.findAll(element => element.hasClass("pick") && element.textContent === "model-b")[0]
		.click();
	assert.equal(panel.sheet(), null, "点了就收起");
	assert.equal(panel.input("模型供应商", "模型").value, "model-b");
	assert.equal(panel.barCount(), "2 项未保存", "新填的密钥和选的模型都是草稿");
});

test("每系最新标记各系列的最新型号，全部模式和搜索均保留旧型号，不重复查询", async t => {
	const data = [
		{ id: "gpt-5.9-mini", capabilities: { tools: true, vision: true } },
		{ id: "gpt-5.10-mini", capabilities: { vision: true, thinking: true, tools: true, speed: ["fast"] } },
		{ id: "gpt-5.10" },
		{ id: "gpt-image-1", output_modalities: ["image"] },
	];
	const up = await startFakeProvider({ other: () => ({ body: { data } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: { ...RELAY, RelayURL: up.url } });
	panel.cardButton("模型供应商", "选择").click();
	await panel.settle();
	const items = () => panel.sheet().findAll(e => e.hasClass("pick"));
	const features = row => row.findAll(e => e.hasClass("cap")).map(e => e.getAttribute("aria-label"));
	const controls = panel.sheet().querySelector(".model-filter");
	assert.ok(controls.querySelector("input") && controls.querySelector(".segmented"));
	assert.equal(panel.button("每系最新").getAttribute("aria-pressed"), "true");
	const marked = () => items().filter(item => item.hasClass("latest")).map(item => item.textContent);
	assert.deepEqual(panel.sheetItems(), ["gpt-5.10", "gpt-5.10-mini", "gpt-5.9-mini", "gpt-image-1"]);
	assert.deepEqual(marked(), ["gpt-5.10", "gpt-5.10-mini", "gpt-image-1"]);
	panel.button("全部").click();
	assert.deepEqual(panel.sheetItems(), ["gpt-5.10", "gpt-5.10-mini", "gpt-5.9-mini", "gpt-image-1"]);
	assert.doesNotMatch(panel.sheet().textContent, /显示另外/);
	assert.deepEqual(features(items()[0]), []);
	assert.deepEqual(features(items()[1]), ["视觉", "思考", "工具", "加速"]);
	assert.deepEqual(features(items()[2]), ["视觉", "工具"], "缺失能力不占位，图标仍按图例顺序紧挨显示");
	const search = panel.sheet().querySelector("input");
	const before = panel.calls.length;
	panel.type(search, "MINI");
	panel.button("每系最新").click();
	assert.deepEqual(panel.sheetItems(), ["gpt-5.10-mini", "gpt-5.9-mini"]);
	assert.deepEqual(marked(), ["gpt-5.10-mini"]);
	assert.equal(panel.button("每系最新").getAttribute("aria-pressed"), "true");
	panel.button("全部").click();
	assert.deepEqual(marked(), []);
	assert.deepEqual(panel.sheetItems(), ["gpt-5.10-mini", "gpt-5.9-mini"]);
	panel.type(search, "image");
	assert.deepEqual(features(items()[0]), ["绘图"]);
	assert.equal(panel.calls.length, before);
});

test("GPT 目录的 9 个型号全部可选，每系最新只标记 Astra、Sol、Terra 和 Luna 各自的最高版本", async t => {
	const ids = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-6-astra", "gpt-5.6-luna"];
	const panel = await openPanel({ args: { Provider: "openai", OpenAIKey: "test-key" } });
	const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: ids.map(id => ({ id })) })));
	panel.cardButton("模型供应商", "选择").click();
	await panel.settle();
	assert.deepEqual(panel.sheetItems(), [...ids].sort());
	const marked = () => panel.sheet().findAll(item => item.hasClass("latest")).map(item => item.textContent);
	assert.deepEqual(marked(), ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"].sort());
	panel.type(panel.sheet().querySelector("input"), "5.6");
	assert.deepEqual(marked(), []);
	panel.button("gpt-5.6-luna").click();
	assert.equal(panel.input("模型供应商", "模型").value, "gpt-5.6-luna");
	assert.equal(gets.length, 1);
});

test("选择模型：出错时仅在型号的测试按钮下显示原因，点「取消」或点遮罩收起，点弹层里面不收起", async t => {
	const up = await startFakeProvider({ other: () => ({ status: 403, body: { error: { message: "没有权限" } } }) });
	t.after(() => up.close());
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1" } });
	panel.go("模型");
	panel.cardButton("模型供应商", "选择").click();
	await panel.settle();
	assert.doesNotMatch(panel.sheet().textContent, /上游返回 403/);
	assert.match(panel.cardButton("模型供应商", "测试连接").parent.parent.textContent, /上游返回 403：没有权限/);

	panel.sheet().querySelector(".sheet").dispatch("click");
	assert.ok(panel.sheet(), "点弹层里面不收起");
	panel.sheet().dispatch("click", { target: panel.sheet().querySelector(".sheet") });
	assert.ok(panel.sheet(), "点的不是遮罩本身，不收起");
	panel.sheet().dispatch("click");
	assert.equal(panel.sheet(), null, "点遮罩收起");

	panel.cardButton("模型供应商", "选择").click();
	await panel.settle();
	panel.button("取消").click();
	assert.equal(panel.sheet(), null);
});

test("任务分配：检测与对应配置同组，折叠后重新展开保留结果，不额外发起检测", async t => {
	const panel = await openPanel({ args: { ...RELAY, ImageProvider: "relay", ImageModel: "img" } });
	const post = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"7319"}}]}'));
	const title = "任务分配";
	const card = panel.section(title);
	const assignments = card.findAll(el => el.hasClass("assignment"));
	assert.doesNotMatch(card.textContent, /未检测/);
	for (const action of card.findAll(el => el.hasClass("check-action"))) {
		assert.ok(action.hasClass("link"));
		assert.equal(action.querySelector("svg"), null);
		assert.equal(action.textContent, "测试");
	}
	assert.deepEqual(assignments.map(group => [
		group.querySelector("select").getAttribute("aria-label"),
		...group.findAll(el => el.tagName === "BUTTON").map(el => el.getAttribute("aria-label")),
	]), [
		["对话", "测试对话"],
		["绘图", "测试绘图"],
		["写作", "测试写作"],
		["识图", "测试识图"],
	]);
	assert.equal(panel.value(title, "绘图"), "img");
	assert.equal(panel.row(title, "绘图").querySelector(".check-action").disabled, false);
	assert.match(card.textContent, /含实际绘图，可能收费/);
	panel.row(title, "对话").querySelector(".check-action").click();
	await panel.settle();
	panel.section(title).querySelector(".card-head").click();
	assert.equal(panel.hasButton("一键测试"), false);
	panel.expand(title);
	assert.deepEqual(panel.row(title, "对话").findAll(el => el.hasClass("badge")).map(el => el.textContent), ["通过"]);
	assert.doesNotMatch(panel.row(title, "对话").textContent, /绘图工具调用/);
	assert.equal(post.length, 2);
	for (const request of post) assert.equal(JSON.parse(request.body).tools, undefined);
});

test("绘图任务只列出目录声明能输出图片且已测试的双模模型，启用后才能测试绘图", async t => {
	const panel = await openPanel({ args: { ...GROK, ...RELAY, RelayKey: "k" } });
	panel.expand("任务分配");
	mockConnections(t);
	const options = () => panel.select("任务分配", "绘图").children.map(option => option.textContent);
	const testButton = () => panel.row("任务分配", "绘图").querySelector(".check-action");
	assert.deepEqual(options(), ["不画图"]);
	assert.equal(testButton().textContent, "测试");
	assert.equal(testButton().disabled, true);
	await testConnection(panel);
	panel.choose(panel.select("模型供应商", "供应商"), "grok");
	await testConnection(panel);
	panel.choose(panel.select("模型供应商", "供应商"), "relay");
	assert.deepEqual(panel.labels("任务分配"), ["对话", "绘图", "写作", "识图"]);
	assert.deepEqual(options(), ["不画图"], "对话测试通过不自动生成默认绘图型号");
	assert.equal(panel.value("任务分配", "绘图"), "不画图");
	const data = [{ id: "m1", input_modalities: ["image"], output_modalities: ["text"] }, { id: "dual", output_modalities: ["text", "image"] }];
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify({ data })));
	panel.cardButton("模型供应商", "选择").click();
	await panel.settle();
	panel.button("dual").click();
	await panel.settle();
	assert.deepEqual(options(), ["不画图"], "新选的双模模型还未测试");
	await testConnection(panel);
	assert.deepEqual(options(), ["不画图", "dual"]);

	panel.choose(panel.select("任务分配", "绘图"), "relay");
	assert.equal(panel.value("任务分配", "绘图"), "dual");
	assert.equal(panel.value("任务分配", "对话"), "dual");
	assert.equal(testButton().disabled, false);

	assert.deepEqual(panel.labels("任务分配"), ["对话", "绘图", "写作", "识图"]);
	assert.equal(panel.value("模型供应商", "供应商"), "中转");
	panel.choose(panel.select("模型供应商", "供应商"), "grok");
	assert.equal(panel.hasRow("模型供应商", "绘图模型"), false);
	assert.equal(panel.input("模型供应商", "密钥").attrs.placeholder, "已填写");
	assert.equal(panel.value("任务分配", "对话"), "dual");
	assert.equal(panel.hasButton("清除密钥"), false);

	panel.choose(panel.select("任务分配", "绘图"), "");
	assert.equal(testButton().disabled, true);
});

test("测试绘图：只在点击查看时打开本次图片，关闭再看不重复出图，失败后移除入口", async t => {
	const png = fakePng(640, 480, 2048);
	let fail = false;
	const up = await startFakeProvider({
		chat: () => ({ body: { choices: [{ message: { content: "ok" } }] } }),
		image: () => (fail ? { status: 500, body: { error: { message: "画图服务挂了" } } } : { body: { data: [{ b64_json: bytesToBase64(png) }] } }),
	});
	t.after(() => up.close());
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1", ImageProvider: "relay", ImageModel: "img-1" } });
	panel.expand("任务分配");
	assert.equal(panel.area("任务分配"), undefined);
	panel.type(panel.input("模型供应商", "密钥"), "sk-draft");
	const before = panel.calls.length;
	panel.row("任务分配", "绘图").querySelector("button").click();
	assert.equal(panel.row("任务分配", "绘图").querySelector("button").getAttribute("aria-busy"), "true");
	assert.ok(panel.row("任务分配", "绘图").querySelector(".spin"));
	assert.equal(panel.layer.querySelector(".check-status").textContent, "正在检测实际绘图");
	await panel.settle();
	assert.deepEqual(panel.calls[before].body, { values: { RelayKey: "sk-draft" }, temporary: true, testRevision: buildView().testRevision });
	assert.match(up.requests[0].body.prompt, /penguin/);
	assert.equal(up.requests[0].headers.authorization, "Bearer sk-draft");
	assert.equal(up.requests[0].body.model, "img-1", "保留原来指定的绘图模型");
	const result = panel.section("任务分配").querySelector(".result");
	assert.ok(result.hasClass("good"));
	assert.match(result.querySelector(".meta").textContent, /^通过 · \d+\.\d 秒 · 中转 · img-1 · 640×480 · 2 KB$/);
	assert.equal(panel.layer.querySelector(".check-status").textContent, "实际绘图通过");
	assert.equal(result.querySelector("img"), null);
	const preview = result.querySelector(".view-image");
	assert.equal(preview.getAttribute("aria-label"), "查看图片");
	assert.ok(preview.querySelector("svg"));
	const count = panel.calls.length;
	preview.click();
	assert.equal(panel.sheet().querySelector("img").attrs.src, `data:image/png;base64,${bytesToBase64(png)}`);
	panel.button("关闭").click();
	assert.equal(panel.sheet(), null);
	assert.ok(preview.focused);
	preview.click();
	panel.sheet().click();
	assert.equal(panel.sheet(), null);
	assert.equal(panel.calls.length, count);
	const imageRow = () => panel.row("任务模型", "绘图");
	assert.equal(imageRow().querySelector(".badge"), null, "草稿出图不代表已保存的绘图配置也通过了测试");
	assert.equal(imageRow().querySelector(".view-image"), null);
	panel.button("放弃").click();
	await panel.settle();
	panel.row("任务分配", "绘图").querySelector("button").click();
	await panel.settle();
	assert.equal(up.requests.at(-1).body.model, "img-1");
	assert.equal(up.requests.at(-1).headers.authorization, undefined);
	assert.equal(imageRow().querySelector(".badge").textContent, "测试通过");
	imageRow().querySelector(".view-image").click();
	assert.equal(panel.sheet().querySelector("img").attrs.src, `data:image/png;base64,${bytesToBase64(png)}`);
	panel.sheet().dispatch("keydown", { key: "Escape" });
	assert.equal(panel.sheet(), null);

	fail = true;
	panel.row("任务分配", "绘图").querySelector("button").click();
	await panel.settle();
	const failed = panel.section("任务分配").querySelector(".result");
	assert.ok(failed.hasClass("bad"));
	assert.match(failed.querySelector(".reply").textContent, /上游返回 500：服务异常，请稍后再试。$/);
	assert.equal(failed.querySelector("img"), null);
	assert.equal(failed.querySelector(".view-image"), null);
	assert.equal(imageRow().querySelector(".view-image"), null);
	assert.equal(imageRow().querySelector(".badge").textContent, "未通过");
});

// ---------- 提示词页 ----------

test("提示词：三份提示词折叠着，只显示「使用内置」还是「自定义」；点开才看到内容；点标题或按回车 / 空格展开收起", async () => {
	const panel = await openPanel({ args: { ...GROK, ComposePrompt: "模块里的创作提示词" } });
	panel.go("提示词");
	assert.deepEqual(panel.titles(), ["Siri 对话提示词", "写作工具提示词", "视觉智能提示词"]);
	const summary = title => [panel.section(title).querySelector(".hint").textContent, panel.section(title).querySelector(".badge").textContent, panel.section(title).querySelector(".card-head").getAttribute("aria-expanded")];
	assert.deepEqual(summary("Siri 对话提示词"), ["使用内置", "内置", "false"]);
	assert.deepEqual(summary("写作工具提示词"), ["自定义 · 9 字", "自定义", "false"], "模块参数里填了，就是自定义");
	assert.deepEqual(summary("视觉智能提示词"), ["使用内置", "内置", "false"]);
	assert.equal(panel.app.findAll(element => element.tagName === "TEXTAREA").length, 0, "折叠着不画内容");

	panel.section("Siri 对话提示词").querySelector(".card-head").click();
	assert.equal(panel.section("Siri 对话提示词").querySelector(".card-head").getAttribute("aria-expanded"), "true");
	assert.ok(panel.section("Siri 对话提示词").hasClass("open"));
	assert.equal(panel.area("Siri 对话提示词").value, defaultSystemPrompt(false));

	const head = () => panel.section("Siri 对话提示词").querySelector(".card-head");
	head().dispatch("keydown", { key: "a" });
	assert.equal(head().getAttribute("aria-expanded"), "true", "别的键不管");
	head().dispatch("keydown", { key: "Enter" });
	assert.equal(head().getAttribute("aria-expanded"), "false");
	head().dispatch("keydown", { key: " " });
	assert.equal(head().getAttribute("aria-expanded"), "true");
});

test("提示词输入不中断，字数实时更新，临时查看内置不丢自定义内容", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("提示词");
	for (const title of panel.titles()) {
		panel.expand(title);
		assert.equal(panel.area(title).getAttribute("aria-label"), title);
		panel.cardButton(title, "自定义").click();
		const area = panel.area(title);
		assert.equal(area.getAttribute("aria-label"), title);
		panel.type(area, "你好𠮷");
		assert.equal(panel.area(title), area);
		assert.equal(panel.section(title).querySelector(".hint").textContent, "自定义 · 3 字");
		panel.cardButton(title, "内置").click();
		panel.cardButton(title, "自定义").click();
		assert.equal(panel.area(title).value, "你好𠮷");
	}
	panel.button("放弃").click();
	assert.equal(panel.barShown(), false);
});

test("Siri 对话提示词：默认是内置（只读）；切到自定义，直接带出内置内容，没改就不算修改；改了才算，保存；切回内置保存空字符串", async () => {
	const panel = await openPanel({ args: GROK });
	const builtin = defaultSystemPrompt(false);
	panel.go("提示词");
	panel.expand("Siri 对话提示词");
	assert.equal(panel.area("Siri 对话提示词").value, builtin);
	assert.equal(panel.area("Siri 对话提示词").getAttribute("readonly"), "");
	assert.deepEqual(pressed(panel, "Siri 对话提示词"), ["内置"]);

	panel.cardButton("Siri 对话提示词", "自定义").click();
	assert.deepEqual(pressed(panel, "Siri 对话提示词"), ["自定义"]);
	assert.equal(panel.area("Siri 对话提示词").getAttribute("readonly"), null);
	assert.equal(panel.area("Siri 对话提示词").value, builtin, "自定义时先带出内置内容，方便在上面改");
	assert.equal(panel.barShown(), false, "还没改，不算修改");

	panel.type(panel.area("Siri 对话提示词"), '你是"小助手"\n回答要短');
	assert.equal(panel.barCount(), "1 项未保存");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(panel.calls.find(call => call.action === "save").body, { set: { SystemPrompt: '你是"小助手"\n回答要短' } });
	assert.deepEqual(pressed(panel, "Siri 对话提示词"), ["自定义"], "保存后有自定义内容，还是自定义");
	assert.equal(panel.area("Siri 对话提示词").value, '你是"小助手"\n回答要短');
	assert.equal(panel.section("Siri 对话提示词").querySelector(".hint").textContent, "自定义 · 12 字");

	panel.cardButton("Siri 对话提示词", "内置").click();
	assert.equal(panel.area("Siri 对话提示词").value, builtin);
	assert.equal(panel.barCount(), "1 项未保存");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(panel.calls.filter(call => call.action === "save")[1].body, { set: { SystemPrompt: "" } });
	assert.deepEqual(pressed(panel, "Siri 对话提示词"), ["内置"]);
	assert.equal(readSettings().SystemPrompt, "");
});

test("Siri 对话提示词：选了绘图服务商，内置提示词就换成带「画图」说明的那一版", async t => {
	const panel = await openPanel({ args: { ...GROK, OpenAIKey: "draw-key", OpenAIModel: "gpt-image-2" } });
	const data = [{ b64_json: bytesToBase64(fakePng(640, 480, 2048)) }];
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ data })));
	panel.choose(panel.select("模型供应商", "供应商"), "openai");
	panel.cardButton("模型供应商", "测试绘图").click();
	await panel.settle();
	panel.expand("Siri 对话提示词");
	assert.equal(panel.area("Siri 对话提示词").value, defaultSystemPrompt(false));
	panel.expand("任务分配");
	panel.choose(panel.select("任务分配", "绘图"), "openai");
	panel.go("提示词");
	assert.equal(panel.area("Siri 对话提示词").value, defaultSystemPrompt(true));
	assert.match(panel.area("Siri 对话提示词").value, /generate_image/);
});

test("写作工具提示词和视觉智能提示词：内置内容、说明各不相同；自定义保存的是 ComposePrompt / VisionPrompt，互不影响", async () => {
	const panel = await openPanel({ args: GROK });
	panel.go("提示词");
	panel.expand("写作工具提示词");
	panel.expand("视觉智能提示词");
	assert.equal(panel.area("写作工具提示词").value, DEFAULT_COMPOSE_PROMPT);
	assert.equal(panel.area("写作工具提示词").getAttribute("readonly"), "");
	assert.match(panel.section("写作工具提示词").querySelector(".foot").textContent, /输出格式的要求（正文加三条修改建议）会自动附在后面，不用写/);
	assert.equal(panel.area("视觉智能提示词").value, DEFAULT_VISION_PROMPT);
	assert.match(panel.section("视觉智能提示词").querySelector(".foot").textContent, /「询问」和「搜索」都会把照片和提示词发给识图模型/);

	panel.cardButton("写作工具提示词", "自定义").click();
	assert.deepEqual(pressed(panel, "写作工具提示词"), ["自定义"]);
	assert.deepEqual(pressed(panel, "视觉智能提示词"), ["内置"], "点写作工具的按钮，不影响视觉智能");
	assert.equal(panel.area("写作工具提示词").value, DEFAULT_COMPOSE_PROMPT, "先带出内置内容");
	assert.equal(panel.barShown(), false, "还没改，不算修改");
	panel.type(panel.area("写作工具提示词"), "你是写文言文的先生。");

	panel.cardButton("视觉智能提示词", "自定义").click();
	panel.type(panel.area("视觉智能提示词"), "只回答图里有几个人。");
	assert.equal(panel.barCount(), "2 项未保存");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(panel.calls.find(call => call.action === "save").body, { set: { ComposePrompt: "你是写文言文的先生。", VisionPrompt: "只回答图里有几个人。" } });
	assert.deepEqual(readSettings(), { ComposePrompt: "你是写文言文的先生。", VisionPrompt: "只回答图里有几个人。" });
	assert.deepEqual(pressed(panel, "写作工具提示词"), ["自定义"]);
	assert.equal(panel.area("视觉智能提示词").value, "只回答图里有几个人。");

	panel.cardButton("视觉智能提示词", "内置").click();
	assert.equal(panel.area("视觉智能提示词").value, DEFAULT_VISION_PROMPT);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(panel.calls.filter(call => call.action === "save")[1].body, { set: { VisionPrompt: "" } });
	assert.deepEqual(pressed(panel, "视觉智能提示词"), ["内置"]);
	assert.deepEqual(pressed(panel, "写作工具提示词"), ["自定义"]);
});

test("放弃：各份提示词的草稿和「自定义」状态都回到由内容决定", async () => {
	const panel = await openPanel({ args: { ...GROK, ComposePrompt: "模块里的创作提示词" } });
	panel.go("提示词");
	panel.expand("Siri 对话提示词");
	panel.expand("写作工具提示词");
	assert.deepEqual(pressed(panel, "写作工具提示词"), ["自定义"], "模块参数里填了，就是自定义");
	assert.equal(panel.area("写作工具提示词").value, "模块里的创作提示词");
	assert.deepEqual(pressed(panel, "Siri 对话提示词"), ["内置"]);

	panel.cardButton("Siri 对话提示词", "自定义").click();
	panel.type(panel.area("Siri 对话提示词"), "改一下对话的");
	panel.type(panel.area("写作工具提示词"), "改一下创作的");
	assert.equal(panel.barCount(), "2 项未保存");
	panel.button("放弃").click();
	assert.equal(panel.barShown(), false);
	assert.deepEqual(pressed(panel, "Siri 对话提示词"), ["内置"], "放弃后，临时点的「自定义」也回去了");
	assert.equal(panel.area("写作工具提示词").value, "模块里的创作提示词");
	assert.ok(!panel.calls.some(call => call.action === "save"));
});

// ---------- 概览接管开关 ----------

test("概览：三个任务和账号名各有独立开关，绘图由任务分配控制", async () => {
	const panel = await openPanel({ args: RELAY });
	const controls = panel.hero().findAll(el => el.getAttribute("role") === "switch");
	assert.deepEqual(controls.map(el => el.getAttribute("aria-label")), ["Siri 对话", "写作工具", "视觉智能", "设置页账号名"]);
	for (const el of controls) {
		assert.equal(el.tagName, "BUTTON");
		assert.equal(el.getAttribute("aria-checked"), "true");
		assert.equal(el.querySelector(".switch").getAttribute("aria-hidden"), "true");
	}
	assert.equal(panel.barShown(), false);
	panel.toggle("写作工具");
	assert.ok(panel.switchOf("写作工具").focused);
	assert.equal(panel.heroValue("写作"), "由千问处理");
	panel.toggle("写作工具");
	assert.ok(panel.switchOf("写作工具").focused);
	assert.equal(panel.row("任务模型", "写作").querySelector(".big").textContent, "m1");
	panel.toggle("设置页账号名");
	assert.equal(panel.heroValue("设置页账号名"), "显示千问原账号");
	panel.button("放弃").click();
	assert.equal(panel.isOn("设置页账号名"), true);
});

test("概览：缺少密钥仍能切换接管，长模型名保留完整文本", async () => {
	const model = "long-model-" + "x".repeat(80);
	const panel = await openPanel({ args: { ...RELAY, RelayModel: model, VisionProvider: "claude" } });
	assert.equal(panel.heroValue("识图"), "未配置");
	assert.equal(panel.hero().querySelector(".big").textContent, model);
	panel.toggle("视觉智能");
	assert.equal(panel.heroValue("识图"), "由千问和百度处理");
});

test("接管：模块参数关闭时显示实际去向", async () => {
	const panel = await openPanel({ args: { ...GROK, EnableVision: "0", EnableAccount: "0" } });
	assert.equal(panel.isOn("视觉智能"), false);
	assert.equal(panel.heroValue("识图"), "由千问和百度处理");
	assert.equal(panel.isOn("写作工具"), true);
	assert.equal(panel.isOn("设置页账号名"), false);
	assert.equal(panel.switchOf("视觉智能").getAttribute("role"), "switch");
	assert.equal(panel.hasHeroRow("账号名预览"), false);
	assert.equal(panel.hasHeroRow("上次账号响应"), false);
	assert.equal(panel.hasButton("刷新记录"), false);
});

test("接管：点开关只改草稿（栏里多一项）；再点回去就不算修改；保存后右上角、概览里的状态跟着变", async () => {
	const panel = await openPanel({ args: GROK });
	panel.toggle("视觉智能");
	assert.equal(panel.isOn("视觉智能"), false);
	assert.equal(panel.heroValue("识图"), "由千问和百度处理");
	assert.equal(panel.barCount(), "1 项未保存");
	assert.deepEqual(panel.pill(), { text: "已接管", tone: "good" }, "还没保存，实际运行的没变");
	assert.equal(panel.calls.length, 1, "点开关不发请求");

	panel.toggle("视觉智能");
	assert.equal(panel.isOn("视觉智能"), true);
	assert.equal(panel.barShown(), false, "改回原值，不再算修改");

	panel.toggle("写作工具");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(panel.calls.find(call => call.action === "save").body, { set: { EnableCompose: "0" } });
	assert.deepEqual(readSettings(), { EnableCompose: "0" });
	assert.deepEqual(panel.pill(), { text: "部分已关闭", tone: "warn" });
	assert.equal(panel.isOn("写作工具"), false);
	panel.go("概览");
	assert.deepEqual(
		panel.hero().findAll(el => el.getAttribute("role") === "switch").map(el => el.getAttribute("aria-checked")),
		["true", "false", "true", "true"],
	);

	for (const name of ["视觉智能", "Siri 对话", "设置页账号名"]) panel.toggle(name);
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { EnableCompose: "0", EnableVision: "0", EnableChat: "0", EnableAccount: "0" });
	assert.deepEqual(panel.pill(), { text: "已全部关闭", tone: "warn" });

	panel.toggle("Siri 对话");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().EnableChat, "1", "重新打开，保存的是 1");
	assert.deepEqual(panel.pill(), { text: "部分已关闭", tone: "warn" });
});

// ---------- 设置页 ----------

test("通用设置：日志等级默认显示「警告（默认）」，选项保存的是英文等级；等待秒数、账号名有默认提示", async () => {
	const panel = await openPanel({ args: { ...GROK, LogLevel: "" } });
	assert.equal(panel.value("通用", "日志等级"), "警告（默认）");
	assert.equal(panel.select("通用", "日志等级").value, "WARN");
	panel.choose(panel.select("通用", "日志等级"), "DEBUG");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { LogLevel: "DEBUG" });
	assert.equal(panel.value("通用", "日志等级"), "调试");
	assert.equal(panel.input("通用", "等待秒数").attrs.placeholder, "10–110，默认60");
	assert.equal(panel.input("通用", "请求策略").attrs.placeholder, "代理组，留空自动");
	assert.equal(panel.hasRow("通用", "说明"), false);
	assert.equal(panel.input("通用", "账号名").value, "{model} · {balance}");
	assert.equal(panel.input("通用", "账号名").tagName, "INPUT");
	assert.ok(!panel.row("通用", "账号名").hasClass("field-wide"));
});

test("维护：三项直接显示，单项和一键清除只弹确认框，取消不清理数据", async () => {
	const panel = await openPanel({ args: GROK });
	const card = panel.section("维护");
	assert.deepEqual(card.findAll(el => el.tagName === "BUTTON").map(el => el.textContent), ["一键清除", "对话记录", "请求统计", "模型缓存"]);
	assert.deepEqual(panel.labels("维护"), ["对话记录", "请求统计", "模型缓存"]);
	assert.doesNotMatch(card.textContent, /当前使用模块参数/);
	const calls = panel.calls.length;
	for (const [name, title] of [["对话记录", "清除对话记录"], ["请求统计", "清除统计"], ["模型缓存", "清除模型缓存"], ["一键清除", "一键清除"]]) {
		const item = panel.cardButton("维护", name);
		if (name !== "一键清除") assert.equal(item.getAttribute("aria-label"), "清除" + name);
		item.click();
		assert.equal(panel.sheet(), null);
		assert.equal(panel.dialog().querySelector("h3").textContent, title);
		if (name === "对话记录" || name === "一键清除") assert.match(panel.dialog().textContent, /百度搜图卡片/);
		panel.answer("取消");
	}
	await panel.settle();
	assert.equal(panel.calls.length, calls);
});

test("维护：一键清除只提交一次，更新概览并保留通用设置草稿", async () => {
	const panel = await openPanel({ args: GROK, seed: seedHistory });
	assert.equal(panel.log().length, 4);
	panel.type(panel.input("通用", "回答上限"), "100");
	panel.cardButton("维护", "一键清除").click();
	assert.match(panel.dialog().textContent, /对话记录.*请求统计.*模型缓存.*设置和已生成的图片会保留/);
	panel.answer("清除");
	await panel.settle();
	assert.deepEqual(panel.calls.filter(c => c.action.startsWith("clear-")).map(c => c.action), ["clear-all"]);
	assert.equal(panel.dialog(), null);
	assert.equal(panel.toast().textContent, "已清除三项数据");
	assert.equal(panel.barCount(), "1 项未保存");
	assert.equal(panel.input("通用", "回答上限").value, "100");
	assert.equal(panel.log().length, 0);
	assert.equal(panel.tiles()["请求"].value, "0");
});

test("维护：「恢复为模块参数」先确认，点取消什么都不做；确认后清掉保存的设置和草稿；「清除统计」同理", async () => {
	const panel = await openPanel({ args: { ...GROK, GrokModel: "module-model" } });
	panel.type(panel.input("模型供应商", "模型"), "panel-model");
	panel.button("保存").click();
	await panel.settle();
	panel.type(panel.input("通用", "回答上限"), "100");

	panel.cardButton("维护", "恢复为模块参数").click();
	assert.equal(panel.dialog().querySelector("h3").textContent, "恢复为模块参数");
	assert.match(panel.dialog().textContent, /未保存的修改将被放弃/);
	assert.match(panel.dialog().textContent, /清掉面板里保存的设置，改用 Surge 模块参数里填的值？\n自定义供应商会保留。/);
	panel.answer("取消");
	panel.cardButton("维护", "请求统计").click();
	assert.match(panel.dialog().textContent, /清除累计请求次数/);
	panel.answer("取消");
	await panel.settle();
	assert.ok(!panel.calls.some(call => call.action === "reset" || call.action === "clear-stats"), "点了取消，不发请求");
	assert.deepEqual(readSettings(), { GrokModel: "panel-model" });
	assert.equal(panel.barCount(), "1 项未保存");

	panel.cardButton("维护", "恢复为模块参数").click();
	panel.answer("恢复");
	await panel.settle();
	assert.equal(panel.calls.at(-1).action, "reset");
	assert.deepEqual(readSettings(), {});
	panel.openModel();
	assert.equal(panel.input("模型供应商", "模型").value, "module-model");
	assert.equal(panel.barShown(), false, "草稿也清掉了");
	assert.equal(panel.toast().textContent, "已恢复");
	assert.doesNotMatch(panel.section("维护").textContent, /配置|当前使用模块参数/);
	assert.equal(panel.hasButton("恢复为模块参数"), false);

	panel.cardButton("维护", "请求统计").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(panel.calls.at(-1).action, "clear-stats");
	assert.equal(panel.toast().textContent, "已清除");
});

test("维护：另一份配置的叫法跟着工具走——Surge 模块参数、Loon 插件参数、Stash 覆写参数，Quantumult X 没有就叫默认值", async () => {
	for (const [app, name, reset] of [
		["Surge", "模块参数", "改用 Surge 模块参数里填的值"],
		["Loon", "插件参数", "改用 Loon 插件参数里填的值"],
		["Stash", "覆写参数", "改用 Stash 覆写参数里填的值"],
		["Quantumult X", "默认值", "恢复成默认值"],
	]) {
		const panel = await openPanel({ args: GROK, app, seed: () => saveSettings({ set: { Timeout: "70" } }) });
		panel.cardButton("维护", `恢复为${name}`).click();
		assert.equal(panel.dialog().querySelector("h3").textContent, `恢复为${name}`, app);
		assert.ok(panel.dialog().textContent.includes(`清掉面板里保存的设置，${reset}？`), app);
	}
});

test("确认框：点遮罩（框外面）等于取消，点框里面不关", async () => {
	const panel = await openPanel({ args: GROK, seed: () => saveSettings({ set: { Timeout: "70" } }) });
	panel.cardButton("维护", "恢复为模块参数").click();
	panel.dialog().dispatch("click");
	assert.ok(panel.dialog(), "点框里面不关");
	panel.layer.querySelector(".mask").dispatch("click", { target: panel.dialog() });
	assert.ok(panel.dialog(), "点的不是遮罩本身，也不关");
	panel.layer.querySelector(".mask").dispatch("click");
	assert.equal(panel.dialog(), null);
	await panel.settle();
	assert.ok(!panel.calls.some(call => call.action === "reset"));
});

test("关于：显示版本和运行位置，版权和声明均使用属性行", async () => {
	const panel = await openPanel({ args: GROK });
	assert.equal(panel.value("关于", "版本"), "开发版");
	assert.equal(panel.value("关于", "运行位置"), "Surge · 本机");
	assert.doesNotMatch(panel.section("关于").textContent, /接管的请求在手机本地处理|只有你选的模型服务商会收到问题/);
	const notice = panel.value("关于", "声明");
	assert.match(notice, /仅供学习交流.*严禁冒名倒卖.*第三方销售由卖方负责/);
	assert.equal(panel.value("关于", "版权"), "Copyright (c) 2026 baby (Yu9191)");
	assert.equal(panel.value("关于", "许可"), "MIT License");
});

// ---------- 换页、过期、连不上 ----------

test("换页：草稿不会丢，标题和高亮的标签跟着变；只画当前这一页的卡片", async () => {
	const panel = await openPanel({ args: GROK });
	panel.type(panel.input("通用", "等待秒数"), "90");
	assert.equal(panel.page(), "设置");
	assert.equal(panel.app.querySelector("h1").textContent, "设置");
	assert.deepEqual(panel.titles(), ["通用", "维护", "诊断", "关于"]);
	assert.equal(panel.app.findAll(element => element.tagName === "SECTION").length, 4);

	panel.go("模型");
	assert.equal(panel.page(), "模型");
	assert.equal(panel.app.querySelector("h1").textContent, "模型");
	assert.deepEqual(panel.titles(), ["模型供应商", "任务分配"]);
	assert.equal(panel.barCount(), "1 项未保存", "草稿还在");
	assert.equal(panel.tabNames().length, 4);

	panel.go("设置");
	assert.equal(panel.input("通用", "等待秒数").value, "90", "回来，填的内容还在");
});

test("有效令牌续写失败时保留面板草稿，存储恢复后可以原样保存", async t => {
	let token;
	const panel = await openPanel({
		seed: () => { token = issueToken(); },
		transport: async (action, { method, body }) => {
			globalThis.$request = { url: `https://${OAUTH_HOST}${PANEL_PATH}api/${action}`, method, body, headers: { "X-Siri-Token": token } };
			await runApi();
			const { response } = surge.done.at(-1);
			return { status: response.status, json: async () => JSON.parse(response.body) };
		},
	});
	panel.type(panel.input("通用", "等待秒数"), "81");
	const write = t.mock.method($persistentStore, "write", () => false);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), true);
	assert.equal(panel.input("通用", "等待秒数").value, "81");
	assert.match(panel.toast().textContent, /本地存储/);
	assert.deepEqual(readSettings(), {});
	write.mock.restore();
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.barShown(), false);
	assert.deepEqual(readSettings(), { Timeout: "81" });
});

test("链接过期（接口回 401）：整个页面换成「链接已过期」，保存栏和所有设置项都不再显示", async () => {
	const panel = await openPanel({ args: GROK });
	panel.type(panel.input("模型供应商", "模型"), "x");
	panel.net.expired = true;
	panel.button("保存").click();
	await panel.settle();
	assert.equal(panel.app.querySelector("h1").textContent, "链接已过期");
	assert.match(panel.app.textContent, /点千问的「反馈与申诉」/);
	assert.equal(panel.barShown(), false);
	assert.equal(panel.hasButton("保存"), true, "保存栏的按钮还在，但栏已经收起");
	assert.equal(panel.titles().length, 0);
	assert.deepEqual(readSettings(), {});
});

test("链接过期时正在进行的操作不会出错：测试到一半过期，页面直接换成「链接已过期」；弹着的模型列表也收起", async () => {
	const panel = await openPanel({ args: GROK });
	panel.net.expired = true;
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.equal(panel.app.querySelector("h1").textContent, "链接已过期");

	const second = await openPanel({ args: GROK });
	second.go("模型");
	second.net.expired = true;
	second.cardButton("模型供应商", "选择").click();
	assert.ok(second.sheet());
	await second.settle();
	assert.equal(second.sheet(), null, "过期了，弹层跟着收起");
	assert.equal(second.app.querySelector("h1").textContent, "链接已过期");
});

test("一打开就过期，或者连不上 Surge：页面显示原因，不会一片空白", async () => {
	surge.reset();
	const expired = await (async () => {
		const document = createDocument();
		const fetch = async () => ({ status: 401, json: async () => ({ ok: false, error: "链接已过期，请回到设置里重新打开。" }) });
		runClient(client, { token: "abc123", document, fetch });
		await sleep(5);
		return document.containers.app;
	})();
	assert.equal(expired.querySelector("h1").textContent, "链接已过期");

	const offline = await (async () => {
		const document = createDocument();
		const fetch = async () => {
			throw new TypeError("Failed to fetch");
		};
		runClient(client, { token: "abc123", document, fetch });
		await sleep(5);
		return document.containers.app;
	})();
	assert.equal(offline.querySelector("h1").textContent, "打不开");
	assert.match(offline.textContent, /连不上 Surge。请确认 Surge 正在运行/);

	const broken = await (async () => {
		const document = createDocument();
		const fetch = async () => ({ status: 200, json: async () => Promise.reject(new Error("坏的")) });
		runClient(client, { token: "abc123", document, fetch });
		await sleep(5);
		return document.containers.app;
	})();
	assert.match(broken.textContent, /返回的内容看不懂/);
});

test("等数据回来之前先显示「正在载入」，不是一片空白", async () => {
	const document = createDocument();
	runClient(client, { token: "abc123", document, fetch: () => new Promise(() => {}) });
	assert.equal(document.containers.app.querySelector("h1").textContent, "正在载入");
	assert.match(document.containers.app.textContent, /稍等一下/);
});

test("大目录每次追加 200 个选项，不重建首屏，字母搜索能直接命中最后一页", async t => {
	const ids = Array.from({ length: 500 }, (_, i) => "alias-" + String(i).padStart(3, "0"));
	const calls = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify(ids)));
	const panel = await openPanel({ args: { Provider: "relay", RelayURL: "https://models.example/v1", RelayModel: "sample" } });
	panel.cardButton("模型供应商", "选择").click();
	await panel.settle();
	const first = panel.sheet().querySelector(".pick");
	assert.equal(panel.sheetItems().length, 200);
	panel.button("显示更多").click();
	assert.equal(panel.sheetItems().length, 400);
	panel.button("显示更多").click();
	assert.equal(panel.sheet().querySelector(".pick"), first);
	assert.deepEqual(panel.sheetItems(), ids);
	const search = panel.sheet().querySelector("input");
	panel.type(search, "ALIAS-499");
	assert.deepEqual(panel.sheetItems(), ["alias-499"]);
	panel.type(search, "");
	assert.equal(panel.sheetItems().length, 200);
	assert.equal(calls.length, 1);
});
