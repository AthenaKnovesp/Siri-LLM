import { AES } from "@stablelib/aes";
import { SIV } from "@stablelib/siv";
import { base64Size, base64ToBytes, bytesToBase64 } from "../core/bytes.mjs";

export const MASTER = "SiriLLMStorageKey";
export const PANEL_TOKEN = "SiriLLMPanelToken";
export const SETTINGS = "SiriLLMSettings";
export const BROKEN = "本机密钥或加密凭据损坏，请恢复包含密钥和凭据的完整备份。";
export const PENDING_SETUP = "请从千问的「反馈与申诉」打开设置面板，完成本机凭据加密。";
export const WRITE_FAILED = "本机凭据保存失败，请检查本地存储并重新打开设置面板。";

// 只允许将固定消息交给宿主和网页，读写异常可能包含完整凭据。
export class VaultError extends Error {
	constructor(message = BROKEN) {
		super(message);
		this.category = "storage";
	}
}

export const validKey = key => typeof key === "string" && /^[a-f0-9]{128}$/.test(key);
export const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const hasEnvelope = value => object(value) && ("v" in value || "data" in value);

// 与普通缓存不同，密钥和密文不能将损坏的 JSON 当作未保存。
export function readJSON(storage, name) {
	try {
		const raw = storage.rawItem(name);
		// Stash 删除设置时写入空串。安装密钥和加密记录不会以空串保存。
		if (raw == null || (raw === "" && name === SETTINGS)) return;
		if (typeof raw !== "string") throw new VaultError();
		const value = JSON.parse(raw);
		// 设置只有 credentials 字段加密。错位恢复的整条密文不能当作普通配置。
		if (name === SETTINGS && (!object(value) || hasEnvelope(value))) throw new VaultError();
		return value;
	} catch {
		throw new VaultError();
	}
}

export function master(storage) {
	const record = readJSON(storage, MASTER);
	if (record === undefined) return;
	if (!object(record) || record.v !== 1 || !validKey(record.key) || typeof record.ready !== "boolean") throw new VaultError();
	return record;
}

export function storageKey(storage, box) {
	const record = master(storage);
	if (!record && hasEnvelope(box)) throw new VaultError();
	if (!record?.ready) throw new VaultError(PENDING_SETUP);
	return record.key;
}

// 代理脚本没有统一的 TextEncoder / TextDecoder。输入是 JSON 或固定的 ASCII 用途标识。
function utf8(text) {
	const bytes = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
	return Uint8Array.from(bytes, c => c.charCodeAt(0));
}

function decode(bytes) {
	let text = "";
	for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
	return JSON.parse(decodeURIComponent(text.replace(/[%\x80-\xff]/g, c => "%" + c.charCodeAt(0).toString(16))));
}

// RFC 5297。每次操作独立初始化，不在脚本间维护计数器，也不要求续期脚本提供随机数。
function cipher(key) {
	if (!validKey(key)) throw new VaultError();
	const bytes = Uint8Array.from(key.match(/../g), hex => parseInt(hex, 16));
	const siv = new SIV(AES, bytes);
	bytes.fill(0);
	return siv;
}

const context = name => [utf8("Siri-LLM:v1:" + name)];

export function seal(name, value, key) {
	const siv = cipher(key);
	try {
		return { v: 1, data: bytesToBase64(siv.seal(context(name), utf8(JSON.stringify(value)))) };
	} finally {
		siv.clean();
	}
}

export function open(name, box, key) {
	if (!object(box) || box.v !== 1 || Object.keys(box).length !== 2 || base64Size(box.data) <= 16) throw new VaultError();
	const siv = cipher(key);
	try {
		const bytes = siv.open(context(name), base64ToBytes(box.data));
		if (!bytes) throw new VaultError();
		return decode(bytes);
	} catch {
		throw new VaultError();
	} finally {
		siv.clean();
	}
}

export function readSecret(storage, name, initial) {
	const box = readJSON(storage, name);
	if (box === undefined) return initial;
	return open(name, box, storageKey(storage, box));
}

export function writeSecret(storage, name, value) {
	const box = readJSON(storage, name);
	const key = storageKey(storage, box);
	// 覆盖短期票据等记录前也要认证旧值，避免写入请求悄悄覆盖损坏的密文。
	if (box !== undefined) open(name, box, key);
	return storage.setItem(name, seal(name, value, key));
}

// 即使脚本没有系统随机源，也用安装密钥认证一次性的会话标识。
// 空消息的 SIV 是 128 位认证标签，专用关联数据将它与存储密文隔离。
export function sessionToken(key, id) {
	const siv = cipher(key);
	try {
		const tag = siv.seal([utf8("Siri-LLM:panel-session"), utf8(id)], new Uint8Array());
		return Array.from(tag, byte => byte.toString(16).padStart(2, "0")).join("");
	} finally {
		siv.clean();
	}
}
