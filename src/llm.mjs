import { USER_AGENT } from "./constants.mjs";
import { fetch, wait } from "./deps.mjs";
import { headerOf } from "./headers.mjs";
import { log } from "./log.mjs";
import { saveVerification } from "./model-cache.mjs";
import { modeConflict } from "./mode-view.mjs";
import { EFFORTS, applyModes, describeMode, normalizeSpeed } from "./modes.mjs";
import { describeNow } from "./now.mjs";
import { echoesCredentials, requestSecrets, safeError } from "./redact.mjs";
import { fingerprint } from "./state.mjs";
import { DEFAULT_AZURE_VERSION } from "./urls.mjs";

export const ANTHROPIC_VERSION = "2023-06-01";
/** Claude 必须带 max_tokens；用户没填时用这个值。Sonnet 5.5 默认会先思考，思考也占这份额度，太小会把回答挤没 */
const ANTHROPIC_DEFAULT_MAX_TOKENS = 16000;

/** 模型服务返回的错误。message 是可以直接给用户看的中文，status 是 HTTP 状态码（网络层面的失败没有） */
export class UpstreamError extends Error {
	constructor(message, status, param) {
		super(message);
		this.name = "UpstreamError";
		this.status = status;
		if (param) this.param = param;
	}
}

const EFFORT_FIELD = /\b(?:reasoning(?!\s+models?\b)(?:[._]effort)?|thinking(?!\s+models?\b)(?:\.type)?|output_config(?:\.effort)?|effort)\b|\u601d\u8003|\u63a8\u7406\u5f3a\u5ea6/i;
const SPEED_FIELD = /\b(?:service_tier|speed)\b|\u901f\u5ea6\u6863\u4f4d/i;

/** 仅把明确的参数拒绝写入检测缓存。限流、鉴权等错误不能说明该档位不受支持。 */
function modeRejected(error, mode) {
	if (!(error instanceof UpstreamError) || ![400, 422].includes(error.status)) return false;
	// 例如 temperature 的错误说明也可能提到 reasoning_effort，优先采用被拒的字段。
	const field = error.param ?? error.message;
	if (!(mode.effort && EFFORT_FIELD.test(field)) && !(mode.speed && SPEED_FIELD.test(field))) return false;
	return /unsupported|unknown|unrecognized|invalid|not (?:supported|available|allowed|permitted)|does(?: not|n't) support|must be|incompatible|\u4e0d\u652f\u6301|\u4e0d\u53ef\u7528|\u4e0d\u517c\u5bb9|\u65e0\u6548|\u4e0d\u5141\u8bb8/i.test(error.message);
}

/**
 * 判断这个错误是不是「模型 / 中转不支持工具调用」。是的话可以去掉工具再试一次。
 * 工具的参数或 JSON Schema 有误时，去掉工具只会掩盖错误。
 * @param {unknown} error 捕获到的错误
 * @returns {boolean} 是否应该改用不带工具的请求重试
 */
export function toolsRejected(error) {
	if (!(error instanceof UpstreamError) || ![400, 404, 422].includes(error.status)) return false;
	if (error.modeRejected || (error.param && !["tools", "functions"].includes(error.param))) return false;
	const before = /\b(?:unsupported|unknown|unrecognized|(?:does not|doesn't|cannot) support)\s+(?:(?:parameter|field|argument)\s*:\s*)?['"]?(?:tools?|functions?)\b/i;
	const after = /\b(?:tools?|tool[_ ](?:use|calling|calls)|functions?[_ ]calling)\s+(?:(?:is|are)\s+)?(?:not supported|unsupported|not available)/i;
	return before.test(error.message) || after.test(error.message) || /\u4e0d\u652f\u6301(?:\u4f7f\u7528)?(?:\u5de5\u5177|\u51fd\u6570)/.test(error.message);
}

/**
 * \u5224\u65ad\u8fd9\u4e2a\u9519\u8bef\u662f\u4e0d\u662f\u300c\u6a21\u578b\u4e0d\u63a5\u53d7\u56fe\u7247\u300d\uff08\u6587\u5b57\u6a21\u578b\u6536\u5230\u56fe\u7247\u65f6\uff0c\u670d\u52a1\u5546\u901a\u5e38\u56de 400 / 415 / 422 \u5e76\u63d0\u5230 image\uff09\u3002
 * \u7528\u6765\u5728\u5931\u8d25\u8bf4\u660e\u91cc\u63d0\u9192\u7528\u6237\uff1a\u8fd9\u4e2a\u6a21\u578b\u53ef\u80fd\u4e0d\u80fd\u8bc6\u56fe\u3002\u6b63\u5219\u91cc\u7684\u300c\u56fe\u300d\u7528 Unicode \u8f6c\u4e49\u5199\uff0c\u4fdd\u8bc1\u6253\u5305\u540e\u7684\u811a\u672c\u5168\u662f ASCII\u3002
 * @param {unknown} error \u6355\u83b7\u5230\u7684\u9519\u8bef
 * @returns {boolean} \u662f\u4e0d\u662f\u56fe\u7247\u88ab\u62d2\u7edd\u4e86
 */
export const imageRejected = error => error instanceof UpstreamError && [400, 415, 422].includes(error.status) && /image|vision|multimodal|multi-modal|input_image|\u56fe/i.test(error.message);

/**
 * 网络请求失败时，把错误变成一句话（Surge 的 $httpClient 回调给的错误可能是字符串）。
 * @param {unknown} error 捕获到的错误
 * @param {...string} secrets 请求中需要隐藏的值
 * @returns {string} 错误说明
 */
export const failureText = (error, ...secrets) => safeError(error?.message ?? error, ...secrets);

/** 连接被对方断开一类的瞬时错误（不含超时）：多半是复用了已经失效的空闲连接，重发一次就能通 */
const DROPPED = /\bEOF\b|connection reset|broken pipe|socket hang up|stream closed|unexpected end/i;
/** 上游回 503 是模型太忙（Gemini 的「high demand」就是这样）：隔一会儿再发一次，多半就通了 */
const BUSY_STATUS = 503;
const BUSY_PAUSE_MS = 1000;
/** 剩下的时间不到这么多秒，就不重发了 */
const MIN_RETRY_SECONDS = 10;

/**
 * 发请求。连接被对方断开、或上游回 503（太忙），剩下的时间又够用时，自动重发一次（重发的超时是剩下的时间）。
 * 断开的连接马上重发；503 隔 1 秒再发。只重发一次，重发之后仍然失败就把第二次的结果交出去。
 * 不加 Connection: close：上游走 HTTP/2 时这是非法的头，而断掉的连接本来就已经被连接池丢掉了。
 * @param {object} request 交给 fetch 的请求，timeout 单位是秒
 * @param {() => number} [now] 当前毫秒时间，供测试注入
 * @param {(ms:number) => Promise<void>} [pause] 等待一会儿，供测试注入
 * @param {{calls?:number}} [metrics] 记录实际请求次数，包括重发
 * @returns {Promise<object>} 响应
 */
export async function fetchWithRetry(request, now = Date.now, pause = wait, metrics) {
	const started = now();
	const send = options => {
		if (metrics) metrics.calls = (metrics.calls ?? 0) + 1;
		return fetch(options);
	};
	const secondsLeft = () => Math.floor(((Number(request.timeout) || 0) * 1000 - (now() - started)) / 1000);
	let response;
	let left;
	try {
		response = await send(request);
	} catch (error) {
		left = secondsLeft();
		if (!DROPPED.test(error?.message ?? error) || left < MIN_RETRY_SECONDS) throw error;
		return send({ ...request, timeout: left });
	}
	if (response.status !== BUSY_STATUS) return response;
	left = secondsLeft();
	if (left < MIN_RETRY_SECONDS) return response;
	log.info(`上游回 ${BUSY_STATUS}（太忙），${BUSY_PAUSE_MS / 1000} 秒后重发一次`);
	await pause(BUSY_PAUSE_MS);
	return send({ ...request, timeout: left - BUSY_PAUSE_MS / 1000 });
}

/**
 * 拼出接口地址。用户已经写到完整接口（以 path 结尾）时原样使用。
 * @param {string} baseURL 接口前缀，如 https://api.x.ai/v1
 * @param {string} path 接口路径，如 /chat/completions
 * @returns {string} 完整地址
 */
export function endpoint(baseURL, path) {
	const base = baseURL.trim().replace(/\/+$/, "");
	return base.endsWith(path) ? base : `${base}${path}`;
}

/**
 * 接口前缀。用户有时会把完整的接口地址（…/chat/completions、…/messages 或 …/responses）填进来，去掉末尾的接口路径，剩下的就是前缀。
 * @param {string} baseURL 用户填写的地址
 * @returns {string} 前缀，如 https://api.x.ai/v1
 */
export const apiRoot = baseURL => baseURL.trim().replace(/\/+$/, "").replace(/\/(?:chat\/completions|messages|responses)$/, "");

/**
 * 各家的认证请求头。Claude 格式用 x-api-key；第三方中转（中转和自定义服务商）对 Claude 格式的认证方式不一，两种都带上；
 * Azure OpenAI 用 api-key；其余用 Authorization: Bearer。
 * @param {{format:string,provider:string,key:string,thirdParty?:boolean}} cfg 配置
 * @returns {Record<string, string>} 请求头（没有密钥时只有版本头或为空）
 */
export function authHeaders(cfg) {
	if (cfg.format === "anthropic") {
		const headers = { "anthropic-version": ANTHROPIC_VERSION };
		if (cfg.key) {
			headers["x-api-key"] = cfg.key;
			if (cfg.thirdParty || cfg.provider === "relay") headers.Authorization = `Bearer ${cfg.key}`;
		}
		return headers;
	}
	if (cfg.format === "azure") return cfg.key ? { "api-key": cfg.key } : {};
	return cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {};
}

/**
 * 合并请求头：后面的覆盖前面的，名字不分大小写（HTTP 的头名不区分大小写，同一个头出现两次会出乱子）。
 * @param {Record<string, string>} base 原有的请求头
 * @param {Record<string, string>|undefined} extra 要加上、或者换掉的请求头
 * @returns {Record<string, string>} 合并后的请求头
 */
export function mergeHeaders(base, extra) {
	const result = { ...base };
	for (const [name, value] of Object.entries(extra ?? {})) {
		for (const existing of Object.keys(result)) if (existing.toLowerCase() === name.toLowerCase()) delete result[existing];
		result[name] = value;
	}
	return result;
}

/**
 * 发给服务商的请求头：默认的头 + 认证 + 用户在自定义服务商里加的头（User-Agent 用用户指定的）。
 * @param {object} cfg 配置（来自 resolveConfig，或画图 / 列模型用的同形配置）
 * @param {Record<string, string>} [defaults] 这类请求自己要带的头，如 Content-Type
 * @returns {Record<string, string>} 请求头
 */
export const requestHeaders = (cfg, defaults = {}) => mergeHeaders({ ...defaults, Accept: "application/json", "User-Agent": cfg.userAgent || USER_AGENT, ...authHeaders(cfg) }, cfg.headers);

/**
 * 内部 parts → OpenAI content。没有图片时压成字符串，兼容最广的 OpenAI 兼容服务。
 * @param {object[]} parts 内部消息片段
 * @returns {string|object[]} 字符串或 content 数组
 */
function openAIContent(parts) {
	if (parts.every(p => p.type === "text")) return parts.map(p => p.text).join("\n");
	return parts.map(p => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } }));
}

/**
 * 内部 part → Anthropic content block。
 * @param {object} part 内部消息片段
 * @returns {object} text 或 image block
 */
const anthropicBlock = part => (part.type === "text" ? { type: "text", text: part.text } : { type: "image", source: { type: "base64", media_type: part.mime, data: part.data } });

/**
 * 内部 part → OpenAI Responses 的 content。用户的文字是 input_text、图片是 input_image，助手说过的话是 output_text。
 * @param {string} role 这条消息是谁说的
 * @param {object} part 内部消息片段
 * @returns {object} input_text / output_text / input_image
 */
const responsesPart = (role, part) => (part.type === "text" ? { type: role === "assistant" ? "output_text" : "input_text", text: part.text } : { type: "input_image", image_url: `data:${part.mime};base64,${part.data}` });

/**
 * Azure OpenAI 的接口地址：{资源地址}/openai/deployments/{部署名}{接口}?api-version=…
 * @param {{baseURL:string,model:string,apiVersion?:string}} cfg 配置（model 填的是部署名）
 * @param {string} path 接口路径，如 /chat/completions
 * @returns {string} 完整地址
 */
const azureEndpoint = (cfg, path) => `${cfg.baseURL.replace(/\/+$/, "")}/openai/deployments/${encodeURIComponent(cfg.model)}${path}?api-version=${encodeURIComponent(cfg.apiVersion ?? DEFAULT_AZURE_VERSION)}`;

/**
 * 按配置构造发给模型的请求（非流式：Surge 脚本只能等完整结果再一次性返回给 Siri）。
 * 接口格式有四种：openai（/chat/completions）、responses（/responses）、anthropic（/messages）、azure（Azure OpenAI 的部署地址）。
 * 先合并自定义服务商的额外参数，再应用面板指定的思考和速度。诊断只读取最终请求。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {string} system 系统提示词
 * @param {{role:string,parts:object[]}[]} messages 内部消息
 * @param {{maxTokens?:number,tools?:{name:string,description:string,parameters:object}[],metrics?:object}} [options] maxTokens 覆盖 cfg.maxTokens；tools 是可以让模型调用的工具
 * @returns {{url:string,headers:Record<string,string>,body:string}} 请求
 */
export function buildRequest(cfg, system, messages, { maxTokens = cfg.maxTokens, tools, metrics } = {}) {
	const headers = requestHeaders(cfg, { "Content-Type": "application/json" });
	const finish = (url, body) => {
		const final = applyModes(cfg, { ...body, ...cfg.body });
		if (metrics) metrics.mode = describeMode(cfg, final);
		return { url, headers, body: JSON.stringify(final) };
	};
	if (cfg.format === "anthropic") {
		const body = {
			model: cfg.model,
			max_tokens: maxTokens || ANTHROPIC_DEFAULT_MAX_TOKENS,
			system,
			messages: messages.map(m => ({ role: m.role, content: m.parts.map(anthropicBlock) })),
		};
		if (tools?.length) body.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
		return finish(endpoint(cfg.baseURL, "/messages"), body);
	}
	if (cfg.format === "responses") {
		// store: false —— 不让服务商替你保存这次对话
		const body = { model: cfg.model, stream: false, store: false, instructions: system, input: messages.map(m => ({ role: m.role, content: m.parts.map(part => responsesPart(m.role, part)) })) };
		if (maxTokens) body.max_output_tokens = maxTokens;
		if (tools?.length) body.tools = tools.map(t => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }));
		return finish(endpoint(cfg.baseURL, "/responses"), body);
	}
	const body = {
		model: cfg.model,
		stream: false,
		messages: [{ role: "system", content: system }, ...messages.map(m => ({ role: m.role, content: openAIContent(m.parts) }))],
	};
	// 不默认限制长度：GPT-5 / o 系列等推理模型不接受 max_tokens，且会把额度花在思考上
	if (maxTokens) body[cfg.maxTokensField ?? "max_tokens"] = maxTokens;
	if (tools?.length) body.tools = tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
	return finish(cfg.format === "azure" ? azureEndpoint(cfg, "/chat/completions") : endpoint(cfg.baseURL, "/chat/completions"), body);
}

/** 用实际对话接口、请求头和参数区分配置。排除本次问题和动态时间，面板和 Siri 共用。 */
export function configId(cfg, { connectionOnly = false } = {}) {
	// 分配任务只核对连接本身。提示词（含启用绘图时的默认提示词）改变不影响连接资格。
	const request = buildRequest(cfg, connectionOnly ? "" : cfg.system, []);
	const parts = [cfg.provider, cfg.model, cfg.key, cfg.format, cfg.policy, cfg.timeout, request];
	if (connectionOnly) parts.push(cfg.profile, cfg.effort, cfg.speed);
	return fingerprint(JSON.stringify(parts));
}

/** 只传递可识别的参数名，其他上游字段不带入错误对象。 */
function errorDetails(body, secrets) {
	let message = body.trim();
	let param;
	try {
		const json = JSON.parse(body);
		const error = json?.error ?? json?.message ?? json?.detail ?? json;
		message = typeof error === "string" ? error : error?.message ?? error?.code ?? "";
		// 有些上游只在 param 里说明被拒绝的字段，message 仅写「Invalid value」。
		const field = error?.param;
		if (typeof field === "string" && field) {
			param = /^(?:reasoning_effort|reasoning|reasoning\.effort|thinking|thinking\.type|output_config\.effort|service_tier|speed|tools|functions)$/.test(field) ? field : "other";
			if (param !== "other") {
				const code = error.code;
				if (typeof code === "string" && /^(?:unsupported|invalid|unknown|unrecognized)_(?:parameter|value)$/.test(code) && !String(message).includes(code)) message = code + "：" + message;
				if (!String(message).includes(param)) message = param + "：" + message;
			}
		}
	} catch {
		// 中转站可能返回纯文本，和 JSON 里的报错一起脱敏。
	}
	return { param, message: safeError(message, ...secrets).replace(/\s+/g, " ").slice(0, 200) || "（没有内容）" };
}

/** 从错误响应体里提取脱敏后的错误信息（最多 200 字）。 */
export const errorMessage = (body, ...secrets) => errorDetails(body, secrets).message;

/** 「内容不是 JSON」的报错；内容是空的时单独说明，多半是入口没开放这个接口，或被它前面的防护拦了 */
export function notJsonError(status, body, contentType = "", ...secrets) {
	if (body.trim()) return new UpstreamError(`上游返回的不是 JSON：${errorMessage(body, ...secrets)}`);
	contentType = safeError(contentType, ...secrets);
	return new UpstreamError(`上游返回 ${status}，但内容是空的${contentType ? `（Content-Type: ${contentType}）` : ""}。可能是这个入口没开放这个接口，或被它前面的防护拦了。`);
}

/**
 * OpenAI 返回 JSON 字符串，Claude 返回对象。坏参数不能当成空对象，否则会把用户原话当绘图提示词。
 */
function toolCall(name, raw) {
	if (typeof raw === "string") {
		try {
			raw = JSON.parse(raw);
		} catch {
			throw new UpstreamError("上游工具调用参数不是完整的 JSON。");
		}
	}
	if (typeof name !== "string" || !name || !raw || typeof raw !== "object" || Array.isArray(raw)) throw new UpstreamError("上游工具调用格式错误。");
	if (name === "generate_image" && ["prompt", "caption"].some(key => key in raw && typeof raw[key] !== "string")) throw new UpstreamError("上游绘图参数必须是文字。");
	return { name, arguments: raw };
}

function checkFinish(reason, text, hasTool) {
	const refused = ["content_filter", "refusal"].includes(reason);
	const truncated = ["length", "max_tokens", "incomplete"].includes(reason);
	if (refused && (hasTool || !text)) throw new UpstreamError("上游拒绝了请求，未返回可用内容。");
	if (truncated && (hasTool || !text)) throw new UpstreamError("上游回答被截断，请检查输出长度限制。");
	return !refused && !truncated;
}

/** 只留上游实际报告的枚举和计数。流式用量是累计值，后来的有效值覆盖前值。 */
function readReport(mode, item) {
	const effort = item.thinking?.type === "disabled" ? "none" : item.reasoning_effort ?? item.reasoning?.effort ?? item.output_config?.effort;
	if (effort && EFFORTS.includes(effort)) mode.reportedEffort = effort;
	const usage = item.usage;
	const tier = usage?.speed ?? item.speed ?? item.service_tier;
	const speed = tier && normalizeSpeed(tier);
	if (speed) mode.reportedSpeed = speed;
	const tokens = usage?.completion_tokens_details?.reasoning_tokens ?? usage?.output_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens;
	if (Number.isSafeInteger(tokens) && tokens >= 0) mode.reasoningTokens = tokens;
}

/**
 * 从 OpenAI Responses 的返回里取出回答和工具调用。output 是一串条目：
 * message（里面的 output_text 是回答）、function_call（工具调用）、reasoning（思考，不要）。
 * @param {{output:object[],output_text?:string,status?:string}} json 解析后的响应
 * @returns {{text:string,toolCalls:{name:string,arguments:object}[],complete:boolean}} 回答文本、工具调用与是否正常结束
 */
function extractResponses(json) {
	const parts = json.output
		.filter(item => item.type === "message")
		.flatMap(item => (typeof item.content === "string" ? [{ type: "output_text", text: item.content }] : Array.isArray(item.content) ? item.content : []));
	const text = parts
		.filter(part => part.type === "output_text" || part.type === "text")
		.map(part => part.text ?? "")
		.join("");
	const refusal = parts
		.filter(part => part.type === "refusal")
		.map(part => part.refusal ?? "")
		.join("");
	const answer = text || refusal || (typeof json.output_text === "string" ? json.output_text : "");
	const toolCalls = json.output.filter(item => item.type === "function_call").map(item => toolCall(item.name, item.arguments));
	const complete = checkFinish(json.status, answer, toolCalls.length) && !refusal && (json.status === undefined || json.status === "completed");
	return { text: answer, toolCalls, complete };
}

/**
 * 从一个 JSON 对象里取出回答和工具调用（OpenAI / OpenAI Responses / Anthropic 三种格式）。
 * @param {object} json 解析后的响应
 * @param {string[]} secrets 不能回显的值
 * @returns {{text:string,toolCalls:{name:string,arguments:object}[],complete:boolean}} 回答文本、工具调用与是否正常结束
 */
function extractReply(json, secrets) {
	if (!json || typeof json !== "object") throw new UpstreamError("上游返回的回答格式错误。");
	if (json.type === "error" || json.error || json.type === "response.failed") throw new UpstreamError(`上游报错：${errorMessage(JSON.stringify(json.response?.error ?? json), ...secrets)}`);
	if (Array.isArray(json.output)) return extractResponses(json);
	if (Array.isArray(json.content)) {
		const result = {
			text: json.content
				.filter(block => block.type === "text")
				.map(block => block.text)
				.join(""),
			toolCalls: json.content.filter(block => block.type === "tool_use").map(block => toolCall(block.name, block.input)),
		};
		result.complete = checkFinish(json.stop_reason, result.text, result.toolCalls.length);
		return result;
	}
	// OpenAI：message.content 可能是字符串或分段数组；流式分片是 delta.content
	const choice = json.choices?.[0];
	const message = choice?.message ?? choice?.delta;
	const content = message?.content || message?.refusal;
	const result = {
		text: Array.isArray(content) ? content.map(part => part.text ?? "").join("") : typeof content === "string" ? content : "",
		toolCalls: (message?.tool_calls ?? []).map(call => toolCall(call.function?.name, call.function?.arguments)),
	};
	result.complete = checkFinish(choice?.finish_reason, result.text, result.toolCalls.length) && !message?.refusal;
	return result;
}

/**
 * 个别中转忽略 stream:false。逐行处理完整的 SSE 响应，不为每一步生成中间数组。
 */
function* streamEvents(body) {
	let pending = "";
	for (let pos = 0; pos < body.length; ) {
		let end = body.indexOf("\n", pos);
		if (end === -1) end = body.length;
		const start = pos;
		pos = end + 1;
		if (!body.startsWith("data:", start)) continue;
		if (body.charCodeAt(end - 1) === 13) end--;
		let data = body.slice(start + 5, end).trim();
		if (!data) continue;
		if (data === "[DONE]") {
			if (pending) throw new UpstreamError("上游 SSE 事件不完整。");
			yield data;
			return;
		}
		// 同一事件的多条 data 需要合并。也保留中转每行一个完整 JSON、行间没有空行的写法。
		if (body.startsWith("data:", pos) && (pending || !data.endsWith("}"))) {
			pending += data + "\n";
			continue;
		}
		if (pending) {
			data = pending + data;
			pending = "";
		}
		let item;
		try {
			item = JSON.parse(data);
		} catch {
			// 解析异常可能包含上游响应原文。
			throw new UpstreamError("上游 SSE 事件不完整或不是 JSON。");
		}
		if (!item || typeof item !== "object" || Array.isArray(item)) throw new UpstreamError("上游 SSE 事件格式错误。");
		yield item;
	}
	if (pending) throw new UpstreamError("上游 SSE 事件不完整。");
}

/** 以工具在本次回答中的位置合并分片，只有收到结束事件、参数完整时才返回工具调用。 */
function parseStream(body, secrets, mode) {
	let text = "";
	let refusal = "";
	let complete = true;
	let finish;
	let ended = false;
	const calls = new Map();
	const at = index => {
		if (!Number.isSafeInteger(index) || index < 0) throw new UpstreamError("上游工具调用序号错误。");
		if (!calls.has(index)) calls.set(index, { name: "", args: "" });
		return calls.get(index);
	};
	const append = (call, delta) => {
		if (typeof delta !== "string") throw new UpstreamError("上游工具调用参数分片格式错误。");
		call.args += delta;
	};
	for (const item of streamEvents(body)) {
		if (item === "[DONE]") {
			ended = true;
			break;
		}
		if (mode) {
			if (item.type === "message_start" && item.message) readReport(mode, item.message);
			else if ((item.type === "response.completed" || item.type === "response.incomplete") && item.response) readReport(mode, item.response);
			else readReport(mode, item);
		}
		const choice = item.choices?.[0];
		if (choice?.finish_reason) finish = choice.finish_reason;
		if (choice?.delta) {
			const { content, refusal: rejected, tool_calls } = choice.delta;
			if (typeof content === "string") text += content;
			else if (Array.isArray(content)) {
				for (const part of content) if (typeof part?.text === "string") text += part.text;
			}
			if (typeof rejected === "string") refusal += rejected;
			if (tool_calls) {
				if (!Array.isArray(tool_calls)) throw new UpstreamError("上游工具调用格式错误。");
				for (const part of tool_calls) {
					const call = at(part?.index ?? (tool_calls.length === 1 ? 0 : undefined));
					const fn = part?.function;
					if (typeof fn?.name === "string") call.name += fn.name;
					if (fn?.arguments !== undefined) append(call, fn.arguments);
				}
			}
		} else if (item.type === "content_block_start" && item.content_block?.type === "tool_use") {
			const call = at(item.index);
			call.name = item.content_block.name;
			call.initial = item.content_block.input;
		} else if (item.type === "content_block_delta") {
			if (item.delta?.type === "text_delta" && typeof item.delta.text === "string") text += item.delta.text;
			if (item.delta?.type === "input_json_delta") append(at(item.index), item.delta.partial_json);
		} else if (item.type === "content_block_stop") {
			if (calls.has(item.index)) calls.get(item.index).done = true;
		} else if (item.type === "message_delta") {
			finish = item.delta?.stop_reason;
		} else if (item.type === "message_stop") {
			ended = true;
		} else if (item.type === "response.output_text.delta" && typeof item.delta === "string") {
			text += item.delta;
		} else if (item.type === "response.refusal.delta" && typeof item.delta === "string") {
			refusal += item.delta;
		} else if ((item.type === "response.output_item.added" || item.type === "response.output_item.done") && item.item?.type === "function_call") {
			const call = at(item.output_index);
			call.name = item.item.name;
			call.done = item.type === "response.output_item.done";
			// done 携带完整参数，不再拼到 delta 后面。
			if (item.item.arguments) call.args = item.item.arguments;
		} else if (item.type === "response.function_call_arguments.delta") {
			append(at(item.output_index), item.delta);
		} else if (item.type === "response.function_call_arguments.done") {
			const call = at(item.output_index);
			if (item.arguments) call.args = item.arguments;
			if (item.name) call.name = item.name;
			call.done = true;
		} else if (item.type === "response.completed") {
			ended = true;
			if (Array.isArray(item.response?.output)) {
				const final = extractReply(item.response, secrets);
				complete = final.complete;
				if (final.toolCalls.length) return { ...final, text: final.text || text };
				if (!text) text = final.text;
			}
		} else if (item.type === "response.incomplete") {
			finish = "incomplete";
			if (!text && Array.isArray(item.response?.output)) text = extractReply(item.response, secrets).text;
		} else if (item.error || item.type === "error" || item.type === "response.failed" || choice?.message) {
			const result = extractReply(item, secrets);
			if (!result.complete) complete = false;
			text += result.text;
			for (const call of result.toolCalls) calls.set(calls.size, { name: call.name, args: call.arguments, done: true });
		}
	}
	complete = checkFinish(finish, text || refusal, calls.size) && complete && !refusal && (ended || Boolean(finish));
	const toolCalls = [];
	for (const index of [...calls.keys()].sort((a, b) => a - b)) {
		const call = calls.get(index);
		if (!call.done && !ended && !finish) throw new UpstreamError("上游工具调用中断，未收到结束标记。");
		toolCalls.push(toolCall(call.name, call.args || call.initial));
	}
	return { text: text || refusal, toolCalls, complete };
}

/**
 * 解析模型返回的内容，兼容普通 JSON 和 SSE。
 * @param {number} status HTTP 状态码
 * @param {string} body 响应体文本
 * @param {string} [contentType] 响应的 Content-Type（只用在「内容是空的」的报错里）
 * @param {string[]} [secrets] 错误里需要隐藏的值
 * @param {object} [mode] 可选的参数回执，独立于回答和工具调用
 * @returns {{text:string,toolCalls:{name:string,arguments:object}[]}} 回答文本与工具调用
 * @throws {UpstreamError} 状态码不是 2xx、内容不是 JSON、或上游返回了错误信息时
 */
export function parseResponse(status, body, contentType, secrets = [], mode) {
	if (status < 200 || status >= 300) {
		const { message, param } = errorDetails(body, secrets);
		let hint = "";
		if ([403, 429].includes(status) && /concurren|\u5e76\u53d1/i.test(message)) hint = "（并发受限，请等待当前请求结束）";
		else if ([402, 403, 429].includes(status) && /quota|balance|credits|\u989d\u5ea6|\u4f59\u989d/i.test(message)) hint = "（请检查可用额度）";
		else if (status === 429) hint = "（请求频率受限）";
		throw new UpstreamError(`上游返回 ${status}：${message}${hint}`, status, param);
	}
	let reply;
	if (/^\s*(?:data|event|id|retry)?:/.test(body)) {
		reply = parseStream(body, secrets, mode);
	} else {
		let json;
		try {
			json = JSON.parse(body);
		} catch {
			throw notJsonError(status, body, contentType, ...secrets);
		}
		reply = extractReply(json, secrets);
		if (mode) readReport(mode, json);
	}
	const text = stripThinking(reply.text);
	if (mode && reply.complete && (text.trim() || reply.toolCalls.length)) mode.accepted = true;
	return { text, toolCalls: reply.toolCalls };
}

/** 回答开头一整段思考：<think>…</think>（也认 thinking、thought、reasoning），前后的空白一起去掉 */
const THINK_BLOCK = /^\s*<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>\s*/i;

/**
 * 去掉回答开头的思考过程。有的模型（或中转）把推理写在正文开头的 <think>…</think> 里，不去掉的话 Siri 会把它念出来。
 * 只认开头：正文里讲到 <think> 标签的句子不动；开头的标签没有收尾（被截断了）时也不动，免得把内容吞掉。
 * @param {string} text 模型的回答
 * @returns {string} 去掉开头思考之后的回答
 */
export function stripThinking(text) {
	let rest = text;
	while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, "");
	return rest;
}

/**
 * 调用模型并返回完整回答。连接被对方断开、或上游回 503（太忙）且时间够用时，会自动重发一次（见 fetchWithRetry）。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {{role:string,parts:object[]}[]} messages 内部消息
 * @param {{maxTokens?:number,timeout?:number,tools?:object[],now?:Date,system?:string,metrics?:{calls?:number,modelMs?:number,mode?:object}}} [options] 可覆盖请求配置、注入时间，或累计调用次数和耗时
 * @returns {Promise<{text:string,toolCalls:{name:string,arguments:object}[]}>} 回答文本与工具调用
 * @throws {UpstreamError} 网络失败、非 2xx、上游报错时，message 是可直接给用户看的中文
 */
export async function callModel(cfg, messages, { maxTokens, timeout = cfg.timeout, tools, now = new Date(), system = cfg.system, metrics = {} } = {}) {
	const started = Date.now();
	const secrets = [...requestSecrets(cfg), system];
	for (const message of messages) {
		for (const part of message.parts) if (part.type === "text") secrets.push(part.text);
	}
	try {
		// 每次请求都在系统提示词最后附上手机上的当前时间（见 src/now.mjs）
		const pending = {};
		const request = buildRequest(cfg, `${system}\n\n${describeNow(now)}`, messages, { maxTokens, tools, metrics: pending });
		const mode = pending.mode;
		if (cfg.effort || cfg.speed) {
			const issue = modeConflict(cfg, mode);
			if (issue) throw new UpstreamError(issue);
		}
		// 校验未通过时没有发送。工具重试在此被拦下时，也应保留上一次真正发出的档位。
		metrics.mode = mode;
		let response;
		try {
			response = await fetchWithRetry({ ...request, method: "POST", timeout, ...(cfg.policy && { policy: cfg.policy }) }, Date.now, wait, metrics);
		} catch (error) {
			throw new UpstreamError(`连不上模型服务：${failureText(error, ...secrets)}`);
		}
		const report = {};
		const reply = parseResponse(response.status, typeof response.body === "string" ? response.body : "", headerOf(response.headers, "content-type"), secrets, report);
		if (echoesCredentials(cfg, reply)) throw new UpstreamError("上游回答包含认证信息，已拦截。");
		Object.assign(mode, report);
		if (mode.accepted && (mode.effort || mode.speed)) saveVerification(cfg, mode);
		return reply;
	} catch (error) {
		if (modeRejected(error, metrics.mode)) {
			error.modeRejected = true;
			metrics.mode.accepted = false;
			saveVerification(cfg, metrics.mode);
		}
		throw error;
	} finally {
		metrics.modelMs = (metrics.modelMs ?? 0) + Date.now() - started;
	}
}
