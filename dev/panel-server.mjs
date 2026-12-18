/**
 * 设置面板的本地预览：在电脑上用浏览器看和试面板，不需要手机、不需要 Surge。
 *
 *   npm run dev          然后打开 http://localhost:5191/
 *
 * 直接使用 src/web/web.mjs 和测试环境的内存存储。启动时不预置配置或记录，
 * 不提供服务商模拟接口。测试环境只允许请求本机的 HTTP 地址。
 * 数据只存在内存里，重启就清空。改了样式，刷新页面就能看到，不用重启。
 */
import { statSync } from "node:fs";
import { createServer } from "node:http";
import { surge } from "../test/surge-global.mjs";
import { ENTRY_PATH, OAUTH_HOST } from "../src/core/constants.mjs";
import { run } from "../src/web/web.mjs";

const PORT = Number(process.env.PORT) || 5191;
const ORIGIN = `https://${OAUTH_HOST}`;

// 每次出页面都重新读样式，改了刷新就生效
async function fresh(html) {
	const file = new URL("../src/web/web-style.mjs", import.meta.url);
	const { STYLE } = await import(`${file.href}?v=${statSync(file).mtimeMs}`);
	return html.replace(/(<style[^>]*>)[\s\S]*?<\/style>/, (_, open) => open + STYLE + "</style>");
}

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
		const localHeaders = { ...req.headers };
		if (localHeaders.origin === `http://localhost:${PORT}` || localHeaders.origin === `http://127.0.0.1:${PORT}`) localHeaders.origin = ORIGIN;
		const response = await runScript({ url: ORIGIN + url, method: req.method, headers: localHeaders, body: body || undefined });
		const headers = { ...response.headers };
		if (headers.Location) headers.Location = headers.Location.replace(ORIGIN, "");
		res.writeHead(response.status, headers);
		res.end(String(headers["Content-Type"]).includes("text/html") ? await fresh(response.body) : response.body);
	} catch (error) {
		res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
		res.end(String(error?.stack ?? error));
	}
}).listen(PORT, "127.0.0.1", () => console.log(`设置面板预览：http://localhost:${PORT}/`));
