import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { argString, fakePng, siriBody, stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";
import { run } from "../src/siri/main.mjs";
import { readSettings } from "../src/config/settings.mjs";
import { readState, recordRequest } from "../src/core/state.mjs";
import { handleApi } from "../src/web/web-api.mjs";
import { groupSummary } from "../src/web/client/diagnostics.mjs";

const args = { Provider: "relay", RelayURL: "https://relay.example/v1", RelayModel: "m", ImageProvider: "relay", ImageModel: "img" };
const api = (action, body) => handleApi(action, JSON.stringify(body));

/** 人为延后一次返回，等待期间仍允许面板输入。 */
async function delayed(action) {
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const panel = await openPanel({ args, transport: async (name, init) => {
		const data = name === "draw" ? { ok: false, error: "旧绘图结果" } : await handleApi(name, init.body);
		if (name === action) await gate;
		return { status: 200, json: async () => data };
	} });
	return { panel, release };
}

test("保存尚未返回时链接过期，迟到的成功响应不能重新打开面板", async () => {
	const { panel, release } = await delayed("save");
	panel.type(panel.input("模型供应商", "密钥"), "secret-draft");
	panel.button("保存").click();
	panel.net.expired = true;
	panel.cardButton("维护", "请求统计").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(panel.app.querySelector("h1").textContent, "链接已过期");
	release();
	await panel.settle();
	assert.equal(panel.app.querySelector("h1").textContent, "链接已过期");
	assert.equal(panel.barShown(), false);
	assert.doesNotMatch(panel.dump(), /secret-draft/);
});

test("清除请求统计后，迟到的概览和能力响应不能恢复历史或连接资格", async t => {
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	let pending = false;
	const panel = await openPanel({
		args,
		seed: () => recordRequest({ ok: true, feature: "chat", model: "m", ms: 200 }),
		transport: async (action, init) => {
			const data = await handleApi(action, init.body);
			if (pending && ["state", "model-capabilities"].includes(action)) {
				data.testedProviders = ["relay"];
				await gate;
			}
			return { status: 200, json: async () => data };
		},
	});
	stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"m"}]}'));
	pending = true;
	panel.cardButton("模型供应商", "选择").click();
	await new Promise(resolve => setImmediate(resolve));
	panel.button("取消").click();
	assert.ok(panel.calls.some(call => call.action === "model-capabilities"));
	assert.equal(panel.calls.filter(call => call.action === "state").length, 2);
	pending = false;
	panel.cardButton("维护", "请求统计").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(panel.log().length, 0);
	release();
	await panel.settle();
	assert.equal(panel.log().length, 0);
	assert.equal(panel.select("任务分配", "对话").children.length, 0);
});

test("等待保存时打开另一轮编辑，保存返回不关闭编辑器，取消只放弃后续修改", async () => {
	const { panel, release } = await delayed("save");
	panel.type(panel.input("通用", "等待秒数"), "80");
	panel.button("保存").click();
	panel.openModel();
	const input = panel.input("模型供应商", "模型");
	panel.type(input, "temporary");
	release();
	await panel.settle();
	assert.equal(panel.section("模型供应商").querySelector(".editor-mask").querySelector("input"), input);
	panel.cardButton("模型供应商", "取消").click();
	await panel.settle();
	assert.equal(panel.barShown(), false);
	assert.equal(readSettings().Timeout, "80");
	assert.equal(panel.sheet().querySelector(".l1").textContent, "m");
});

test("保存中编辑同一字段、改回原值和新增字段都保留，下次只提交差异", async () => {
	const { panel, release } = await delayed("save");
	const type = (field, text) => panel.type(panel.input("模型供应商", field), text);
	type("模型", "A");
	type("地址", "https://other.example/v1");
	panel.button("保存").click();
	type("模型", "B");
	assert.equal(panel.button("放弃").disabled, true);
	type("地址", args.RelayURL);
	panel.type(panel.input("通用", "等待秒数"), "80");
	release();
	await panel.settle();
	assert.equal(readSettings().RelayModel, "A");
	assert.equal(panel.barCount(), "3 项未保存");
	assert.equal(panel.input("模型供应商", "模型").value, "B");
	panel.button("保存").click();
	await panel.settle();
	assert.deepEqual(readSettings(), { RelayModel: "B", RelayURL: args.RelayURL, Timeout: "80" });
	assert.equal(panel.barShown(), false);
});

const taskButton = (panel, task) => panel.row("任务分配", task).querySelector(".check-action");
const taskResults = (panel, task) => panel.row("任务分配", task).findAll(el => el.hasClass("badge")).map(el => el.textContent);

test("测试绘图只在详情显示上游列出的型号和错误号，不改写用户输入或再次生成", async t => {
	const model = "minimax-h3-image";
	const message = 'invalid params, unknown model "minimax-h3-image", must be one of MiniMax-H3-Image, MiniMax-H3-Image-Highspeed (2013)';
	const panel = await openPanel({ args });
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 400 }, JSON.stringify({ error: { type: "bad_request_error", message } })));
	const card = "模型供应商";
	panel.type(panel.input(card, "模型"), model);
	panel.cardButton(card, "测试绘图").click();
	await panel.settle();
	assert.deepEqual(calls.map(call => JSON.parse(call.body).model), [model]);
	assert.equal(panel.input(card, "模型").value, model);
	const result = panel.section(card).querySelector(".result");
	assert.equal(result.querySelector(".reply").textContent, "上游返回 400：无法识别该模型。请核对模型名称，大小写可能有误。");
	assert.ok(result.querySelector("details").textContent.includes(message));
	assert.doesNotMatch(JSON.stringify([...surge.store]), /MiniMax-H3-Image|unknown model/);
});

test("一键测试分开显示各任务的上游原因，兼容 HTTP、JSON 和流内错误", async t => {
	const panel = await openPanel({ args });
	const calls = stubHttp(t, "post", (_, done, n) => {
		const error = { code: 9000 + n, message: "provider reason " + n };
		if (n === 2) return done(null, { status: 200 }, "event: response.failed\ndata: " + JSON.stringify({ response: { error } }) + "\n\n");
		done(null, { status: n === 1 ? 400 : 200 }, JSON.stringify({ error }));
	});
	panel.expand("任务分配");
	panel.button("一键测试").click();
	await panel.approveBatch();
	await panel.settle();
	assert.equal(calls.length, 5);
	for (const [task, ids] of [["对话", [1, 2]], ["绘图", [3]], ["写作", [4]], ["识图", [5]]]) {
		const detail = panel.row("任务分配", task).querySelector("details").textContent;
		for (const i of ids) {
			assert.ok(detail.includes("provider reason " + i), detail);
			assert.ok(detail.includes(String(9000 + i)), detail);
		}
	}
});

test("绘图测试按用户超时和 55 秒中的较小值请求，缺少对话密钥或只配绘图时也适用", async t => {
	surge.reset();
	setInput();
	const b64_json = Buffer.from(fakePng(64, 48)).toString("base64");
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json }] })));
	for (const [values, editingProvider, expected] of [
		[{ ...args, Provider: "claude", Timeout: "17" }, undefined, 17],
		[{ ...args, RelayModel: "gpt-image-2", Timeout: "10" }, "relay", 10],
		[{ ...args, Provider: "claude", Timeout: "100" }, undefined, 55],
	]) {
		const result = await api("draw", { values, editingProvider, temporary: true });
		assert.ok(result.ok, result.error);
		assert.equal(result.metrics.timeout, expected);
		assert.deepEqual(calls.map(call => [call.url, call.timeout]), [[args.RelayURL + "/images/generations", expected]]);
		calls.length = 0;
	}
});

test("绘图等待中切换模型、放弃或保存都不会显示旧结果", async () => {
	for (const change of ["模型", "放弃", "保存"]) {
		const { panel, release } = await delayed("draw");
		panel.expand("任务分配");
		panel.type(panel.input("模型供应商", "模型"), "first");
		taskButton(panel, "绘图").click();
		if (change === "模型") panel.type(panel.input("模型供应商", "模型"), "second");
		else panel.button(change).click();
		release();
		await panel.settle();
		assert.equal(panel.section("任务分配").querySelector(".result"), null, change);
	}
});

function assertIdleCheck(panel, name) {
	const row = panel.row("任务分配", name);
	assert.equal(row.querySelector(".badge"), null, name);
	assert.doesNotMatch(row.textContent, /未检测/);
	const button = row.querySelector(".check-action");
	assert.equal(button.textContent, "测试");
	assert.equal(button.getAttribute("aria-label"), "测试" + name);
	assert.equal(button.disabled, false, name);
}

test("一键清除后，迟到的绘图测试结果不会重新显示", async () => {
	const { panel, release } = await delayed("draw");
	taskButton(panel, "绘图").click();
	panel.cardButton("维护", "一键清除").click();
	panel.answer("清除");
	await new Promise(resolve => setImmediate(resolve));
	release();
	await panel.settle();
	assertIdleCheck(panel, "绘图");
	assert.equal(panel.section("任务分配").querySelector(".result"), null);
});

test("只有当前对话手动开启图片生成并启用绘图时，任务测试才加测一次工具，实际出图仍只有一张", async t => {
	const panel = await openPanel({ args: {
		...args, RelayDrawModel: "m", RelayEffort: "high", ImageModel: "m", EnableCompose: "0", EnableVision: "0",
	} });
	let prompt = "";
	const calls = stubHttp(t, "post", ({ body, url }, done) => {
		if (url.endsWith("/images/generations")) return done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: Buffer.from(fakePng(32, 32)).toString("base64") }] }));
		const tool_calls = [{ function: { name: "generate_image", arguments: JSON.stringify({ prompt }) } }];
		const message = JSON.parse(body).tools ? { tool_calls } : { content: body.includes("7319") ? "7319" : "pong" };
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message }] }));
	});
	taskButton(panel, "对话").click();
	await panel.settle();
	assert.deepEqual(taskResults(panel, "对话"), ["未通过"]);
	assert.match(panel.row("任务分配", "对话").textContent, /绘图工具调用：.*绘图描述/);
	assert.deepEqual((await api("state")).testedProviders, []);
	prompt = "企鹅";
	panel.button("一键测试").click();
	assert.match(panel.dialog().textContent, /绘图工具调用/);
	await panel.approveBatch();
	await panel.settle();
	assert.deepEqual(taskResults(panel, "对话"), ["通过"]);
	assert.deepEqual((await api("state")).toolProviders, ["relay"]);
	assert.equal(calls.length, 7);
	assert.equal(calls.filter(r => r.url.endsWith("/images/generations")).length, 1);
	assert.equal(calls.filter(r => JSON.parse(r.body).tools).length, 2);
});

test("清缓存后单项对话须两次回答都通过才恢复档位，修改配置会停止追问", async t => {
	const panel = await openPanel({ args: { ...args, RelaySpeed: "fast" } });
	let change = false;
	const calls = stubHttp(t, "post", (_, done) => {
		const finish = () => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}');
		if (change) return api("save", { set: { RelayModel: "another" } }).then(finish);
		finish();
	});
	await api("test");
	assert.deepEqual((await api("state")).testedProviders, ["relay"]);
	panel.cardButton("维护", "模型缓存").click();
	panel.answer("清除");
	await panel.settle();
	taskButton(panel, "对话").click();
	await panel.settle();
	assert.deepEqual(taskResults(panel, "对话"), ["未通过"]);
	assert.deepEqual((await api("state")).testedProviders, []);
	change = true;
	taskButton(panel, "对话").click();
	await panel.settle();
	assert.equal(calls.length, 4);
	assert.deepEqual((await api("state")).testedProviders, []);
	assert.match(panel.toast().textContent, /配置已更改/);
});

test("任务通过后去掉旧提示，跟随对话的任务按型号汇总，复测失败更新结果", async t => {
	const panel = await openPanel({ args: { ...args, ComposeProvider: "relay", VisionProvider: "" } });
	const requests = stubHttp(t, "post", ({ body, url }, done, n) => {
		if (url.endsWith("/images/generations")) return done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: Buffer.from(fakePng(32, 32)).toString("base64") }] }));
		const content = body.includes("周末问候") ? "你好\n@@@\n一\n二\n三" : body.includes("image_url") && n === 5 ? "红色" : "7319";
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content } }] }));
	});
	const modelStatus = () => {
		panel.section("模型供应商").querySelector(".provider-group").click();
		const status = panel.sheet().querySelector(".badge").textContent;
		panel.button("关闭").click();
		return status;
	};
	panel.cardButton("任务分配", "一键测试").click();
	await panel.approveBatch();
	await panel.settle();
	for (const task of ["对话", "绘图", "写作", "识图"]) assert.deepEqual(taskResults(panel, task), ["通过"], task);
	assert.doesNotMatch(panel.section("任务分配").textContent, /此配置需要重新测试|请先测试供应商连接/);
	assert.equal(modelStatus(), "本次 3/3 通过", "独立的绘图型号不计入对话型号");
	taskButton(panel, "识图").click();
	await panel.settle();
	assert.deepEqual(taskResults(panel, "识图"), ["未通过"]);
	assert.equal(modelStatus(), "本次 2/3 通过");
	assert.equal(requests.length, 6);
});

test("一键测试完成普通和多轮对话检测后出图一次，再测写作和识图，不覆写连接测试", async t => {
	const panel = await openPanel({ args });
	const card = "模型供应商";
	panel.expand("任务分配");
	const head = panel.section("任务分配").querySelector(".card-head");
	assert.equal(head.querySelector("h2").textContent, "任务分配");
	assert.doesNotMatch(head.textContent, /跟随对话/);
	const requests = stubHttp(t, "post", (req, done) => {
		const body = JSON.parse(req.body);
		if (body.model === "img") return done(null, { status: 200 }, JSON.stringify({ data: [{ b64_json: Buffer.from(fakePng(320, 200, 2048)).toString("base64") }] }));
		const content = { eye: "红色", writer: "你好\n@@@\n第一\n第二\n第三", m: "7319" }[body.model];
		if (req.url.endsWith("/responses")) return done(null, { status: 200 }, JSON.stringify({ status: "completed", output: [{ type: "message", content }] }));
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content } }] }));
	});
	for (const [id, task, model] of [["openai", "写作", "writer"], ["grok", "识图", "eye"]]) {
		panel.choose(panel.select(card, "供应商"), id);
		panel.type(panel.input(card, "密钥"), "test-credential-" + id);
		panel.type(panel.input(card, "模型"), model);
		panel.cardButton(card, "测试连接").click();
		await panel.settle();
		panel.choose(panel.select("任务分配", task), id);
	}
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().OpenAIModel, "writer");
	assert.equal(readSettings().GrokModel, "eye");
	const models = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, '{"data":[{"id":"writer"}]}'));
	assert.deepEqual((await api("models", { target: "compose" })).models, ["writer"]);
	assert.match(models[0].url, /api\.openai\.com/);
	const last = readState().test;
	const before = requests.length;
	assert.equal(panel.area("任务分配"), undefined);
	for (const task of ["对话", "写作", "识图", "绘图"]) {
		assert.equal(panel.row("任务分配", task).findAll(el => el.hasClass("check-action")).length, 1, task);
		assertIdleCheck(panel, task);
	}
	panel.button("一键测试").click();
	await panel.approveBatch();
	assert.equal(panel.button("一键测试").disabled, true);
	assert.equal(taskButton(panel, "绘图").disabled, true);
	await panel.settle();
	assert.equal(panel.section("任务分配").querySelector("img"), null);
	assert.ok(panel.row("任务分配", "绘图").querySelector(".view-image"));
	assert.equal(panel.button("一键测试").disabled, false);
	const calls = requests.slice(before);
	for (const task of ["对话", "写作", "识图", "绘图"]) assert.deepEqual(taskResults(panel, task), ["通过"], task);
	for (const [task, name] of [["对话", "对话"], ["写作", "写作格式"], ["识图", "图片识别"]]) {
		const details = panel.row("任务分配", task).querySelector("details");
		const summary = details.querySelector("summary");
		assert.equal(summary.querySelector(".badge").textContent, "通过");
		assert.ok(summary.textContent.includes(name));
		assert.match(summary.textContent, /\d+\.\d 秒详情$/);
		assert.equal(summary.querySelector(".check-body"), null);
		assert.match(details.querySelector(".check-body").textContent, /调用 1 次/);
	}
	assert.deepEqual(calls.map(req => JSON.parse(req.body).model), ["m", "m", "img", "writer", "eye"]);
	assert.deepEqual(calls.map(req => new URL(req.url).pathname), ["/v1/chat/completions", "/v1/chat/completions", "/v1/images/generations", "/v1/responses", "/v1/chat/completions"]);
	assert.match(calls[0].body, /只回复：pong/);
	const chat = JSON.parse(calls[1].body);
	assert.equal(chat.messages.at(-2).role, "assistant");
	assert.equal(chat.tools, undefined);
	assert.match(calls[4].body, /data:image\/png;base64/);
	assert.deepEqual(readState().test, last);
	assert.match(panel.heroValue("最近测试"), /^4\/4 通过/);
	assert.equal(panel.row("任务模型", "对话").querySelector(".badge").textContent, "测试通过");
	panel.type(panel.input(card, "模型"), "changed");
	assertIdleCheck(panel, "识图");
	assert.equal(panel.section("任务分配").querySelector(".view-image"), null);
	assert.equal(panel.section("任务分配").querySelector("details"), null);
	assert.equal(panel.section("任务分配").querySelector("img"), null);
	await assert.rejects(api("test", { capability: "unknown" }), /未知/);
	await assert.rejects(api("models", { target: 123 }), /未知/);
});

test("概览和任务分配共享一条对话结果，两项都通过才算成功，重测时清除旧状态", async t => {
	const panel = await openPanel({ args: { ...args, ImageProvider: "", EnableCompose: "0", EnableVision: "0" } });
	const calls = stubHttp(t, "post", (req, done, n) => {
		const content = req.body.includes("7319") && n !== 4 ? "7319" : "pong";
		done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content } }] }));
	});
	const overview = () => panel.row("任务模型", "对话");
	const feedback = () => panel.row("任务分配", "对话").querySelector(".check-feedback");
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.deepEqual(taskResults(panel, "对话"), ["通过"]);
	assert.match(feedback().querySelector("summary").textContent, /^通过对话/);
	assert.match(feedback().querySelector(".check-body").textContent, /普通对话 · 调用 1 次[\s\S]*多轮对话 · 调用 1 次/);
	assert.match(panel.heroValue("最近测试"), /^1\/1 通过/);

	taskButton(panel, "对话").click();
	assert.equal(overview().querySelector(".badge").textContent, "检测中");
	await panel.settle();
	assert.equal(overview().querySelector(".badge").textContent, "未通过");
	assert.doesNotMatch(overview().textContent, /未复述测试对话里的数字/);
	assert.deepEqual(taskResults(panel, "对话"), ["未通过"]);
	assert.match(feedback().querySelector(".check-error").textContent, /^多轮对话：模型未复述/);

	panel.go("概览");
	panel.button("测试连接").click();
	await panel.approveBatch();
	assert.equal(taskButton(panel, "对话").getAttribute("aria-busy"), "true");
	assert.equal(feedback(), null);
	await panel.settle();
	assert.deepEqual(taskResults(panel, "对话"), ["通过"]);
	assert.equal(feedback().querySelector(".check-error"), null);
	assert.equal(calls.length, 6);
	const tests = panel.calls.filter(c => c.action === "test");
	assert.ok(tests.every(c => c.body.temporary === true));
	assert.deepEqual(tests.map(c => c.body.capability), [undefined, "context", undefined, "context", undefined, "context"]);
});

test("未启用绘图时一键测试按三个任务汇总，普通和多轮对话均失败只计一次", async t => {
	const panel = await openPanel({ args: { ...args, ImageProvider: "" } });
	stubHttp(t, "post", (_, done) => done(null, { status: 401 }, "{}"));
	panel.expand("任务分配");
	const draw = taskButton(panel, "绘图");
	assert.equal(draw.disabled, true);
	draw.click();
	panel.button("一键测试").click();
	await panel.approveBatch();
	await panel.settle();
	assert.equal(taskButton(panel, "绘图").disabled, true);
	assert.deepEqual(panel.calls.filter(c => ["test", "draw"].includes(c.action)).map(c => c.body.capability), [undefined, "context", "compose", "vision"]);
	assert.match(panel.row("任务分配", "对话").querySelector(".check-error").textContent, /普通对话：[\s\S]*多轮对话：/);
	assert.equal(panel.row("任务模型", "对话").querySelector(".badge")?.textContent, "未通过");
	assert.match(panel.heroValue("最近测试"), /^0\/3 通过/);
});

test("任务分配：关闭对话时绘图也提示接管已关闭，一键测试跳过出图，重新开启保留分配", async t => {
	const panel = await openPanel({ args });
	const card = "任务分配";
	const image = panel.value(card, "绘图");
	stubHttp(t, "post", (_, done) => done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}'));
	panel.toggle("Siri 对话");
	for (const task of ["对话", "绘图"]) {
		assert.equal(panel.row(card, task).textContent, task + "接管已关闭");
		assert.equal(panel.select(card, task), null);
		assert.equal(taskButton(panel, task), null);
	}
	assert.doesNotMatch(panel.section(card).textContent, /含实际绘图/);
	panel.cardButton(card, "一键测试").click();
	await panel.approveBatch();
	await panel.settle();
	const calls = panel.calls.filter(c => ["test", "draw"].includes(c.action));
	assert.deepEqual(calls.map(c => c.body.capability), ["compose", "vision"]);
	panel.toggle("Siri 对话");
	assert.equal(panel.value(card, "绘图"), image);
	assertIdleCheck(panel, "绘图");
});

test("任务分配：三项接管都关闭时，已有绘图配置也不允许一键测试", async () => {
	const panel = await openPanel({ args: { ...args, EnableChat: "0", EnableCompose: "0", EnableVision: "0", EnableAccount: "1" } });
	for (const task of ["对话", "绘图", "写作", "识图"]) {
		assert.equal(panel.select("任务分配", task), null, task);
		assert.equal(panel.row("任务分配", task).textContent, task + "接管已关闭");
		assert.equal(taskButton(panel, task), null, task);
	}
	const button = panel.cardButton("任务分配", "一键测试");
	assert.equal(button.disabled, true);
	const before = panel.calls.length;
	button.click();
	assert.equal(panel.calls.length, before);
});

test("普通对话失败仍检测多轮和绘图，单独重测对话同步更新概览", async t => {
	const panel = await openPanel({ args });
	const calls = stubHttp(t, "post", (_, done, n) => {
		if (n === 1) return done(null, { status: 401 }, '{"error":{"message":"denied"}}');
		done(null, { status: 200 }, '{"choices":[{"message":{"content":"7319"}}]}');
	});
	const card = "任务分配";
	panel.expand(card);
	panel.button("一键测试").click();
	await panel.approveBatch();
	await panel.settle();
	assert.deepEqual(taskResults(panel, "对话"), ["未通过"]);
	assert.deepEqual(taskResults(panel, "绘图"), ["未通过"]);
	assert.match(panel.row("任务分配", "对话").querySelector(".check-error").textContent, /^普通对话：上游返回 401：请检查账号授权或 API 密钥。$/);
	assert.equal(calls.length, 5);
	const before = panel.calls.length;
	taskButton(panel, "对话").click();
	await panel.settle();
	assert.deepEqual(panel.calls.slice(before).filter(c => c.action === "test").map(c => c.body.capability), [undefined, "context"]);
	assert.deepEqual(taskResults(panel, "对话"), ["通过"]);
	assert.deepEqual(taskResults(panel, "绘图"), ["未通过"]);
	assert.equal(calls.length, 7);
	assert.equal(panel.calls.filter(c => c.action === "draw").length, 1);
	assert.equal(panel.row("任务模型", "对话").querySelector(".badge")?.textContent, "测试通过");
});

test("一键测试期间修改配置会停止余下检测并丢弃旧结果", async t => {
	const { panel, release } = await delayed("test");
	stubHttp(t, "post", (_, done) => done(null, { status: 401 }, "{}"));
	panel.expand("任务分配");
	panel.button("一键测试").click();
	await panel.approveBatch();
	panel.type(panel.input("模型供应商", "模型"), "new");
	release();
	await panel.settle();
	assert.deepEqual(panel.calls.filter(c => c.action === "test").map(c => c.body.capability), [undefined]);
	assert.equal(panel.calls.some(c => c.action === "draw"), false);
	assertIdleCheck(panel, "对话");
	assert.equal(panel.button("一键测试").disabled, false);
});

test("多轮对话返回前不显示普通对话的单项结果，修改配置后丢弃整组结果", async t => {
	const panel = await openPanel({ args });
	let finish;
	const requests = stubHttp(t, "post", (_, done, n) => {
		if (n === 1) return done(null, { status: 200 }, '{"choices":[{"message":{"content":"pong"}}]}');
		finish = () => done(null, { status: 200 }, '{"choices":[{"message":{"content":"7319"}}]}');
	});
	panel.cardButton("任务分配", "一键测试").click();
	await panel.approveBatch();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(requests.length, 2);
	assert.equal(panel.row("任务模型", "对话").querySelector(".badge").textContent, "检测中");
	assert.deepEqual(taskResults(panel, "对话"), []);
	panel.type(panel.input("模型供应商", "模型"), "changed");
	finish();
	await panel.settle();
	assertIdleCheck(panel, "对话");
	assert.equal(panel.hasHeroRow("最近测试"), false);
	assert.equal(requests.length, 2);
});

test("上游回显密钥时 Siri、DEBUG 请求结构、历史、模型测试、列表和绘图不泄露明文", async t => {
	surge.reset();
	const secret = "demo-random-credential";
	const privateText = "敏感问题";
	const logs = [];
	t.mock.method(console, "log", (...args) => logs.push(args.join(" ")));
	const reject = (_, done) => done(null, { status: 401 }, JSON.stringify({ error: { message: "invalid " + secret } }));
	stubHttp(t, "post", reject);
	stubHttp(t, "get", reject);
	setInput({ argument: argString({ ...args, RelayKey: secret, LogLevel: "DEBUG" }), body: siriBody([{ type: "text", text: privateText }]) });
	await run();
	assert.equal(readState().last.ok, false);
	assert.match(surge.done[0].response.body, /401/);
	assert.ok(!logs.join("").includes(privateText));
	const outputs = [surge.done, readState(), logs];
	for (const action of ["test", "models", "draw", "state"]) outputs.push(await api(action));
	assert.ok(!JSON.stringify(outputs).includes(secret));
});

test("分组中位数只看成功，调用数包括失败，旧数据不猜次数，清除对话不清统计", async () => {
	const panel = await openPanel({ args, seed: () => {
		for (const ms of [400, 200, 100, 900]) recordRequest({ ok: ms !== 900, feature: "chat", model: "m", ms, metrics: { calls: 2, modelMs: ms - 10, localMs: 10 } });
		for (const ms of [400, 800]) recordRequest({ ok: true, feature: "compose", model: "m", ms });
		recordRequest({ ok: true, kind: "image", model: "img", ms: 1000, metrics: { calls: 3, imageMs: 500, downloadMs: 100 } });
		surge.store.set("SiriLLMSessions", '{"old":{}}');
		surge.store.set("SiriLLMPhotos", '{"old":"data"}');
	} });
	const view = await api("state");
	assert.deepEqual(view.performance.map(x => [x.feature, x.samples, x.medianMs, x.calls, x.counted]), [
		["image", 1, 1000, 3, 1], ["compose", 2, 600, 0, 0], ["chat", 3, 200, 8, 4],
	]);
	assert.doesNotMatch(panel.section("统计数据").textContent, /中位耗时|成功样本|旧记录未统计调用|按最近请求分组/);
	assert.match(panel.section("统计数据").textContent, /平均耗时/);
	assert.match(panel.section("最近请求").textContent, /下载 100 ms/);
	panel.cardButton("维护", "对话记录").click();
	panel.answer("清除");
	await panel.settle();
	assert.equal(surge.store.get("SiriLLMSessions"), "{}");
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
	assert.equal(readState().history.length, 7);
});

test("只带写作格式的请求也使用分配的独立供应商及其实际请求参数", async t => {
	surge.reset();
	const set = {
		CustomIds: "abc", Custom_abc_URL: "https://writing.example/v1",
		Custom_abc_Model: "generic", Custom_abc_Body: '{"model":"special","temperature":0.3}',
		ComposeProvider: "custom:abc",
	};
	await api("save", { set });
	const seen = stubHttp(t, "post", (_, done) => done(null, { status: 200 }, JSON.stringify({ choices: [{ message: { content: "正文@@@" } }] })));
	setInput({ argument: argString(args), body: { ...siriBody([{ type: "text", text: "写作" }]), response_format: { json_schema: { content_property: "body" } } } });
	await run();
	assert.equal(seen[0].url, "https://writing.example/v1/chat/completions");
	const body = JSON.parse(seen[0].body);
	assert.equal(body.model, "special");
	assert.equal(body.temperature, 0.3);
	assert.equal(readState().last.feature, "compose");
	assert.equal(readState().last.model, body.model);
	assert.equal(readState().last.metrics.calls, 1);
	assert.equal((await api("test", { capability: "compose" })).ok, false, "没有真实的建议时不应通过格式检测");
});

test("自定义余额地址和路径须成对、同源。刷新失败保留上次读数和时间", async t => {
	surge.reset();
	const set = {
		Provider: "custom:abc", CustomIds: "abc", Custom_abc_Model: "model",
		Custom_abc_URL: "https://test.example/v1", Custom_abc_BalanceURL: "https://test.example/balance",
	};
	await assert.rejects(api("save", { set }), /一起/);
	assert.deepEqual(readSettings(), {});
	set.Custom_abc_BalancePath = "result.0.left";
	let fail = false;
	stubHttp(t, "get", (_, done) => done(null, { status: fail ? 502 : 200 }, '{"result":[{"left":15}]}'));
	const panel = await openPanel({ seed: () => { surge.store.set("SiriLLMSettings", JSON.stringify(set)); } });
	assert.equal(panel.heroValue("余额"), "15");
	assert.match(panel.heroValue("余额状态"), /刚刚更新/);
	const when = readState().balance.t;
	fail = true;
	panel.button("刷新").click();
	await panel.settle();
	assert.match(panel.heroValue("余额状态"), /刷新失败/);
	assert.equal(panel.heroValue("余额"), "15");
	assert.equal(readState().balance.t, when);
	await assert.rejects(api("save", { set: { Custom_abc_URL: "https://changed.example" } }), /相同/);
	await assert.rejects(api("save", { remove: ["Custom_abc_BalancePath"] }), /一起/);
	assert.deepEqual(readSettings(), set);
});

test("概览和任务分配在确认框展示相同草稿，取消时不请求模型也不实际出图", async () => {
	const panel = await openPanel({ args });
	panel.type(panel.input("模型供应商", "模型"), "draft-a");
	for (const [card, button] of [["任务模型", "测试连接"], ["任务分配", "一键测试"]]) {
		panel.cardButton(card, button).click();
		await panel.settle();
		const content = panel.dialog()?.textContent;
		assert.match(content, /待保存/);
		assert.match(content, /对话.*draft-a.*\n绘图.*img.*\n写作.*draft-a.*\n识图.*draft-a/);
		assert.match(content, /实际图片生成/);
		panel.answer("取消");
		await panel.settle();
		assert.equal(panel.dialog(), null);
		assert.equal(panel.calls.filter(call => ["draw", "test"].includes(call.action)).length, 0);
		assert.ok(panel.barShown());
	}
	assert.deepEqual(surge.calls, []);
});

test("诊断区保留真实失败和分组，询问、搜索与绘图各自统计，不显示未上报的虚构用量", async () => {
	const panel = await openPanel({ args, seed: () => {
		for (const baidu of [true, false]) recordRequest({ ok: true, baidu, feature: "vision", model: "eye", ms: 540, metrics: { mode: { inputTokens: 13 }, calls: 1 } });
		recordRequest({ ok: false, feature: "chat", kind: "image", model: "draw", ms: 997, metrics: { calls: 1, imageCalls: 1, downloadCalls: 1, category: "network_timeout", stage: "download", storage: "photo" } });
		surge.store.set("SiriLLMStorageIssue", JSON.stringify(Date.now()));
	} });
	const card = panel.expand("诊断");
	assert.match(card.textContent, /上次记录失败/);
	assert.match(card.textContent, /视觉搜索.*eye/);
	assert.match(card.textContent, /视觉询问.*eye/);
	assert.match(card.textContent, /生成 1 次.*下载 1 次/);
	assert.match(card.textContent, /成功率 0%/);
	assert.match(card.textContent, /Token：输入 13/);
	assert.doesNotMatch(card.textContent, /Token 未知|已上报用量/);
	assert.match(card.textContent, /下载图片[\s\S]*宿主网络超时/);
	assert.doesNotMatch(card.textContent, /undefined|NaN/);
});

test("另一个面板在确认框打开后更改任务，不能按新的型号或新密钥发起测试", async () => {
	const panel = await openPanel({ args });
	panel.cardButton("任务模型", "测试连接").click();
	assert.match(panel.dialog().textContent, /绘图.*img/);
	await api("save", { set: { RelayURL: "https://other.example/v1", RelayModel: "changed", ImageModel: "another", EnableChat: "0" } });
	await panel.approveBatch();
	await panel.settle();
	assert.deepEqual(surge.calls, []);
	assert.match(panel.toast().textContent, /配置已更改/);
	assert.doesNotMatch(panel.hero().textContent, /测试通过|最近测试/);
});

test("批量首个请求返回前更改已保存密钥，旧回答失效并停止多轮、出图与其他测试", async t => {
	const panel = await openPanel({ args });
	const requests = stubHttp(t, "post", (_, done) => {
		api("save", { set: { RelayKey: "second-account" } }).then(() =>
			done(null, { status: 200 }, '{"choices":[{"message":{"content":"7319"}}]}'));
	});
	panel.button("测试连接").click();
	await panel.approveBatch();
	await panel.settle();
	assert.equal(requests.length, 1);
	assert.equal(panel.calls.filter(({ action }) => action === "test" || action === "draw").length, 1);
	assert.match(panel.toast().textContent, /配置已更改/);
	assert.doesNotMatch(panel.hero().textContent, /测试通过|最近测试/);
});

test("确认框用任务分配里的序号区分同名模型，保留实际请求的型号", async () => {
	const panel = await openPanel({ args: {
		Provider: "custom:abc", ComposeProvider: "custom:def", VisionProvider: "custom:def", CustomIds: "abc,def",
		Custom_abc_URL: "https://one.example/v1", Custom_abc_Model: "same", Custom_abc_Body: '{"model":"actual"}',
		Custom_def_URL: "https://two.example/v1", Custom_def_Model: "same",
	} });
	const chat = panel.value("任务分配", "对话"), compose = panel.value("任务分配", "写作");
	assert.notEqual(chat, compose);
	panel.button("一键测试").click();
	const lines = panel.dialog().textContent.split("\n");
	assert.ok(lines.some(line => line.includes("对话") && line.includes(chat) && line.includes("actual")), lines);
	assert.ok(lines.some(line => line.includes("写作") && line.includes(compose)), lines);
	panel.answer("取消");
	assert.deepEqual(surge.calls, []);
});

test("模型表现只展示已上报用量，保留零值并分开耗时与调用次数", () => {
	const group = { feature: "chat", label: "GPT", model: "m", total: 3, rate: 100, samples: 3, medianMs: 3304.5, counted: 3, calls: 3, usage: {}, failures: {} };
	const empty = groupSummary(group);
	assert.doesNotMatch(empty, /Token|未知|已上报用量/);
	assert.match(empty, /3 次 · 成功率 100% · 耗时中位 3305 ms\n模型调用 3 次/);
	const reported = groupSummary({ ...group, usage: { inputTokens: 13, reasoningTokens: 0 } });
	assert.match(reported, /Token：输入 13 · 思考 0/);
	assert.doesNotMatch(reported, /输出|缓存命中/);
});
