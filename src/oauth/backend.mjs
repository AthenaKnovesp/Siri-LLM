import { Storage } from "../core/deps.mjs";
import { headerOf } from "../core/headers.mjs";
import { OAUTH_ROOT, QX_ORIGIN, TICKET_KEY, isSecret, validAccountId } from "../security/chatgpt.mjs";
import { AuthError, authorize, callback, fresh, logout, refresh, save, summary } from "./accounts.mjs";
import { headers, page } from "./page.mjs";

const SESSION = "SiriLLMOAuthManagement";
const DENIED = "请从 Siri-LLM 设置面板重新打开账号管理。";

const json = (data, status = 200) => ({
	status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
	body: JSON.stringify({ ok: status === 200, ...data }),
});

// QX 脚本不依赖 URL 或 URLSearchParams。重复字段不能覆盖前一个值。
function queryValues(query) {
	const result = Object.create(null);
	for (const pair of query.split("&")) {
		const eq = pair.indexOf("=");
		if (eq < 1) throw new AuthError("授权回调参数无效。");
		const key = decodeURIComponent(pair.slice(0, eq));
		if (Object.hasOwn(result, key)) throw new AuthError("授权回调字段重复。");
		result[key] = decodeURIComponent(pair.slice(eq + 1).replaceAll("+", " "));
	}
	return result;
}

async function post(action, request) {
	const header = name => headerOf(request.headers, name);
	if ((request.method && request.method !== "POST") || !/^application\/json(?:;|$)/i.test(header("content-type")) ||
		typeof request.body !== "string" || request.body.length > 4096) return json({ error: DENIED }, 403);
	const data = JSON.parse(request.body);
	if (!data || typeof data !== "object" || Array.isArray(data) || (data.id !== undefined && !validAccountId(data.id))) return json({ error: DENIED }, 400);
	if (action === "refresh") {
		const secret = header("x-siri-refresh");
		if (header("origin") || !isSecret(secret) || !data.id) return json({ error: DENIED }, 403);
		await refresh(data.id, secret);
		return json({});
	}
	const session = header("x-siri-management");
	if (header("origin") !== QX_ORIGIN || !isSecret(session)) return json({ error: DENIED }, 403);
	if (action === "open") {
		const saved = Storage.getItem(TICKET_KEY);
		if (!fresh(saved, 60_000) || !isSecret(data.ticket) || data.ticket !== saved.ticket || !Storage.removeItem(TICKET_KEY)) return json({ error: DENIED }, 403);
		save(SESSION, { session, t: Date.now() });
		return json({ accounts: summary() });
	}
	const saved = Storage.getItem(SESSION);
	if (!fresh(saved) || saved.session !== session) return json({ error: DENIED }, 403);
	if (action === "authorize") return json({ url: authorize(data) });
	if ((action === "logout" || action === "remove") && data.id) {
		const warning = await logout(data.id, action === "remove");
		return json({ accounts: summary(), warning });
	}
	return json({ error: "未知操作。" }, 404);
}

export async function handleOAuth(request) {
	const host = headerOf(request?.headers, "host");
	if (typeof request?.url !== "string" || !request.url.startsWith(OAUTH_ROOT) || (host && "http://" + host !== QX_ORIGIN)) return json({ error: DENIED }, 403);
	const suffix = request.url.slice(OAUTH_ROOT.length);
	const isGet = !request.method || request.method === "GET";
	if (!suffix && isGet) return page();
	const returning = isGet && suffix.startsWith("callback?");
	try {
		if (returning) {
			await callback(queryValues(suffix.slice("callback?".length)));
			return page("已授权 ChatGPT 账号。请返回 Siri-LLM 设置面板，选择账号和模型并测试连接。");
		}
		return await post(suffix, request);
	} catch (error) {
		// 上游及宿主异常可能包含完整 URL 或凭据，只显示脚本自有文案。
		const message = error instanceof AuthError ? error.message : "ChatGPT 账号操作失败，请检查网络和 QX 配置。";
		return returning ? page(message) : json({ error: message }, 400);
	}
}
