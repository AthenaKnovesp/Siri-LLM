import { BLOCKED, ORIGIN_ERROR, bindCredentials, credentialProvider } from "../security/credentials.mjs";
import { parseArgument } from "./config.mjs";
import { parseCustomName, parseIds, parseProviderId } from "./custom.mjs";
import { Storage } from "../core/deps.mjs";

/**
 * 设置面板里保存的设置。键名和模块参数同名，值都是文字。
 * 面板里保存过的项优先于模块参数；没保存过的项仍然用模块参数。
 * 不同脚本之间要共享数据，必须用同一个显式键名（Surge 的限制），和 src/core/state.mjs 一样。
 */
const KEY = "SiriLLMSettings";

// 凭据和普通字段分区保存，同一次宿主写入完成。来源信息不会混入面板参数。
function readRecord() {
	const raw = Storage.getItem(KEY);
	const saved = {};
	const credentials = {};
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		for (const [name, value] of Object.entries(raw)) {
			if (typeof value === "string" && name !== "credentials" && !credentialProvider(name)) saved[name] = value;
		}
		for (const [name, entry] of Object.entries(raw.credentials ?? {})) {
			if (!credentialProvider(name) || typeof entry?.value !== "string" || typeof entry.origin !== "string") continue;
			credentials[name] = entry;
			saved[name] = entry.value;
		}
	}
	return { saved, credentials };
}

export const readSettings = () => readRecord().saved;

/** 草稿、正式保存与运行时使用同一合并顺序。只有正式保存需要清理已删除的自定义项。 */
export function settingsSnapshot({ set = {}, remove = [] } = {}, prune = false) {
	const { saved, credentials } = readRecord();
	const defaults = parseArgument(globalThis.$argument);
	const next = { ...saved, ...set };
	for (const name of remove) delete next[name];
	if (prune) pruneCustom(next);
	const args = { ...defaults, ...next };
	bindCredentials(args, defaults, next, credentials, set);
	return { args, saved: next, credentials, previous: { ...defaults, ...saved } };
}

export const loadArgs = () => settingsSnapshot().args;

/** 只落盘已校验的快照，避免校验后再次读取、合并配置。宿主错误可能包含写入原文。 */
export function persistSettings({ saved, credentials, args }) {
	if (args[BLOCKED]) throw new Error(ORIGIN_ERROR);
	const record = {};
	for (const [name, value] of Object.entries(saved)) {
		if (credentialProvider(name)) (record.credentials ??= {})[name] = credentials[name];
		else record[name] = value;
	}
	try {
		const written = Object.keys(record).length ? Storage.setItem(KEY, record) : Storage.getItem(KEY) == null || Storage.removeItem(KEY);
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
			delete settings[`${task}Model`];
			delete settings[`${task}Effort`];
			delete settings[`${task}Speed`];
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
	const { saved, credentials } = readRecord();
	const kept = keepCustom ? Object.entries(saved).filter(([name]) => name === "CustomIds" || parseCustomName(name)) : [];
	persistSettings({ saved: Object.fromEntries(kept), credentials, args: {} });
}
