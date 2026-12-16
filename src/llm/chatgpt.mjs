import { secondsLeft } from "../core/budget.mjs";
import { chatgptAccess } from "../security/chatgpt.mjs";
import { UpstreamError } from "./errors.mjs";

/** 只在实际发请求前附加令牌。配置、缓存键和会话指纹始终只用稳定的授权身份。 */
export async function authorizeChatgpt(cfg, request, secrets, started, timeout) {
	const base = "https://api.openai.com/v1";
	if ((cfg.builtin ?? cfg.provider) !== "openai" || cfg.format !== "responses" || cfg.baseURL !== base ||
		request.url !== base + (request.body ? "/responses" : "/models") || !cfg.accountScope ||
		cfg.key || cfg.headers || cfg.body || cfg.userAgent || (cfg.speed !== undefined && cfg.speed !== "fast")) throw new UpstreamError("ChatGPT 账号配置有误。");
	const token = await chatgptAccess(cfg, timeout);
	const left = secondsLeft(started, timeout);
	if (left <= 0) throw new UpstreamError("ChatGPT 授权超时。");
	secrets.push(token);
	request.headers.Authorization = "Bearer " + token;
	return left;
}
