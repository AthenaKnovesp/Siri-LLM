import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import "./surge-global.mjs";
import { openPanel } from "./panel-harness.mjs";
import { ACTION_NAMES } from "../src/web/web-api.mjs";
import { client } from "../src/web/web-client.mjs";
import { pageHeaders, renderNoticePage, renderPanelPage } from "../src/web/web-page.mjs";
import { STYLE } from "../src/web/web-style.mjs";

const NONCE = "0123456789abcdef0123456789abcdef";
const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

test("pageHeaders：只放行带本次随机数的样式（和脚本），不允许 unsafe-inline；不让别人嵌套、不发来源、不缓存", () => {
	const plain = pageHeaders(NONCE);
	assert.equal(plain["Content-Type"], "text/html; charset=utf-8");
	assert.equal(plain["Cache-Control"], "no-store");
	assert.equal(plain["X-Frame-Options"], "DENY");
	assert.equal(plain["X-Content-Type-Options"], "nosniff");
	assert.equal(plain["Referrer-Policy"], "no-referrer");
	const csp = plain["Content-Security-Policy"];
	assert.ok(csp.startsWith("default-src 'none'"));
	assert.ok(csp.includes(`style-src 'nonce-${NONCE}'`));
	assert.ok(csp.includes("frame-ancestors 'none'") && csp.includes("base-uri 'none'") && csp.includes("form-action 'none'"));
	assert.ok(!csp.includes("unsafe-inline") && !csp.includes("unsafe-eval"));
	assert.ok(!csp.includes("script-src") && !csp.includes("connect-src"), "没有脚本的页面什么脚本和联网都不放行");
	assert.ok(csp.includes("img-src data:"), "页面的空图标是 data 地址，要放行，不然控制台会报错");

	const withScript = pageHeaders(NONCE, { script: true })["Content-Security-Policy"];
	assert.ok(withScript.includes(`script-src 'nonce-${NONCE}'`));
	assert.ok(withScript.includes("connect-src 'self'"), "只允许连自己（面板接口）");
	assert.ok(withScript.includes("img-src data:"), "测试画图的预览要用 data 地址的图片");
	assert.ok(!withScript.includes("unsafe-inline") && !withScript.includes("unsafe-eval") && !withScript.includes("*"));
});

test("renderPanelPage：页面只加载网页端程序，参数为令牌和代理工具名称", () => {
	const html = renderPanelPage({ token: TOKEN, nonce: NONCE });
	assert.ok(html.startsWith("<!doctype html>"));
	assert.ok(html.includes('<html lang="zh-CN">'));
	assert.ok(html.includes("<title>Siri 大模型</title>"));
	assert.ok(html.includes('<div id="app"></div>') && html.includes('<div id="layer"></div>'));
	assert.ok(html.includes('content="width=device-width,initial-scale=1,viewport-fit=cover"'), "适配刘海和底部横条");
	assert.ok(html.includes('<meta name="color-scheme" content="light dark">'));
	assert.ok(html.includes('<link rel="icon" href="data:,">'), "不去请求 favicon");
	for (const meta of ['<meta name="apple-mobile-web-app-capable" content="yes">', '<meta name="mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-title" content="Siri 大模型">', '<meta name="apple-mobile-web-app-status-bar-style" content="default">', '<meta name="format-detection" content="telephone=no">', '<meta name="theme-color" content="#f2f2f7" media="(prefers-color-scheme: light)">', '<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">']) {
		assert.ok(html.includes(meta), `像应用一样的网页：缺少 ${meta}`);
	}
	assert.equal(html.split("<script").length - 1, 1);
	assert.equal(html.split("<style").length - 1, 1);
	assert.ok(html.includes(`<style nonce="${NONCE}">`));

	const [, nonce, script] = /<script nonce="([0-9a-f]+)">([\s\S]*?)<\/script>/.exec(html);
	assert.equal(nonce, NONCE);
	new vm.Script(script);
	assert.equal(script, `(${client.toString()})(${JSON.stringify({ token: TOKEN, app: "Surge" })});`);
	assert.ok(!script.includes(NONCE), "随机数只在标签属性里");
	assert.doesNotMatch(html, /<canvas|siriGlass|siri-llm-look|webgl|requestAnimationFrame/i);
});

test("renderPanelPage：导航、供应商和能力图标各内联一份，由页面内的 SVG 引用", async () => {
	const html = renderPanelPage({ token: TOKEN, nonce: NONCE });
	const names = [...html.matchAll(/<symbol id="ic-([a-z]+)" viewBox="0 0 (\d+) \2"[^>]*><path d="[^"]+"/g)].map(match => match[1]);
	assert.equal(new Set(names).size, names.length);
	for (const name of ["home", "cpu", "text", "sliders", "message", "pen", "eye", "user", "alert", "chevron", "image", "bolt", "play", "thinking", "tools", "openai", "grok", "claude", "deepseek", "gemini", "relay"]) {
		assert.ok(names.includes(name), `缺少图标 ${name}`);
	}
	for (const [brand, color] of Object.entries({ grok: "currentColor", openai: "currentColor", deepseek: "#4D6BFE", claude: "#D97757", gemini: "#3186FF" })) {
		const logo = html.split(`<symbol id="ic-${brand}"`)[1].split("</symbol>")[0];
		assert.ok(logo.includes('stroke="none"') && logo.includes(`fill="${color}"`), brand);
	}
	for (let i = 0; i < 3; i++) {
		assert.ok(html.includes(`<linearGradient id="gem-${i}"`));
		assert.ok(html.includes(`fill="url(#gem-${i})"`));
	}
	const panel = await openPanel();
	const icons = panel.app.findAll(element => element.hasClass("ic"));
	assert.ok(icons.length > 0);
	for (const icon of icons) {
		const href = icon.querySelector("use").getAttribute("href");
		assert.ok(names.some(name => href === "#ic-" + name), `未定义的图标 ${href}`);
	}
});

test("renderPanelPage：令牌只能是十六进制，别的一律拒绝（不会把任何东西带进页面脚本里）", () => {
	for (const bad of ["", "XYZ", "abc def", '";alert(1);"', "abc</script>", "ABC", "a-b", "abc\n"]) {
		assert.throws(() => renderPanelPage({ token: bad, nonce: NONCE }), /令牌格式不对/, JSON.stringify(bad));
	}
});

test("renderNoticePage：有标志和大标题；标题和正文里的网页代码会被转义；多行正文用换行连接；没有脚本", () => {
	const html = renderNoticePage({ heading: "<b>标题</b>", lines: ["<img src=x onerror=alert(1)>", "第二行 & 第三行"], nonce: NONCE });
	assert.ok(!html.includes("<img") && !html.includes("<b>"));
	assert.ok(html.includes("<h1>&lt;b&gt;标题&lt;/b&gt;</h1>"));
	assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;\n第二行 &amp; 第三行"));
	assert.ok(!html.includes("<script"));
	assert.ok(html.includes('<main class="notice">') && html.includes('<span class="logo"><svg '), "有标志");
});

test("样式：不引用任何外部资源，支持深色模式和刘海屏的安全区域", () => {
	assert.ok(!/url\(|@import|https?:|\/\/[a-z]/i.test(STYLE), "样式里不能有外部地址（页面的内容安全策略也不会放行）");
	assert.ok(STYLE.includes("prefers-color-scheme:dark"));
	assert.ok(STYLE.includes("env(safe-area-inset-bottom)") && STYLE.includes("env(safe-area-inset-top)"));
	assert.ok(STYLE.includes("-apple-system"), "用系统字体");
	assert.ok(STYLE.includes("@media (min-width:900px)"), "宽屏换成侧栏");
	// 手机上输入框的字号不能小于 16px，否则 iOS 一点输入框就会放大页面；只有电脑（鼠标）才缩小
	const rule = start => STYLE.slice(STYLE.indexOf(start), STYLE.indexOf("}", STYLE.indexOf(start)));
	for (const start of [".row input,.search{", "\ntextarea{", ".row.chevron select{"]) assert.match(rule(start), /font-size:16px/, start);
	assert.ok(STYLE.indexOf("@media (hover:hover) and (pointer:fine){\ninput,textarea") > 0, "只有电脑才把输入框字号缩小");
	assert.ok(!STYLE.includes("</style"), "样式里不能提前结束 style 标签");
});

const source = client.toString();

test("网页端程序：不使用任何会把文字当成网页代码或可以执行代码的接口", () => {
	for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "javascript:", "srcdoc", "importScripts", "localStorage", "sessionStorage", "document.cookie", "window.open", "XMLHttpRequest"]) {
		assert.ok(!source.includes(bad), `网页端程序里不应该出现 ${bad}`);
	}
	assert.ok(!/setAttribute\(\s*["']on/i.test(source), "不用 setAttribute 设置内联事件");
	assert.ok(!/<\/script|<!--/i.test(source), "放进页面的 <script> 里，不能出现会提前结束它的写法");
	assert.ok(source.includes("replaceChildren") && source.includes("append("), "界面用文本节点生成");
});

test("网页端程序：调用的接口都存在，而且后端的每个接口它都用到了；请求头里的令牌名和路由一致；请求不带 cookie", () => {
	// 压缩后 api 形参也会被重命名，从原始调用点读取动作名，再核对生成的脚本。
	const calls = ["app", "tasks"].map(file => readFileSync(new URL(`../src/web/client/${file}.mjs`, import.meta.url), "utf8")).join("\n");
	const used = [...calls.matchAll(/\bapi\((?:\w+\s*\?\s*)?"([a-z-]+)"(?:\s*:\s*"([a-z-]+)")?/g)].flatMap(([, first, second]) => second ? [first, second] : [first]);
	assert.ok(used.length > 8);
	for (const name of used) assert.ok(ACTION_NAMES.includes(name), `网页端调用了不存在的接口：${name}`);
	for (const name of ACTION_NAMES) assert.ok(used.includes(name) && source.includes(JSON.stringify(name)), `后端的接口没人用：${name}`);
	assert.ok(source.includes('"X-Siri-Token"'));
	assert.match(source, /credentials:\s*"omit"/);
	assert.match(source, /cache:\s*"no-store"/);
});

test("网页端程序：自给自足、体积合理、没有 emoji", () => {
	assert.ok(source.startsWith("function client(boot)"));
	assert.ok(source.length < 65_000, `太大了：${source.length}`);
	assert.ok(!new RegExp(`\\p{Extended_Pictographic}|${String.fromCharCode(0xfe0f)}`, "u").test(source));
	// 在一个什么都没有的环境里运行：只要引用了模块里的变量，就会在这里报 ReferenceError
	const sandbox = { document: { getElementById: () => ({ append() {}, replaceChildren() {} }), createElement: () => ({ append() {}, addEventListener() {}, classList: { toggle() {} }, setAttribute() {} }), createElementNS: () => ({ append() {}, setAttribute() {} }) }, fetch: () => new Promise(() => {}), setTimeout, clearTimeout };
	assert.doesNotThrow(() => vm.runInNewContext(`(${source})({ token: "abc" })`, sandbox));
});
