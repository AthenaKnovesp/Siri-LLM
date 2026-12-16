import { $app, Storage, fetch } from "../core/deps.mjs";
import { digest } from "./digest.mjs";

export const isQX = $app === "Quantumult X";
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

function accounts() {
	const saved = isQX && Storage.getItem(ACCOUNT_KEY);
	return Array.isArray(saved) ? saved.filter(a => validAccountId(a?.id) && typeof a.label === "string") : [];
}

export function activeAccount(a) {
	return hasPlanScope(a?.scope) && isToken(a.accessToken) && isToken(a.refreshToken)
		&& Number.isSafeInteger(a.expiresAt) && Number.isSafeInteger(a.earliestRefreshAt ?? 0)
		&& typeof a.clientId === "string" && !!a.clientId && typeof a.sub === "string" && !!a.sub
		&& isSecret(a.secret);
}

// 只有这三个字段可以返回网页。退出清除会话，新授权生成新 secret，普通续期不变。
export const accountList = () => accounts().map(a => ({ id: a.id, label: a.label, active: activeAccount(a) }));
const scope = a => digest(JSON.stringify([a.id, a.clientId, a.sub, a.secret]));
const find = id => accounts().find(a => a.id === id);

export function accountScope(id) {
	const a = find(id);
	if (activeAccount(a)) return scope(a);
}

const SIGN_IN = "请重新登录 ChatGPT 账号。";

// 模型目录和推理共享同一登录。只向本机后端提交续期请求，轮换后的凭据仍由脚本从本地读。
export async function chatgptAccess(cfg, timeout) {
	const current = () => {
		const a = find(cfg.accountId);
		if (!activeAccount(a) || scope(a) !== cfg.accountScope) throw new Error(SIGN_IN);
		return a;
	};
	let a = current();
	if (needsRefresh(a)) {
		let ok;
		try {
			const response = await fetch({
				url: OAUTH_ROOT + "refresh", method: "POST", timeout,
				headers: { "Content-Type": "application/json", "X-Siri-Refresh": a.secret },
				body: JSON.stringify({ id: a.id }),
			});
			ok = response.status === 200 && JSON.parse(response.body).ok === true;
		} catch {}
		a = current();
		if (!ok) throw new Error("ChatGPT 续期失败，请检查 QX 本地后端及网络。");
	}
	if (a.expiresAt <= Date.now()) throw new Error(SIGN_IN);
	return a.accessToken;
}
