import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { ENTRY_PATH, OAUTH_HOST } from "../src/core/constants.mjs";
import { Storage } from "../src/core/deps.mjs";
import { clearSettings, loadArgs, readSettings, saveSettings } from "../src/config/settings.mjs";
import { initialize, panelInstallation } from "../src/security/migrate.mjs";
import { BROKEN, WRITE_FAILED, open, readSecret, seal, writeSecret } from "../src/security/vault.mjs";
import { checkToken, issueToken } from "../src/security/web-auth.mjs";
import { runPage } from "../src/web/pages.mjs";
import { getSecret } from "./vault-fixtures.mjs";

const MASTER = "SiriLLMStorageKey";
const SETTINGS = "SiriLLMSettings";
const ACCOUNTS = "SiriLLMOAuthAccounts";
const PANEL = "SiriLLMPanelToken";
const key = Buffer.from(Array.from({ length: 64 }, (_, i) => i)).toString("hex");
const otherKey = "fe".repeat(64);
const { store } = surge;

// 独立向量由 Python cryptography 的 AESSIV(bytes(range(64))) 生成。
// 明文为紧凑 JSON 的 UTF-8，关联数据为 [b"Siri-LLM:v1:SiriLLMSettings"]。
const value = { value: "示例密钥%🤖", line: "A\nB" };
const vector = { v: 1, data: "iyi2nkHLbalbyTrdv9GjepwDj067y9vHmbFR4T1hMdT2Q51wi++zY/oqqnyq75dS8SbBhOMK8PBVJ8w=" };

test("凭据 AES-SIV 封装与独立实现一致，长串、百分号和多字节内容原样往返", () => {
	assert.deepEqual(seal(SETTINGS, value, key), vector);
	assert.deepEqual(open(SETTINGS, vector, key), value);
	for (const item of [{}, [], { token: "A".repeat(32768), text: "😊%00%FF\n中文".repeat(360) }]) {
		assert.deepEqual(open(ACCOUNTS, seal(ACCOUNTS, item, key), key), item);
	}
});

test("跨安装或跨记录替换、篡改认证标签或正文一律失败", () => {
	assert.notDeepEqual(seal(SETTINGS, value, otherKey), vector);
	assert.notDeepEqual(seal(ACCOUNTS, value, key), vector);
	assert.throws(() => open(SETTINGS, vector, otherKey), /完整备份/);
	assert.throws(() => open(ACCOUNTS, vector, key), /完整备份/);
	const bytes = Buffer.from(vector.data, "base64");
	for (const i of [0, 15, 16, bytes.length - 1]) {
		const tampered = Buffer.from(bytes);
		tampered[i] ^= 1;
		assert.throws(() => open(SETTINGS, { v: 1, data: tampered.toString("base64") }, key), { message: BROKEN });
	}
});

test("拒绝非法密钥、未知版本、非规范 Base64 和额外明文字段", () => {
	for (const bad of [null, [key], "", key.toUpperCase(), key.slice(1), key + "0", "z".repeat(128)]) {
		assert.throws(() => seal(SETTINGS, value, bad), { message: BROKEN });
		assert.throws(() => open(SETTINGS, vector, bad), { message: BROKEN });
	}
	for (const box of [null, [], {}, { ...vector, v: 2 }, { ...vector, v: "1" }, { ...vector, token: "plaintext" }]) {
		assert.throws(() => open(SETTINGS, box, key), { message: BROKEN });
	}
	for (const data of [null, [vector.data], "A".repeat(20), vector.data.slice(0, -1), vector.data.replace("+", "-"), vector.data.replace(/w=$/, "x=")]) {
		assert.throws(() => open(SETTINGS, { v: 1, data }, key), { message: BROKEN });
	}
});

const t0 = Date.now();
const credentials = {
	RelayKey: { value: "legacy-api-secret", origin: "https://relay.test:443" },
	Custom_abc_Headers: { value: "X-Token: legacy-header", origin: "https://relay.test:443" },
	Custom_abc_Body: { value: '{"authorization":"legacy-body"}', origin: "https://relay.test:443" },
	GrokKey: { value: "", origin: "" },
};
const settings = {
	Provider: "relay", RelayURL: "https://relay.test/v1", RelayModel: "test-model",
	CustomIds: "abc", references: { Custom_abc_: "Relay" }, credentials,
};
const account = {
	id: "a".repeat(32), clientId: "client", label: "a***@example.test", sub: "subject",
	secret: "b".repeat(64), scope: "openid offline_access chatgpt.tokens.use.direct", expiresAt: t0 + 3600_000,
	accessToken: "legacy-access", refreshToken: "legacy-refresh", idToken: "legacy-id",
};
const records = {
	[ACCOUNTS]: [account, { id: "c".repeat(32), clientId: "second", label: "ChatGPT", sub: "second", needsConsent: true }],
	SiriLLMOAuthPending: { state: "d".repeat(64), nonce: "e".repeat(64), verifier: "f".repeat(64), id: account.id, previous: account.secret, clientId: "client", t: t0 },
	SiriLLMOAuthTicket: { ticket: "1".repeat(64), t: t0 },
	SiriLLMOAuthManagement: { session: "2".repeat(64), t: t0 },
	[PANEL]: { token: "3".repeat(32), t: t0 },
};
const untouched = {
	SiriLLMOAuthHost: "urn:uuid:cc569653-66d4-440b-a950-8d5e816f0ae9",
	SiriLLM: '{"ok":1}',
	["SiriLLMImage_" + "4".repeat(32)]: '{"mime":"image/png","b64":"YWJj"}',
	SiriLLMSearchCards: '[{"preview":"test"}]',
	SiriLLMSearchPhoto_test: '{"b64":"YWJj"}',
};

function legacy() {
	surge.reset();
	store.clear();
	for (const [name, raw] of Object.entries(untouched)) store.set(name, raw);
	for (const [name, record] of Object.entries({ [SETTINGS]: { ...settings, RelayKey: "legacy-unbound" }, ...records })) {
		store.set(name, JSON.stringify(record));
	}
}

function verifyMigration() {
	assert.deepEqual(JSON.parse(store.get(MASTER)), { v: 1, key, ready: true });
	assert.deepEqual(getSecret(store, SETTINGS), credentials);
	for (const [name, record] of Object.entries(records)) assert.deepEqual(getSecret(store, name), record);
	for (const [name, raw] of Object.entries(untouched)) assert.equal(store.get(name), raw);
	const raw = JSON.parse(store.get(SETTINGS));
	assert.deepEqual({ ...raw, credentials }, settings);
	const saved = JSON.stringify([...store].filter(([name]) => name !== MASTER));
	assert.doesNotMatch(saved, /legacy-|[bdef]{64}|1{64}|2{64}|3{32}/);
	assert.ok(!saved.includes(key));
}

test("升级前暂停使用旧凭据，升级后恢复来源、引用、账号和临时令牌，保留图片和搜图记录", () => {
	legacy();
	const before = new Map(store);
	for (const read of [loadArgs, () => readSecret(Storage, ACCOUNTS), () => issueToken(t0)]) assert.throws(read, /设置面板/);
	assert.deepEqual(store, before);
	initialize(Storage, key);
	verifyMigration();
	const args = loadArgs();
	assert.equal(args.RelayKey, credentials.RelayKey.value);
	assert.equal(args.Custom_abc_Key, args.RelayKey);
	assert.equal(args.Custom_abc_URL, args.RelayURL);
	assert.equal(args.Custom_abc_Headers, credentials.Custom_abc_Headers.value);
	assert.equal(args.Custom_abc_Body, credentials.Custom_abc_Body.value);
	assert.equal(args.GrokKey, "");
	assert.equal(checkToken(records[PANEL].token, t0 + 1000), true);
});

test("任何旧记录损坏时先停止迁移，原有记录和安装密钥均不写入", () => {
	for (const [name, invalid] of [
		[SETTINGS, { credentials: { RelayKey: { origin: "not-an-origin", value: "secret" } } }],
		[SETTINGS, { credentials: [] }],
		[ACCOUNTS, [{ id: account.id }]],
		["SiriLLMOAuthPending", { state: "d".repeat(64), verifier: "bad", t: t0 }],
		["SiriLLMOAuthTicket", { ticket: "invalid", t: t0 }],
		["SiriLLMOAuthManagement", { session: "invalid", t: t0 }],
		[PANEL, { token: "invalid", t: t0 }],
	]) {
		legacy();
		store.set(name, JSON.stringify(invalid));
		const before = new Map(store);
		assert.throws(() => initialize(Storage, key), { message: BROKEN });
		assert.deepEqual(store, before);
	}
});

test("首次写入、迁移中途或最终确认失败时禁止使用半成品，后续仅沿用已写入的密钥", () => {
	// 两次密钥写入、设置和全部账号及临时令牌。
	for (let stop = 1; stop <= 3 + Object.keys(records).length; stop++) {
		legacy();
		let writes = 0;
		const interrupted = {
			...Storage,
			setItem(name, data) {
				if (++writes !== stop) return Storage.setItem(name, data);
				if (stop === 3) throw new Error("legacy-access " + key);
				return stop === 5; // 宿主报告成功但未实际写入。
			},
		};
		assert.throws(() => initialize(interrupted, key), { message: WRITE_FAILED });
		assert.equal(writes, stop);
		assert.throws(loadArgs, /设置面板/);
		assert.throws(() => readSecret(Storage, ACCOUNTS), /设置面板/);
		if (stop === 1) assert.equal(store.has(MASTER), false);
		else {
			assert.deepEqual(JSON.parse(store.get(MASTER)), { v: 1, key, ready: false });
			const before = new Map(store);
			assert.throws(() => initialize(Storage, otherKey), { message: BROKEN });
			assert.deepEqual(store, before);
		}
		initialize(Storage, stop === 1 ? key : undefined);
		verifyMigration();
	}
});

test("只剩一条密文也不能重建密钥，中断后记录损坏不写入其他旧凭据", () => {
	for (const [name, data] of Object.entries({ [SETTINGS]: credentials, ...records })) {
		store.clear();
		const box = seal(name, data, key);
		store.set(name, JSON.stringify(name === SETTINGS ? { credentials: box } : box));
		const before = new Map(store);
		assert.throws(() => panelInstallation(Storage), /完整备份/);
		assert.throws(() => initialize(Storage, otherKey), /完整备份/);
		assert.deepEqual(store, before);
	}
	legacy();
	store.set(MASTER, JSON.stringify({ v: 1, key, ready: false }));
	store.set(PANEL, JSON.stringify(seal(PANEL, records[PANEL], otherKey)));
	const before = new Map(store);
	assert.throws(() => initialize(Storage), /完整备份/);
	assert.deepEqual(store, before);
});

test("迁移中断后已签发挑战，打开页面前丢钥也不能让浏览器生成候选密钥", () => {
	const page = url => {
		setInput({ url, argument: "LogLevel=OFF" });
		runPage();
		return surge.done.pop().response;
	};
	const entry = "https://" + OAUTH_HOST + ENTRY_PATH;
	legacy();
	initialize(Storage, key);
	store.set(MASTER, JSON.stringify({ v: 1, key, ready: false }));
	const redirect = page(entry);
	assert.equal(redirect.status, 302);
	assert.equal(page(redirect.headers.Location).status, 200);
	store.delete(MASTER);
	const before = new Map(store);
	for (const url of [redirect.headers.Location, entry]) {
		const blocked = page(url);
		assert.equal(blocked.status, 500);
		assert.equal(blocked.headers.Location, undefined);
		assert.match(blocked.body, /完整备份/);
		assert.doesNotMatch(blocked.body, /getRandomValues/);
		assert.deepEqual(store, before);
	}
});

test("误将密文放在设置根部时拒绝按普通字段读取、覆盖或在丢钥后重新初始化", () => {
	legacy();
	initialize(Storage, key);
	const misplaced = JSON.parse(store.get(SETTINGS)).credentials;
	store.set(SETTINGS, JSON.stringify(misplaced));
	const before = new Map(store);
	for (const action of [readSettings, loadArgs, saveSettings, clearSettings]) assert.throws(action, /完整备份/);
	assert.deepEqual(store, before);
	store.clear();
	store.set(SETTINGS, JSON.stringify(misplaced));
	assert.throws(() => initialize(Storage, otherKey), /完整备份/);
	assert.equal(store.has(MASTER), false);
	assert.equal(store.get(SETTINGS), JSON.stringify(misplaced));
});

test("仅设置整项为空串时视作已清除，空白密钥或凭据禁止重新初始化", () => {
	store.clear();
	store.set(SETTINGS, "");
	initialize(Storage, key);
	assert.deepEqual(readSettings(), {});
	for (const name of [MASTER, SETTINGS, ...Object.keys(records)]) {
		store.clear();
		store.set(name, name === SETTINGS ? JSON.stringify({ credentials: "" }) : "");
		const before = new Map(store);
		assert.throws(() => initialize(Storage, key), /完整备份/);
		assert.deepEqual(store, before);
	}
});

test("安装后不允许重建密钥，丢失、损坏或换错密钥均保护原有密文", () => {
	legacy();
	initialize(Storage, key);
	const original = new Map(store);
	for (const next of [undefined, otherKey]) assert.throws(() => initialize(Storage, next));
	assert.deepEqual(store, original);
	for (const bad of [undefined, "", "invalid", "null", '{"v":1}', JSON.stringify({ v: 1, key: otherKey, ready: true })]) {
		if (bad === undefined) store.delete(MASTER);
		else store.set(MASTER, bad);
		const before = new Map(store);
		for (const action of [readSettings, saveSettings, clearSettings, issueToken, () => readSecret(Storage, ACCOUNTS),
			() => writeSecret(Storage, ACCOUNTS, []), () => initialize(Storage, otherKey)]) {
			assert.throws(action, /完整备份/);
		}
		assert.deepEqual(store, before);
	}
});

test("禁止用明文、其他记录密文覆盖已加密设置或账号，读写均保留损坏记录", () => {
	legacy();
	initialize(Storage, key);
	for (const next of ["", credentials, JSON.parse(store.get(ACCOUNTS))]) {
		store.set(SETTINGS, JSON.stringify({ ...settings, credentials: next }));
		const before = new Map(store);
		for (const action of [readSettings, saveSettings, clearSettings]) assert.throws(action, /完整备份/);
		assert.deepEqual(store, before);
	}
	for (const bad of ["", JSON.stringify(records[ACCOUNTS]), store.get(PANEL), "broken"]) {
		store.set(ACCOUNTS, bad);
		assert.throws(() => readSecret(Storage, ACCOUNTS), /完整备份/);
		assert.throws(() => writeSecret(Storage, ACCOUNTS, []), /完整备份/);
		assert.equal(store.get(ACCOUNTS), bad);
	}
});
