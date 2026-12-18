import { requestSecrets, safeError } from "../security/redact.mjs";
import { fetch } from "../core/deps.mjs";
import { secondsLeft } from "../core/budget.mjs";
import { headerOf } from "../core/headers.mjs";
import { UpstreamError, apiRoot, errorMessage, failureText, notJsonError, requestHeaders, responseError } from "../llm/index.mjs";
import { EFFORTS, SPEEDS, normalizeSpeed } from "./modes.mjs";
import { cachedCatalog, saveCatalog, validCreated, validLabel, validModelId } from "./model-cache.mjs";
import { networkError } from "../llm/errors.mjs";
import { authorizeChatgpt, handleChatgptError } from "../llm/chatgpt.mjs";
import { GEMINI_ROOT, splitServiceURL } from "../config/urls.mjs";

/** 最多返回多少个模型名（个别中转会列出上千个） */
const MAX_MODELS = 500;
const MAX_PAGES = 20;

/** 不是用来对话的模型：嵌入、重排、语音、审核、画图 / 视频生成。选对话模型时默认藏起来 */
const NOT_CHAT = /embed|rerank|tts|transcribe|whisper|moderation|dall-e|gpt-image|imagen|nano-banana|gemini-[a-z0-9.-]*-image|stable-diffusion|sdxl|flux|seedream|seedance|kling|cogview|recraft|grok-imagine/i;

/**
 * 这个模型名看起来是不是用来对话的（按名字判断，只用来整理列表，不影响能不能填）。
 * @param {string} id 模型名
 * @returns {boolean} 不像嵌入、语音、画图这类模型就返回 true
 */
export const isChatModel = id => !NOT_CHAT.test(id);

const queryName = pair => decodeURIComponent(pair.split("=", 1)[0]);

/**
 * OpenAI 兼容（含 Responses）和 Claude 都用 GET {前缀}/models。Claude 未指定 limit 时补 1000。
 * 自定义服务商里设的 User-Agent 和额外请求头也会带上（有的中转没有它们连模型列表都不给看）。
 * @param {{format:string,provider:string,builtin?:string,baseURL:string,key:string,userAgent?:string,headers?:object}} source 对话配置（resolveConfig 的成功结果），或画图的配置加上 format: "openai"
 * @returns {{url:string,headers:Record<string,string>}} 请求
 */
export function buildModelsRequest(source) {
	const root = apiRoot(source.baseURL);
	// 内置 Gemini 使用原生目录读取 thinking 字段。只在固定官方地址使用此认证方式。
	if ((source.builtin ?? source.provider) === "gemini" && root === `${GEMINI_ROOT}/openai`) {
		const headers = requestHeaders({ ...source, key: "" }, { "x-goog-api-key": source.key });
		return { url: `${GEMINI_ROOT}/models?pageSize=${MAX_MODELS}`, headers };
	}
	const [base, query] = splitServiceURL(root);
	let url = base + "/models" + query;
	if (source.format === "gemini" && !query.slice(1).split("&").some(pair => queryName(pair) === "pageSize")) {
		url += (query ? "&" : "?") + "pageSize=" + MAX_MODELS;
	}
	if (source.format === "anthropic") {
		const hasLimit = query.slice(1).split("&").some(pair => queryName(pair) === "limit");
		if (!hasLimit) url += query ? "&limit=1000" : "?limit=1000";
	}
	return { url, headers: requestHeaders(source) };
}

// 缺失和空列表含义不同。只有明确不支持或返回空列表才写入 []，单独声明不支持的档位另记。
function levels(raw, options, normalize = value => value) {
	if (raw === false || raw?.supported === false) return { values: [] };
	const list = raw?.supported_levels ?? raw;
	if (!list || typeof list !== "object") return {};
	const yes = new Set(), no = new Set();
	const wire = {};
	const array = Array.isArray(list);
	for (const [name, info] of Object.entries(list)) {
		const id = array ? (options === SPEEDS ? info?.id : info?.effort) ?? info : name;
		const value = normalize(id);
		if (!options.includes(value)) continue;
		const supported = declared(info);
		if (supported === false) no.add(value);
		else if (supported === true || (array && info?.supported === undefined)) {
			yes.add(value);
			if (options === SPEEDS && (!wire[value] || id === value)) wire[value] = id;
		}
	}
	for (const value of no) yes.delete(value);
	if (yes.size || (array && !list.length)) return { values: [...yes], wire };
	return no.size ? { excluded: [...no] } : {};
}

function createdTime({ created, created_at: iso }) {
	if (Number.isSafeInteger(created) && validCreated(created * 1000)) return created * 1000;
	if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(iso)) return;
	const time = Date.parse(iso);
	// Date.parse 会把 2 月 30 日等无效日期自动进位。只核对日期部分，避免受时区偏移影响。
	const day = iso.slice(0, 10);
	if (validCreated(time) && new Date(day).toISOString().startsWith(day)) return time;
}

const declared = value => typeof value === "boolean" ? value : typeof value?.supported === "boolean" ? value.supported : undefined;
const lists = (values, name) => Array.isArray(values) && values.every(value => typeof value === "string") ? values.includes(name) : undefined;

/** DeepSeek 的 effort 仅列出开启思考时的档位，Claude 单独声明能否关闭，Gemini 有时只返回布尔值。 */
function modelCapabilities(item, deepseek) {
	const caps = item.capabilities ?? {};
	const thinking = caps.thinking ?? item.thinking ?? item.reasoning;
	const disabled = thinking?.types?.disabled?.supported;
	const active = item.effort?.supported_levels;
	const raw = caps.effort ?? caps.reasoning_efforts ?? caps.reasoning_effort ?? item.reasoning_efforts ?? item.supported_reasoning_efforts ?? item.supported_reasoning_levels ?? item.reasoning_effort ?? item.effort;
	const tiers = caps.speed ?? caps.speeds ?? caps.service_tiers ?? caps.service_tier ?? item.service_tiers ?? item.supported_service_tiers ?? item.speeds ?? item.supported_speeds ?? item.service_tier ?? item.speed;
	const result = {};
	const created = createdTime(item);
	if (created) result.created = created;
	const inputs = item.input_modalities ?? item.architecture?.input_modalities ?? item.modalities?.input ?? item.modalities?.input_modalities ?? item.modalities;
	const outputs = item.output_modalities ?? item.architecture?.output_modalities ?? item.modalities?.output ?? item.modalities?.output_modalities;
	const vision = declared(caps.vision) ?? lists(inputs, "image") ?? declared(item.supports_images);
	const tools = declared(caps.tools) ?? declared(item.tool_call) ?? declared(item.tools) ?? lists(item.supported_parameters, "tools");
	const image = declared(caps.image_generation) ?? lists(outputs, "image");
	if (vision !== undefined) result.vision = vision;
	if (tools !== undefined) result.tools = tools;
	if (image !== undefined) result.image = image;
	else if (item.kind === "image" || item.domain === "ImageGeneration") result.image = true;
	if (result.image && (lists(outputs, "text") === false || item.kind === "image" || item.domain === "ImageGeneration")) result.imageOnly = true;
	const supported = declared(thinking);
	if (supported !== undefined) result.thinking = supported;
	if (thinking?.types?.adaptive?.supported === false) result.adaptive = false;
	const effort = levels(raw, EFFORTS);
	if (supported === false) result.effort = disabled === true ? ["none"] : [];
	else if (effort.values) {
		const values = effort.values;
		if ((disabled === true || (deepseek && Array.isArray(active) && values.length)) && !values.includes("none")) values.unshift("none");
		result.effort = disabled === false ? values.filter(value => value !== "none") : values;
	} else if (disabled === true) result.canDisable = true;
	// 关闭思考是独立能力。即使同时提供了开启后的强度列表，也要保留明确的否定声明。
	const excluded = effort.excluded ?? [];
	if (disabled === false && !excluded.includes("none")) excluded.push("none");
	if (excluded.length) result.unsupportedEffort = excluded;
	const speed = levels(tiers, SPEEDS, normalizeSpeed);
	if (speed.values) result.speed = speed.values;
	if (speed.wire?.fast === "priority") result.priority = true;
	if (speed.wire?.standard === "standard") result.standard = true;
	if (speed.excluded) result.unsupportedSpeed = speed.excluded;
	return result;
}

// 同一型号可在相邻页重复。显式禁用优先，只有各份声明都允许的档位才能使用。
function mergeCapabilities(previous, next) {
	if (!previous) return next;
	const merged = { ...previous, ...next };
	for (const key of Object.keys(next)) {
		const first = previous[key], second = next[key];
		if (first === false) merged[key] = false;
		else if (Array.isArray(first)) merged[key] = key.startsWith("unsupported")
			? [...new Set([...first, ...second])] : first.filter(value => second.includes(value));
	}
	return merged;
}

/**
 * 从「列出模型」的返回里取出模型名及档位：去重、按字母排序。
 * 兼容 { data: [{ id }] }（OpenAI、Claude）、{ models: [...] }、直接是数组，以及 Gemini 带的 models/ 前缀。
 * @param {number} status HTTP 状态码
 * @param {string} body 响应体文本
 * @param {string} [contentType] 响应的 Content-Type（只用在「内容是空的」的报错里）
 * @param {object|null} source 订阅账号保留服务端顺序，区分显示名和实际调用的 slug。
 * @returns {{ids:string[],capabilities:object,labels?:object,after?:unknown,token?:unknown}|undefined} 游标只供翻页，不写入缓存
 * @throws {UpstreamError} 状态码不是 2xx、内容不是 JSON、或上游返回了错误信息时
 */
function parseCatalog(status, body, contentType, source, ...secrets) {
	const chatgpt = source?.authType === "chatgpt";
	if (!Number.isInteger(status) || status < 100 || status > 599) throw new UpstreamError("模型服务返回的 HTTP 状态无效。");
	if (status < 200 || status >= 300) throw responseError(status, body, secrets);
	let json;
	try {
		json = JSON.parse(body);
	} catch {
		throw notJsonError(status, body, contentType, ...secrets);
	}
	if (json?.error) throw new UpstreamError(`上游报错：${errorMessage(JSON.stringify(json), ...secrets)}`);
	const list = chatgpt ? json?.models : Array.isArray(json) ? json : (json?.data ?? json?.models);
	if (!Array.isArray(list) || json.has_more !== undefined && typeof json.has_more !== "boolean") return;
	const byId = new Map();
	// 短请求头（如 X-A: 1）只匹配整个名称，避免误删 whisper-1、gpt-image-1 等真实模型。
	const longSecrets = secrets.filter(value => value?.length >= 4);
	for (const item of list) {
		if (chatgpt && item?.visibility !== "list") continue;
		const name = chatgpt ? item.slug : typeof item === "string" ? item : item?.id ?? item?.name;
		if (typeof name !== "string") continue;
		const id = chatgpt ? name : name.replace(/^models\//, "");
		if (!validModelId(id)) continue;
		if (secrets.includes(id) || safeError(id, ...longSecrets) !== id) continue;
		if (!byId.has(id)) byId.set(id, []);
		if (typeof item === "object") byId.get(id).push(item);
	}
	// 账号目录可以只含隐藏项。这时应清空旧选项，不能把它当作刷新失败。
	if (list.length && !byId.size && !(chatgpt && list.every(item => validModelId(item?.slug) &&
		typeof item.visibility === "string" && item.visibility && item.visibility !== "list"))) return;
	const all = [...byId.keys()];
	const ids = (chatgpt ? all : all.sort()).slice(0, MAX_MODELS);
	const labels = {};
	const capabilities = {};
	for (const id of ids) {
		for (const item of byId.get(id)) {
			const info = modelCapabilities(item, (source?.builtin ?? source?.provider) === "deepseek");
			if (chatgpt) {
				const label = item.display_name;
				if (validLabel(label) && safeError(label, ...longSecrets) === label) labels[id] = label;
				if (!info.speed && !info.unsupportedSpeed && Array.isArray(item.additional_speed_tiers)) {
					info.speed = levels(item.additional_speed_tiers, SPEEDS, normalizeSpeed).values?.filter(value => value === "fast") ?? [];
				}
			}
			if (Object.keys(info).length) capabilities[id] = mergeCapabilities(capabilities[id], info);
		}
	}
	if (chatgpt) return { ids, capabilities, labels };
	return { ids, capabilities, after: json.has_more === true ? json.last_id ?? "" : undefined, token: json.nextPageToken };
}

export function parseModels(status, body, contentType, ...secrets) {
	return parseCatalog(status, body, contentType, null, ...secrets)?.ids ?? [];
}

async function fetchCatalog(source, timeout) {
	if (source.format === "azure") throw new UpstreamError("Azure OpenAI 没法列出部署，请直接填部署名称。");
	const request = buildModelsRequest(source);
	const { url, headers } = request;
	const native = source.format === "gemini" || (source.builtin ?? source.provider) === "gemini" && url.startsWith(`${GEMINI_ROOT}/models?`);
	const started = Date.now();
	const secrets = requestSecrets(source);
	const chatgpt = source.authType === "chatgpt";
	if (chatgpt) timeout = await authorizeChatgpt(source, request, secrets, started, timeout);
	const cursors = new Set();
	const models = new Set();
	const capabilities = {};
	let next = url;
	for (;;) {
		const left = cursors.size ? secondsLeft(started, timeout) : timeout;
		if (left <= 0) throw new UpstreamError("获取模型列表超时。");
		let response;
		try {
			response = await fetch({ url: next, method: "GET", headers, timeout: left, ...(source.policy && { policy: source.policy }) });
		} catch (error) {
			throw networkError("连不上模型服务：", error);
		}
		let page;
		try {
			page = parseCatalog(response.status, typeof response.body === "string" ? response.body : "", headerOf(response.headers, "content-type"), source, ...secrets);
		} catch (error) {
			throw chatgpt ? handleChatgptError(source, error, secrets) : error;
		}
		if (!page || chatgpt) return page;
		for (const id of page.ids) {
			models.add(id);
			if (page.capabilities[id]) capabilities[id] = mergeCapabilities(capabilities[id], page.capabilities[id]);
			if (models.size === MAX_MODELS) break;
		}
		const cursor = native ? page.token : page.after;
		if (models.size === MAX_MODELS || cursor === undefined || (native && cursor === "")) break;
		const valid = native ? typeof cursor === "string" && /^[\x21-\x7e]{1,2048}$/.test(cursor) : validModelId(cursor);
		if (!valid || cursors.has(cursor) || cursors.size >= MAX_PAGES - 1 || secrets.includes(cursor) || safeError(cursor, ...secrets.filter(value => value?.length >= 4)) !== cursor) {
			throw new UpstreamError("模型目录分页异常，列表不完整。");
		}
		cursors.add(cursor);
		// 只替换原地址的游标，保留其他参数的顺序、重复项和编码，不使用上游返回的链接。
		const key = native ? "pageToken" : "after_id";
		const [base, query] = splitServiceURL(url);
		const params = query ? query.slice(1).split("&").filter(pair => queryName(pair) !== key) : [];
		params.push(key + "=" + encodeURIComponent(cursor));
		next = base + "?" + params.join("&");
	}
	return { ids: [...models].sort(), capabilities };
}

/**
 * 向服务商要一份可用的模型列表。
 * @param {{format:string,provider:string,baseURL:string,key:string,policy?:string}} source 对话配置，或画图的配置加上 format: "openai" 和 policy
 * @param {{timeout?:number}} [options] 超时（秒）
 * @returns {Promise<string[]>} 模型名
 * @throws {UpstreamError} 网络失败、非 2xx、返回里没有模型信息时，message 是可直接给用户看的中文
 */
export async function listModels(source, { timeout = 15 } = {}) {
	return (await fetchCatalog(source, timeout))?.ids ?? [];
}

/** 选模型和查能力共用目录。手动刷新失败时返回原数据和原时间，半份目录不写入缓存。 */
export async function getCatalog(source, { force = false, timeout = 15 } = {}) {
	const cached = cachedCatalog(source);
	if (cached && !force) return cached;
	const started = Date.now();
	try {
		const data = await fetchCatalog(source, timeout);
		if (!data) throw new UpstreamError("上游未返回有效的模型列表。");
		const catalog = { ...data, t: started };
		const saved = saveCatalog(source, catalog, force);
		if (!saved) throw new UpstreamError("本机无法保存模型缓存。");
		if (saved !== true) return saved;
		return { ...catalog, status: "fresh" };
	} catch (error) {
		const issue = error instanceof UpstreamError ? error : new UpstreamError("模型目录读取失败，请检查本地设置。");
		const current = cachedCatalog(source, { readOnly: true }) ?? cached;
		if (!current) throw issue;
		return { ...current, status: "stale", error: failureText(issue, ...requestSecrets(source)) };
	}
}
