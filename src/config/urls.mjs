/**
 * 服务商地址的整理。放在单独的文件里，config.mjs（解析配置）和 custom.mjs（自定义服务商）都要用，互相引用会绕成圈。
 */

/** Azure OpenAI 没指定 api-version 时用的版本（正式发布的版本） */
export const DEFAULT_AZURE_VERSION = "2024-10-21";

/** 百炼模板与流式请求共用的 OpenAI 兼容接口前缀。 */
export const DASHSCOPE_ROOT = "https://dashscope.aliyuncs.com/compatible-mode/v1";

/** Gemini 原生接口的地址前缀 */
export const GEMINI_ROOT = "https://generativelanguage.googleapis.com/v1beta";

/**
 * 这个地址是不是 Google 的 Gemini 接口（官方的 OpenAI 兼容地址 …/v1beta/openai 也算）。
 * @param {string} url 服务商地址
 * @returns {boolean} 是 generativelanguage.googleapis.com 就返回 true
 */
export const isGeminiURL = url => origin(url.trim()) === origin(GEMINI_ROOT);

/** 只整理路径末尾的斜杠。查询串连同问号原样保留，避免重新编码或改变重复参数。 */
export function splitServiceURL(raw) {
	const url = raw.trim();
	const cut = url.indexOf("?");
	const base = (cut < 0 ? url : url.slice(0, cut)).replace(/\/+$/, "");
	return [base, cut < 0 || cut === url.length - 1 ? "" : url.slice(cut)];
}

/**
 * 规范中转地址：必须以 http(s):// 开头；只写了域名时自动补 /v1。
 * @param {string} raw 用户填写的地址
 * @returns {string} 规范后的地址；不合法时返回空字符串
 */
export function normalizeRelayURL(raw) {
	if (!origin(raw.trim())) return "";
	const [base, query] = splitServiceURL(raw);
	return (/^https?:\/\/[^/]+$/i.test(base) ? base + "/v1" : base) + query;
}

/**
 * 去掉完整地址末尾的接口路径，让模型列表、切换协议和更换模型共用同一前缀。
 * @param {string} baseURL 用户填写的地址
 * @returns {string} 前缀，如 https://api.x.ai/v1
 */
export function apiRoot(baseURL) {
	const [base, query] = splitServiceURL(baseURL);
	// 只允许去掉路径，不能把局域网主机名（如 https://chat/completions 里的 chat）当成路径。
	const root = base.replace(/^([^/]+:\/\/[^/].*)\/(?:chat\/completions|messages|responses|models\/[^/]+:(?:generateContent|streamGenerateContent))$/, "$1");
	if (root !== base && base.endsWith(":streamGenerateContent") && query) {
		const params = query.slice(1).split("&").filter(pair => pair !== "alt=sse");
		return root + (params.length ? "?" + params.join("&") : "");
	}
	return root + query;
}

// Google 的两个对话入口共用版本前缀，切换时保留地址中的其他查询参数。
export function serviceTarget(raw, format) {
	if (format === "azure") return normalizeAzureURL(raw);
	if (format !== "gemini" && format !== "openai") return { baseURL: normalizeRelayURL(raw) };
	if (!origin(raw.trim())) return null;
	const [base, query] = splitServiceURL(apiRoot(raw));
	if (format === "openai") return { baseURL: base === GEMINI_ROOT ? base + "/openai" + query : normalizeRelayURL(raw) };
	// 只有裸域名需要补版本。中转商提供的完整接口可能直接挂在根路径。
	const root = /^https?:\/\/[^/]+$/i.test(splitServiceURL(raw)[0]) ? base + "/v1beta" : base.replace(/\/v1beta\/openai$/, "/v1beta");
	return { baseURL: root + query };
}

// 分组、连接引用和批量测试按同一规则比较地址。Gemini 和 Azure 对裸域名的解释都不同于 /v1，
// 不能把另一种协议的原始地址写回本组，Azure 的 api-version 也属于请求目标。
export function connectionURL(args, prefix) {
	const raw = args[prefix + "URL"] || "";
	const format = (args[prefix + "Format"] || "").toLowerCase();
	if (format !== "gemini" && format !== "azure") return normalizeRelayURL(raw);
	const target = serviceTarget(raw, format);
	return target ? JSON.stringify([format, target.baseURL, target.apiVersion]) : "";
}

/**
 * 整理 Azure OpenAI 的地址。Azure 的接口是 {资源地址}/openai/deployments/{部署名}/chat/completions?api-version=…，
 * 所以这里只留下资源地址：用户多写的 /openai、/openai/v1、/openai/deployments/…（整条接口地址）都去掉；
 * 地址后面带的 ?api-version=… 单独取出来，没带就用默认版本。不会自动补 /v1（Azure 没有这一段）。
 * @param {string} raw 用户填写的地址
 * @returns {{baseURL:string,apiVersion:string}|null} 资源地址和 api-version；不合法时返回 null
 */
export function normalizeAzureURL(raw) {
	if (!origin(raw.trim())) return null;
	const [head, query] = splitServiceURL(raw);
	const version = /(?:^|&)api-version=([^&#\s]+)/i.exec(query.slice(1))?.[1];
	const baseURL = head.replace(/^([^/]+:\/\/[^/].*?)\/openai(?:\/(?:deployments\/[^/]+(?:\/.*)?|v1(?:\/.*)?))?$/i, "$1");
	return { baseURL, apiVersion: version ?? DEFAULT_AZURE_VERSION };
}

/** 脚本环境没有统一的 URL 构造器。只接受没有用户信息的 HTTP(S) 主机，按默认端口比较源。 */
export function origin(url) {
	if (typeof url !== "string" || url.includes("#")) return "";
	const query = url.indexOf("?");
	if (query >= 0) {
		try {
			if (/[?&#](?:(?:x[-_])?api[-_]?key|key|(?:access[-_]?|refresh[-_]?)?token|secret|password|authorization)=/i.test(decodeURIComponent(url.slice(query)))) return "";
		} catch {
			return "";
		}
	}
	const match = /^(https?):\/\/([a-z0-9.-]+|\[[a-f0-9:]+\])(?::(\d{1,5}))?(?=[/?]|$)/i.exec(url);
	if (!match || /[\s\\\u0000-\u001f\u007f]/.test(url)) return "";
	const scheme = match[1].toLowerCase();
	const port = match[3] ? Number(match[3]) : scheme === "https" ? 443 : 80;
	return port > 0 && port <= 65535 ? `${scheme}://${match[2].toLowerCase()}:${port}` : "";
}
