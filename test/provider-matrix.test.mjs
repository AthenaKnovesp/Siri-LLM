import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { TEMPLATES } from "../src/config/custom.mjs";
import { PROVIDERS } from "../src/config/providers.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { loadArgs } from "../src/config/settings.mjs";
import { SIRI_HOST } from "../src/core/constants.mjs";
import { run } from "../src/siri/main.mjs";
import { joinDeltas, parseFrames, siriBody, stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";

const CARD = "模型供应商";
const KEY = "fake-provider-key";
const brands = Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: p.label, url: p.baseURL, model: p.model, format: p.format, builtin: true }));
const paths = { openai: "/chat/completions", anthropic: "/messages", responses: "/responses" };
const chatReply = { choices: [{ message: { content: "pong" } }] };
const answers = {
	openai: chatReply,
	azure: chatReply,
	anthropic: { content: [{ type: "text", text: "pong" }] },
	responses: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }] },
};
const failures = [
	{ status: 401, body: '{"error":{"message":"Invalid API key"}}', expected: /401/ },
	{ status: 429, body: '{"error":{"message":"Rate limit exceeded"}}', expected: /429/ },
	{ status: 200, body: "<html>Bad Gateway</html>", expected: /JSON/ },
];

async function ask(text, session) {
	const body = siriBody([{ type: "text", text }]);
	if (session) body.previous_choice_id = "choice_x";
	setInput({ body, url: session ? `https://${SIRI_HOST}/v1/sessions/${session}/responses` : undefined });
	await run();
	const frames = parseFrames(surge.done.at(-1).response.body);
	assert.equal(joinDeltas(frames).json.content, "pong");
	return frames[0].data["session.created"]?.id;
}

function checkAuth(headers, format, id, local) {
	if (format === "anthropic") assert.equal(headers["anthropic-version"], "2023-06-01");
	assert.equal(headers["x-api-key"], format === "anthropic" ? KEY : undefined);
	assert.equal(headers["api-key"], format === "azure" ? KEY : undefined);
	const bearer = !local && id !== "claude" && format !== "azure";
	assert.equal(headers.Authorization, bearer ? "Bearer " + KEY : undefined);
}

// 只替换上游 HTTP。每个入口使用独立存储，从面板添加配置，保存后用 Siri 脚本重读并追问。
for (const { id, name, builtin, group, format, url, model } of [...brands, ...TEMPLATES]) {
	test(`添加服务商 → 测试连接 → 分配任务 → Siri 追问：${name}（${format}）`, async t => {
		const azure = format === "azure";
		const local = group === "本机";
		const base = url || (azure ? "https://example.openai.azure.com" : local ? "http://192.168.1.2:1234/v1" : "https://relay.test/v1");
		const selected = model || "chat-" + id;
		const catalog = id === "gemini" ? { models: [{ name: "models/" + selected }] } : { data: [{ id: selected }] };
		const gets = stubHttp(t, "get", (_, done) => done(null, { status: 200 }, JSON.stringify(catalog)));
		const success = { status: 200, body: JSON.stringify(answers[format]), expected: /pong/ };
		const posts = stubHttp(t, "post", (_, done, count) => {
			const { status, body } = failures[count - 1] ?? success;
			done(null, { status }, body);
		});

		const panel = await openPanel();
		panel.cardButton(CARD, "添加服务商").click();
		if (builtin) panel.button(name).click();
		else panel.pickTemplate(name);
		await panel.settle();
		if (!url) panel.type(panel.input(CARD, "地址"), base);
		if (!local) panel.type(panel.input(CARD, "密钥"), KEY);
		if (azure) panel.type(panel.input(CARD, "部署名"), selected);
		else {
			panel.cardButton(CARD, "选择").click();
			await panel.settle();
			panel.button(selected).click();
			await panel.settle();
		}
		assert.equal(gets.length, azure ? 0 : 1);
		if (id === "gemini") {
			assert.equal(gets[0].url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=500");
			assert.equal(gets[0].headers["x-goog-api-key"], KEY);
			assert.equal(gets[0].headers.Authorization, undefined);
		} else if (!azure) {
			assert.equal(gets[0].url, base + (format === "anthropic" ? "/models?limit=1000" : "/models"));
			checkAuth(gets[0].headers, format, id, local);
		}

		const provider = panel.select(CARD, "供应商").value;
		for (const attempt of [...failures, success]) {
			panel.cardButton(CARD, "测试连接").click();
			await panel.settle();
			const result = panel.section(CARD).querySelector(".result");
			assert.equal(result.hasClass("good"), attempt === success, result.textContent);
			assert.match(result.textContent, attempt.expected);
		}
		panel.button("完成").click();
		panel.expand("任务分配");
		const chat = panel.select("任务分配", "对话");
		assert.ok(chat.children.some(option => option.value === provider));
		panel.choose(chat, provider);
		panel.button("保存").click();
		await panel.settle();
		assert.equal(panel.barShown(), false, panel.toast()?.textContent);
		const cfg = resolveConfig(loadArgs());
		assert.deepEqual([cfg.provider, cfg.format, cfg.model], [provider, format, selected]);

		const session = await ask("第一问");
		assert.ok(session);
		await ask("第二问", session);
		assert.equal(posts.length, failures.length + 3);
		const path = azure ? `/openai/deployments/${selected}/chat/completions?api-version=2024-10-21` : paths[format];
		for (const req of posts) {
			assert.equal(req.url, base + path);
			checkAuth(req.headers, format, id, local);
			assert.equal(JSON.parse(req.body).model, selected);
		}
		const last = JSON.parse(posts.at(-1).body);
		const history = format === "responses" ? last.input : last.messages;
		assert.deepEqual(history.slice(-3).map(m => [m.role, typeof m.content === "string" ? m.content : m.content[0].text]), [
			["user", "第一问"], ["assistant", "pong"], ["user", "第二问"],
		]);
	});
}
