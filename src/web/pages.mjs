import { ENTRY_PATH, OAUTH_HOST, PANEL_PATH } from "../core/constants.mjs";
import { Storage } from "../core/deps.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { parseSearchAnswer } from "../features/baidu.mjs";
import { searchAnswer } from "../siri/session.mjs";
import { logLevel } from "../config/settings.mjs";
import { panelInstallation } from "../security/migrate.mjs";
import { checkChallenge, checkToken, issueChallenge, issueToken, randomToken } from "../security/web-auth.mjs";
import { pageHeaders, renderNoticePage, renderPanelPage, renderSearchPage, renderSetupPage } from "./web-page.mjs";
import { route, crossSite, panelError, respond } from "./routes.mjs";

const EXPIRED = ["回到 iOS 设置，点千问的「反馈与申诉」。", "会重新打开设置面板。"];

const html = (status, nonce, body, script = false) => respond(status, pageHeaders(nonce, { script }), body);
/** 每个页面响应用一个新的随机数（内容安全策略要用） */
const newNonce = () => randomToken(16);

// 在 iOS 设置里点「反馈与申诉」：直接跳到带令牌的面板地址（不缓存，旧令牌不会被浏览器记住）
function entry() {
	const url = `https://${OAUTH_HOST}${PANEL_PATH}?t=${panelInstallation(Storage)?.ready ? issueToken() : issueChallenge()}`;
	log.info("已跳转到设置面板");
	return respond(302, { Location: url, "Cache-Control": "no-store" }, "");
}

/**
 * 打开面板页面。令牌不对或过期时给提示页。
 * @param {string} token 地址里带的令牌
 * @returns {object} 交给 `$done` 的内容
 */
function panel(token) {
	const nonce = newNonce();
	const installation = panelInstallation(Storage);
	if (!installation?.ready && checkChallenge(token)) {
		return html(200, nonce, renderSetupPage({ nonce, token, resume: !!installation, entry: ENTRY_PATH }), true);
	}
	if (!installation?.ready || !checkToken(token)) {
		log.warn("面板链接已过期或令牌不对");
		return html(403, nonce, renderNoticePage({ heading: "链接已过期", lines: EXPIRED, nonce }));
	}
	return html(200, nonce, renderPanelPage({ token, nonce }), true);
}

function handle(request, target) {
	setLogLevel(logLevel());
	log.debug("设置面板请求", target.kind);
	if (target.kind === "entry" || target.kind === "page") {
		if (crossSite(request, true)) return respond(403, { "Cache-Control": "no-store" }, "Forbidden");
		return target.kind === "entry" ? entry() : panel(target.token);
	}
	if (target.kind === "vision") {
		const nonce = newNonce();
		const answer = searchAnswer(target.token);
		if (!answer) return html(404, nonce, renderNoticePage({ heading: "识图结果已过期", lines: ["请重新打开视觉智能进行搜索。"], nonce }));
		return html(200, nonce, renderSearchPage({ nonce, ...parseSearchAnswer(answer) }));
	}
	return respond(404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found");
}

export function runPage() {
	const request = globalThis.$request ?? {};
	let result;
	try {
		result = handle(request, route(request.url));
	} catch (error) {
		const message = panelError(error);
		log.error(message);
		const nonce = newNonce();
		result = html(500, nonce, renderNoticePage({ heading: "出错了", lines: [message], nonce }));
	}
	return complete(result);
}
