import { randomBytes } from "node:crypto";
import { open, seal } from "../src/security/vault.mjs";

const MASTER = "SiriLLMStorageKey";
const SETTINGS = "SiriLLMSettings";

/** 用于已完成初始化的宿主。首次安装和迁移测试应从空存储开始。 */
export function seedVault(store) {
	if (!store.has(MASTER)) store.set(MASTER, JSON.stringify({ v: 1, key: randomBytes(64).toString("hex"), ready: true }));
	return JSON.parse(store.get(MASTER)).key;
}

export function putSecret(store, name, value) {
	const box = seal(name, value, seedVault(store));
	const record = name === SETTINGS ? { ...JSON.parse(store.get(name) ?? "{}"), credentials: box } : box;
	store.set(name, JSON.stringify(record));
}

export function getSecret(store, name) {
	if (!store.has(name)) return;
	const record = JSON.parse(store.get(name));
	const box = name === SETTINGS ? record.credentials : record;
	if (box !== undefined) return open(name, box, JSON.parse(store.get(MASTER)).key);
}
