import { Storage } from "../core/deps.mjs";
import { digestUtf8 } from "./digest.mjs";
import { PANEL_TOKEN as KEY, VaultError, WRITE_FAILED, open, readJSON, seal, sessionToken, storageKey } from "./vault.mjs";

/**
 * 设置面板的访问令牌。
 * 面板的地址是固定的，任何网页都可以试着往它发请求，所以修改设置、测试模型这些操作必须带上令牌。
 * 令牌只出现在跳转后的面板地址和面板页面里，别的网页拿不到。
 * 链接超过两小时没人用就失效，要重新从设置里点一次「反馈与申诉」。
 */
const CHALLENGE = "SiriLLMInitChallenge";
/** 令牌多久没用就失效（毫秒） */
export const TOKEN_TTL = 2 * 60 * 60 * 1000;

/**
 * 生成临时标识，不用于生成安装密钥。面板访问令牌还须使用独立的密钥认证。
 * @param {number} [bytes] 随机字节数，默认 16（令牌长 32 个字符）
 * @param {{getRandomValues?:(array:Uint8Array)=>unknown}|undefined} [source] 随机数来源，测试时可以传入替身
 * @returns {string} 令牌
 */
export function randomToken(bytes = 16, source = globalThis.crypto) {
	const data = new Uint8Array(bytes);
	if (typeof source?.getRandomValues === "function") source.getRandomValues(data);
	else for (let i = 0; i < bytes; i++) data[i] = Math.floor(Math.random() * 256);
	return Array.from(data, byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * 两段文字是否相同。逐字比较、不会因为前面不同就提前结束，避免靠响应时间猜令牌。
 * @param {string} a 文字
 * @param {string} b 文字
 * @returns {boolean} 相同返回 true
 */
function sameText(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

// 首次进入的挑战仅能提交初始化请求，不能用于读取设置或调用模型。
export function issueChallenge(now = Date.now()) {
	const value = randomToken();
	if (!Storage.setItem(CHALLENGE, { hash: digestUtf8(value), t: now })) throw new Error("初始化请求保存失败。");
	return value;
}

export function checkChallenge(value, consume = false, now = Date.now()) {
	const saved = Storage.getItem(CHALLENGE);
	return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) &&
		Number.isSafeInteger(saved?.t) && now >= saved.t && now - saved.t < 60_000 &&
		typeof saved.hash === "string" && sameText(digestUtf8(value), saved.hash) &&
		(!consume || !!Storage.removeItem(CHALLENGE));
}

function liveToken(box, key, now) {
	if (box === undefined) return;
	const saved = open(KEY, box, key);
	if (typeof saved?.token !== "string" || !/^[0-9a-f]{32}$/.test(saved.token) || !Number.isSafeInteger(saved.t) || saved.t <= 0) throw new VaultError();
	if (now >= saved.t && now - saved.t < TOKEN_TTL) return saved.token;
}

// 重复进入时复用有效链接，超过两小时或时钟倒退后换新。
export function issueToken(now = Date.now()) {
	const box = readJSON(Storage, KEY);
	const key = storageKey(Storage, box);
	const token = liveToken(box, key, now) ?? sessionToken(key, now + ":" + randomToken());
	if (!Storage.setItem(KEY, seal(KEY, { token, t: now }, key))) throw new Error("面板令牌保存失败。");
	return token;
}

export function checkToken(candidate, now = Date.now()) {
	if (typeof candidate !== "string" || !/^[0-9a-f]{32}$/.test(candidate)) return false;
	const box = readJSON(Storage, KEY);
	if (box === undefined) return false;
	const key = storageKey(Storage, box);
	const token = liveToken(box, key, now);
	if (!token || !sameText(candidate, token)) return false;
	// 有效令牌续写失败时仍须拦截本次操作，但不能让面板按链接过期处理并清空草稿。
	try {
		if (Storage.setItem(KEY, seal(KEY, { token, t: now }, key))) return true;
	} catch {}
	throw new VaultError(WRITE_FAILED);
}
