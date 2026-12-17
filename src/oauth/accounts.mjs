import { Storage, fetch } from "./qx.mjs";
import { ACCOUNT_KEY, AuthError, DYNAMIC, ISSUER, OAUTH_ROOT, RESOURCE, accountLabel, activeAccount, fresh, isClient, isSecret, isToken, needsConsent, validAccountId, validRegistration } from "./shared.mjs";
import { NO_PLAN, accounts, encode, existing, oauth, registration, replaceAccount, save, tokens } from "./session.mjs";
import { digestUtf8 } from "../security/digest.mjs";
import { challenge, verifyIdentity } from "./identity.mjs";

const PREFIX = "SiriLLMOAuth";
const PENDING = PREFIX + "Pending";
const HOST = PREFIX + "Host";
const REDIRECT = OAUTH_ROOT + "callback";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const INVALID = "授权参数无效或已过期，请从面板重新登录。";
const validHost = value => typeof value === "string" && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value);

export function summary() {
	const settings = Storage.getItem("SiriLLMSettings", {});
	return accounts().filter(validRegistration).map(account => ({
		id: account.id, label: accountLabel(account), signedIn: activeAccount(account), needsConsent: needsConsent(account), paused: account.paused === true,
		count: Object.keys(settings).filter(key => /^(?:OpenAI|Custom_[a-z0-9]+_)AccountId$/.test(key) &&
			settings[key] === account.id && settings[key.slice(0, -9) + "AuthType"] === "chatgpt").length,
	}));
}

export function authorize({ id, host, state, nonce, verifier }) {
	if (!isSecret(state) || !isSecret(nonce) || !isSecret(verifier) || new Set([state, nonce, verifier]).size !== 3 || !validHost(host)) throw new AuthError(INVALID);
	const account = id === undefined ? null : existing(id);
	const hostId = Storage.getItem(HOST);
	if (!hostId) save(HOST, "urn:uuid:" + host);
	else if (!hostId.startsWith("urn:uuid:") || !validHost(hostId.slice(9))) throw new AuthError(INVALID);
	const pending = { id, state, nonce, verifier, t: Date.now(), clientId: account?.clientId, previous: account?.secret };
	save(PENDING, pending);
	return ISSUER + "/api/accounts/authorize?" + encode({
		client_id: account?.clientId ?? DYNAMIC, ...(!account && { agent_name_hint: "Siri-LLM" }),
		...(needsConsent(account) && { prompt: "consent" }),
		ext_agent_host_id: hostId || "urn:uuid:" + host, redirect_uri: REDIRECT, response_type: "code", scope: SCOPE, resource: RESOURCE,
		state, nonce, code_challenge_method: "S256", code_challenge: challenge(verifier),
	});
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
		!isSecret(pending.verifier) || !isSecret(pending.nonce) ||
		(pending.id !== undefined && (!validAccountId(pending.id) || !isClient(pending.clientId)))) throw new AuthError(INVALID);
	// 立即清除 verifier，防止回调重放。只留本次标记，以免晚到的换码响应覆盖新授权或退出操作。
	save(PENDING, { state: pending.state, id: pending.id, t: pending.t });
	try {
		await exchange(params, pending);
	} finally {
		// verifier 已在换码前清除。残留的过期标记不能重放，也不能掩盖真实授权结果。
		try {
			if (Storage.getItem(PENDING)?.state === pending.state) Storage.removeItem(PENDING);
		} catch {}
	}
}

async function exchange(params, pending) {
	if (params.error !== undefined) throw new AuthError("未完成授权。原有账号保持不变，请返回面板。");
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
	const previous = pending.id && existing(pending.id, list);
	if (previous && (previous.sub !== sub || previous.clientId !== clientId || previous.secret !== pending.previous)) throw new AuthError("账号身份或登录状态发生变化，请重新选择。");
	if (!previous && list.some(account => account?.clientId === clientId)) throw new AuthError("该账号已注册，请选择重新授权。");
	const session = tokens(data);
	const id = previous?.id ?? digestUtf8("account:" + pending.nonce + clientId).slice(0, 32);
	const mail = typeof email === "string" && /^([^@\s])[^@\s]*@([\w.-]+)$/.exec(email);
	const label = (mail ? mail[1] + "***@" + mail[2] : "ChatGPT") + " · " + id.slice(0, 6);
	// 已确认身份但未授予套餐权限时，仅保留登录身份和注册，不能沿用上次的推理凭据。
	const record = { id, clientId, sub, label };
	if (session) Object.assign(record, session, { secret: digestUtf8(pending.nonce + session.refreshToken) });
	else record.needsConsent = true;
	if (previous) replaceAccount(list, record);
	else save(ACCOUNT_KEY, [...list, record]);
	if (!session) throw new AuthError(NO_PLAN + "也可在面板中手动选择 API Key。");
}

export async function logout(id, remove) {
	const list = accounts();
	const account = existing(id, list);
	if (Storage.getItem(PENDING)?.id === id && !Storage.removeItem(PENDING)) throw new AuthError("无法取消正在进行的授权。");
	if (remove) save(ACCOUNT_KEY, list.filter(item => item?.id !== id));
	else replaceAccount(list, registration(account));
	if (!isToken(account.refreshToken)) return;
	try {
		const response = await oauth("revoke", { client_id: account.clientId, token: account.refreshToken, token_type_hint: "refresh_token" });
		if (response.status === 200) return;
	} catch {}
	return "已清除本地凭据。远程撤销未确认，请到 ChatGPT 设置中断开应用。";
}

// 只由用户在本机管理页明确恢复。保留原登录归属和测试资格。
export function resume(id) {
	const list = accounts();
	const current = existing(id, list);
	if (!activeAccount(current) || !current.paused) throw new AuthError("当前账号未暂停。");
	const { paused, idToken, ...record } = current;
	replaceAccount(list, record);
}
