import { runApi } from "./api-route.mjs";
import { route } from "./routes.mjs";
import { runPage } from "./pages.mjs";

// 源码预览和测试共用。发布时页面由账号脚本提供，面板脚本只处理 API。
export { route };
export const run = () => route(globalThis.$request?.url).kind === "api" ? runApi() : runPage();
