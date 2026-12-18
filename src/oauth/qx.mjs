import { ACCOUNT_KEY, PENDING, TICKET_KEY, MANAGEMENT, AuthError } from "./shared.mjs";
import { readSecret, writeSecret, VaultError } from "../security/vault.mjs";

const encrypted = new Set([ACCOUNT_KEY, PENDING, TICKET_KEY, MANAGEMENT]);
export { qxFetch as fetch } from "../core/qx-fetch.mjs";

// HTTP Backend 直接使用 QX 注入的参数，不能假定 globalThis 可写。
// 与面板共享的记录使用 JSON，本机注册的 host ID 为普通字符串。
const rawStorage = {
	rawItem: key => $prefs.valueForKey(key),
	setItem(key, value) {
		return $prefs.setValueForKey(typeof value === "string" ? value : JSON.stringify(value), key);
	},
};

export const Storage = {
	getItem(key, initial) {
		try {
			if (encrypted.has(key)) return readSecret(rawStorage, key, initial);
			const raw = rawStorage.rawItem(key);
			if (raw == null || raw === "") return initial;
			return key === "SiriLLMOAuthHost" ? raw : JSON.parse(raw);
		} catch (error) {
			throw new AuthError(error instanceof VaultError ? error.message : "QX 本地存储读取失败。", "storage");
		}
	},
	setItem(key, value) {
		return encrypted.has(key) ? writeSecret(rawStorage, key, value) : rawStorage.setItem(key, value);
	},
	removeItem: key => $prefs.removeValueForKey(key),
};

const statusLines = {
	200: "HTTP/1.1 200 OK",
	400: "HTTP/1.1 400 Bad Request",
	403: "HTTP/1.1 403 Forbidden",
	404: "HTTP/1.1 404 Not Found",
	500: "HTTP/1.1 500 Internal Server Error",
};

// Backend 只有文本响应。按 QX 原生协议交付，避免带入重写脚本的 bodyBytes 等字段。
export function respond({ status, headers, body }) {
	$done({ status: statusLines[status], headers: { ...headers, Connection: "Close" }, body });
}
