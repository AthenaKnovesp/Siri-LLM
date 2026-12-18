import { OAUTH_HOST } from "../core/constants.mjs";
import { run } from "../panel/account.mjs";
import { runPage } from "../web/pages.mjs";

// 账号开关只控制原账号接口，面板页面不能跟随它放行。
if (globalThis.$request?.url?.split("?", 1)[0] === `https://${OAUTH_HOST}/gateway/oauth2/me`) run();
else runPage();
