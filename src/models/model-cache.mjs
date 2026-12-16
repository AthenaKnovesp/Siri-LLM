import { Storage } from "../core/deps.mjs";
import { digest } from "../security/digest.mjs";
import { log } from "../core/log.mjs";
import { credentialIdentity } from "../llm/request.mjs";
import { EFFORTS, SPEEDS, normalizeSpeed } from "./modes.mjs";

// 目录最多保留 26 个来源，按最近使用排序。每个来源单独存，避免 Siri 记录实测时读写整份模型列表。
const INDEX = "SiriLLMModelIndex";
const PREFIX = "SiriLLMModels_";
const CHECKS = "SiriLLMModelChecks";
const MAX_SOURCES = 26;
const MAX_CHARS = 900_000;
const MAX_CHECKS = 100;

function accountId(cfg) {
	// 与合并实际请求头的规则一致，忽略大小写，同名时只取最后一个值。
	const headers = new Map();
	for (const [name, value] of Object.entries(cfg.headers ?? {})) headers.set(name.toLowerCase(), value);
	// 目录与档位验证共享来源，规则改变后旧记录不能作为依据。
	const identity = credentialIdentity(cfg);
	return digest(JSON.stringify([2, cfg.provider, cfg.baseURL, cfg.format, cfg.apiVersion, identity, cfg.userAgent, [...headers].sort()]));
}

function modelId(cfg) {
	return digest(JSON.stringify([cfg.body?.model || cfg.model, cfg.profile, cfg.format === "azure" ? cfg.model : undefined]));
}

function records(key) {
	const saved = Storage.getItem(key);
	return Array.isArray(saved) ? saved : [];
}

function index() {
	return records(INDEX).filter(item => typeof item?.id === "string" && /^[a-f0-9]{64}$/.test(item.id) && Number.isSafeInteger(item.size) && item.size > 0);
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
	if (item.created !== undefined && !validCreated(item.created)) return false;
	for (const key of ["thinking", "vision", "tools", "image", "priority", "standard"]) {
		if (item[key] !== undefined && typeof item[key] !== "boolean") return false;
	}
	if (item.adaptive !== undefined && item.adaptive !== false) return false;
	return validLevels(item.effort, EFFORTS) && validLevels(item.speed, SPEEDS) &&
		validLevels(item.unsupportedEffort, EFFORTS) && validLevels(item.unsupportedSpeed, SPEEDS);
}

function readCatalog(id) {
	const catalog = Storage.getItem(PREFIX + id);
	if (!Array.isArray(catalog?.ids) || !catalog.ids.every(validModelId) || !Number.isSafeInteger(catalog.t)) return;
	const caps = catalog.capabilities;
	if (!caps || typeof caps !== "object" || Array.isArray(caps) || !Object.values(caps).every(validCapabilities)) return;
	const { labels } = catalog;
	if (labels !== undefined && (!labels || typeof labels !== "object" || Array.isArray(labels) || !Object.entries(labels).every(([key, value]) => validModelId(key) && validLabel(value)))) return;
	return { ids: catalog.ids, capabilities: catalog.capabilities, ...(labels && { labels }), t: catalog.t, status: "cached" };
}

/** 一次面板请求内复用已校验的目录，命中时仍按实际访问顺序调整小索引。 */
export function cachedCatalog(cfg, cache = {}) {
	const id = accountId(cfg);
	const entries = cache.index ??= index();
	const pos = entries.findIndex(item => item.id === id);
	if (pos < 0) return;
	if (!Object.hasOwn(cache, id)) cache[id] = readCatalog(id);
	if (!cache[id]) return;
	if (pos > 0) {
		entries.unshift(...entries.splice(pos, 1));
		Storage.setItem(INDEX, entries);
	}
	return cache[id];
}

export function saveCatalog(cfg, catalog, force) {
	const id = accountId(cfg);
	const data = JSON.stringify(catalog);
	const previous = index();
	const entries = previous.filter(item => item.id !== id);
	entries.unshift({ id, size: data.length });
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
	for (const old of removed) Storage.removeItem(PREFIX + old);
	if (force) {
		// 刷新后允许再次尝试之前被拒绝的组合。
		const checks = records(CHECKS);
		const kept = checks.filter(item => item?.account !== id || item.accepted);
		if (kept.length !== checks.length) Storage.setItem(CHECKS, kept);
	}
	return true;
}

export function clearModelCache() {
	for (const { id } of index()) Storage.removeItem(PREFIX + id);
	Storage.removeItem(INDEX);
	Storage.removeItem(CHECKS);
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

export function readVerifications(cfg, cache = {}) {
	const checks = cache.checks ??= records(CHECKS);
	if (!checks.length) return [];
	const account = accountId(cfg);
	const model = modelId(cfg);
	return cache[account + model] ??= checks
		.filter(item => item?.account === account && item.model === model && Number.isSafeInteger(item.t))
		.map(verification)
		.filter(Boolean);
}

export function saveVerification(cfg, mode) {
	const result = verification(mode);
	if (!result) return;
	const account = accountId(cfg);
	const model = modelId(cfg);
	const other = records(CHECKS).filter(item => item?.account !== account || item.model !== model || item.tools !== result.tools || item.effort !== result.effort || item.speed !== result.speed || item.wireSpeed !== result.wireSpeed);
	// 实测记录只是辅助诊断，缓存写入失败不能吞掉模型回答或覆盖上游错误。
	try {
		if (Storage.setItem(CHECKS, [{ account, model, ...result, t: Date.now() }, ...other].slice(0, MAX_CHECKS)) !== false) return;
	} catch {}
	log.warn("没能保存模型参数的实测记录。");
}
