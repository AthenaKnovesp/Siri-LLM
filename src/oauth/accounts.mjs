import { Storage, fetch } from "./qx.mjs";
import { ACCOUNT_KEY, OAUTH_ROOT, activeAccount, hasPlanScope, isSecret, isToken, needsRefresh, validAccountId } from "./shared.mjs";
import { digestUtf8 } from "../security/digest.mjs";
import { ISSUER, challenge, verifyIdentity } from "./identity.mjs";

const PREFIX = "SiriLLMOAuth";
const PENDING = PREFIX + "Pending";
const HOST = PREFIX + "Host";
const DYNAMIC = "dynamic_agent_client";
const RESOURCE = "https://api.openai.com/v1";
const REDIRECT = OAUTH_ROOT + "callback";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const LOGIN = "请重新登录 ChatGPT。";
const NO_PLAN = "已验证身份，未获得 ChatGPT 套餐使用权限。请重新授权或手动选择 API Key。";
const INVALID = "授权参数无效或已过期，请从面板重新登录。";
const TERMINAL = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

export class AuthError extends Error {}
const isClient = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value) && value !== DYNAMIC;
export const fresh = (record, ttl = 600_000) => Number.isSafeInteger(record?.t) && Date.now() >= record.t && Date.now() - record.t < ttl;

export function save(key, value) {
	if (Storage.setItem(key, value) === false) throw new AuthError("QX 本地存储写入失败，请检查剩余空间。");
}

function accounts() {
	const list = Storage.getItem(ACCOUNT_KEY, []);
	if (!Array.isArray(list) || !list.every(item => validAccountId(item?.id) && isClient(item.clientId) &&
		typeof item.sub === "string" && typeof item.label === "string")) throw new AuthError("本地账号记录无效。");
	return list;
}

function existing(id) {
	const item = accounts().find(account => account.id === id);
	if (!item) throw new AuthError("未找到账号，请重新打开面板。");
	return item;
}

const needsConsent = account => !!account?.idToken && !hasPlanScope(account.scope);

export function summary() {
	const settings = Storage.getItem("SiriLLMSettings", {});
	return accounts().map(account => ({
		id: account.id, label: account.label, signedIn: activeAccount(account), needsConsent: needsConsent(account),
		count: Object.keys(settings).filter(key => /^(?:OpenAI|Custom_[a-z0-9]+_)AccountId$/.test(key) &&
			settings[key] === account.id && settings[key.slice(0, -9) + "AuthType"] === "chatgpt").length,
	}));
}

const encode = fields => Object.entries(fields).map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&");
const oauth = (method, fields) => fetch({
	url: ISSUER + "/api/accounts/oauth/" + method, method: "POST", timeout: 10,
	headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: encode(fields),
});

export function authorize({ id, host, state, nonce, verifier }) {
	if (!isSecret(state) || !isSecret(nonce) || !isSecret(verifier) || new Set([state, nonce, verifier]).size !== 3 ||
		typeof host !== "string" || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(host)) throw new AuthError(INVALID);
	const account = id === undefined ? null : existing(id);
	const hostId = Storage.getItem(HOST);
	if (!hostId) save(HOST, "urn:uuid:" + host);
	const pending = { id, state, nonce, verifier, t: Date.now(), clientId: account?.clientId, previous: account?.secret };
	save(PENDING, pending);
	return ISSUER + "/api/accounts/authorize?" + encode({
		client_id: account?.clientId ?? DYNAMIC, ...(!account && { agent_name_hint: "Siri-LLM" }),
		...(needsConsent(account) && { prompt: "consent" }),
		ext_agent_host_id: hostId || "urn:uuid:" + host, redirect_uri: REDIRECT, response_type: "code", scope: SCOPE, resource: RESOURCE,
		state, nonce, code_challenge_method: "S256", code_challenge: challenge(verifier),
	});
}

function tokens(data, previous) {
	const scope = data?.scope === undefined ? previous?.scope : data.scope;
	if (!hasPlanScope(scope)) return null;
	if (!isToken(data?.refresh_token)) throw new AuthError("未获得 ChatGPT 续期凭据，请重新授予离线访问权限。");
	if (!isToken(data.access_token) || typeof data.token_type !== "string" || !/^bearer$/i.test(data.token_type) ||
		!Number.isSafeInteger(data.expires_in) || data.expires_in <= 0 || data.expires_in > 86400) throw new AuthError("ChatGPT 返回的凭据无效。");
	const expiresAt = Date.now() + data.expires_in * 1000;
	const earliest = data.earliest_refresh_at ?? 0;
	if (!Number.isSafeInteger(earliest) || earliest < 0 || earliest * 1000 > expiresAt) throw new AuthError("ChatGPT 返回的刷新时间无效。");
	const earliestRefreshAt = earliest * 1000;
	return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt, earliestRefreshAt, scope };
}

async function identity(token, clientId, nonce) {
	if (!isToken(token)) throw new AuthError("缺少 ChatGPT 身份令牌。");
	const response = await fetch({ url: ISSUER + "/.well-known/jwks.json", method: "GET", timeout: 10 });
	if (response.status !== 200) throw new AuthError("无法获取 OpenAI 验签密钥。");
	try {
		return await verifyIdentity(token, JSON.parse(response.body), clientId, nonce);
	} catch {
		throw new AuthError("ChatGPT 身份验证失败，请重新登录。");
	}
}

export async function callback(params) {
	const pending = Storage.getItem(PENDING);
	if (!fresh(pending) || !isSecret(params.state) || params.state !== pending.state ||
		!isSecret(pending.verifier) || !isSecret(pending.nonce)) throw new AuthError(INVALID);
	// 立即清除 verifier，防止回调重放。只留本次标记，以免晚到的换码响应覆盖新授权或退出操作。
	save(PENDING, { state: pending.state, id: pending.id, t: pending.t });
	try {
		await exchange(params, pending);
	} finally {
		if (Storage.getItem(PENDING)?.state === pending.state) Storage.removeItem(PENDING);
	}
}

async function exchange(params, pending) {
	if (params.error) throw new AuthError("未完成授权。原有账号保持不变，请返回面板。");
	const clientId = params.client_id ?? pending.clientId;
	if (!isClient(clientId) || (pending.clientId && pending.clientId !== clientId) || !isToken(params.code)) throw new AuthError(INVALID);
	const response = await oauth("token", {
		grant_type: "authorization_code", client_id: clientId, code: params.code,
		code_verifier: pending.verifier, redirect_uri: REDIRECT, resource: RESOURCE,
	});
	if (response.status !== 200) throw new AuthError("ChatGPT 授权码交换失败，请重新登录。");
	const data = JSON.parse(response.body);
	const { sub, email } = await identity(data.id_token, clientId, pending.nonce);
	if (Storage.getItem(PENDING)?.state !== pending.state || !fresh(pending)) throw new AuthError(INVALID);
	const list = accounts();
	const previous = pending.id && existing(pending.id);
	if (previous && (previous.sub !== sub || previous.clientId !== clientId || previous.secret !== pending.previous)) throw new AuthError("账号身份或登录状态发生变化，请重新选择。");
	if (!previous && list.some(account => account.clientId === clientId)) throw new AuthError("该账号已注册，请选择重新授权。");
	const session = tokens(data);
	const id = previous?.id ?? digestUtf8("account:" + pending.nonce + clientId).slice(0, 32);
	const mail = typeof email === "string" && /^([^@\s])[^@\s]*@([\w.-]+)$/.exec(email);
	const label = (mail ? mail[1] + "***@" + mail[2] : "ChatGPT") + " · " + id.slice(0, 6);
	// 已确认身份但未授予套餐权限时，仅保留登录身份和注册，不能沿用上次的推理凭据。
	const record = { id, clientId, sub, label, idToken: data.id_token };
	if (session) Object.assign(record, session, { secret: digestUtf8(pending.nonce + session.refreshToken) });
	save(ACCOUNT_KEY, previous ? list.map(item => item.id === id ? record : item) : [...list, record]);
	if (!session) throw new AuthError(NO_PLAN);
}

function disconnect({ id, sub, clientId, label }, remove) {
	const list = accounts();
	save(ACCOUNT_KEY, remove ? list.filter(item => item.id !== id) : list.map(item => item.id === id ? { id, sub, clientId, label } : item));
}

export async function logout(id, remove) {
	const account = existing(id);
	if (Storage.getItem(PENDING)?.id === id) Storage.removeItem(PENDING);
	disconnect(account, remove);
	if (!isToken(account.refreshToken)) return;
	try {
		const response = await oauth("revoke", { client_id: account.clientId, token: account.refreshToken, token_type_hint: "refresh_token" });
		if (response.status === 200) return;
	} catch {}
	return "已清除本地凭据。远程撤销未确认，请到 ChatGPT 设置中断开应用。";
}

async function rotate(account) {
	const response = await oauth("token", {
		grant_type: "refresh_token", client_id: account.clientId, refresh_token: account.refreshToken, resource: RESOURCE,
	});
	const data = JSON.parse(response.body);
	const current = existing(account.id);
	if (current.secret !== account.secret || current.refreshToken !== account.refreshToken) throw new AuthError("账号状态已变化。");
	if (response.status !== 200) {
		if (TERMINAL.has(data?.error) || TERMINAL.has(data?.error?.code)) {
			disconnect(current, false);
			throw new AuthError(LOGIN);
		}
		throw new AuthError("ChatGPT 续期失败，请稍后再试。");
	}
	const next = tokens(data, current);
	const { id, clientId, sub, label, idToken } = current;
	const record = next ? { ...current, ...next } : { id, clientId, sub, label, idToken };
	save(ACCOUNT_KEY, accounts().map(item => item.id === id ? record : item));
	if (!next) throw new AuthError(NO_PLAN);
}

// 每次重写脚本可能有独立 JS 上下文。用 QX 的共享存储标记正在轮换的账号，等待时重新读取凭据。
// 标记的有效期覆盖上游请求的超时，宿主中止脚本后不会永久阻止后续刷新。
export async function refresh(id, secret) {
	const marker = PREFIX + "Refreshing_" + id;
	const start = Date.now();
	for (;;) {
		const account = existing(id);
		if (!activeAccount(account) || secret !== account.secret) throw new AuthError(LOGIN);
		if (!needsRefresh(account)) return;
		if (!fresh(Storage.getItem(marker), 15_000)) {
			save(marker, { t: Date.now() });
			try {
				return await rotate(account);
			} finally {
				Storage.removeItem(marker);
			}
		}
		if (Date.now() - start > 10_000) throw new AuthError("正在续期，请稍后再试。");
		await new Promise(resolve => setTimeout(resolve, 100));
	}
}
