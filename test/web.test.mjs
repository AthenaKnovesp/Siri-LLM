import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { surge } from "./surge-global.mjs";
import { putSecret } from "./vault-fixtures.mjs";
import { ENTRY_PATH, OAUTH_HOST, PANEL_PATH, PATTERNS } from "../src/core/constants.mjs";
import { readSettings } from "../src/config/settings.mjs";
import { saveSearchCard } from "../src/siri/session.mjs";
import { route, run } from "../src/web/web.mjs";
import { TOKEN_TTL } from "../src/security/web-auth.mjs";
import { WRITE_FAILED } from "../src/security/vault.mjs";
import { argString, startFakeProvider } from "./helpers.mjs";

const ORIGIN = `https://${OAUTH_HOST}`;
const TOKEN_KEY = "SiriLLMPanelToken";
let entryLocation = "";

/**
 * 模拟 Surge 把一次请求交给面板脚本，返回脚本给出的响应。
 * @param {string} path 路径（带查询）
 * @param {{method?:string,headers?:object,body?:string,argument?:string}} [options] 请求方法、请求头、请求体、模块参数
 * @returns {Promise<{status:number,headers:Record<string,string>,body:string}>} 响应
 */
async function call(path, { method = "GET", headers = {}, body, argument = "" } = {}) {
	surge.done.length = 0;
	globalThis.$request = { url: `${ORIGIN}${path}`, method, headers, body };
	globalThis.$argument = argument;
	await run();
	assert.equal(surge.done.length, 1, "每次只调用一次 $done");
	const { response } = surge.done[0];
	if (response.headers?.Location) entryLocation = response.headers.Location;
	return response;
}

// 入口跳转到的面板地址和里面的令牌
const panelUrl = () => new URL(entryLocation);
const tokenOf = () => panelUrl().searchParams.get("t");
/** 像面板页面一样调用接口（同站、带令牌） */
const post = (token, action, body = {}, { headers = {}, argument } = {}) =>
	call(`${PANEL_PATH}api/${action}`, { method: "POST", headers: { "x-siri-token": token, "sec-fetch-site": "same-origin", ...headers }, body: JSON.stringify(body), argument });

test("route：入口、面板页（带令牌）、接口（带操作名）、其余都是 missing", () => {
	const cases = [
		[`${ORIGIN}${ENTRY_PATH}`, { kind: "entry" }],
		[`${ORIGIN}${ENTRY_PATH}?lang=zh&x=1`, { kind: "entry" }],
		[`${ORIGIN}${PANEL_PATH}`, { kind: "page", token: "" }],
		[`${ORIGIN}${PANEL_PATH}?t=0a1b2c`, { kind: "page", token: "0a1b2c" }],
		[`${ORIGIN}${PANEL_PATH}?x=1&t=ff00&y=2`, { kind: "page", token: "ff00" }],
		[`${ORIGIN}${PANEL_PATH}?t=XYZ`, { kind: "page", token: "" }],
		[`${ORIGIN}${PANEL_PATH}?t=0a1b#t=ffff`, { kind: "page", token: "0a1b" }],
		[`${ORIGIN}${PANEL_PATH}?not=ffff`, { kind: "page", token: "" }],
		[`${ORIGIN}${PANEL_PATH}api/state`, { kind: "api", action: "state" }],
		[`${ORIGIN}${PANEL_PATH}api/state?x=1`, { kind: "api", action: "state" }],
		[`${ORIGIN}${PANEL_PATH}api/clear-stats`, { kind: "api", action: "clear-stats" }],
		[`${ORIGIN}${PANEL_PATH}api/`, { kind: "api", action: "" }],
		[`${ORIGIN}${PANEL_PATH}api/a/b`, { kind: "api", action: "a/b" }],
		[`${ORIGIN}${ENTRY_PATH}/`, { kind: "missing" }],
		[`${ORIGIN}${ENTRY_PATH}x`, { kind: "missing" }],
		[`${ORIGIN}/gateway/oauth2/me`, { kind: "missing" }],
		[`${ORIGIN}/siri-llm`, { kind: "missing" }],
		[`${ORIGIN}${PANEL_PATH}other`, { kind: "missing" }],
		[`${ORIGIN}${PANEL_PATH}apix/state`, { kind: "missing" }],
		[`${ORIGIN}/`, { kind: "missing" }],
		["http://oauth2-open.qianwen.com/siri-llm/", { kind: "missing" }],
		["", { kind: "missing" }],
		["not a url", { kind: "missing" }],
	];
	for (const [url, expected] of cases) assert.deepEqual(route(url), expected, url);
});

test("模块的拦截规则放行的地址，路由都认得：路由认得的地址一定会被模块转发给脚本", () => {
	const pages = new RegExp(PATTERNS.account);
	const api = new RegExp(PATTERNS.web);
	for (const url of [`${ORIGIN}${ENTRY_PATH}`, `${ORIGIN}${ENTRY_PATH}?a=1`, `${ORIGIN}${PANEL_PATH}`, `${ORIGIN}${PANEL_PATH}?t=ab`, `${ORIGIN}${PANEL_PATH}api/state`, `${ORIGIN}${PANEL_PATH}api/a/b`]) {
		const isApi = route(url).kind === "api";
		assert.equal(pages.test(url), !isApi, url);
		assert.equal(api.test(url), isApi, url);
		assert.notEqual(route(url).kind, "missing", url);
	}
	// 不该拦的地址：千问自己的接口
	for (const url of [`${ORIGIN}/gateway/oauth2/me`, `${ORIGIN}/gateway/oauth/token`, `${ORIGIN}${ENTRY_PATH}/x`, `${ORIGIN}/siri-llm`, "https://prod-yabuli.qianwen.com/siri-llm/", `http://${OAUTH_HOST}${ENTRY_PATH}`]) {
		assert.ok(!api.test(url), `规则不该放行 ${url}`);
		assert.equal(pages.test(url), url === `${ORIGIN}/gateway/oauth2/me`, url);
	}
});

test("入口（iOS 设置里点「反馈与申诉」）：302 直接跳到带令牌的面板地址，响应不缓存，不弹通知", async () => {
	surge.reset();
	const response = await call(`${ENTRY_PATH}?lang=zh`);
	assert.equal(response.status, 302);
	assert.equal(response.headers["Cache-Control"], "no-store");
	assert.equal(response.body, "");
	const url = panelUrl();
	assert.equal(`${url.origin}${url.pathname}`, `${ORIGIN}${PANEL_PATH}`);
	assert.match(tokenOf(), /^[0-9a-f]{32}$/);
	assert.deepEqual([...url.searchParams.keys()], ["t"]);
	assert.deepEqual(surge.notifications, []);
});

test("入口：原来页面的查询参数不会带进跳转地址；重复点沿用同一个令牌", async () => {
	surge.reset();
	await call(`${ENTRY_PATH}?token=SOMETHING-SECRET&lang=zh`);
	assert.ok(!panelUrl().href.includes("SECRET"));
	const first = tokenOf();
	await call(ENTRY_PATH);
	assert.equal(tokenOf(), first);
});

test("首次打开：两份空库分别以 Web Crypto 生成独立密钥，缺少安全随机数时不提交初始化", async () => {
	const keys = new Set();
	for (const crypto of [undefined, webcrypto, webcrypto]) {
		surge.reset();
		surge.store.clear();
		await call(ENTRY_PATH);
		const challenge = tokenOf();
		const page = await call(`${PANEL_PATH}?t=${challenge}`);
		const nonce = /'nonce-([0-9a-f]+)'/.exec(page.headers["Content-Security-Policy"])[1];
		const script = /<script nonce="([0-9a-f]+)">([\s\S]*?)<\/script>/.exec(page.body);
		assert.equal(script[1], nonce);
		const message = {}, urls = [], requests = [], generated = [];
		await vm.runInNewContext(script[2], {
			crypto: crypto && { getRandomValues(bytes) {
				crypto.getRandomValues(bytes);
				generated.push(Buffer.from(bytes).toString("hex"));
				return bytes;
			} },
			document: { querySelector: () => message },
			location: { pathname: PANEL_PATH, replace: url => urls.push(url) },
			history: { replaceState: (_, title, url) => urls.push(url) },
			fetch: async (url, options) => {
				requests.push([url, options]);
				const result = await call(PANEL_PATH + url, { ...options, headers: { ...options.headers, Origin: ORIGIN } });
				return { ok: result.status === 200, json: () => JSON.parse(result.body) };
			},
		});
		if (!crypto) {
			assert.match(message.textContent, /安全随机数/);
			assert.deepEqual(requests, []);
			assert.deepEqual(urls, [PANEL_PATH]);
			assert.equal(surge.store.has("SiriLLMStorageKey"), false);
			continue;
		}
		assert.deepEqual(urls, [PANEL_PATH, ENTRY_PATH]);
		assert.equal(generated.length, 1);
		assert.match(generated[0], /^[a-f0-9]{128}$/);
		assert.equal(requests.length, 1);
		const [[url, options]] = requests;
		assert.equal(url, "api/init");
		assert.equal(options.mode, "same-origin");
		assert.equal(options.referrerPolicy, "same-origin");
		assert.equal(options.redirect, "error");
		assert.equal(options.credentials, "omit");
		assert.equal(options.cache, "no-store");
		assert.deepEqual(JSON.parse(options.body), { key: generated[0] });
		assert.equal(JSON.parse(surge.store.get("SiriLLMStorageKey")).key, generated[0]);
		keys.add(generated[0]);
	}
	assert.equal(keys.size, 2);
});

test("搜图详情：名称和特征各显示一次，正文支持标题、段落、列表和粗体，模型文字不能注入网页代码", async () => {
	surge.reset();
	const id = "a".repeat(32);
	const text = [
		"名称：笔记本 <Pro>", "特征：轻薄 & 便携", "",
		"## 外观", "银色**机身**", "型号不确定", "",
		"周边物品", "- **水瓶**", "- 鼠标", "### 其他",
		"1. **<script>**", "2. <img src=x>", "不能确认**未闭合",
	].join("\r\n");
	saveSearchCard({ id, preview: "8".repeat(32), t: Date.now(), text, photo: "photo-secret" });
	const page = await call(`${PANEL_PATH}vision/${id}`);
	assert.equal(page.status, 200);
	assert.equal(page.headers["Cache-Control"], "no-store");
	assert.doesNotMatch(page.headers["Content-Security-Policy"], /script-src|connect-src/);
	assert.ok(page.body.includes("<h1>笔记本 &lt;Pro&gt;</h1><p>轻薄 &amp; 便携</p>"));
	assert.ok(page.body.includes("<h2>外观</h2><p>银色<strong>机身</strong>\n型号不确定</p><p>周边物品</p>"));
	assert.ok(page.body.includes("<ul><li><strong>水瓶</strong></li><li>鼠标</li></ul><h2>其他</h2>"));
	assert.ok(page.body.includes("<ol><li><strong>&lt;script&gt;</strong></li><li>&lt;img src=x&gt;</li></ol><p>不能确认**未闭合</p>"));
	assert.doesNotMatch(page.body, /名称：|特征：|识图结果|class="logo"|photo-secret|<script|<img/);
});

test("搜图详情：普通回答保留全文和换行，失效后只显示原有提示页", async () => {
	surge.reset();
	const id = "b".repeat(32);
	const path = `${PANEL_PATH}vision/${id}`;
	const text = "这双鞋与 **Campus 系列**相似。\n无法确认型号。\n\n请查看鞋舌。";
	saveSearchCard({ id, preview: "8".repeat(32), t: Date.now(), text, photo: "photo" });
	const page = await call(path);
	assert.match(page.body, /识图结果<\/h1>/);
	assert.ok(page.body.includes("<p>这双鞋与 <strong>Campus 系列</strong>相似。\n无法确认型号。</p><p>请查看鞋舌。</p>"));
	surge.reset();
	const expired = await call(path);
	assert.equal(expired.status, 404);
	assert.match(expired.body, /<h1>识图结果已过期<\/h1>/);
	assert.doesNotMatch(expired.body, /<article>|Campus|<script/);
});

test("面板页：令牌正确才给页面；页面带安全响应头，随机数在响应头和页面里一致，页面脚本语法正确", async () => {
	surge.reset();
	await call(ENTRY_PATH);
	const token = tokenOf();
	const page = await call(`${PANEL_PATH}?t=${token}`);
	assert.equal(page.status, 200);
	assert.equal(page.headers["Content-Type"], "text/html; charset=utf-8");
	assert.equal(page.headers["Cache-Control"], "no-store");
	assert.equal(page.headers["X-Frame-Options"], "DENY");
	assert.equal(page.headers["Referrer-Policy"], "no-referrer");
	const nonce = /'nonce-([0-9a-f]+)'/.exec(page.headers["Content-Security-Policy"])[1];
	assert.match(nonce, /^[0-9a-f]{32}$/);
	assert.equal(page.body.split(`nonce="${nonce}"`).length - 1, 2, "样式和脚本各带一次随机数");
	assert.ok(page.body.includes('<div id="app"></div>'));
	const scripts = [...page.body.matchAll(/<script nonce="[0-9a-f]+">([\s\S]*?)<\/script>/g)].map(match => match[1]);
	assert.equal(scripts.length, 1);
	new vm.Script(scripts[0]);
	assert.ok(scripts[0].endsWith(`)(${JSON.stringify({ token, app: "Surge" })});`), "页面脚本拿到的是当前令牌和代理工具的名字");

	const again = await call(`${PANEL_PATH}?t=${token}`);
	assert.notEqual(again.headers["Content-Security-Policy"], page.headers["Content-Security-Policy"], "每次响应的随机数都不同");
});

test("面板页：没有令牌、令牌不对、令牌过期，都只给「链接已过期」提示页（403，没有脚本，不含任何设置）", async () => {
	surge.reset();
	await call(ENTRY_PATH);
	const token = tokenOf();
	const wrong = token[0] === "0" ? `1${token.slice(1)}` : `0${token.slice(1)}`;
	const bodies = [];
	for (const query of ["", "?t=", `?t=${wrong}`, "?t=zzzz", `?t=${token}0`, `?t=${token.slice(1)}`]) {
		const response = await call(`${PANEL_PATH}${query}`);
		assert.equal(response.status, 403, query);
		bodies.push(response.body);
	}
	for (const body of bodies) {
		assert.match(body, /链接已过期/);
		assert.match(body, /点千问的「反馈与申诉」/);
		assert.ok(!body.includes("<script"));
		assert.ok(!body.includes('id="app"'));
	}

	putSecret(surge.store, TOKEN_KEY, { token, t: Date.now() - TOKEN_TTL - 1000 });
	const expired = await call(`${PANEL_PATH}?t=${token}`);
	assert.equal(expired.status, 403);
	assert.match(expired.body, /链接已过期/);
	assert.equal((await post(token, "state")).status, 401, "接口也一样");
});

test("接口：令牌放在 X-Siri-Token 里（不区分大小写）；正确才处理，缺失 / 错误 / 过期一律 401", async () => {
	surge.reset();
	await call(ENTRY_PATH);
	const token = tokenOf();
	const ok = await post(token, "state");
	assert.equal(ok.status, 200);
	assert.equal(ok.headers["Content-Type"], "application/json; charset=utf-8");
	assert.equal(ok.headers["Cache-Control"], "no-store");
	assert.equal(ok.headers["X-Content-Type-Options"], "nosniff");
	assert.equal(JSON.parse(ok.body).ok, true);

	const upper = await call(`${PANEL_PATH}api/state`, { method: "POST", headers: { "X-Siri-Token": token }, body: "{}" });
	assert.equal(upper.status, 200, "没有 Sec-Fetch-Site 的老浏览器也能用");

	const wrong = token[0] === "0" ? `1${token.slice(1)}` : `0${token.slice(1)}`;
	for (const headers of [{}, { "x-siri-token": "" }, { "x-siri-token": wrong }, { "x-siri-token": `${token}x` }, { authorization: token }]) {
		const response = await call(`${PANEL_PATH}api/state`, { method: "POST", headers, body: "{}" });
		assert.equal(response.status, 401, JSON.stringify(headers));
		assert.deepEqual(JSON.parse(response.body), { ok: false, error: "链接已过期，请回到设置里重新打开。" });
	}
	// 令牌放在地址里不算数
	assert.equal((await call(`${PANEL_PATH}api/state?t=${token}`, { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: "{}" })).status, 401);
});

test("接口：不是 POST 一律 405；不是同站发起的（别的网页）403，即使带着正确的令牌也一样；不会碰设置", async () => {
	surge.reset();
	await call(ENTRY_PATH);
	const token = tokenOf();
	for (const method of ["GET", "PUT", "DELETE", "OPTIONS", "HEAD"]) {
		const response = await call(`${PANEL_PATH}api/state`, { method, headers: { "x-siri-token": token } });
		assert.equal(response.status, 405, method);
	}
	for (const site of ["cross-site", "same-site", "none", "weird"]) {
		const response = await post(token, "save", { set: { GrokModel: "evil" } }, { headers: { "sec-fetch-site": site } });
		assert.equal(response.status, 403, site);
		assert.match(JSON.parse(response.body).error, /不允许从别的网页调用/);
	}
	assert.deepEqual(readSettings(), {});
});

test("接口：正常往返；ApiError 变成对应的状态码和中文说明；不存在的操作 404", async () => {
	surge.reset();
	await call(ENTRY_PATH);
	const token = tokenOf();
	const saved = await post(token, "save", { set: { Provider: "claude", ClaudeKey: "sk-ant-abcdefghijk", Timeout: "70" } });
	assert.equal(saved.status, 200);
	assert.equal(JSON.parse(saved.body).values.Provider, "claude");
	assert.deepEqual(readSettings(), { Provider: "claude", ClaudeKey: "sk-ant-abcdefghijk", Timeout: "70" });

	const invalid = await post(token, "save", { set: { Timeout: "1" } });
	assert.equal(invalid.status, 400);
	assert.match(JSON.parse(invalid.body).error, /最多等待的秒数/);
	assert.equal((await post(token, "nope")).status, 404);
	assert.equal((await call(`${PANEL_PATH}api/state`, { method: "POST", headers: { "x-siri-token": token, "sec-fetch-site": "same-origin" }, body: "{oops" })).status, 400);
	assert.equal((await call(`${PANEL_PATH}api/`, { method: "POST", headers: { "x-siri-token": token } , body: "{}" })).status, 404);
});

test("接口：测试模型走真实的后端流程（通过路由、令牌检查），并用保存好的设置", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: { choices: [{ message: { content: "路由测试回答" } }] } }) });
	t.after(() => up.close());
	surge.reset();
	await call(ENTRY_PATH);
	const token = tokenOf();
	const argument = argString({ Provider: "relay", RelayURL: `${up.url}/v1`, RelayModel: "m1" });
	const response = await post(token, "test", { prompt: "你好" }, { argument });
	assert.equal(response.status, 200);
	const result = JSON.parse(response.body);
	assert.equal(result.ok, true);
	assert.equal(result.reply, "路由测试回答");
	assert.equal(up.requests.length, 1);
});

test("没有对应的地址时给 404；地址里的查询参数、令牌不会出现在日志里", async () => {
	surge.reset();
	const missing = await call(`${PANEL_PATH}nothing-here`);
	assert.equal(missing.status, 404);
	assert.equal(missing.body, "Not Found");

	const original = console.log;
	const logs = [];
	console.log = (...args) => logs.push(args.join(" "));
	try {
		const argument = argString({ LogLevel: "ALL" });
		await call(`${ENTRY_PATH}?token=QUERY-SECRET`, { argument });
		const token = tokenOf();
		await call(`${PANEL_PATH}?t=${token}`, { argument });
		await post(token, "state", {}, { argument });
		await call(`${PANEL_PATH}?t=${"0".repeat(32)}`, { argument });
		assert.ok(logs.length >= 4, `日志级别 ALL 时应该有日志：${logs.length}`);
		const text = logs.join("\n");
		assert.ok(!text.includes(token), "日志里出现了令牌");
		assert.ok(!text.includes("QUERY-SECRET"), "日志里出现了原请求的查询参数");
		assert.ok(!text.includes("0".repeat(32)));
	} finally {
		console.log = original;
	}
});

test("出错时也一定有响应：入口里存储失败 → 500 提示页；接口里存储失败 → 500 JSON；都只调用一次 $done", async () => {
	surge.reset();
	const write = globalThis.$persistentStore.write;
	const breakWrite = key => {
		globalThis.$persistentStore.write = (data, name) => {
			if (name === key) throw new Error("写不进去");
			return write(data, name);
		};
	};
	try {
		breakWrite("SiriLLMPanelToken");
		const entry = await call(ENTRY_PATH);
		assert.equal(entry.status, 500);
		assert.match(entry.body, /面板出错了：请检查本地存储和脚本设置。/);
		assert.equal(entry.headers["Content-Type"], "text/html; charset=utf-8");
		assert.equal(entry.headers.Location, undefined, "令牌都没发成，不会跳转");
	} finally {
		globalThis.$persistentStore.write = write;
	}

	await call(ENTRY_PATH);
	const token = tokenOf();
	try {
		breakWrite("SiriLLMSettings");
		const response = await post(token, "save", { set: { Timeout: "70" } });
		assert.equal(response.status, 500);
		assert.deepEqual(JSON.parse(response.body), { ok: false, error: "面板出错了：设置保存失败，请检查本地存储。" });
	} finally {
		globalThis.$persistentStore.write = write;
	}
});

test("没有 $request 时（手动在脚本编辑器里试跑）也不会抛出", async () => {
	surge.reset();
	surge.done.length = 0;
	globalThis.$request = undefined;
	globalThis.$argument = "";
	await run();
	assert.equal(surge.done.length, 1);
	assert.equal(surge.done[0].response.status, 404);
});

test("面板入口拒绝跨站签发，凭据写入失败不能返回带令牌的链接或执行保存", async t => {
	surge.reset();
	for (const headers of [{ Origin: "https://other.example" }, { "Sec-Fetch-Site": "cross-site" }]) {
		const denied = await call(ENTRY_PATH, { headers });
		assert.equal(denied.status, 403);
		assert.equal(denied.headers.Location, undefined);
		assert.equal(surge.store.has("SiriLLMPanelToken"), false);
	}
	await call(ENTRY_PATH);
	const token = tokenOf();
	assert.match(token, /^[a-f0-9]{32}$/);
	const original = surge.store.get(TOKEN_KEY);
	const write = globalThis.$persistentStore.write;
	let throwing;
	t.mock.method(globalThis.$persistentStore, "write", (value, key) => {
		if (key !== "SiriLLMPanelToken") return write(value, key);
		if (throwing) throw new Error("private-token-write");
		return false;
	});
	for (throwing of [false, true]) {
		const failed = await call(ENTRY_PATH);
		assert.equal(failed.status, 500);
		assert.equal(failed.headers.Location, undefined);
		assert.doesNotMatch(failed.body, /private-token-write/);
		const save = await post(token, "save", { set: { Timeout: "77" } });
		assert.equal(save.status, 500);
		assert.deepEqual(JSON.parse(save.body), { ok: false, error: WRITE_FAILED });
		assert.equal(surge.store.get(TOKEN_KEY), original);
		assert.equal(readSettings().Timeout, undefined);
		assert.equal((await post("invalid", "state")).status, 401);
	}
});
