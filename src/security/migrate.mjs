import { credentialProvider, validateCredentials } from "./credentials.mjs";
import { MASTER, SETTINGS, PANEL_TOKEN, VaultError, WRITE_FAILED, hasEnvelope, master, object, open, readJSON, seal, validKey } from "./vault.mjs";
import { ACCOUNT_KEY, MANAGEMENT, PENDING, TICKET_KEY, isSecret, validRegistration } from "../oauth/shared.mjs";

const RECORDS = [SETTINGS, ACCOUNT_KEY, PENDING, TICKET_KEY, MANAGEMENT, PANEL_TOKEN];

// 密钥遗失时在入口就提示恢复备份，避免浏览器生成新密钥。提交时仍需重新核对实际记录。
export function panelInstallation(storage) {
	const installation = master(storage);
	if (installation) return installation;
	for (const name of RECORDS) {
		const value = readJSON(storage, name);
		if (hasEnvelope(name === SETTINGS ? value?.credentials : value)) throw new VaultError();
	}
}

function verifiedWrite(storage, name, value) {
	try {
		if (storage.setItem(name, value) && JSON.stringify(readJSON(storage, name)) === JSON.stringify(value)) return;
	} catch {}
	throw new VaultError(WRITE_FAILED);
}

// 仅初始化接口可以读取旧记录。先检查所有记录再落盘，不能用新密钥接管已有密文。
function migrateValue(name, value, previous, key) {
	const encrypted = hasEnvelope(value);
	if (encrypted && !previous) throw new VaultError();
	const data = encrypted ? open(name, value, key) : value;
	if (name === SETTINGS) validateCredentials(data);
	else if (name === ACCOUNT_KEY) {
		if (!Array.isArray(data) || !data.every(validRegistration)) throw new VaultError();
	} else {
		if (!object(data) || !Number.isSafeInteger(data.t) || data.t <= 0) throw new VaultError();
		if (name === PANEL_TOKEN && !(typeof data.token === "string" && /^[0-9a-f]{32}$/.test(data.token))) throw new VaultError();
		if (name === TICKET_KEY && !isSecret(data.ticket)) throw new VaultError();
		if (name === MANAGEMENT && !isSecret(data.session)) throw new VaultError();
		if (name === PENDING && (!isSecret(data.state) || (data.verifier !== undefined && (!isSecret(data.verifier) || !isSecret(data.nonce))))) throw new VaultError();
	}
	if (encrypted) return value;
	const box = seal(name, data, key);
	if (JSON.stringify(open(name, box, key)) !== JSON.stringify(data)) throw new VaultError();
	return box;
}

export function initialize(storage, supplied) {
	const previous = master(storage);
	if (previous?.ready || (previous ? supplied !== undefined : !validKey(supplied))) throw new VaultError();
	const key = previous ? previous.key : supplied;
	const writes = [];
	for (const name of RECORDS) {
		const value = readJSON(storage, name);
		if (value === undefined) continue;
		let next;
		if (name === SETTINGS) {
			next = { ...value };
			// 无来源绑定的旧平铺凭据一直不参与合并，不保留它们的明文副本。
			for (const field of Object.keys(next)) if (credentialProvider(field)) delete next[field];
			if ("credentials" in next) next.credentials = migrateValue(name, value.credentials, previous, key);
		} else next = migrateValue(name, value, previous, key);
		if (JSON.stringify(next) !== JSON.stringify(value)) writes.push([name, next]);
	}
	// ready 只在全部写入核对通过后设置。中途退出时下次沿用原密钥，跳过已加密项。
	if (!previous) {
		if (master(storage)) throw new VaultError();
		verifiedWrite(storage, MASTER, { v: 1, key, ready: false });
	}
	for (const [name, value] of writes) verifiedWrite(storage, name, value);
	if (master(storage)?.key !== key) throw new VaultError();
	verifiedWrite(storage, MASTER, { v: 1, key, ready: true });
}
