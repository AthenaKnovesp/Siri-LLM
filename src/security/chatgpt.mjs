import { $app } from "../core/deps.mjs";
import { digest } from "./digest.mjs";
import { fetch } from "../oauth/qx.mjs";
import { LOGIN, NO_PLAN, PAUSED, accounts, refresh, registration, replaceAccount } from "../oauth/session.mjs";
import { AuthError, OAUTH_ROOT, accountLabel, activeAccount, isToken, maskedMail, needsConsent, needsRefresh, validAccountId, validVersion } from "../oauth/shared.mjs";

export { TICKET_KEY, isSecret, validAccountId } from "../oauth/shared.mjs";
export const isQX = $app === "Quantumult X";

function accountRecords(cache) {
	if (cache?.accounts) return cache.accounts;
	let items = [];
	if (isQX) {
		try {
			// 已绑定但登录不完整的账号仍需在面板标作「需重新授权」。
			items = accounts().filter(a => validAccountId(a?.id) && typeof a.label === "string");
		} catch (error) {
			if (cache) {
				cache.accountReadFailed = true;
				if (error instanceof AuthError) cache.accountError = error.message;
			} else if (error instanceof AuthError && error.category === "storage") throw error;
		}
	}
	if (cache) cache.accounts = items;
	return items;
}

// 不向网页返回凭据、注册号和登录归属。普通续期不影响归属，重新授权会生成新 secret。
export const accountList = cache => accountRecords(cache).map(a => ({
	id: a.id, label: accountLabel(a), active: activeAccount(a),
	...(a.paused === true && { paused: true }), ...(needsConsent(a) && { needsConsent: true }),
}));
const scope = a => digest(JSON.stringify([a.id, a.clientId, a.sub, a.secret]));
const find = (id, cache) => accountRecords(cache).find(a => a.id === id);
export const accountNeedsConsent = (id, cache) => needsConsent(find(id, cache));

export function accountScope(id, cache) {
	const a = find(id, cache);
	if (!activeAccount(a)) return;
	if (!cache) return scope(a);
	cache.scopes ??= {};
	return cache.scopes[id] ??= scope(a);
}

// 千问账户只显示已脱敏的邮箱，去掉管理页用来区分账号的短编号。
export function maskedAccountEmail(id, cache) {
	const a = find(id, cache);
	if (!activeAccount(a)) return;
	const mail = maskedMail(a.label);
	if (mail) return mail[1] + "...@" + mail[2];
}

// 仅在用户主动刷新诊断时检查本机后端，推理与续期均无需调用它。
export async function oauthStatus() {
	if (isQX) {
		try {
			const { status, body } = await fetch({ url: OAUTH_ROOT + "status", timeout: 2 });
			const data = JSON.parse(body);
			if (status === 200 && data?.ok === true && validVersion(data.version)) return { ready: true, version: data.version };
		} catch {}
	}
	return { ready: false };
}

// 每次发送前核对实际登录。令牌只在内存中用于认证与回显检查。
export async function chatgptAccess(cfg, deadline, inference, secrets, metrics) {
	let account = isQX && accounts().find(a => a?.id === cfg.accountId);
	if (needsConsent(account)) throw new AuthError(NO_PLAN);
	if (!activeAccount(account) || scope(account) !== cfg.accountScope) throw new AuthError(LOGIN);
	if (inference && account.paused) throw new AuthError(PAUSED, "usage");
	if (needsRefresh(account)) {
		account = await refresh(account, deadline, cfg.policy);
		// refresh 已在写入前后核对登录身份，避免再算一次凭据摘要。
		if (account.expiresAt <= Date.now()) throw new AuthError(LOGIN);
		if (inference && account.paused) throw new AuthError(PAUSED, "usage");
		metrics.refreshed = true;
	}
	secrets.push(account.accessToken, account.refreshToken, account.secret);
	if (isToken(account.idToken)) secrets.push(account.idToken);
	return account.accessToken;
}

// 旧请求的迟到错误不得影响新登录。只撤销了单个令牌时，也不能清掉已轮换的凭据。
export function stopChatgpt(cfg, pause, rejectedTokens) {
	const list = accounts();
	const current = list.find(a => a?.id === cfg.accountId);
	if (!activeAccount(current) || scope(current) !== cfg.accountScope) return;
	if (rejectedTokens && !rejectedTokens.includes(current.accessToken)) return;
	const { idToken, ...record } = current;
	replaceAccount(list, pause ? { ...record, paused: true } : registration(current));
}
