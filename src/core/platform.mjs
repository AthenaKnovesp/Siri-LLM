import { $app } from "./deps.mjs";

// esbuild 注入发布版本，直接跑源码时不伪造版本号。
export const VERSION = typeof __SIRI_LLM_VERSION__ === "undefined" ? "" : __SIRI_LLM_VERSION__;

/** 当前运行的代理工具；认不出来（Node 里跑测试、本地预览）时按 Surge */
export const APP = ["Loon", "Stash", "Quantumult X"].includes($app) ? $app : "Surge";

/** 配置存放的地方：Surge 是模块参数，Loon 是插件参数，Stash 是覆写参数，Quantumult X 没有参数，只有设置面板 */
export const PARAMS = { Surge: "模块参数", Loon: "插件参数", Stash: "覆写参数" }[APP] ?? "设置面板";

/** 面板里清空的密钥也会覆盖模块参数，统一提示从面板检查并保存。 */
const PANEL_HINT = "请从 iOS 设置 > 千问 > 反馈与申诉打开设置面板，在「模型」页修改并保存。";
export const FIX_HINT = APP === "Quantumult X" ? PANEL_HINT : `${PANEL_HINT}面板保存的设置优先于 ${APP} 的${PARAMS}。`;
