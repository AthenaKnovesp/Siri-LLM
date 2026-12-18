import { Storage, fetch } from "./qx.mjs";
import { VaultError } from "../security/vault.mjs";
import { ACCOUNT_KEY, AuthError, ISSUER, RESOURCE, activeAccount, fresh, hasPlanScope, isToken, needsRefresh, validRegistration } from "./shared.mjs";

export const LOGIN = "请重新登录 ChatGPT 账号。";
export const NO_PLAN = "未获得 ChatGPT 套餐使用权限，请重新授权。";
export const PAUSED = "已达使用上限，请查看用量后在账号管理中恢复。";
const TERMINAL = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);
const REFRESH_MS = 10_000;
export const authTimeout = () => new AuthError("ChatGPT 授权超时。", "auth_timeout");

export function save(key, value) {
	try {
		if (Storage.setItem(key, value)) return;
	} catch (error) {
		if (error instanceof VaultError) throw new AuthError(error.message, "storage");
	}
	throw new AuthError("QX 本地存储写入失败。", "storage");
}

export function accounts() {
	const list = Storage.getItem(ACCOUNT_KEY, []);
	if (!Array.isArray(list)) throw new AuthError("本地账号记录无效。", "storage");
	return list;
}

export function existing(id, list = accounts()) {
	const item = list.find(a => a?.id === id);
	if (!validRegistration(item)) throw new AuthError("未找到账号，请重新打开面板。");
	return item;
}

export const registration = ({ id, sub, clientId, label }) => ({ id, sub, clientId, label });
export const replaceAccount = (list, account) => save(ACCOUNT_KEY, list.map(a => a?.id === account.id ? account : a));

export const encode = fields => Object.entries(fields).map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&");
export const oauth = (method, fields, timeout = 10, policy) => fetch({
	url: ISSUER + "/api/accounts/oauth/" + method, method: "POST", timeout, policy,
	headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: encode(fields),
});

export function tokens(data, previous) {
	const { scope = previous?.scope, refresh_token: refreshToken, access_token: accessToken,
		token_type: type, expires_in: seconds, earliest_refresh_at: earliest = 0 } = data ?? {};
	if (scope !== undefined && typeof scope !== "string") throw new AuthError("ChatGPT 授权范围无效。");
	if (!hasPlanScope(scope)) return null;
	if (!isToken(refreshToken)) throw new AuthError("请授予 ChatGPT 离线访问权限。");
	if (!isToken(accessToken) || typeof type !== "string" || !/^bearer$/i.test(type) ||
		!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 86400) throw new AuthError("ChatGPT 凭据无效。");
	const expiresAt = Date.now() + seconds * 1000;
	if (!Number.isSafeInteger(earliest) || earliest < 0 || earliest * 1000 > expiresAt) throw new AuthError("ChatGPT 续期时间无效。");
	return { accessToken, refreshToken, expiresAt, earliestRefreshAt: earliest * 1000, scope };
}

function sameLogin(account, list = accounts()) {
	const current = list.find(a => a?.id === account.id);
	if (!activeAccount(current) || current.secret !== account.secret || current.clientId !== account.clientId || current.sub !== account.sub) throw new AuthError(LOGIN);
	return current;
}

async function rotate(account, remaining, policy) {
	const response = await oauth("token", {
		grant_type: "refresh_token", client_id: account.clientId, refresh_token: account.refreshToken, resource: RESOURCE,
	}, remaining / 1000, policy);
	const data = JSON.parse(response.body);
	const list = accounts();
	const current = sameLogin(account, list);
	// 迟到的回应不能覆盖其他脚本已换好的凭据，尤其不能据旧令牌失效而清除新令牌。
	if (current.refreshToken !== account.refreshToken) return current;
	if (response.status !== 200) {
		const code = data?.error?.code ?? data?.error;
		if ([400, 401, 403].includes(response.status) && TERMINAL.has(code)) {
			replaceAccount(list, registration(current));
			throw new AuthError(LOGIN);
		}
		if (code === "invalid_client") throw new AuthError("请检查 ChatGPT 客户端注册。");
		throw new AuthError("ChatGPT 续期失败，请稍后再试。");
	}
	const next = tokens(data, current);
	const record = registration(current);
	if (next) Object.assign(record, next, { secret: current.secret }, current.paused && { paused: true });
	else record.needsConsent = true;
	replaceAccount(list, record);
	if (!next) throw new AuthError(NO_PLAN);
	// QX 同一任务中也可能短暂读到轮换前的值。写入成功且登录未变时直接用本次替换值。
	const latest = sameLogin(account);
	return latest.refreshToken === account.refreshToken ? record : latest;
}

// 请求、面板和旧版回环共用 QX 的续期标记。有效期等于轮换上限，等候和续期均占用本次任务预算。
export async function refresh(account, deadline = Date.now() + REFRESH_MS * 2, policy) {
	const marker = "SiriLLMOAuthRefreshing_" + account.id;
	const waitUntil = Math.min(deadline, Date.now() + REFRESH_MS);
	for (;;) {
		const locked = fresh(Storage.getItem(marker), REFRESH_MS);
		const current = sameLogin(account);
		if (current.refreshToken !== account.refreshToken || !needsRefresh(current)) return current;
		if (!locked) break;
		const left = waitUntil - Date.now();
		if (left <= 0) throw authTimeout();
		await new Promise(resolve => setTimeout(resolve, Math.min(100, left)));
	}
	const t = Date.now();
	if (!(deadline - t >= 1000)) throw authTimeout();
	save(marker, { t });
	try {
		const remaining = Math.min(deadline, t + REFRESH_MS) - Date.now();
		if (remaining < 1000) throw authTimeout();
		return await rotate(account, remaining, policy);
	} catch (error) {
		if (error instanceof AuthError && error.category !== "storage") throw error;
		// 仅在同一登录的新凭据已落盘时继续，不使用过期令牌，也不重发续期请求。
		const latest = sameLogin(account);
		if (latest.refreshToken !== account.refreshToken) return latest;
		if (error instanceof AuthError) throw error;
		if (error?.kind === "script_timeout" || error?.kind === "network_timeout") throw authTimeout();
		throw new AuthError("ChatGPT 续期失败，请检查网络。");
	} finally {
		// 清理失败的标记会自动过期，不能把已完成的轮换变成失败。
		try {
			if (Storage.getItem(marker)?.t === t) Storage.removeItem(marker);
		} catch {}
	}
}
