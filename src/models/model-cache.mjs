import { Storage } from "../core/deps.mjs";
import { fingerprint, stamp } from "../core/records.mjs";
import { readState } from "../core/state.mjs";
import { digest } from "../security/digest.mjs";
import { requestSecrets, safeError } from "../security/redact.mjs";
import { log } from "../core/log.mjs";
import { configId, credentialIdentity } from "../llm/request.mjs";
import { EFFORTS, SPEEDS, applyModes, describeMode, normalizeSpeed } from "./modes.mjs";

// 目录最多保留 26 个来源，按最近使用排序。每个来源单独存，避免 Siri 记录实测时读写整份模型列表。
const INDEX = "SiriLLMModelIndex";
const PREFIX = "SiriLLMModels_";
const CHECKS = "SiriLLMModelChecks";
const MAX_SOURCES = 26;
const MAX_CHARS = 900_000;
const MAX_CHECKS = 100;

function accountId(cfg, cache, legacy = false) {
	// 与合并实际请求头的规则一致，忽略大小写，同名时只取最后一个值。
	const headers = new Map();
	for (const [name, value] of Object.entries(cfg.headers ?? {})) headers.set(name.toLowerCase(), value);
	// 目录与档位验证共享来源，规则改变后旧记录不能作为依据。
	const identity = legacy && !cfg.authType ? cfg.key : credentialIdentity(cfg);
	const input = JSON.stringify([2, cfg.provider, cfg.baseURL, cfg.format, cfg.apiVersion, identity, cfg.userAgent, [...headers].sort()]);
	if (!cache) return digest(input);
	const ids = cache.sources ??= new Map();
	if (!ids.has(input)) ids.set(input, digest(input));
	return ids.get(input);
}

function modelId(cfg, legacy = false) {
	const { model, ...extra } = cfg.body ?? {};
	const parts = [model || cfg.model, cfg.profile, cfg.format === "azure" ? cfg.model : undefined];
	// 没有扩展参数也要明确记录，避免删除参数后误中旧版未区分参数的实测。
	if (!legacy) parts.push(extra, cfg.maxTokens, cfg.maxTokens && cfg.maxTokensField, cfg.policy);
	return digest(JSON.stringify(parts));
}

function records(key) {
	const saved = Storage.getItem(key);
	return Array.isArray(saved) ? saved : [];
}

// 清理时间单独放在数组末尾，不占用实测名额。目录和档位只在提交结果时核对。
function storedChecks() {
	const items = records(CHECKS);
	const time = items.at(-1)?.clearedAt;
	const clearedAt = stamp(time) && time <= Date.now() ? time : 0;
	if (clearedAt) items.pop();
	return { items: items.slice(0, MAX_CHECKS), clearedAt };
}

function writeChecks(items, clearedAt) {
	return Storage.setItem(CHECKS, clearedAt ? [...items, { clearedAt }] : items) !== false;
}

function index() {
	return records(INDEX).filter(item => fingerprint(item?.id) && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= MAX_CHARS)
		.slice(0, MAX_SOURCES).map(({ id, size, t }) => ({ id, size, ...(stamp(t) && { t }) }));
}

export function validModelId(id) {
	return typeof id === "string" && /^[^\s\u0000-\u001f\u007f]{1,200}$/.test(id) && !Object.hasOwn(Object.prototype, id) && id !== "prototype";
}

export function validLabel(label) {
	return typeof label === "string" && label.trim() && label.length <= 200 && !/[\u0000-\u001f\u007f]/.test(label);
}

// 只接受正的毫秒时间戳，年份不超过四位，避免将毫秒误作秒再次换算。
export const validCreated = time => Number.isSafeInteger(time) && time > 0 && time < Date.UTC(10000, 0, 1);

function validLevels(values, allowed) {
	return values === undefined || (Array.isArray(values) && values.every(value => allowed.includes(value)));
}

function validCapabilities(item) {
	if (!item || typeof item !== "object" || Array.isArray(item)) return false;
	if (Object.keys(item).some(key => !["created", "thinking", "canDisable", "vision", "tools", "image", "imageOnly", "priority", "standard", "adaptive", "effort", "speed", "unsupportedEffort", "unsupportedSpeed"].includes(key))) return false;
	if (item.created !== undefined && !validCreated(item.created)) return false;
	for (const key of ["thinking", "vision", "tools", "image", "imageOnly", "priority", "standard"]) {
		if (item[key] !== undefined && typeof item[key] !== "boolean") return false;
	}
	if (item.adaptive !== undefined && item.adaptive !== false) return false;
	if (item.canDisable !== undefined && item.canDisable !== true) return false;
	return validLevels(item.effort, EFFORTS) && validLevels(item.speed, SPEEDS) &&
		validLevels(item.unsupportedEffort, EFFORTS) && validLevels(item.unsupportedSpeed, SPEEDS);
}

function readCatalog(id, cfg) {
	const catalog = Storage.getItem(PREFIX + id);
	if (!Array.isArray(catalog?.ids) || catalog.ids.length > 500 || !catalog.ids.every(validModelId) || !stamp(catalog.t)) return;
	const secrets = requestSecrets(cfg, true);
	const long = secrets.filter(value => value?.length >= 4);
	const safe = text => !secrets.includes(text) && safeError(text, ...long) === text;
	if (!catalog.ids.every(safe)) return;
	const ids = new Set(catalog.ids);
	if (ids.size !== catalog.ids.length) return;
	const caps = catalog.capabilities;
	if (!caps || typeof caps !== "object" || Array.isArray(caps) || !Object.entries(caps).every(([key, value]) => ids.has(key) && validCapabilities(value))) return;
	const { labels } = catalog;
	if (labels !== undefined && (!labels || typeof labels !== "object" || Array.isArray(labels) || !Object.entries(labels).every(([key, value]) => ids.has(key) && validLabel(value) && safe(value)))) return;
	return { ids: catalog.ids, capabilities: catalog.capabilities, ...(labels && { labels }), t: catalog.t, status: "cached" };
}

/** 一次面板请求内复用已校验的目录，命中时仍按实际访问顺序调整小索引。 */
export function cachedCatalog(cfg, cache = {}) {
	try {
		const entries = cache.index ??= index();
		if (!entries.length) return;
		const id = accountId(cfg, cache);
		const pos = entries.findIndex(item => item.id === id);
		if (pos < 0) return;
		if (!Object.hasOwn(cache, id)) cache[id] = readCatalog(id, cfg);
		if (!cache[id]) {
			cache.cacheFailed = true;
			return;
		}
		if (pos > 0 && !cache.readOnly) {
			entries.unshift(...entries.splice(pos, 1));
			try {
				if (Storage.setItem(INDEX, entries) === false) cache.cacheFailed = true;
			} catch {
				cache.cacheFailed = true;
			}
		}
		return cache[id];
	} catch {
		cache.cacheFailed = true;
	}
}

export function saveCatalog(cfg, catalog, force) {
	try {
		return writeCatalog(cfg, catalog, force);
	} catch {
		return false;
	}
}

function writeCatalog(cfg, catalog, force) {
	const id = accountId(cfg);
	const data = JSON.stringify(catalog);
	const previous = index();
	const latest = previous.find(item => item.id === id);
	if (latest?.t > catalog.t && latest.t <= Date.now()) {
		const current = readCatalog(id, cfg);
		if (current?.t > catalog.t) return current;
	}
	const { items: checks, clearedAt } = storedChecks();
	if (clearedAt && catalog.t <= clearedAt) return { ids: [], capabilities: {}, status: "empty" };
	const entries = previous.filter(item => item.id !== id);
	entries.unshift({ id, size: data.length, t: catalog.t });
	let size = entries.reduce((total, item) => total + item.size, 0);
	const removed = [];
	while (entries.length > MAX_SOURCES || size > MAX_CHARS) {
		const oldest = entries.pop();
		size -= oldest.size;
		removed.push(oldest.id);
	}
	// 先写小索引，目录写入失败时恢复索引。两项都成功后才能清理旧记录。
	if (!entries.length || Storage.setItem(INDEX, entries) === false) return false;
	let saved = false;
	try {
		saved = Storage.setItem(PREFIX + id, data) !== false;
	} finally {
		if (!saved) {
			if (previous.length) Storage.setItem(INDEX, previous);
			else Storage.removeItem(INDEX);
		}
	}
	if (!saved) return false;
	// 目录已经生效，淘汰或撤销旧验证失败不应让界面误报刷新失败。
	try {
		for (const old of removed) if (Storage.removeItem(PREFIX + old) === false) log.warn("旧模型目录未清理。");
		if (force) {
			const kept = checks.filter(item => item?.account !== id || item.accepted);
			if (kept.length !== checks.length && !writeChecks(kept, clearedAt)) log.warn("旧档位记录未清理。");
		}
	} catch {
		log.warn("模型缓存清理失败。");
	}
	return true;
}

export function clearModelCache() {
	try {
		for (const { id } of index()) if (!Storage.clearItem(PREFIX + id)) return false;
		return Storage.clearItem(INDEX) && Storage.clearItem(CHECKS) && writeChecks([], Date.now());
	} catch {
		return false;
	}
}

/** 只保存明确的档位和接受情况，不保存模型正文、错误原文、完整 usage 或请求参数。 */
function verification(mode) {
	if (typeof mode?.tools !== "boolean" || typeof mode.accepted !== "boolean") return;
	const result = { tools: mode.tools, accepted: mode.accepted, t: mode.t };
	for (const name of ["effort", "reportedEffort"]) {
		if (EFFORTS.includes(mode[name])) result[name] = mode[name];
		else if (name === "effort" && mode[name] !== undefined) return;
	}
	for (const name of ["speed", "reportedSpeed"]) {
		if (SPEEDS.includes(mode[name])) result[name] = mode[name];
		else if (name === "speed" && mode[name] !== undefined) return;
	}
	if (mode.wireSpeed !== undefined) {
		if (!result.speed || normalizeSpeed(mode.wireSpeed) !== result.speed) return;
		result.wireSpeed = mode.wireSpeed;
	}
	return result;
}

// 旧版档位本身不含额外参数。只恢复当前完整连接指纹能佐证的普通试测，不能转授给工具组合。
function legacyCheck(cfg, cache, checks, current) {
	if (!cfg.profile || !cfg.effort && !cfg.speed && !cfg.body) return;
	const mode = describeMode(cfg, applyModes(cfg, {}));
	if (mode.invalid || !mode.effort && !mode.speed) return;
	const same = item => item?.tools === false && item.effort === mode.effort && item.speed === mode.speed;
	if (current.some(same)) return;
	const model = modelId(cfg, true);
	const account = accountId(cfg, cache, true);
	const prior = verification(checks.find(item => same(item) && item.accepted === true && stamp(item.t) && item.model === model && item.account === account));
	if (!prior) return;
	const { connections, connectionStarts, test } = cache.state ??= readState();
	// 旧版也会把待验证的测试写入连接列表。新版另存开始时间，其他草稿的回执不影响旧连接。
	if (!connections?.length || test && (test.t < prior.t || test.pending && test.provider === cfg.provider &&
		!connectionStarts?.some(entry => entry.t === test.t))) return;
	const id = configId(prior.wireSpeed ? { ...cfg, wireSpeed: prior.wireSpeed } : cfg, { connectionOnly: true });
	if (connections.some(entry => entry.provider === cfg.provider && entry.id === id) &&
		!connectionStarts?.some(entry => entry.id === id)) return prior;
}

export function readVerifications(cfg, cache = {}) {
	let checks;
	try {
		checks = cache.checks ??= storedChecks().items;
	} catch {
		cache.cacheFailed = true;
		return [];
	}
	if (!checks.length) return [];
	const account = accountId(cfg, cache);
	const model = modelId(cfg);
	const current = cache[account + model] ??= checks
		.filter(item => item?.account === account && item.model === model && stamp(item.t))
		.map(verification)
		.filter(Boolean);
	const previous = legacyCheck(cfg, cache, checks, current);
	return previous ? [...current, previous] : current;
}

export function saveVerification(cfg, mode, started = Date.now()) {
	const result = verification(mode);
	if (!result) return;
	const account = accountId(cfg);
	const model = modelId(cfg);
	// 实测记录只是辅助诊断，读写失败不能吞掉模型回答。
	try {
		const { items: checks, clearedAt } = storedChecks();
		if (started <= clearedAt) return true;
		const matches = item => item?.account === account && item.model === model && item.tools === result.tools && item.effort === result.effort && item.speed === result.speed && item.wireSpeed === result.wireSpeed;
		const latest = checks.find(matches);
		if (stamp(latest?.t) && latest.t > started && latest.t <= Date.now()) return true;
		const other = checks.filter(item => !matches(item));
		if (writeChecks([{ account, model, ...result, t: started }, ...other].slice(0, MAX_CHECKS), clearedAt)) return true;
	} catch {}
	log.warn("没能保存模型参数的实测记录。");
	return false;
}
