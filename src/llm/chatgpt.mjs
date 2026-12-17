import { secondsLeft } from "../core/budget.mjs";
import { chatgptAccess, stopChatgpt } from "../security/chatgpt.mjs";
import { AuthError, RESOURCE } from "../oauth/shared.mjs";
import { authTimeout } from "../oauth/session.mjs";
import { UpstreamError } from "./errors.mjs";

const failure = error => Object.assign(new UpstreamError(error instanceof AuthError ? error.message : "ChatGPT 授权失败。"),
	{ stage: "auth", category: error instanceof AuthError ? error.category : "auth" });

/** 只在实际发请求前附加令牌。配置、缓存键和会话指纹始终只用稳定的授权身份。 */
export async function authorizeChatgpt(cfg, request, secrets, started, timeout, metrics = {}) {
	const start = Date.now();
	metrics.refreshed ??= false;
	try {
		if (cfg.authType !== "chatgpt" || (cfg.builtin ?? cfg.provider) !== "openai" || cfg.format !== "responses" || cfg.baseURL !== RESOURCE ||
			request.url !== RESOURCE + (request.body ? "/responses" : "/models") || !cfg.accountScope ||
			cfg.key || cfg.headers || cfg.body || cfg.userAgent || (cfg.speed !== undefined && cfg.speed !== "fast")) throw new AuthError("ChatGPT 账号配置有误。");
		const token = await chatgptAccess(cfg, started + timeout * 1000, !!request.body, secrets, metrics);
		const left = secondsLeft(started, timeout);
		if (!(left > 0)) throw authTimeout();
		request.headers.Authorization = "Bearer " + token;
		return left;
	} catch (error) {
		throw failure(error);
	} finally {
		metrics.authMs = (metrics.authMs ?? 0) + Date.now() - start;
	}
}

/** 只处理明确的机器错误码，不能因网络异常、单独的 401 或普通限流清除身份。 */
export function handleChatgptError(cfg, error, secrets) {
	const pause = error.code === "subscription_sharing_usage_limit_exceeded";
	if (cfg.authType !== "chatgpt" || !(pause || /^(?:access_token|token|authorization)_revoked$/.test(error.code))) return error;
	try {
		stopChatgpt(cfg, pause, pause || error.code === "authorization_revoked" ? undefined : secrets);
		error.category = pause ? "usage" : "auth";
		return error;
	} catch (reason) {
		const issue = failure(reason);
		issue.message = error.message + issue.message;
		issue.status = error.status;
		return issue;
	}
}
