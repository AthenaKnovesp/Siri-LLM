import { Storage } from "./qx.mjs";
import { headerOf } from "../core/headers.mjs";
import { AuthError, OAUTH_ROOT, QX_ORIGIN, TICKET_KEY, activeAccount, fresh, isSecret, validAccountId } from "./shared.mjs";
import { authorize, callback, logout, resume, summary } from "./accounts.mjs";
import { existing, refresh, save } from "./session.mjs";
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

function post(action, request) {
	const header = name => headerOf(request.headers, name);
	if ((request.method && request.method !== "POST") || !/^application\/json(?:;|$)/i.test(header("content-type")) ||
		typeof request.body !== "string" || request.body.length > 4096) return json({ error: DENIED }, 403);
	let data;
	try {
		data = JSON.parse(request.body);
	} catch {
		return json({ error: DENIED }, 400);
	}
	if (!data || typeof data !== "object" || Array.isArray(data) || (data.id !== undefined && !validAccountId(data.id))) return json({ error: DENIED }, 400);
	if (action === "refresh") {
		const secret = header("x-siri-refresh");
		if (header("origin") || !isSecret(secret) || !data.id) return json({ error: DENIED }, 403);
		const account = existing(data.id);
		if (!activeAccount(account) || account.secret !== secret) return json({ error: DENIED }, 403);
		return refresh(account).then(() => json({}));
	}
	const session = header("x-siri-management");
	if (header("origin") !== QX_ORIGIN || !isSecret(session) || (header("sec-fetch-site") && header("sec-fetch-site") !== "same-origin")) return json({ error: DENIED }, 403);
	if (action === "open") {
		const saved = Storage.getItem(TICKET_KEY);
		if (!fresh(saved, 60_000) || !isSecret(data.ticket) || data.ticket !== saved.ticket || !Storage.removeItem(TICKET_KEY)) return json({ error: DENIED }, 403);
		save(SESSION, { session, t: Date.now() });
		return json({ accounts: summary() });
	}
	const saved = Storage.getItem(SESSION);
	if (!fresh(saved) || saved.session !== session) return json({ error: DENIED }, 403);
	if (action === "authorize") return json({ url: authorize(data) });
	if (action === "resume" && data.id) {
		resume(data.id);
		return json({ accounts: summary() });
	}
	if ((action === "logout" || action === "remove") && data.id) {
		return logout(data.id, action === "remove").then(warning => json({ accounts: summary(), warning }));
	}
	return json({ error: "未知操作。" }, 404);
}

export function handleOAuth(request) {
	const host = headerOf(request?.headers, "host");
	if (host && "http://" + host !== QX_ORIGIN) return json({ error: DENIED }, 403);
	const target = request?.url ?? request?.path;
	if (typeof target !== "string") return json({ error: DENIED }, 403);
	const url = host && target.startsWith("/") ? QX_ORIGIN + target : target;
	if (!url.startsWith(OAUTH_ROOT)) return json({ error: DENIED }, 403);
	const suffix = url.slice(OAUTH_ROOT.length);
	const isGet = !request.method || request.method === "GET";
	const returning = isGet && suffix.startsWith("callback?");
	const failed = error => {
		// 上游及宿主异常可能包含完整 URL 或凭据，只显示脚本自有文案。
		const message = error instanceof AuthError ? error.message : "ChatGPT 账号操作失败，请检查网络和 QX 配置。";
		return returning ? page(message) : json({ error: message }, 400);
	};
	// 首页、票据和生成授权地址均为本机操作。只有需要访问上游的请求才异步结束。
	try {
		if (!suffix && isGet) return page();
		if (suffix === "status" && isGet) return json({ version: typeof __SIRI_LLM_VERSION__ === "undefined" ? "" : __SIRI_LLM_VERSION__ });
		const result = returning
			? callback(queryValues(suffix.slice("callback?".length))).then(() => page("已授权 ChatGPT 账号。请返回 Siri-LLM 设置面板，选择账号和模型并测试连接。"))
			: post(suffix, request);
		return result.catch ? result.catch(failed) : result;
	} catch (error) {
		return failed(error);
	}
}
