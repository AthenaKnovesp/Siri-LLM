// HTTP Backend 和重写脚本共用，不能导入平台探测或验签依赖。
export const QX_ORIGIN = "http://127.0.0.1:9999";
export const OAUTH_ROOT = QX_ORIGIN + "/siri-llm/oauth/";
export const ACCOUNT_KEY = "SiriLLMOAuthAccounts";
export const PENDING = "SiriLLMOAuthPending";
export const MANAGEMENT = "SiriLLMOAuthManagement";
export const TICKET_KEY = "SiriLLMOAuthTicket";
export const ISSUER = "https://auth.openai.com";
export const RESOURCE = "https://api.openai.com/v1";
export const DYNAMIC = "dynamic_agent_client";

export class AuthError extends Error {
	constructor(message, category = "auth") {
		super(message);
		this.category = category;
	}
}
export const fresh = (record, ttl = 600_000) => Number.isSafeInteger(record?.t) && Date.now() >= record.t && Date.now() - record.t < ttl;
export const validAccountId = id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
export const validVersion = value => typeof value === "string" && /^\d{1,4}(?:\.\d{1,4}){2}$/.test(value);
export const isSecret = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const isToken = value => typeof value === "string" && /^[!-~]{1,32768}$/.test(value);
export const isClient = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value) && value !== DYNAMIC;
export const hasPlanScope = scope => typeof scope === "string" && scope.split(/\s+/).includes("chatgpt.tokens.use.direct");
export const needsConsent = a => a?.needsConsent === true || (isToken(a?.idToken) && !hasPlanScope(a.scope));
export const needsRefresh = (account, now = Date.now()) =>
	account.expiresAt - now <= 300_000 && now >= (account.earliestRefreshAt ?? 0);

export function validRegistration(a) {
	return validAccountId(a?.id) && isClient(a.clientId) && typeof a.label === "string"
		&& typeof a.sub === "string" && !!a.sub.trim() && a.sub.length <= 512;
}

export function activeAccount(a) {
	return validRegistration(a) && hasPlanScope(a.scope) && a.needsConsent !== true
		&& isToken(a.accessToken) && isToken(a.refreshToken) && isSecret(a.secret)
		&& Number.isSafeInteger(a.expiresAt) && a.expiresAt > 0
		&& (a.earliestRefreshAt === undefined || (Number.isSafeInteger(a.earliestRefreshAt) && a.earliestRefreshAt >= 0 && a.earliestRefreshAt <= a.expiresAt))
		&& (a.paused === undefined || typeof a.paused === "boolean");
}

// 旧记录可能缺少短编号。只允许已脱敏邮箱进入管理页和面板。
export const maskedMail = label => /^([^@\s\x00-\x1f\x7f])\*{3}@([\w.-]{1,253})(?: \u00b7 [a-f0-9]{6})?$/.exec(label);
export const accountLabel = a => maskedMail(a.label) ? a.label : "ChatGPT · " + a.id.slice(0, 6);
