// 账号后端与重写脚本共享的常量和校验。此模块不能导入平台检测或宿主工具。
export const QX_ORIGIN = "http://127.0.0.1:9999";
export const OAUTH_ROOT = QX_ORIGIN + "/siri-llm/oauth/";
export const ACCOUNT_KEY = "SiriLLMOAuthAccounts";
export const TICKET_KEY = "SiriLLMOAuthTicket";

export const validAccountId = id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
export const isSecret = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const isToken = value => typeof value === "string" && /^[!-~]{1,32768}$/.test(value);
export const hasPlanScope = scope => typeof scope === "string" && scope.split(/\s+/).includes("chatgpt.tokens.use.direct");
export const needsRefresh = (account, now = Date.now()) =>
	account.expiresAt - now <= 300_000 && now >= (account.earliestRefreshAt ?? 0);

export function activeAccount(a) {
	return hasPlanScope(a?.scope) && isToken(a.accessToken) && isToken(a.refreshToken)
		&& Number.isSafeInteger(a.expiresAt) && Number.isSafeInteger(a.earliestRefreshAt ?? 0)
		&& typeof a.clientId === "string" && !!a.clientId && typeof a.sub === "string" && !!a.sub
		&& isSecret(a.secret);
}
