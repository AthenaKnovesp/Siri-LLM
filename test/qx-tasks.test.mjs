import assert from "node:assert/strict";
import { test } from "node:test";
import { joinDeltas, parseFrames, siriBody } from "./helpers.mjs";
import { answer, cases, completed, device, draw, generate, jpeg, json, message, responses, stream, token } from "./qx-device.mjs";

const failures = [
	["timeout", () => { throw { error: "timeout" }; }, "network_timeout"],
	["EOF", () => { throw { error: "EOF" }; }, "network"],
	["503", () => json({ error: { code: "subscription_sharing_usage_unavailable" } }, 503), "http"],
	["403", () => json({ error: { code: "subscription_sharing_user_not_eligible" } }, 403), "http"],
	["工具拒绝", () => json({ error: { message: "unsupported tools", param: "tools" } }, 400), "http"],
	["拒绝", () => completed({ type: "message", content: [{ type: "refusal", refusal: "无法满足请求" }] }, draw), "refused"],
	["截断", () => stream({ type: "response.incomplete", response: { status: "incomplete", output: [draw] } }), "truncated"],
	["未结束", () => stream({ type: "response.output_text.delta", delta: "部分正文" }, { type: "response.output_item.done", item: draw }), "interrupted"],
];

for (const task of cases) {
	test("QX ChatGPT " + task.label + "：分配后首用、再次、切模型与账号、临期和长期闲置", async () => {
		const { assign, invoke, url, idle } = await device(task);
		const first = await invoke({ url });
		const again = await invoke({ url });
		assert.equal(first.input.length, task.follow ? 3 : 1);
		assert.equal(again.input.length, task.follow ? 5 : 1);
		assert.equal(JSON.stringify(first.input).includes(jpeg), !!task.photo);
		if (!task.search) assert.ok(again.url);
		await assign("a", "gpt-second");
		const same = await invoke({ url: again.url, input: task.revise });
		assert.equal(same.input.length, task.search ? 1 : again.input.length + 2);
		assert.equal(JSON.stringify(same.input).includes(jpeg), !!task.photo);
		await assign("b", "gpt-second");
		const other = await invoke({ url: same.url });
		assert.equal(other.input.length, 1);
		if (!task.search) assert.equal(other.metrics.context, "identity");
		if (task.follow) assert.ok(!JSON.stringify(other.input).includes(jpeg));
		idle(56);
		const renewed = await invoke({ url: other.url, input: task.revise, renew: true });
		assert.equal(renewed.input.length, task.search ? 1 : 3);
		idle(120);
		const expired = await invoke({ url: renewed.url, renew: true });
		assert.equal(expired.input.length, 1);
		if (!task.search) assert.equal(expired.metrics.context, "expired");
	});

	test("QX ChatGPT " + task.label + "：超时、断线、503、拒绝与不完整回复均只推理一次，不生成图片或写入历史", async () => {
		const { qx, invoke, url } = await device(task);
		for (const [name, fault, category] of failures) {
			const before = qx.store.get("SiriLLMSessions");
			const { metrics } = await invoke({ url, fault });
			assert.equal(metrics.category, category, name);
			assert.equal(metrics.stage, category.startsWith("network") ? "network" : "response", name);
			assert.equal(qx.store.get("SiriLLMSessions"), before, name);
			if (name === "timeout") await invoke({ url });
		}
	});

	test("QX ChatGPT " + task.label + "：无效配置和损坏请求本机停止，明确关闭后只放行有效请求", async () => {
		const { qx, dispatch, url, post } = await device(task);
		const before = qx.store.get("SiriLLMSessions");
		const settings = qx.store.get("SiriLLMSettings");
		qx.store.set("SiriLLMSettings", JSON.stringify({ ...JSON.parse(settings), OpenAIAccountId: "c".repeat(32) }));
		const invalid = await dispatch({ url });
		assert.equal(invalid.last.ok, false);
		assert.equal(invalid.last.metrics.stage, "config");
		assert.equal(qx.calls.length, 0);
		qx.store.set("SiriLLMSettings", settings);
		const damaged = async () => {
			const { last } = await dispatch({ url, malformed: true });
			assert.equal(last.ok, false);
			assert.equal(last.metrics.category, "format");
			assert.equal(qx.calls.length, 0);
		};
		await damaged();
		const key = { compose: "EnableCompose", vision: "EnableVision" }[task.feature] ?? "EnableChat";
		assert.equal((await post("save", { set: { [key]: "0" } })).ok, true);
		await damaged();
		qx.globals.$task.fetch = async request => {
			qx.calls.push(request);
			return { statusCode: 200, headers: {}, body: "原站回应" };
		};
		const { last, out, endpoint, body } = await dispatch({ url });
		assert.equal(last.pass, true);
		assert.equal(last.feature, task.feature ?? "chat");
		assert.equal(!!last.baidu, !!task.search);
		assert.equal(out.body, "原站回应");
		assert.deepEqual(qx.calls.map(call => [call.url, call.body]), [[endpoint, body]]);
		assert.equal(qx.store.get("SiriLLMSessions"), before);
	});

	test("QX ChatGPT " + task.label + "：敏感回显不交付，存储拒写不重新推理或放行", async () => {
		const { qx, dispatch, url, logs } = await device(task);
		const before = qx.store.get("SiriLLMSessions");
		const secrets = ["a-access-0", "a-refresh-0", ...(task.draw ? ["images-only"] : [])];
		for (const secret of secrets) {
			const echo = task.draw ? { ...draw, arguments: JSON.stringify({ prompt: secret, caption: answer }) } : message(secret);
			const { out, last } = await dispatch({ url, fault: () => completed(echo) });
			assert.equal(last.ok, false);
			assert.match(last.error, /认证信息/);
			assert.deepEqual(qx.calls.map(call => call.url), [responses]);
			const visible = [out, qx.notifications, logs, qx.store.get("SiriLLM"), qx.store.get("SiriLLMSearchCards")];
			assert.ok(!JSON.stringify(visible).includes(secret));
			assert.equal(qx.store.get("SiriLLMSessions"), before);
		}
		const blocked = task.search ? /^SiriLLMSearchCards$/ : task.draw ? /^SiriLLMImage_/ : /^SiriLLMSessions$/;
		const write = qx.globals.$prefs.setValueForKey;
		qx.globals.$prefs.setValueForKey = (value, name) => blocked.test(name) ? false : write(value, name);
		const { out, last } = await dispatch({ url });
		assert.deepEqual(qx.calls.map(call => call.url), task.draw ? [responses, generate] : [responses]);
		assert.equal(qx.store.get("SiriLLMSessions"), before);
		if (task.draw || task.search) {
			assert.equal(last.ok, false);
			assert.equal(last.metrics.stage, "delivery");
			assert.equal(last.metrics.category, "storage");
			if (task.draw) assert.doesNotMatch(out.body, /images\[\]\.added/);
			else assert.equal(out.status, "HTTP/1.1 500 Internal Server Error");
		} else {
			assert.equal(last.ok, true);
			assert.equal(last.metrics.storage, "session");
			const data = joinDeltas(parseFrames(out.body)).json;
			assert.equal(data.content ?? data.body, answer);
		}
	});
}

for (const task of cases.filter(task => task.feature === "compose" || task.feature === "vision" && !task.search)) {
	test("QX ChatGPT " + task.label + "：带回完整历史时只补一份上下文，沿用会话并完成响应", async () => {
		const { qx, invoke, dispatch, post, assign } = await device(task);
		const vision = task.feature === "vision";
		const prompt = vision ? "只说颜色" : "用短标题";
		const saved = await post("save", { set: { SystemPrompt: "普通对话", VisionPrompt: "只说颜色", ComposePrompt: "用短标题" } });
		assert.ok(saved.ok, saved.error);
		const initial = structuredClone(task.body);
		if (vision) initial.input[0].message.content.push({ type: "text", text: "主体是什么" });
		const first = await invoke({ input: initial });
		if (vision) assert.deepEqual(first.input[0].content, [
			{ type: "input_image", image_url: "data:image/jpeg;base64," + jpeg }, { type: "input_text", text: "主体是什么" },
		]);
		const reply = vision ? { content: answer } : { body: answer, refinements: ["改成红色", "增加细节", "扩写成段落"] };
		const previous = { type: "message", message: { role: "assistant", content: [{ type: "text", text: JSON.stringify(reply) }] } };
		const input = { ...task.revise, input: [...initial.input, previous, ...task.revise.input] };
		const result = vision ? "浅蓝色。边缘较深。" : JSON.stringify({ body: "蓝杯", refinements: ["改成红色", "改成红色"] });
		const { out, last } = await dispatch({ url: first.url, input, fault: () => completed(message(result)) });
		assert.ok(last.ok, last.error);
		assert.deepEqual(qx.calls.map(call => call.url), [responses]);
		const wire = JSON.parse(qx.calls[0].body);
		assert.ok(wire.instructions.startsWith(prompt));
		assert.equal(wire.model, "gpt-first");
		assert.deepEqual(wire.input, [
			...first.input, { role: "assistant", content: [{ type: "output_text", text: answer }] },
			{ role: "user", content: [{ type: "input_text", text: task.revise.input[0].message.content[0].text }] },
		]);
		const frames = parseFrames(out.body);
		assert.equal(frames[0].event, "session.response.created");
		assert.deepEqual(frames.slice(-3).map(frame => frame.event), ["session.response.choices[].completed", "session.response.choices[].done", "session.response.done"]);
		const done = frames.at(-1).data["session.response.done"];
		assert.equal(done.session_id, first.url.split("/").at(-2));
		assert.equal(done.model, vision ? "qwenapp-apple-vqa-siri" : "qwenapp-apple-tqa");
		assert.equal(done.choices[0].status, "completed");
		const { raw, json } = joinDeltas(frames);
		assert.equal(done.choices[0].output[0].message.content[0].text.value, raw);
		assert.deepEqual(json, vision ? { content: result, summary: "浅蓝色", suggestions: ["", "", ""] }
			: { body: "蓝杯", refinements: ["改成红色", "改成更简短的版本", "换成更正式的语气"] });
		await assign("b", "gpt-second");
		const other = await invoke({ url: first.url, input });
		assert.deepEqual(other.input, wire.input.slice(-1), "换账号后不发送旧图或旧文稿");
	});
}

test("QX ChatGPT 视觉搜索：预览与详情独立，旧链接过期不影响新卡片，也不再访问上游", async () => {
	const { qx, dispatch, idle, run } = await device(cases.find(task => task.search));
	const search = async () => {
		const { out } = await dispatch();
		assert.deepEqual(qx.calls.map(call => call.url), [responses]);
		const { result } = JSON.parse(out.body);
		const [guess] = result.guessword_res;
		const [item] = result.res_data.res_items;
		assert.equal(guess.img_url, item.thumburl);
		assert.equal(guess.word_search_url, item.detail_page);
		assert.notEqual(item.thumburl.split("/").pop().slice(0, -4), item.detail_page.split("/").pop());
		return item;
	};
	const old = await search();
	idle(1);
	const current = await search();
	idle(59);
	assert.equal((await run("account", old.detail_page)).status, "HTTP/1.1 404 Not Found");
	assert.equal((await run("image", old.thumburl)).status, "HTTP/1.1 404 Not Found");
	assert.match((await run("account", current.detail_page)).body, /杯口朝上/);
	assert.equal(Buffer.from((await run("image", current.thumburl)).bodyBytes).toString("base64"), jpeg);
	assert.deepEqual(qx.calls.map(call => call.url), [responses]);
});

test("QX 绘图询问即使收到完整工具调用也不出图，明确要求出图时只生成一次", async () => {
	const { qx, dispatch, invoke } = await device(cases.find(task => task.draw));
	const first = await invoke();
	for (const text of [
		"把背景改成雪山要等多久", "生成一张图片需要一分钟吗", "生成图片要等半小时吗", "出图能在十秒内完成吗",
		"画图要花点数吗", "绘图还有几张", "画一幅画会扣额度吗", "绘图有尺寸要求吗", "画一只猫有次数限制吗",
		"绘图一次可以出几张", "绘图最大支持多大分辨率", "画图是不是免费的", "画图需要消耗 token 吗",
		"Draw a cat, how long will it take?", "Generate an image, what is the daily limit?", "Generate an image: is this free?",
	]) {
		const { last } = await dispatch({ input: siriBody(text), url: first.url });
		assert.deepEqual(qx.calls.map(call => call.url), [responses], text);
		assert.equal(last.metrics.category, "tools", text);
	}
	for (const text of ["画一张大家在排队等车的插画", "画一个积分商城的 logo", "画一张有尺寸标注的家具图", "画一张价格表"]) {
		await dispatch({ input: siriBody(text) });
		assert.deepEqual(qx.calls.map(call => call.url), [responses, generate], text);
	}
});

test("QX 原生请求沿用默认策略，指定策略与测试一致，成功和宿主错误均清掉脚本计时器", async () => {
	const { qx, dispatch, post } = await device(cases[0]);
	const pending = new Set();
	qx.globals.setTimeout = (callback, ms) => {
		pending.add(ms);
		return ms;
	};
	qx.globals.clearTimeout = handle => pending.delete(handle);
	const first = await dispatch();
	assert.ok(first.last.ok);
	const request = qx.calls[0];
	assert.equal(request.timeout, 30_000);
	assert.equal(request.opts.redirection, false);
	assert.ok(!("policy" in request.opts));
	assert.equal(pending.size, 0);
	const policy = "选定线路";
	await post("save", { set: { Policy: policy } });
	qx.calls.length = 0;
	await post("test", {});
	const check = qx.calls[0];
	const { last } = await dispatch({ fault: () => { throw { error: "timeout" }; } });
	assert.deepEqual(qx.calls.map(call => call.url), [responses]);
	for (const call of [check, qx.calls[0]]) {
		assert.equal(call.opts.policy, policy);
		assert.equal(call.timeout, 30_000);
		assert.equal(call.headers.Accept, "text/event-stream");
		assert.equal(call.opts.redirection, false);
	}
	assert.equal(last.metrics.category, "network_timeout");
	assert.equal(last.metrics.policy, true);
	assert.equal(pending.size, 0);
});

test("QX 本机等待用尽后不再追加调用，迟到的成功响应也不能二次交付", async () => {
	const { qx, dispatch } = await device(cases[0]);
	let finish, duration, cleared;
	qx.globals.setTimeout = (callback, ms) => {
		duration = ms;
		queueMicrotask(callback);
		return 0;
	};
	qx.globals.clearTimeout = handle => { cleared = handle; };
	const { last } = await dispatch({ fault: () => new Promise(resolve => { finish = resolve; }) });
	assert.equal(cleared, 0);
	assert.equal(duration, 30_000);
	assert.deepEqual([last.ok, last.metrics.stage, last.metrics.category], [false, "network", "script_timeout"]);
	finish(completed(message("迟到的回答")));
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(qx.calls.length, 1);
	assert.equal(qx.done.length, 1);
	assert.equal(qx.store.has("SiriLLMSessions"), false);
	assert.doesNotMatch(JSON.stringify([...qx.store]), /迟到的回答/);
});

test("QX 续期超时与推理超时分开记，保留登录且没有额外的本机回环", async () => {
	const { qx, dispatch, idle } = await device(cases[0]);
	idle(56);
	const original = qx.store.get("SiriLLMOAuthAccounts");
	qx.globals.$task.fetch = async request => {
		qx.calls.push(request);
		throw { error: "request timed out" };
	};
	const { last } = await dispatch();
	assert.deepEqual(qx.calls.map(call => call.url), [token]);
	assert.deepEqual([last.ok, last.metrics.calls, last.metrics.stage, last.metrics.category], [false, 0, "auth", "auth_timeout"]);
	assert.equal(qx.store.get("SiriLLMOAuthAccounts"), original);
});

test("QX 从入口扣除读配置耗时，剩余不足一秒不再推理，恰好到期不保存回答", async () => {
	const { qx, dispatch, idle } = await device(cases[0]);
	const read = qx.globals.$prefs.valueForKey;
	let cost = 29_501;
	qx.globals.$prefs.valueForKey = key => {
		if (key === "SiriLLMSettings") idle(cost / 60_000);
		return read(key);
	};
	const stopped = await dispatch();
	assert.equal(stopped.last.metrics.category, "script_timeout");
	assert.equal(qx.calls.length, 0);
	cost = 4_600;
	const late = await dispatch({ fault: () => {
		idle(25_400 / 60_000);
		return completed(message(answer));
	} });
	assert.equal(qx.calls[0].timeout, 25_000);
	assert.deepEqual([late.last.ok, late.last.metrics.configMs, late.last.metrics.networkMs, late.last.metrics.category], [false, cost, 25_400, "script_timeout"]);
	assert.equal(qx.store.has("SiriLLMSessions"), false);
});

test("QX 宿主交付抛出异常时不重入 $done、不向原服务转发或输出宿主原文", async () => {
	const { qx, dispatch, logs } = await device(cases[0]);
	const deliver = qx.globals.$done;
	let count = 0;
	qx.globals.$done = data => {
		count++;
		deliver(data);
		throw new Error("private-response");
	};
	await dispatch();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(count, 1);
	assert.deepEqual(qx.calls.map(call => call.url), [responses]);
	assert.doesNotMatch(JSON.stringify(logs), /private-response/);
});
