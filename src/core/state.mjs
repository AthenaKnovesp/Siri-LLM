import { Storage } from "./deps.mjs";
import { CHUNK_CHARS, MAX_CHUNKS, base64Size, crc32 } from "./bytes.mjs";
import { count, fingerprint, readRecord, shortText, stamp, version } from "./records.mjs";
import { safeError } from "../security/redact.mjs";
import { APP, VERSION } from "./platform.mjs";

/** 持久化键名：请求脚本写入，面板脚本读取（Surge 里不同脚本共享数据必须用同一个显式键名） */
const KEY = "SiriLLM";
/** 图片存在 SiriLLMImage_<id>，值是 { mime, b64 }；大图拆成几块，后面的块存在 SiriLLMImage_<id>_<序号>，值是 { b64 } */
const IMAGE_PREFIX = "SiriLLMImage_";
export { CHUNK_CHARS, MAX_CHUNKS };
/** 本地最多留几张图、所有图加起来最多几块 */
const KEEP_IMAGES = 5;
const KEEP_CHUNKS = 6;
/** 请求记录最多留几条（设置面板的「最近请求」用） */
export const KEEP_HISTORY = 20;
/** 6 家内置服务商加上最多 20 份自定义配置。 */
const KEEP_CONNECTIONS = 26;

/**
 * 读取已保存的状态。
 * @returns {{last?:object,lastAccount?:{name:string,t:number},test?:object,connections?:object[],connectionStarts?:object[],imageTests?:object[],testsClearedAt?:number,balance?:object,images?:{id:string,n:number}[],history?:object[],ok?:number,fail?:number,passed?:number}} 没有数据时是空对象
 */
export function readState() {
	let raw;
	try {
		raw = Storage.getItem(KEY);
	} catch {
		// 读失败时不能用空状态覆盖旧记录。
		return { readFailed: true };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const state = {};
	for (const name of ["ok", "fail", "passed"]) if (count(raw[name])) state[name] = raw[name];
	const last = readRecord(raw.last), test = readRecord(raw.test, true);
	if (last && !last.pass) state.last = last;
	if (test) state.test = test;
	if (Array.isArray(raw.history)) state.history = raw.history.slice(0, KEEP_HISTORY).map(item => readRecord(item)).filter(Boolean);
	const { lastAccount, balance } = raw;
	if (shortText(lastAccount?.name) && stamp(lastAccount.t)) state.lastAccount = { name: safeError(lastAccount.name), t: lastAccount.t, ...(version(lastAccount.version) && { version: lastAccount.version }) };
	if (shortText(balance?.id) && shortText(balance.text) && stamp(balance.t)) state.balance = { id: balance.id, text: balance.text, t: balance.t };
	if (Array.isArray(raw.connections)) state.connections = passedConnections(raw);
	if (Array.isArray(raw.connectionStarts)) state.connectionStarts = raw.connectionStarts.slice(0, KEEP_CONNECTIONS)
		.filter(entry => fingerprint(entry?.id) && stamp(entry.t)).map(({ id, t }) => ({ id, t }));
	if (stamp(raw.testsClearedAt)) state.testsClearedAt = raw.testsClearedAt;
	if (Array.isArray(raw.imageTests)) state.imageTests = readImageTests(raw);
	if (Array.isArray(raw.images)) {
		state.images = [];
		for (const value of raw.images.slice(-KEEP_IMAGES)) {
			const { id, n } = typeof value === "string" ? { id: value, n: 1 } : value ?? {};
			if (typeof id === "string" && /^[a-f0-9]{32}$/.test(id) && count(n) && n >= 1 && n <= MAX_CHUNKS && !state.images.some(item => item.id === id)) state.images.push({ id, n });
		}
	}
	return state;
}

// 主记录写不进去时只另存故障时间，不在日志或另一个键中复制请求。
const ISSUE = "SiriLLMStorageIssue";
export function lastStorageIssue() {
	try {
		const t = Storage.getItem(ISSUE);
		return stamp(t) ? t : null;
	} catch {
		return null;
	}
}

function patchState(patch, state = readState()) {
	try {
		if (!state.readFailed && Storage.setItem(KEY, { ...state, ...patch }) !== false) return true;
	} catch {}
	if (!patch.images) {
		try { Storage.setItem(ISSUE, Date.now()); } catch {}
	}
	return false;
}

/**
 * 把一条记录放到请求记录的最前面，只留最近的 KEEP_HISTORY 条。
 * @param {object[]|undefined} history 现有的记录
 * @param {object} entry 新记录
 * @returns {object[]} 新的记录列表
 */
const pushHistory = (history, entry) => [entry, ...(Array.isArray(history) ? history : [])].slice(0, KEEP_HISTORY);

/**
 * 记录一次请求的结果，并累加成功 / 失败次数。
 * @param {{ok:boolean,kind:"text"|"image",feature?:"chat"|"compose"|"vision",baidu?:boolean,provider?:string,label?:string,model?:string,configId?:string,ms:number,chars:number,error?:string}} result 本次结果
 */
export function recordRequest(result) {
	const state = readState();
	const entry = readRecord({ ...result, t: Date.now() });
	if (!entry) return false;
	return patchState({
		ok: (state.ok ?? 0) + (result.ok ? 1 : 0),
		fail: (state.fail ?? 0) + (result.ok ? 0 : 1),
		last: entry,
		history: pushHistory(state.history, entry),
	}, state);
}

/**
 * 功能关闭时记录一次放行，不计入成功 / 失败。
 * @param {"chat"|"compose"|"vision"} feature 是哪一类功能的请求
 * @param {boolean} baidu 是否来自百度搜图
 */
export function recordPass(feature, baidu = false) {
	const state = readState();
	const entry = { pass: true, feature, ...(baidu && { baidu }), t: Date.now(), ...(VERSION && { metrics: { version: VERSION } }) };
	return patchState({ passed: (state.passed ?? 0) + 1, history: pushHistory(state.history, entry) }, state);
}

/** 各配置通过的连接指纹。 */
export function passedConnections({ connections }) {
	if (!Array.isArray(connections)) return [];
	return connections.slice(0, KEEP_CONNECTIONS).filter(entry => shortText(entry?.provider) && fingerprint(entry.id)).map(({ provider, id }) => ({ provider, id }));
}

// 仅在容量已满且将挤走旧结果时核对已保存配置，避免每次测试都计算全部指纹。
function retain(entries, savedIds, cache = {}) {
	if (entries.length <= KEEP_CONNECTIONS) return entries;
	if (savedIds) {
		const keep = cache.ids ??= savedIds();
		const index = entries.findLastIndex(entry => !keep.has(entry.id));
		if (index >= 0) entries.splice(index, 1);
	}
	return entries.slice(0, KEEP_CONNECTIONS);
}

const cleared = (state, started) => state.testsClearedAt >= started && state.testsClearedAt <= Date.now();
const newer = (time, started) => time > started && time <= Date.now();

/** 连接指纹包含供应商，不含提示词。失败也记录开始时间，防止迟到的成功恢复已失效的资格。 */
export function recordTest({ ok, ms, provider, model, configId, connectionId, error, pending }, savedIds, started = Date.now()) {
	const test = readRecord({ ok, ms, provider, model, configId, t: started, pending: !!pending, error }, true);
	if (!test) return false;
	return recordConnection(provider, connectionId, savedIds, started, test);
}

/** 任务通过和单独测试共用连接资格，只有单独测试更新原生面板的最近测试。 */
export function recordConnection(provider, connectionId, savedIds, started, test) {
	const state = readState();
	const starts = state.connectionStarts ?? [];
	if (cleared(state, started) || newer(starts.find(entry => entry.id === connectionId)?.t, started)) return true;
	const latest = !test || newer(state.test?.t, started) ? state.test : test;
	if (!shortText(provider) || !fingerprint(connectionId)) return patchState({ test: latest }, state);
	const ok = !test || test.ok;
	const cache = {};
	const connectionStarts = retain([{ id: connectionId, t: started }, ...starts.filter(entry => entry.id !== connectionId)], savedIds, cache);
	const entries = (state.connections ?? []).filter(entry => entry.provider !== provider || entry.id !== connectionId);
	if (ok) entries.unshift({ provider, id: connectionId });
	const connections = retain(entries, savedIds, cache);
	return patchState({ test: latest, connections, connectionStarts }, state) && (!ok || connections.some(entry => entry.id === connectionId));
}

export function readImageTests({ imageTests }) {
	if (!Array.isArray(imageTests)) return [];
	return imageTests.slice(0, KEEP_CONNECTIONS).filter(entry =>
		fingerprint(entry?.id) && typeof entry.ok === "boolean" &&
		(entry.provider === undefined || shortText(entry.provider)))
		.map(({ id, ok, provider, t, assigned }) => ({ id, ok, ...(provider && { provider }), ...(stamp(t) && { t }), ...(assigned === true && { assigned }) }));
}

/** 绘图按实际请求记录，任务与编辑器按同一个供应商和绘图指纹核对。 */
export function recordImageTest(id, ok, providerId, savedIds, started, assigned = false) {
	const state = readState();
	const previous = state.imageTests ?? [];
	const last = previous.find(entry => entry.id === id);
	if (cleared(state, started) || newer(last?.t, started)) return true;
	const provider = ok ? providerId ?? last?.provider : undefined;
	const entries = [{ id, ok, provider, t: started, ...(assigned && { assigned }) }, ...previous.filter(item => item.id !== id)];
	const imageTests = retain(entries, savedIds);
	return patchState({ imageTests }, state) && imageTests.some(entry => entry.id === id);
}

/** 只留上次账号响应的显示名和时间，不记录身份信息，也不计入模型请求。 */
export function recordAccount(name, state) {
	return patchState({ lastAccount: { name, t: Date.now(), ...(VERSION && { version: VERSION }) } }, state);
}

/** 清空请求统计与记录。只有「一键清除」才同时删除账号响应和测试结果。 */
export function resetStats({ all = false } = {}) {
	if (!patchState({
		ok: 0, fail: 0, passed: 0, last: undefined, history: undefined,
		...(all && { lastAccount: undefined, test: undefined, connections: undefined, connectionStarts: undefined, imageTests: undefined, testsClearedAt: Date.now() }),
	})) return false;
	try {
		return Storage.clearItem(ISSUE);
	} catch {
		return false;
	}
}

/**
 * 保存余额查询结果，用于一段时间内不重复请求。
 * @param {{id:string,text:string}} balance 余额文本与它属于哪个账号（服务商 + 密钥指纹）
 */
export function saveBalance(balance) {
	const t = Date.now();
	if (!patchState({ balance: { ...balance, t } })) throw new Error("无法保存余额。");
	return t;
}

const chunkKey = (id, index) => `${IMAGE_PREFIX}${id}${index ? `_${index}` : ""}`;

const imageId = id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
const imageType = mime => ["image/png", "image/jpeg", "image/webp"].includes(mime);

function removeChunks(id, count) {
	let ok = true;
	for (let index = 0; index < count; index++) {
		try {
			if (Storage.removeItem(chunkKey(id, index)) === false) ok = false;
		} catch {
			ok = false;
		}
	}
	return ok;
}

/** 写入分块和索引任一失败就撤回本次新图。旧图淘汰失败只报告清理异常。 */
export function saveImage({ id, mime, b64 }) {
	if (!imageId(id) || !imageType(mime) || typeof b64 !== "string" || b64.length > CHUNK_CHARS * MAX_CHUNKS || !base64Size(b64)) throw new Error("图片数据无效");
	const parts = Math.ceil(b64.length / CHUNK_CHARS);
	const removed = [];
	const failure = `图片没能写进 ${APP} 本地存储。`;
	let written = 0;
	try {
		const state = readState();
		const kept = [...(state.images ?? []), { id, n: parts }];
		let chunks = kept.reduce((sum, entry) => sum + entry.n, 0);
		while (kept.length > KEEP_IMAGES || chunks > KEEP_CHUNKS) {
			const old = kept.shift();
			chunks -= old.n;
			removed.push(old);
		}
		for (let index = 0; index < parts; index++) {
			const piece = b64.slice(index * CHUNK_CHARS, (index + 1) * CHUNK_CHARS);
			const data = index ? { b64: piece } : { mime, b64: piece, crc32: crc32(b64), ...(parts > 1 && { parts }) };
			written++;
			if (Storage.setItem(chunkKey(id, index), data) === false) throw new Error(failure);
		}
		if (patchState({ images: kept }, state) === false) throw new Error(failure);
	} catch {
		removeChunks(id, written);
		throw new Error(failure);
	}
	let ok = true;
	for (const old of removed) if (!removeChunks(old.id, old.n)) ok = false;
	return ok;
}

/** 旧版只有 mime、b64 和可选的 parts。新图同时核对索引和全图校验值，拒绝残块和错序。 */
export function loadImage(id) {
	if (!imageId(id)) return null;
	const head = Storage.getItem(chunkKey(id, 0));
	if (!imageType(head?.mime)) return null;
	const parts = head.parts === undefined ? 1 : head.parts;
	if (!Number.isInteger(parts) || parts < 1 || parts > MAX_CHUNKS) return null;
	if (head.crc32 !== undefined && (!Number.isInteger(head.crc32) || !readState().images?.some(item => item.id === id && item.n === parts))) return null;
	const pieces = [];
	for (let index = 0; index < parts; index++) {
		const piece = index ? Storage.getItem(chunkKey(id, index))?.b64 : head.b64;
		if (typeof piece !== "string" || piece.length > CHUNK_CHARS) return null;
		const size = base64Size(piece);
		if (!size || (index < parts - 1 && size !== CHUNK_CHARS * 3 / 4)) return null;
		pieces.push(piece);
	}
	const b64 = pieces.join("");
	if (head.crc32 !== undefined && crc32(b64) !== head.crc32) return null;
	return { mime: head.mime, b64 };
}
