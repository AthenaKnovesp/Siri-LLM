import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { client } from "./src/web/web-client.mjs";
import { STYLE } from "./src/web/web-style.mjs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// 订阅文件必须小于 200 KB。把静态 CSS 重复片段编码为 ~ + 距离（两位）+ 长度，
// 三位均使用 35..124 的 ASCII 字符。解包只处理构建时生成的常量，逐字还原原文。
function pack(text) {
	let out = "";
	for (let i = 0; i < text.length;) {
		let length = 0, distance;
		const prefix = text.slice(i, i + 5);
		if (prefix.length === 5) {
			for (let j = text.lastIndexOf(prefix, i - 1); j >= 0 && j < i && i - j < 8100; j = j ? text.lastIndexOf(prefix, j - 1) : -1) {
				let n = 5;
				while (n < 89 && i + n < text.length && text[j + n] === text[i + n]) n++;
				if (n > length) { length = n; distance = i - j; }
			}
		}
		out += length ? "~" + String.fromCharCode(35 + Math.floor(distance / 90), 35 + distance % 90, 35 + length) : text[i] === "~" ? "~~" : text[i];
		i += length || 1;
	}
	return out;
}

function unpack(data) {
	const text = [];
	for (let i = 0; i < data.length; i++) {
		if (data[i] !== "~") text.push(data[i]);
		else if (data[++i] === "~") text.push("~");
		else {
			const distance = (data.charCodeAt(i) - 35) * 90 + data.charCodeAt(++i) - 35;
			for (let n = data.charCodeAt(++i) - 35; n; n--) text.push(text[text.length - distance]);
		}
	}
	return text.join("");
}

// 面板函数本身就是独立网页脚本。仅在生成页面时解包，面板 API 请求不用处理它。
const panelScript = transformSync(client.toString(), { minify: true, charset: "ascii", target: "es2022" }).code.trim();
if (/<\/script|<!--/i.test(panelScript)) throw new Error("面板脚本包含不安全的 HTML 结束标记");
const packedScript = pack(panelScript);
if (unpack(packedScript) !== panelScript) throw new Error("面板脚本压缩校验失败");

const panelStyle = {
	name: "panel-assets",
	setup(build) {
		build.onLoad({ filter: /\/web-client\.mjs$/ }, () => ({
			contents: `export const client = { toString: () => (${unpack})(${JSON.stringify(packedScript)}) };`,
		}));
		build.onLoad({ filter: /\/web-style\.mjs$/ }, () => ({
			contents: `export const STYLE = (${unpack})(${JSON.stringify(pack(STYLE))});`,
		}));
	},
};

// QX 只有验签时才使用 forge。把宿主探测限定在库内，不能依赖浏览器或 Node 全局变量。
const qxForge = {
	name: "qx-forge",
	setup(build) {
		build.onLoad({ filter: /\/node-forge\/lib\/(util|jsbn|random|prng|rsa)\.js$/ }, ({ path }) => {
			// 宿主冻结 Object.prototype 时，严格模式下直接覆盖继承的 toString 会抛错。
			// 先在 forge 自己的三个原型上声明同名属性，保留库中的方法实现。
			const source = readFileSync(path, "utf8").replace(
				/^([\w.]+\.prototype)\.toString = /gm,
				'Object.defineProperty($1, "toString", { writable: true, enumerable: true, configurable: true });\n$&',
			);
			return { contents: 'var self = {}, navigator = { appName: "Netscape" }, window, process, MutationObserver;\n' + source };
		});
	},
};

/**
 * esbuild 打包选项。build.mjs 和测试共用，保证测试跑的就是最终发布的那份代码。
 * 输出到 dist/，每个入口一个文件：SiriLLM.request.js、SiriLLM.account.js、SiriLLM.image.js、SiriLLM.panel.js、SiriLLM.web.js 和 QX 专用的 SiriLLM.oauth.js。
 */
export const bundleOptions = {
	entryPoints: {
		"SiriLLM.request": "src/entries/request.entry.mjs",
		"SiriLLM.account": "src/entries/account.entry.mjs",
		"SiriLLM.image": "src/entries/image.entry.mjs",
		"SiriLLM.panel": "src/entries/panel.entry.mjs",
		"SiriLLM.web": "src/entries/web.entry.mjs",
		"SiriLLM.oauth": "src/entries/oauth.entry.mjs",
	},
	outdir: "dist",
	bundle: true,
	plugins: [panelStyle, qxForge],
	// Surge 把脚本当普通脚本执行（不是 ES 模块），所以打成自执行函数
	format: "iife",
	// 取 util 的通用入口，不会带进 Node 专用的 node-fetch
	platform: "browser",
	target: "es2022",
	minify: true,
	// 给压缩后的长行增加换行机会，避免 OAuth 依赖集中在同一条超长行上。
	lineLimit: 16384,
	legalComments: "none",
	// 固定严格模式，产物不随上级目录里的 tsconfig 变
	tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
	// 设置面板的「关于」里显示版本号（src/web/view.mjs 里读它）
	define: { __SIRI_LLM_VERSION__: JSON.stringify(version) },
};
