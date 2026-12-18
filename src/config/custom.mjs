/**
 * 自定义服务商：除了内置的几家，还可以在设置面板里添加任意多份，每份有自己的接口格式、地址、密钥、模型，
 * 以及 User-Agent、额外请求头、额外请求体参数这些高级选项。
 *
 * 它们和别的设置一样，是「名称 → 文字」的键值，存在面板的设置里（见 settings.mjs）：
 *   CustomIds             有哪些自定义服务商，用逗号隔开的编号，如 "ab12cd,x9y8z7"（也是显示的顺序）
 *   Custom_<编号>_<项>    这一份的各个设置，项见 CUSTOM_FIELDS
 *   Provider              选用某一份时填 custom:<编号>
 * 这样「用还没保存的设置测试」「先试后存」对它们同样有效，面板的草稿机制也不用为它们另写一套。
 * 它们没有对应的模块参数（JSON、多行文字放不进 Surge 的参数框）。
 */

import { TEMPLATE_NAMES } from "./templates.mjs";
import { serviceTarget, origin } from "./urls.mjs";

export { FORMATS, TEMPLATES } from "./templates.mjs";

export const CUSTOM_PREFIX = "custom:";
/** 最多添加多少份 */
export const MAX_CUSTOM = 20;
/** 编号：小写字母和数字 */
const ID = /^[a-z0-9]{3,12}$/;

/** 每份自定义服务商有哪些设置项 */
export const CUSTOM_FIELDS = ["Builtin", "AuthType", "AccountId", "AccountSpeed", "Template", "DisplayName", "Format", "URL", "Key", "Model", "Effort", "Speed", "ImageModel", "DrawModel", "Profile", "Vision", "UserAgent", "Headers", "Body", "TokensField", "BalanceURL", "BalancePath"];
const FIELD_NAME = new RegExp(`^Custom_([a-z0-9]{3,12})_(${CUSTOM_FIELDS.join("|")})$`);

export const FORMAT_IDS = ["openai", "responses", "anthropic", "gemini", "azure"];

export const customName = (id, field) => `Custom_${id}_${field}`;

/**
 * 拆开一个设置项的名字。
 * @param {string} name 如 Custom_ab12cd_URL
 * @returns {{id:string,field:string}|null} 不是自定义服务商的设置项时返回 null
 */
export function parseCustomName(name) {
	const match = FIELD_NAME.exec(name);
	return match ? { id: match[1], field: match[2] } : null;
}

/**
 * 有哪些自定义服务商：按 CustomIds 里的顺序，去重，认不得的编号忽略，最多 MAX_CUSTOM 份。
 * @param {unknown} raw CustomIds 的值
 * @returns {string[]} 编号
 */
export function parseIds(raw) {
	const ids = String(raw ?? "")
		.split(",")
		.map(item => item.trim().toLowerCase())
		.filter(item => ID.test(item));
	return [...new Set(ids)].slice(0, MAX_CUSTOM);
}

export const isCustomId = id => ID.test(id);
export const customProviderId = id => `${CUSTOM_PREFIX}${id}`;

/**
 * 从 Provider 的值里取出自定义服务商的编号。
 * @param {unknown} value 如 custom:ab12cd
 * @returns {string|null} 编号；不是自定义服务商时返回 null
 */
export function parseProviderId(value) {
	const text = String(value ?? "")
		.trim()
		.toLowerCase();
	return text.startsWith(CUSTOM_PREFIX) && ID.test(text.slice(CUSTOM_PREFIX.length)) ? text.slice(CUSTOM_PREFIX.length) : null;
}

/** 请求头的名字：HTTP 允许的字符 */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** 这几个头由程序自己管，不让改 */
const RESERVED_HEADERS = ["host", "content-length", "transfer-encoding", "connection"];
const HEADER_LIMIT = { count: 10, name: 60, value: 400 };
const BODY_LIMIT = 4000;
const UNSAFE_KEYS = ["__proto__", "constructor", "prototype"];

export const isBalanceURL = url => !!origin(url) && !/[?#]/.test(url);
export const isBalancePath = path => path.split(".").every(key => /^[\w-]+$/.test(key) && !UNSAFE_KEYS.includes(key));

/** 保存时校验合并后的设置，读取时也要校验，防止把请求头发给服务商以外的网站。 */
export function parseBalance(args, id) {
	const url = args[customName(id, "BalanceURL")];
	const path = args[customName(id, "BalancePath")];
	if (!url && !path) return {};
	if (!url || !path) return { error: "余额查询地址和余额字段路径需要一起填写或一起留空。" };
	if (!isBalanceURL(url) || origin(url) !== origin(args[customName(id, "URL")])) return { error: "余额查询地址必须与服务商地址使用相同的协议、主机和端口。" };
	if (!isBalancePath(path)) return { error: "余额字段路径应填写为 data.balance 这样的格式。" };
	return { balance: { url, path } };
}

/**
 * 整理「额外请求头」：一行一个，写成「名称: 值」，空行忽略。值只能是英文和符号（请求头里不能有中文）。
 * @param {string} raw 用户填的多行文字
 * @returns {{ok:true,value:Record<string,string>}|{ok:false,error:string}} 整理后的请求头，或给用户看的错误说明
 */
export function parseHeaders(raw) {
	const value = {};
	const lines = String(raw ?? "")
		.split(/\r?\n/)
		.map((line, index) => ({ line: line.trim(), number: index + 1 }))
		.filter(item => item.line);
	if (lines.length > HEADER_LIMIT.count) return { ok: false, error: `额外请求头最多 ${HEADER_LIMIT.count} 行。` };
	for (const { line, number } of lines) {
		const cut = line.indexOf(":");
		if (cut <= 0) return { ok: false, error: `额外请求头第 ${number} 行要写成「名称: 值」。` };
		const name = line.slice(0, cut).trim();
		const content = line.slice(cut + 1).trim();
		if (!HEADER_NAME.test(name) || name.length > HEADER_LIMIT.name) return { ok: false, error: `额外请求头第 ${number} 行的名称不对，只能用英文字母、数字和 -。` };
		if (RESERVED_HEADERS.includes(name.toLowerCase()) || UNSAFE_KEYS.includes(name)) return { ok: false, error: `额外请求头不能设置 ${name}。` };
		if (!/^[\x20-\x7e]*$/.test(content) || content.length > HEADER_LIMIT.value) return { ok: false, error: `额外请求头第 ${number} 行的值只能是英文和符号，最多 ${HEADER_LIMIT.value} 个字。` };
		value[name] = content;
	}
	return { ok: true, value };
}

/**
 * 整理「额外请求体参数」。合并后仍以面板显式选择的任务模型、思考和速度为准。
 * @param {string} raw 用户填的 JSON 文字，留空表示没有
 * @returns {{ok:true,value:Record<string,unknown>}|{ok:false,error:string}} 解析后的对象，或给用户看的错误说明
 */
export function parseBody(raw) {
	const text = String(raw ?? "").trim();
	if (!text) return { ok: true, value: {} };
	if (text.length > BODY_LIMIT) return { ok: false, error: `额外请求体参数太长了，最多 ${BODY_LIMIT} 个字。` };
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		return { ok: false, error: '额外请求体参数要写成 JSON 对象，例如 {"enable_thinking": false}。' };
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: '额外请求体参数要写成 JSON 对象，例如 {"enable_thinking": false}。' };
	if (Object.hasOwn(value, "model") && (typeof value.model !== "string" || !/^[^\s\u0000-\u001f\u007f]{1,200}$/.test(value.model))) return { ok: false, error: "额外请求体参数中的 model 要填有效的模型名称。" };
	for (const key of ["enable_thinking", "stream"]) {
		if (value[key] !== undefined && typeof value[key] !== "boolean") return { ok: false, error: key + " 必须是布尔值。" };
	}
	for (const field of ["reasoning", "output_config", "generationConfig"]) {
		if (field in value && (!value[field] || typeof value[field] !== "object" || Array.isArray(value[field]))) return { ok: false, error: field + " 必须是 JSON 对象。" };
	}
	const thinking = value.generationConfig?.thinkingConfig;
	if (thinking !== undefined && (!thinking || typeof thinking !== "object" || Array.isArray(thinking))) return { ok: false, error: "thinkingConfig 必须是 JSON 对象。" };
	const unsafe = Object.keys(value).find(key => UNSAFE_KEYS.includes(key));
	return unsafe ? { ok: false, error: `额外请求体参数里不能用 ${unsafe}。` } : { ok: true, value };
}

/** 识图能力的三种取值：自动（按「能」处理）、能、不能 */
export const VISION_MODES = ["auto", "yes", "no"];
/** 回答长度用哪个字段：空表示按接口格式的默认（max_tokens） */
export const TOKEN_FIELDS = ["max_tokens", "max_completion_tokens"];

/**
 * 读出一份自定义服务商的全部设置，缺的项用默认值；保留请求参数的校验结果供正式调用检查。
 * @param {Record<string, string>} args 当前生效的参数
 * @param {string} id 编号
 * @returns {{id:string,exists:boolean,name:string,format:string,url:string,key:string,model:string,vision:string,userAgent:string,headers:Record<string,string>,body:Record<string,unknown>,bodyError?:string,tokensField:string}} 这一份的设置；exists 表示 CustomIds 里有没有它
 */
export function readCustom(args, id) {
	const text = field => String(args[customName(id, field)] ?? "").trim();
	const template = args[customName(id, "Template")];
	const headers = parseHeaders(args[customName(id, "Headers")]);
	const body = parseBody(args[customName(id, "Body")]);
	return {
		id,
		exists: parseIds(args.CustomIds).includes(id),
		name: template === "relay" ? text("DisplayName") || TEMPLATE_NAMES.relay :
			typeof template === "string" && Object.hasOwn(TEMPLATE_NAMES, template) ? TEMPLATE_NAMES[template] : "未命名服务商",
		format: FORMAT_IDS.includes(text("Format")) ? text("Format") : "openai",
		url: text("URL"),
		key: text("Key").replace(/^Bearer\s+/i, ""),
		model: text("Model"),
		vision: VISION_MODES.includes(text("Vision")) ? text("Vision") : "auto",
		userAgent: text("UserAgent"),
		headers: headers.ok ? headers.value : {},
		body: body.ok ? body.value : {},
		...(!headers.ok && { headerError: headers.error }),
		...(!body.ok && { bodyError: body.error }),
		tokensField: TOKEN_FIELDS.includes(text("TokensField")) ? text("TokensField") : "",
	};
}

/**
 * 把一份自定义服务商整理成 resolveConfig 要的那几项（地址、格式、模型……）。
 * @param {Record<string, string>} args 当前生效的参数
 * @param {string} id 编号
 * @returns {{ok:true,provider:string,label:string,format:string,baseURL:string,apiVersion?:string,key:string,model:string,vision:boolean,site:string,maxTokensField?:string,userAgent?:string,headers?:object,body?:object,balance?:{url:string,path:string},thirdParty:true}|{ok:false,error:string,issue?:string,provider:string,label:string,model:string}} 成功时的配置，或失败的原因
 */
export function resolveCustom(args, id) {
	const profile = readCustom(args, id);
	const provider = customProviderId(id);
	const failed = (issue, error) => ({ ok: false, issue, error, provider, label: profile.exists ? profile.name : "自定义服务商", model: profile.model });
	if (!profile.exists) return failed(undefined, "找不到这个自定义服务商，可能已经删掉了。请在设置面板的「模型」页重新选一家。");
	if (profile.headerError || profile.bodyError) return failed("请求参数有误", profile.headerError || profile.bodyError);
	const azure = profile.format === "azure";
	const target = serviceTarget(profile.url, profile.format);
	if (!target?.baseURL) return failed("地址有误", `${profile.name} 的地址没填，或不是以 http:// 或 https:// 开头。`);
	if (!profile.model) return failed(azure ? "缺少部署名" : "缺少模型", `${profile.name} 的${azure ? "部署名" : "模型名称"}没填。`);
	const { balance } = parseBalance(args, id);
	const filled = value => (Object.keys(value).length > 0 ? value : undefined);
	return {
		ok: true,
		provider,
		label: profile.name,
		format: profile.format,
		baseURL: target.baseURL,
		...(target.apiVersion && { apiVersion: target.apiVersion }),
		key: profile.key,
		model: azure ? profile.model : profile.body.model ?? profile.model,
		vision: profile.vision !== "no",
		...(profile.vision === "yes" && { forceVision: true }),
		site: /^https?:\/\/[^/]+/i.exec(target.baseURL)?.[0] ?? "",
		maxTokensField: profile.tokensField || undefined,
		userAgent: profile.userAgent || undefined,
		headers: filled(profile.headers),
		body: filled(profile.body),
		...(balance && { balance }),
		thirdParty: true,
	};
}
