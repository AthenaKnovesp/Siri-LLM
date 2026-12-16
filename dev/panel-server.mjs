/**
 * 设置面板的本地预览：在电脑上用浏览器看和试面板，不需要手机、不需要 Surge。
 *
 *   npm run dev          然后打开 http://localhost:5191/
 *
 * 做法：把浏览器的请求交给真正的 src/web/web.mjs 脚本处理（假的 Surge 全局环境来自 test/），
 * 模型、画图、模型列表、余额这些服务商接口由一个本地的假服务代答，所以可在本机测试连接、选择模型和预览绘图结果。
 * 数据只存在内存里，重启就清空。改了样式，刷新页面就能看到，不用重启。
 */
import { statSync } from "node:fs";
import { createServer } from "node:http";
import { crc32, deflateSync } from "node:zlib";
import { surge } from "../test/surge-global.mjs";
import { parseArgument, resolveConfig } from "../src/config/config.mjs";
import { configId } from "../src/llm/index.mjs";
import { ENTRY_PATH, OAUTH_HOST } from "../src/core/constants.mjs";
import { PROVIDERS } from "../src/config/providers.mjs";
import { recordPass, recordRequest, recordTest } from "../src/core/state.mjs";
import { run } from "../src/web/web.mjs";
import { argString, startUpstream } from "../test/helpers.mjs";

const PORT = Number(process.env.PORT) || 5191;
const ORIGIN = `https://${OAUTH_HOST}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 每次出页面都重新读样式，改了刷新就生效
async function fresh(html) {
	const file = new URL("../src/web/web-style.mjs", import.meta.url);
	const { STYLE } = await import(`${file.href}?v=${statSync(file).mtimeMs}`);
	return html.replace(/(<style[^>]*>)[\s\S]*?<\/style>/, (_, open) => open + STYLE + "</style>");
}

/** 画一张渐变的 PNG，用来看「测试绘图」的预览 */
function gradientPng(width, height) {
	const rows = [];
	for (let y = 0; y < height; y++) {
		const row = Buffer.alloc(1 + width * 3);
		for (let x = 0; x < width; x++) row.set([90 + Math.floor((x * 100) / width), 140 + Math.floor((y * 80) / height), 220], 1 + x * 3);
		rows.push(row);
	}
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(12 + data.length);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc32(body), 8 + data.length);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2], 8);
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const json = (res, body, status = 200) => {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
};

// 仅用于演示筛选和能力图标，型号、时间、能力均为模拟数据。
const think = ["low", "medium", "high"];
const fast = ["standard", "fast"];
const chat = (id, { vision = true, tools = true, effort = [], speed = [], created } = {}) => ({
	id, created, capabilities: { vision, tools, thinking: effort.length > 0, effort, speed },
});
const image = id => ({ id, output_modalities: ["image"] });
const catalogs = {
	relay: [
		chat("fake-chat-1", { speed: fast, created: 1740787200 }),
		chat("fake-chat-2", { effort: think, speed: fast, created: 1746057600 }),
		chat("fake-reasoner", { vision: false, effort: think }),
		chat("fake-vision-1", { tools: false }),
		chat("fake-vision-2"),
		image("fake-image-1"), image("fake-image-2"),
	],
	openai: [
		chat(PROVIDERS.openai.model, { effort: ["none", ...think], speed: fast }),
		chat("gpt-6.2-sol", { effort: [...think, "xhigh"], speed: fast }),
		chat("gpt-5.1-mini", { vision: false, effort: think, created: 1761955200 }),
		chat("gpt-5.2-mini", { effort: think, speed: fast, created: 1764547200 }),
		chat("gpt-5-nano", { vision: false }),
		chat("gpt-4.1"), chat("gpt-4.1-mini"),
		image("gpt-image-1"), image(PROVIDERS.openai.image.model),
	],
	claude: [
		chat(PROVIDERS.claude.model, { effort: think }),
		chat("claude-sonnet-4-5", { created: 1759276800 }),
		chat("claude-sonnet-4-6", { effort: think, created: 1772323200 }),
		chat("claude-opus-4-6", { effort: [...think, "max"], speed: fast }),
		chat("claude-haiku-4-5"),
	],
	gemini: [
		chat(PROVIDERS.gemini.model, { effort: think }),
		chat("gemini-2.5-flash-lite"), chat("gemini-2.5-pro", { effort: think }),
		chat("gemini-3.1-pro", { effort: think }), image(PROVIDERS.gemini.image.model),
	],
	grok: [
		chat(PROVIDERS.grok.model, { effort: think }), chat("grok-4.5", { effort: think }),
		chat("grok-3-mini", { vision: false }), image(PROVIDERS.grok.image.model),
	],
	deepseek: [
		chat(PROVIDERS.deepseek.model, { effort: ["none", "low", "high"] }),
		chat("deepseek-v4-pro", { vision: false, effort: ["none", "high", "max"] }),
		chat("deepseek-chat", { vision: false }), chat("deepseek-reasoner", { vision: false, tools: false, effort: ["high"] }),
	],
};

// 与 capability.mjs 的内置写作和识图样本配套，按请求内容匹配，切换任务供应商后也能检测。
function sampleReply(messages) {
	const content = messages.at(-1).content;
	const text = Array.isArray(content) ? content.find(part => part.text)?.text : content;
	if (text === "写一句周末问候。") return "祝你周末愉快！\n@@@\n更简短\n更正式\n更活泼";
	if (text === "只回答图片的主要颜色。" && Array.isArray(content) && content.some(part => part.image_url || part.type === "image")) return "红色";
}

/** 假的服务商：对话、画图、模型列表、余额 */
const provider = await startUpstream(async (req, res) => {
	await sleep(Number(process.env.DELAY) || 700);
	const { pathname: path, searchParams } = new URL(req.url, provider.url);
	if (path.endsWith("/models")) return json(res, { data: catalogs[searchParams.get("provider") || "relay"] });
	if (path.endsWith("/chat/completions")) {
		const system = req.body.messages.find(message => message.role === "system")?.content ?? "";
		const user = req.body.messages.filter(message => message.role === "user").at(-1)?.content ?? "";
		const content = sampleReply(req.body.messages) ?? `这是模拟模型的回答。\n你问的是：${user}\n系统提示词一共 ${system.length} 个字。`;
		return json(res, { choices: [{ message: { content } }] });
	}
	if (path.endsWith("/images/generations")) return json(res, { data: [{ b64_json: gradientPng(320, 200).toString("base64") }] });
	if (path.endsWith("/responses")) return json(res, { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: sampleReply(req.body.input) ?? "这是模拟模型的回答。" }] }] });
	if (path.endsWith("/messages")) return json(res, { content: [{ type: "text", text: sampleReply(req.body.messages) ?? "这是模拟模型的回答。" }] });
	if (path.endsWith(":generateContent")) return json(res, { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: gradientPng(320, 200).toString("base64") } }] } }] });
	if (path === "/user/balance") return json(res, { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "88.80" }] });
	json(res, { error: { message: `假服务没有 ${path}` } }, 404);
});
// 仅将官方地址改写到本机模拟服务，其他外网地址仍由测试环境拦截。
const official = Object.entries(PROVIDERS).filter(([, item]) => item.baseURL);
const origins = new Map(official.map(([id, item]) => [new URL(item.baseURL).origin, id]));
surge.route = url => {
	const { origin, pathname } = new URL(url);
	const id = origins.get(origin);
	return id ? `${provider.url}${pathname}?provider=${id}` : url;
};

/** 模块参数：相当于用户在 Surge 里填的。选「中转」就是本地假服务 */
const ARGUMENT = argString({
	Provider: "relay",
	RelayURL: `${provider.url}/v1`,
	RelayKey: "sk-dev-1234567890abcdef",
	RelayModel: "fake-chat-1",
	...Object.fromEntries(official.map(([id, item]) => [item.arg + "Key", `sk-demo-${id}-1234567890abcdef`])),
	ComposeProvider: "claude",
	VisionProvider: "gemini",
	ImageProvider: "grok",
	LogLevel: "INFO",
});

/**
 * 预置各任务的请求和连接测试记录。
 * 记录的时间是现在往前推的，所以先把 Date.now 临时改一下再还原。
 */
const realNow = Date.now;
const args = parseArgument(ARGUMENT);
const cfg = resolveConfig(args);
const sample = cfg => ({ provider: cfg.provider, label: cfg.label, model: cfg.model, kind: "text", configId: configId(cfg) });
const base = sample(cfg);
const ago = (minutes, write) => {
	Date.now = () => realNow() - minutes * 60_000;
	write();
};
ago(95, () => recordRequest({ ...base, feature: "chat", ok: true, ms: 2300, chars: 168 }));
ago(80, () => recordRequest({ ...sample(resolveConfig(args, "compose")), feature: "compose", ok: true, ms: 3100, chars: 312 }));
ago(60, () => recordRequest({ ...sample(resolveConfig(args, "vision")), feature: "vision", ok: true, ms: 4200, chars: 96 }));
ago(45, () => recordRequest({ provider: cfg.image.provider, label: cfg.image.label, model: cfg.image.model, feature: "chat", kind: "image", ok: true, ms: 8600, chars: 0 }));
ago(30, () => recordRequest({ ...base, feature: "vision", ok: false, ms: 1100, chars: 0, error: "上游返回 429：请求太频繁，请稍后再试" }));
ago(20, () => recordPass("vision"));
ago(5, () => recordRequest({ ...base, feature: "chat", ok: true, ms: 1800, chars: 54 }));
for (const Provider of [args.ComposeProvider, args.VisionProvider, args.ImageProvider, args.Provider]) {
	const account = resolveConfig({ ...args, Provider });
	ago(2, () => recordTest({ ...sample(account), connectionId: configId(account, { connectionOnly: true }), ok: true, ms: 1200 }));
}
Date.now = realNow;

/** Surge 一次只会给脚本一个请求；这里排队处理，避免共用的全局变量串台 */
let queue = Promise.resolve();

/**
 * 把一个请求交给面板脚本，返回脚本给出的响应。
 * @param {{url:string,method:string,headers:object,body?:string}} request 请求
 * @returns {Promise<{status:number,headers:object,body:string}>} 响应
 */
function runScript(request) {
	const job = queue.then(async () => {
		surge.done.length = 0;
		globalThis.$request = request;
		globalThis.$argument = ARGUMENT;
		await run();
		return surge.done.at(-1).response;
	});
	queue = job.catch(() => {});
	return job;
}

createServer(async (req, res) => {
	try {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks).toString();
		// 打开 / 相当于在 iOS 设置里点了「反馈与申诉」
		const url = req.url === "/" ? ENTRY_PATH : req.url;
		const response = await runScript({ url: ORIGIN + url, method: req.method, headers: req.headers, body: body || undefined });
		const headers = { ...response.headers };
		if (headers.Location) headers.Location = headers.Location.replace(ORIGIN, "");
		res.writeHead(response.status, headers);
		res.end(String(headers["Content-Type"]).includes("text/html") ? await fresh(response.body) : response.body);
	} catch (error) {
		res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
		res.end(String(error?.stack ?? error));
	}
}).listen(PORT, () => console.log(`设置面板预览：http://localhost:${PORT}/`));
