import { $app, Storage, fetch } from "../core/deps.mjs";
import { digest } from "./digest.mjs";
import { ACCOUNT_KEY, OAUTH_ROOT, activeAccount, needsRefresh, validAccountId } from "../oauth/shared.mjs";

export { TICKET_KEY, isSecret, validAccountId } from "../oauth/shared.mjs";
export const isQX = $app === "Quantumult X";

function accounts(cache) {
	if (cache?.accounts) return cache.accounts;
	const saved = isQX && Storage.getItem(ACCOUNT_KEY);
	const items = Array.isArray(saved) ? saved.filter(a => validAccountId(a?.id) && typeof a.label === "string") : [];
	if (cache) cache.accounts = items;
	return items;
}

// 只有这三个字段可以返回网页。退出清除会话，新授权生成新 secret，普通续期不变。
export const accountList = cache => accounts(cache).map(a => ({ id: a.id, label: a.label, active: activeAccount(a) }));
const scope = a => digest(JSON.stringify([a.id, a.clientId, a.sub, a.secret]));
const find = (id, cache) => accounts(cache).find(a => a.id === id);

export function accountScope(id, cache) {
	const a = find(id, cache);
	if (activeAccount(a)) return scope(a);
}

// 千问账户只显示已脱敏的邮箱，去掉管理页用来区分账号的短编号。
export function maskedAccountEmail(id, cache) {
	const a = find(id, cache);
	if (!activeAccount(a)) return;
	const mail = /^([^@\s\x00-\x1f\x7f])\*{3}@([\w.-]+)(?: \u00b7 [a-f0-9]{6})?$/.exec(a.label);
	if (mail) return mail[1] + "...@" + mail[2];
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
