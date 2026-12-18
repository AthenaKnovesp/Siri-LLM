import { PROVIDERS } from "../config/providers.mjs";
import { USER_AGENT } from "../core/constants.mjs";
import { digest } from "../security/digest.mjs";
import { bodyCredentials } from "../security/redact.mjs";
import { UpstreamError } from "./errors.mjs";
import { applyModes, connectionProfile, describeMode, requiresStream } from "../models/modes.mjs";
import { apiRoot, DEFAULT_AZURE_VERSION, splitServiceURL } from "../config/urls.mjs";
export { isDashScopeChat } from "../models/modes.mjs";

export const ANTHROPIC_VERSION = "2023-06-01";
/** Claude 必须带 max_tokens；用户没填时用这个值。Sonnet 5.5 默认会先思考，思考也占这份额度，太小会把回答挤没 */
const ANTHROPIC_DEFAULT_MAX_TOKENS = 16000;

/**
 * 拼出接口地址。用户已经写到完整接口（以 path 结尾）时原样使用。
 * @param {string} baseURL 接口前缀，如 https://api.x.ai/v1
 * @param {string} path 接口路径，如 /chat/completions
 * @returns {string} 完整地址
 */
export function endpoint(baseURL, path) {
	const [base, query] = splitServiceURL(baseURL);
	return (base.endsWith(path) ? base : base + path) + query;
}

export { apiRoot };

/**
 * 各家的认证请求头。Claude 格式用 x-api-key；第三方中转（中转和自定义服务商）对 Claude 格式的认证方式不一，两种都带上；
 * Azure OpenAI 用 api-key，Gemini 原生接口用 x-goog-api-key，其余用 Authorization: Bearer。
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
	if (cfg.format === "gemini") return cfg.key ? { "x-goog-api-key": cfg.key } : {};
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
export function requestHeaders(cfg, { Accept = "application/json", ...defaults } = {}) {
	return mergeHeaders({ ...defaults, Accept, "User-Agent": cfg.userAgent || USER_AGENT, ...authHeaders(cfg) }, cfg.headers);
}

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

/** 会话归属只需要实际地址、合并后的请求头，无须生成请求体。 */
export function modelEndpoint(cfg, stream = false) {
	const path = cfg.format === "anthropic" ? "/messages" : cfg.format === "responses" ? "/responses" : "/chat/completions";
	let url;
	if (cfg.format === "azure") url = azureEndpoint(cfg, path);
	else if (cfg.format === "gemini") {
		const model = encodeURIComponent(cfg.model.replace(/^models\//, ""));
		const [base, query] = splitServiceURL(apiRoot(cfg.baseURL));
		const params = query ? query.slice(1).split("&").filter(pair => !pair.startsWith("alt=")) : [];
		if (stream) params.push("alt=sse");
		url = base + "/models/" + model + (stream ? ":streamGenerateContent" : ":generateContent") + (params.length ? "?" + params.join("&") : "");
	} else url = endpoint(apiRoot(cfg.baseURL), path);
	return { url, headers: requestHeaders(cfg, { "Content-Type": "application/json", ...(stream && { Accept: "text/event-stream" }) }) };
}

/**
 * 按配置构造发给模型的请求。流式响应也会合并后一次性返回给 Siri。
 * 支持 OpenAI Chat、Responses、Claude Messages、Gemini 原生接口和 Azure OpenAI。
 * 先合并自定义服务商的额外参数，再应用面板指定的思考和速度。诊断只读取最终请求。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {string} system 系统提示词
 * @param {{role:string,parts:object[]}[]} messages 内部消息
 * @param {{maxTokens?:number,tools?:{name:string,description:string,parameters:object}[],metrics?:object}} [options] maxTokens 覆盖 cfg.maxTokens；tools 是可以让模型调用的工具
 * @returns {{url:string,headers:Record<string,string>,body:string}} 请求
 */
export function buildRequest(cfg, system, messages, { maxTokens = cfg.maxTokens, tools, metrics } = {}) {
	const chatgpt = cfg.authType === "chatgpt";
	const finish = body => {
		const final = applyModes(cfg, body);
		if (final.stream !== undefined && typeof final.stream !== "boolean") throw new UpstreamError("stream 必须是布尔值。");
		if (metrics) {
			metrics.mode = describeMode(cfg, final);
			if (metrics.mode.tools) metrics.allowedTools = tools.map(tool => tool.name);
		}
		// ChatGPT 套餐要求本地函数置于命名空间内。面板测试和 Siri 的工具白名单仍按函数名匹配。
		if (chatgpt && final.tools) final.tools = [{ type: "namespace", name: "siri", description: "Siri tools", tools: final.tools }];
		const request = modelEndpoint(cfg, final.stream === true);
		if (cfg.format === "gemini") {
			// Gemini 由请求路径指定型号和流式方法。
			delete final.stream;
			delete final.model;
		}
		if ((cfg.builtin || cfg.provider) === "claude" && cfg.baseURL === PROVIDERS.claude.baseURL && cfg.model === "claude-opus-5" && final.speed === "fast") {
			request.headers["anthropic-beta"] = "fast-mode-2026-02-01";
		}
		return { ...request, body: JSON.stringify(final) };
	};
	if (cfg.format === "gemini") {
		const body = {
			systemInstruction: { parts: [{ text: system }] },
			contents: messages.map(m => ({
				role: m.role === "assistant" ? "model" : "user",
				parts: m.parts.map(p => p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.mime, data: p.data } }),
			})),
		};
		if (maxTokens) body.generationConfig = { maxOutputTokens: maxTokens };
		if (tools?.length) body.tools = [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }];
		return finish(body);
	}
	if (cfg.format === "anthropic") {
		const body = {
			model: cfg.model,
			max_tokens: maxTokens || ANTHROPIC_DEFAULT_MAX_TOKENS,
			system,
			messages: messages.map(m => ({ role: m.role, content: m.parts.map(anthropicBlock) })),
		};
		if (tools?.length) body.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
		return finish(body);
	}
	if (cfg.format === "responses") {
		// store: false —— 不让服务商替你保存这次对话
		const body = { model: cfg.model, stream: chatgpt, store: false, instructions: system, input: messages.map(m => ({ role: m.role, content: m.parts.map(part => responsesPart(m.role, part)) })) };
		if (maxTokens && !chatgpt) body.max_output_tokens = maxTokens;
		if (tools?.length) body.tools = tools.map(t => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }));
		return finish(body);
	}
	const body = {
		model: cfg.model,
		stream: requiresStream(cfg),
		messages: [{ role: "system", content: system }, ...messages.map(m => ({ role: m.role, content: openAIContent(m.parts) }))],
	};
	// 不默认限制长度：GPT-5 / o 系列等推理模型不接受 max_tokens，且会把额度花在思考上
	if (maxTokens) body[cfg.maxTokensField ?? "max_tokens"] = maxTokens;
	if (tools?.length) body.tools = tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
	return finish(body);
}

/** 旧版自定义接口的身份没有记录 Body，无法区分未填和后来移除的凭据。内置预设及其副本无此歧义。 */
export function credentialIdentity(cfg) {
	if (cfg.authType === "chatgpt") return [cfg.authType, cfg.accountScope];
	const fields = bodyCredentials(cfg.body);
	if (fields.length) return ["body", cfg.key, digest(JSON.stringify(fields))];
	return !cfg.builtin && cfg.provider?.startsWith("custom:") ? ["body", cfg.key] : cfg.key;
}

/** 用实际对话接口、请求头和参数区分配置。排除本次问题和动态时间，面板和 Siri 共用。 */
export function configId(cfg, { connectionOnly = false } = {}) {
	// 分配任务只核对连接本身。提示词（含启用绘图时的默认提示词）改变不影响连接资格。
	const request = buildRequest(cfg, connectionOnly ? "" : cfg.system, []);
	// 完整请求已包括高级参数，不再对请求体单独计算摘要。
	const parts = [cfg.provider, cfg.model, cfg.authType ? credentialIdentity(cfg) : cfg.key, cfg.format, cfg.policy, cfg.timeout, request];
	if (connectionOnly) parts.push(connectionProfile(cfg), cfg.effort, cfg.speed);
	return digest(JSON.stringify(parts));
}
