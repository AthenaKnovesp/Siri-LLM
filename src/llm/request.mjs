import { PROVIDERS } from "../config/providers.mjs";
import { USER_AGENT } from "../core/constants.mjs";
import { digest } from "../security/digest.mjs";
import { applyModes, describeMode } from "../models/modes.mjs";
import { DASHSCOPE_ROOT, DEFAULT_AZURE_VERSION, splitServiceURL } from "../config/urls.mjs";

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

/**
 * 接口前缀。用户有时会把完整的接口地址（…/chat/completions、…/messages 或 …/responses）填进来，去掉末尾的接口路径，剩下的就是前缀。
 * @param {string} baseURL 用户填写的地址
 * @returns {string} 前缀，如 https://api.x.ai/v1
 */
export function apiRoot(baseURL) {
	const [base, query] = splitServiceURL(baseURL);
	// 只允许去掉路径，不能把局域网主机名（如 https://chat/completions 里的 chat）当成路径。
	return base.replace(/^([^/]+:\/\/[^/].*)\/(?:chat\/completions|messages|responses)$/, "$1") + query;
}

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

export function isDashScopeChat(cfg) {
	if (cfg.format !== "openai") return false;
	const [base] = splitServiceURL(cfg.baseURL);
	return base === DASHSCOPE_ROOT || base === DASHSCOPE_ROOT + "/chat/completions";
}

/** 会话归属只需要实际地址、合并后的请求头，无须生成请求体。 */
export function modelEndpoint(cfg, stream = false) {
	const path = cfg.format === "anthropic" ? "/messages" : cfg.format === "responses" ? "/responses" : "/chat/completions";
	const url = cfg.format === "azure" ? azureEndpoint(cfg, path) : endpoint(cfg.baseURL, path);
	return { url, headers: requestHeaders(cfg, { "Content-Type": "application/json", ...(stream && { Accept: "text/event-stream" }) }) };
}

function toolName(format, tool) {
	if (format === "anthropic") return tool?.name;
	if (tool?.type === "function") return format === "responses" ? tool.name : tool.function?.name;
}

/**
 * 按配置构造发给模型的请求。流式响应也会合并后一次性返回给 Siri。
 * 接口格式有四种：openai（/chat/completions）、responses（/responses）、anthropic（/messages）、azure（Azure OpenAI 的部署地址）。
 * 先合并自定义服务商的额外参数，再应用面板指定的思考和速度。诊断只读取最终请求。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {string} system 系统提示词
 * @param {{role:string,parts:object[]}[]} messages 内部消息
 * @param {{maxTokens?:number,tools?:{name:string,description:string,parameters:object}[],metrics?:object}} [options] maxTokens 覆盖 cfg.maxTokens；tools 是可以让模型调用的工具
 * @returns {{url:string,headers:Record<string,string>,body:string}} 请求
 */
export function buildRequest(cfg, system, messages, { maxTokens = cfg.maxTokens, tools, metrics } = {}) {
	const chatgpt = cfg.authType === "chatgpt";
	// 百炼明确要求这两个模型使用流式输出。高级请求体仍可显式覆盖。
	const dashScopeStream = ["qwen3.5-122b-a10b", "qwen3.5-27b"].includes(cfg.model) && isDashScopeChat(cfg);
	const finish = body => {
		const final = applyModes(cfg, { ...body, ...cfg.body });
		// 显式空列表用于不带工具的重试，优先于高级请求体。
		if (tools?.length === 0) delete final.tools;
		if (metrics) {
			metrics.mode = describeMode(cfg, final);
			// 高级参数可能替换 tools，只允许本次指定且最终实际声明的工具。
			if (tools && metrics.mode.tools) metrics.allowedTools = tools.map(tool => tool.name).filter(name => final.tools.some(tool => toolName(cfg.format, tool) === name));
		}
		// ChatGPT 套餐要求本地函数置于命名空间内。面板测试和 Siri 的工具白名单仍按函数名匹配。
		if (chatgpt && final.tools) final.tools = [{ type: "namespace", name: "siri", description: "Siri tools", tools: final.tools }];
		const request = modelEndpoint(cfg, chatgpt || (dashScopeStream && final.stream === true));
		if ((cfg.builtin || cfg.provider) === "claude" && cfg.baseURL === PROVIDERS.claude.baseURL && cfg.model === "claude-opus-5" && final.speed === "fast") {
			request.headers["anthropic-beta"] = "fast-mode-2026-02-01";
		}
		return { ...request, body: JSON.stringify(final) };
	};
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
		stream: dashScopeStream,
		messages: [{ role: "system", content: system }, ...messages.map(m => ({ role: m.role, content: openAIContent(m.parts) }))],
	};
	// 不默认限制长度：GPT-5 / o 系列等推理模型不接受 max_tokens，且会把额度花在思考上
	if (maxTokens) body[cfg.maxTokensField ?? "max_tokens"] = maxTokens;
	if (tools?.length) body.tools = tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
	return finish(body);
}

/** 数组形式区分账号授权和普通密钥，既有 API Key 配置的指纹保持原样。 */
export const credentialIdentity = cfg => cfg.authType === "chatgpt" ? [cfg.authType, cfg.accountScope] : cfg.key;

/** 用实际对话接口、请求头和参数区分配置。排除本次问题和动态时间，面板和 Siri 共用。 */
export function configId(cfg, { connectionOnly = false } = {}) {
	// 分配任务只核对连接本身。提示词（含启用绘图时的默认提示词）改变不影响连接资格。
	const request = buildRequest(cfg, connectionOnly ? "" : cfg.system, []);
	const parts = [cfg.provider, cfg.model, credentialIdentity(cfg), cfg.format, cfg.policy, cfg.timeout, request];
	if (connectionOnly) parts.push(cfg.profile, cfg.effort, cfg.speed);
	return digest(JSON.stringify(parts));
}
