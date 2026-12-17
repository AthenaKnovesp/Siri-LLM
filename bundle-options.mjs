import { readFileSync } from "node:fs";
import { panelAssets } from "./src/build/panel-assets.mjs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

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
	plugins: [panelAssets, qxForge],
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
