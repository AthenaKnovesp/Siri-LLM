import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { bundleOptions } from "./bundle-options.mjs";
import { DEFAULT_SCRIPT_BASE, renderLoon, renderModule, renderQuanX, renderQuanXOAuth, renderStash } from "./src/build/module.mjs";

/**
 * 构建：把入口打成各个代理工具都能直接加载的单文件脚本（dist/），
 * 并生成四个平台的订阅配置，以及 Quantumult X 可选的本机 OAuth 后端片段。
 *
 * 默认从本仓库 main 分支的 dist/ 加载脚本。设置 SCRIPT_BASE 可改用其他托管地址。
 * 将 SCRIPT_BASE 设为空字符串时只写文件名，供 Surge 在本地加载同目录的脚本。
 */
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const scriptBase = process.env.SCRIPT_BASE ?? DEFAULT_SCRIPT_BASE;

mkdirSync("dist", { recursive: true });
await build({ ...bundleOptions, logLevel: "info" });
// 搜图卡片由请求、图片和网页脚本共同提供，订阅更新时各自刷新有变化的脚本。
const hashes = Object.fromEntries(["request", "image", "web"].map(name => [
	name, createHash("sha256").update(readFileSync(`dist/SiriLLM.${name}.js`)).digest("hex").slice(0, 12),
]));

const pad = n => String(n).padStart(2, "0");
const now = new Date();
const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
const options = { version, date, scriptBase };
const files = {
	"Siri.LLM.sgmodule": renderModule(options),
	"Siri.LLM.lpx": renderLoon(options),
	"Siri.LLM.quanx.conf": renderQuanX({ ...options, hashes }),
	"Siri.LLM.oauth.quanx.conf": renderQuanXOAuth(options),
	"Siri.LLM.stoverride": renderStash(options),
};
for (const [file, text] of Object.entries(files)) writeFileSync(file, text);
console.log(`配置：${Object.keys(files).join("、")}（脚本路径：${scriptBase ? `${scriptBase}/…` : "文件名"}）`);
