import { readFileSync } from "node:fs";
import { STYLE } from "./src/web/web-style.mjs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// 订阅脚本有 200 KB 限制。构建时合并重复的 CSS 声明，输出页面时还原原文。
const panelStyle = {
	name: "panel-style",
	setup(build) {
		build.onLoad({ filter: /\/web-style\.mjs$/ }, () => {
			const declaration = /[\w-]+:[^;{}]+/g;
			const counts = new Map();
			for (const value of STYLE.match(declaration)) counts.set(value, (counts.get(value) || 0) + 1);
			const repeated = [...counts.keys()].filter(value => counts.get(value) >= 3);
			const packed = STYLE.replace(declaration, value => {
				const index = repeated.indexOf(value);
				return index < 0 ? value : `~${index}~`;
			});
			return { contents: `const values = ${JSON.stringify(repeated)};
				export const STYLE = ${JSON.stringify(packed)}.replace(/~([0-9]+)~/g, (_, i) => values[i]);` };
		});
	},
};

/**
 * esbuild 打包选项。build.mjs 和测试共用，保证测试跑的就是最终发布的那份代码。
 * 输出到 dist/，每个入口一个文件：SiriLLM.request.js、SiriLLM.account.js、SiriLLM.image.js、SiriLLM.panel.js、SiriLLM.web.js。
 */
export const bundleOptions = {
	entryPoints: {
		"SiriLLM.request": "src/entries/request.entry.mjs",
		"SiriLLM.account": "src/entries/account.entry.mjs",
		"SiriLLM.image": "src/entries/image.entry.mjs",
		"SiriLLM.panel": "src/entries/panel.entry.mjs",
		"SiriLLM.web": "src/entries/web.entry.mjs",
	},
	outdir: "dist",
	bundle: true,
	plugins: [panelStyle],
	// Surge 把脚本当普通脚本执行（不是 ES 模块），所以打成自执行函数
	format: "iife",
	// 取 util 的通用入口，不会带进 Node 专用的 node-fetch
	platform: "browser",
	target: "es2022",
	minify: true,
	legalComments: "none",
	// 固定严格模式，产物不随上级目录里的 tsconfig 变
	tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
	// 设置面板的「关于」里显示版本号（src/web/view.mjs 里读它）
	define: { __SIRI_LLM_VERSION__: JSON.stringify(version) },
};
