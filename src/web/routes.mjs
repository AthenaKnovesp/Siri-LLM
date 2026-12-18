import { ENTRY_PATH, OAUTH_HOST, PANEL_PATH } from "../core/constants.mjs";
import { headerOf } from "../core/headers.mjs";
import { VaultError } from "../security/vault.mjs";

export const ORIGIN = `https://${OAUTH_HOST}`;

/**
 * 看请求落在哪个地址上。
 * @param {string} url 请求地址
 * @returns {{kind:"entry"|"page"|"api"|"vision"|"missing",token?:string,action?:string}} vision 只读单张搜图卡片，与面板令牌无关。
 */
export function route(url) {
	if (typeof url !== "string" || !url.startsWith(ORIGIN + "/")) return { kind: "missing" };
	const match = /^https:\/\/[^/?#]+(\/[^?#]*)(?:\?([^#]*))?/.exec(url);
	if (!match) return { kind: "missing" };
	const [, path, query = ""] = match;
	if (path === ENTRY_PATH) return { kind: "entry" };
	if (path.startsWith(PANEL_PATH)) {
		const card = /^vision\/([0-9a-f]{32})$/.exec(path.slice(PANEL_PATH.length));
		if (card) return { kind: "vision", token: card[1] };
	}
	if (path === PANEL_PATH) return { kind: "page", token: /(?:^|&)t=([0-9a-f]+)(?:&|$)/.exec(query)?.[1] ?? "" };
	if (path.startsWith(`${PANEL_PATH}api/`)) return { kind: "api", action: path.slice(PANEL_PATH.length + 4) };
	return { kind: "missing" };
}

export const respond = (status, headers, body) => ({ response: { status, headers, body } });
export function crossSite(request, page = false) {
	const origin = headerOf(request.headers, "origin");
	const site = headerOf(request.headers, "sec-fetch-site");
	return origin && origin !== ORIGIN || site && site !== "same-origin" && !(page && site === "none");
}

export function panelError(error) {
	if (error instanceof VaultError) return error.message;
	const failedSave = error?.message === "设置保存失败，请检查本地存储。";
	return "面板出错了：" + (failedSave ? error.message : "请检查本地存储和脚本设置。");
}
