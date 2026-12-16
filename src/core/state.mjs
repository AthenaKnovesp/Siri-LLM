import { Storage } from "./deps.mjs";
import { APP } from "./platform.mjs";

/** 持久化键名：请求脚本写入，面板脚本读取（Surge 里不同脚本共享数据必须用同一个显式键名） */
const KEY = "SiriLLM";
/** 图片存在 SiriLLMImage_<id>，值是 { mime, b64 }；大图拆成几块，后面的块存在 SiriLLMImage_<id>_<序号>，值是 { b64 } */
const IMAGE_PREFIX = "SiriLLMImage_";
/** 每块 b64 的字符数（4 的倍数）。Surge 单个存储值最大 4MB，留足余量 */
export const CHUNK_CHARS = 3_000_000;
/** 一张图最多拆几块 */
export const MAX_CHUNKS = 4;
/** 本地最多留几张图、所有图加起来最多几块 */
const KEEP_IMAGES = 5;
const KEEP_CHUNKS = 6;
/** 请求记录最多留几条（设置面板的「最近请求」用） */
export const KEEP_HISTORY = 20;
/** 6 家内置服务商加上最多 20 份自定义配置。 */
const KEEP_CONNECTIONS = 26;

/**
 * 读取已保存的状态。
 * @returns {{last?:object,lastAccount?:{name:string,t:number},test?:object,connections?:object[],imageTests?:object[],balance?:object,images?:{id:string,n:number}[],history?:object[],ok?:number,fail?:number,passed?:number}} 没有数据时是空对象
 */
export function readState() {
	const state = Storage.getItem(KEY, {});
	return state && typeof state === "object" ? state : {};
}

/**
 * 合并写入状态。
 * @param {object} patch 要更新的字段
 * @param {object} [state] 当前同步操作已读取的状态
 */
function patchState(patch, state = readState()) {
	return Storage.setItem(KEY, { ...state, ...patch });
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
	const entry = { ...result, t: Date.now(), error: result.error?.slice(0, 200) };
	patchState({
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
	patchState({ passed: (state.passed ?? 0) + 1, history: pushHistory(state.history, { pass: true, feature, ...(baidu && { baidu }), t: Date.now() }) }, state);
}

/** 各配置通过的连接指纹。 */
export function passedConnections({ connections }) {
	if (!Array.isArray(connections)) return [];
	return connections.slice(0, KEEP_CONNECTIONS).filter(entry => typeof entry?.provider === "string" && typeof entry.id === "string");
}

/** 记录对话连接测试，不保存模型回答，也不计入累计次数。 */
export function recordTest({ ok, ms, provider, model, configId, connectionId, error, pending }) {
	const test = { ok, ms, provider, model, configId, t: Date.now(), ...(pending && { pending: true }), error: error?.slice(0, 200) };
	const state = readState();
	// 新的成功替换旧记录。失败只撤销本次测试的连接，避免错误草稿影响已保存的配置。
	const connections = passedConnections(state).filter(entry => entry.provider !== provider || (!ok && entry.id !== connectionId));
	if (ok && provider && connectionId) connections.unshift({ provider, id: connectionId });
	patchState({ test, connections: connections.slice(0, KEEP_CONNECTIONS) }, state);
}

export function readImageTests({ imageTests }) {
	if (!Array.isArray(imageTests)) return [];
	return imageTests.slice(0, KEEP_CONNECTIONS).filter(entry =>
		typeof entry?.id === "string" && /^[a-f0-9]{64}$/.test(entry.id) && typeof entry.ok === "boolean" &&
		(entry.provider === undefined || typeof entry.provider === "string"));
}

/** 绘图按实际请求记录。只有在配置编辑器测过的绘图连接才标记供应商，供纯绘图任务分配。 */
export function recordImageTest(id, ok, editingProvider) {
	const state = readState();
	const previous = readImageTests(state);
	const provider = ok ? editingProvider ?? previous.find(entry => entry.id === id)?.provider : undefined;
	const entry = { id, ok, provider };
	patchState({ imageTests: [entry, ...previous.filter(item => item.id !== id)].slice(0, KEEP_CONNECTIONS) }, state);
}

/** 只留上次账号响应的显示名和时间，不记录身份信息，也不计入模型请求。 */
export function recordAccount(name, state) {
	patchState({ lastAccount: { name, t: Date.now() } }, state);
}

/** 清空请求统计与记录。只有「一键清除」才同时删除账号响应和测试结果。 */
export function resetStats({ all = false } = {}) {
	patchState({
		ok: 0, fail: 0, passed: 0, last: undefined, history: undefined,
		...(all && { lastAccount: undefined, test: undefined, connections: undefined, imageTests: undefined }),
	});
}

/**
 * 保存余额查询结果，用于一段时间内不重复请求。
 * @param {{id:string,text:string}} balance 余额文本与它属于哪个账号（服务商 + 密钥指纹）
 */
export function saveBalance(balance) {
	const t = Date.now();
	patchState({ balance: { ...balance, t } });
	return t;
}

const chunkKey = (id, index) => `${IMAGE_PREFIX}${id}${index ? `_${index}` : ""}`;

/** 把图片按块存进 Surge 本地存储（有一块写失败就撤回已写的），再按张数和块数淘汰最旧的 */
export function saveImage({ id, mime, b64 }) {
	const parts = Math.max(1, Math.ceil(b64.length / CHUNK_CHARS));
	const state = readState();
	const kept = [];
	for (const value of Array.isArray(state.images) ? state.images : []) {
		const entry = typeof value === "string" ? { id: value, n: 1 } : value;
		if (typeof entry?.id === "string" && /^[a-f0-9]{32}$/.test(entry.id) && Number.isInteger(entry.n) && entry.n > 0 && entry.n <= MAX_CHUNKS) kept.push(entry);
	}
	kept.push({ id, n: parts });
	let chunks = kept.reduce((sum, entry) => sum + entry.n, 0);
	const removed = [];
	while (kept.length > 1 && (kept.length > KEEP_IMAGES || chunks > KEEP_CHUNKS)) {
		const old = kept.shift();
		chunks -= old.n;
		removed.push(old);
	}
	const written = [];
	const failure = `图片没能写进 ${APP} 本地存储。`;
	try {
		for (let index = 0; index < parts; index++) {
			const key = chunkKey(id, index);
			const piece = b64.slice(index * CHUNK_CHARS, (index + 1) * CHUNK_CHARS);
			written.push(key);
			if (Storage.setItem(key, index ? { b64: piece } : { mime, b64: piece, ...(parts > 1 && { parts }) }) === false) throw new Error(failure);
		}
		if (patchState({ images: kept }, state) === false) throw new Error(failure);
	} catch {
		for (const key of written) Storage.removeItem(key);
		throw new Error(failure);
	}
	// 旧图仍在原索引内，必须等新索引写入成功才能清理。
	for (const old of removed) {
		for (let index = 0; index < old.n; index++) Storage.removeItem(chunkKey(old.id, index));
	}
}

/** 读回之前存的图片（把各块拼起来）；找不到、缺块或内容坏了返回 null */
export function loadImage(id) {
	const head = Storage.getItem(chunkKey(id, 0));
	const parts = head?.parts ?? 1;
	if (typeof head?.b64 !== "string" || !Number.isInteger(parts) || parts < 1 || parts > MAX_CHUNKS) return null;
	const pieces = [head.b64];
	for (let index = 1; index < parts; index++) {
		const piece = Storage.getItem(chunkKey(id, index))?.b64;
		if (typeof piece !== "string") return null;
		pieces.push(piece);
	}
	return { mime: head.mime, b64: pieces.join("") };
}
