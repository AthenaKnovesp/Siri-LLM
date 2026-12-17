import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

// 仅开发环境和内存打包运行此文件。代理脚本拿到的是独立网页源码，不含打包器或 Node 依赖。
const { outputFiles } = buildSync({
	entryPoints: [fileURLToPath(new URL("./client/app.mjs", import.meta.url))],
	bundle: true,
	write: false,
	format: "esm",
	target: "es2022",
	charset: "utf8",
	minifyWhitespace: true,
	minifySyntax: true,
	legalComments: "none",
});
export const client = `function client(boot){"use strict";${outputFiles[0].text}}`;
