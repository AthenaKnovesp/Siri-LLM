import { BLOCKED, ORIGIN_ERROR, bindCredentials, credentialProvider, validateCredentials } from "../security/credentials.mjs";
import { parseArgument } from "./config.mjs";
import { customName, parseCustomName, parseIds, parseProviderId } from "./custom.mjs";
import { PROVIDERS } from "./providers.mjs";
import { normalizeRelayURL, origin } from "./urls.mjs";
import { SETTINGS as KEY, open, readJSON, seal, storageKey } from "../security/vault.mjs";
import { Storage } from "../core/deps.mjs";

/**
 * 设置面板里保存的设置。键名和模块参数同名，值都是文字。
 * 面板里保存过的项优先于模块参数；没保存过的项仍然用模块参数。
 * 不同脚本之间要共享数据，必须用同一个显式键名（Surge 的限制），和 src/core/state.mjs 一样。
 */
// 面板初始化和已生成的图片不依赖凭据解密。
export const logLevel = () => Storage.getItem(KEY)?.LogLevel ?? parseArgument(globalThis.$argument).LogLevel;
const customPrefixes = ids => parseIds(ids).map(id => customName(id, ""));

// 凭据和普通字段分区保存，同一次宿主写入完成。来源信息不会混入面板参数。
function readRecord(defaults = parseArgument(globalThis.$argument)) {
	const raw = readJSON(Storage, KEY);
	const saved = {};
	const credentials = {};
	const references = new Map();
	if (raw !== undefined) {
		for (const [name, value] of Object.entries(raw)) {
			if (typeof value === "string" && name !== "credentials" && name !== "references" && !credentialProvider(name)) saved[name] = value;
		}
		const values = Object.hasOwn(raw, "credentials") ? validateCredentials(open(KEY, raw.credentials, storageKey(Storage, raw.credentials))) : {};
		for (const [name, entry] of Object.entries(values)) {
			credentials[name] = entry;
			saved[name] = entry.value;
		}
		// 只展开同一品牌的一层引用。沿用来源的凭据绑定，不能拿目标地址重新绑定旧密钥。
		const refs = raw.references;
		if (refs && typeof refs === "object" && !Array.isArray(refs)) {
			const custom = customPrefixes(saved.CustomIds);
			for (const to of custom) {
				const from = refs[to];
				if (typeof from !== "string" || Object.hasOwn(refs, from)) continue;
				const provider = credentialProvider(from + "Key");
				const brand = custom.includes(from) ? saved[from + "Builtin"] || "relay" : provider;
				if (brand !== (saved[to + "Builtin"] || "relay") || !Object.hasOwn(PROVIDERS, brand)) continue;
				references.set(to, from);
				const url = saved[from + "URL"] ?? defaults[from + "URL"];
				if (url !== undefined) saved[to + "URL"] = url;
				const value = saved[from + "Key"] ?? defaults[from + "Key"];
				if (value) {
					saved[to + "Key"] = value;
					credentials[to + "Key"] = credentials[from + "Key"] ?? { value, origin: origin(PROVIDERS[brand].baseURL || defaults[from + "URL"]) };
				}
			}
		}
	}
	return { saved, credentials, references };
}

export const readSettings = () => readRecord().saved;

/** 草稿、正式保存与运行时使用同一合并顺序。只有正式保存需要清理已删除的自定义项。 */
export function settingsSnapshot({ set = {}, remove = [] } = {}, prune = false) {
	const defaults = parseArgument(globalThis.$argument);
	const { saved, credentials, references } = readRecord(defaults);
	// 单独编辑来源也要更新引用方。删除来源时保留原连接，修改引用方自身的连接时允许它脱离原组。
	if (references.size) {
		set = { ...set };
		const custom = customPrefixes(set.CustomIds ?? saved.CustomIds);
		const changed = name => Object.hasOwn(set, name) || remove.includes(name);
		const displayName = name => (remove.includes(name) ? defaults[name] : set[name] ?? saved[name] ?? defaults[name]) || PROVIDERS.relay.label;
		for (const [to, from] of references) {
			const deleted = from.startsWith("Custom_") ? !custom.includes(from) : from === "Relay" ? set.RelayURL === "" : set[from + "Key"] === "";
			if (!custom.includes(to) || deleted) continue;
			// 单独改名拆出中转时保留原连接，之后不再跟随来源更新地址和密钥。
			if (displayName(to + "DisplayName") !== displayName(from + "DisplayName")) {
				references.delete(to);
				continue;
			}
			if (["URL", "Key", "Builtin"].some(field => changed(to + field)) || changed(from + "Builtin")) continue;
			for (const field of ["URL", "Key"]) {
				const name = from + field;
				if (changed(name)) set[to + field] = remove.includes(name) ? defaults[name] ?? "" : set[name];
			}
		}
	}
	const next = { ...saved, ...set };
	for (const name of remove) delete next[name];
	if (prune) pruneCustom(next);
	const args = { ...defaults, ...next };
	bindCredentials(args, defaults, next, credentials, set);
	return { args, saved: next, credentials, references, previous: { ...defaults, ...saved } };
}

export const loadArgs = () => settingsSnapshot().args;

/** 只落盘已校验的快照，避免校验后再次读取、合并配置。宿主错误可能包含写入原文。 */
export function persistSettings({ saved, credentials, args, references }, groups = []) {
	if (args[BLOCKED]) throw new Error(ORIGIN_ERROR);
	const record = {};
	for (const [name, value] of Object.entries(saved)) {
		if (credentialProvider(name)) (record.credentials ??= {})[name] = credentials[name];
		else record[name] = value;
	}
	// 只合并本次操作的分组和已引用的分组。来源被删除后，下一份还在使用原连接的模型接手。
	const members = new Map();
	for (const [to, from] of references) {
		members.set(from, from);
		members.set(to, from);
	}
	for (const group of groups) for (const prefix of group) members.set(prefix, group[0]);
	const owners = new Map();
	for (const prefix of [...Object.values(PROVIDERS).map(p => p.arg), ...customPrefixes(saved.CustomIds)]) {
		if (!members.has(prefix) || args[prefix + "AuthType"] === "chatgpt") continue;
		const url = normalizeRelayURL(args[prefix + "URL"] || ""), key = args[prefix + "Key"] || "";
		if (!url && !key) continue;
		const identity = JSON.stringify([members.get(prefix), url, key]);
		if (!owners.has(identity)) owners.set(identity, prefix);
		else {
			(record.references ??= {})[prefix] = owners.get(identity);
			delete record[prefix + "URL"];
			delete record.credentials?.[prefix + "Key"];
		}
	}
	if (record.credentials) record.credentials = seal(KEY, validateCredentials(record.credentials), storageKey(Storage));
	try {
		const written = Object.keys(record).length ? Storage.setItem(KEY, record) : Storage.clearItem(KEY);
		if (written !== false) return saved;
	} catch {}
	throw new Error("设置保存失败，请检查本地存储。");
}

export const saveSettings = change => persistSettings(settingsSnapshot(change, true));

/**
 * 清掉不属于任何自定义服务商的残留：编号清单 CustomIds 里已经没有的那些，它们的设置项也一起删掉（删除服务商就是改编号清单）。
 * 编号清单空了就整项删掉。
 * @param {Record<string, string>} settings 要整理的设置（直接修改）
 */
export function pruneCustom(settings) {
	const ids = new Set(parseIds(settings.CustomIds));
	if (ids.size === 0) delete settings.CustomIds;
	for (const task of ["Compose", "Vision"]) {
		const id = parseProviderId(settings[`${task}Provider`]);
		if (id && !ids.has(id)) {
			delete settings[`${task}Provider`];
		}
	}
	for (const name of Object.keys(settings)) {
		const parsed = parseCustomName(name);
		if (parsed && !ids.has(parsed.id)) delete settings[name];
	}
}

/**
 * 清掉面板里保存的设置，之后用模块参数。
 * @param {{keepCustom?:boolean}} [options] keepCustom 为 true 时保留自定义服务商（它们不是对模块参数的改动，没有模块参数可以退回，删掉就丢了）
 */
export function clearSettings({ keepCustom = false } = {}) {
	const { saved, credentials, references } = readRecord();
	const kept = keepCustom ? Object.entries(saved).filter(([name]) => name === "CustomIds" || parseCustomName(name)) : [];
	const args = Object.fromEntries(kept);
	persistSettings({ saved: args, credentials, references, args });
}
