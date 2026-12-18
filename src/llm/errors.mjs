import { safeError, safeTestReason } from "../security/redact.mjs";

/** message 只放本机生成的说明，供分类、Siri 和历史记录使用。 */
export class UpstreamError extends Error {
	constructor(message, status, param) {
		super(message);
		this.name = "UpstreamError";
		this.status = status;
		if (param) this.param = param;
	}
}

const EFFORT_FIELD = /\b(?:reasoning(?!\s+models?\b)(?:[._]effort)?|thinking(?!\s+models?\b)(?:\.type|_?(?:level|budget))?|enable_thinking|output_config\.effort|effort)\b|\u601d\u8003|\u63a8\u7406\u5f3a\u5ea6/i;
const SPEED_FIELD = /\b(?:service_?tier|speed)\b|\u901f\u5ea6\u6863\u4f4d/i;
const PARAMETER_CODE = /^(?:unsupported|invalid|unknown|unrecognized)_(?:parameter|value)$/;
const REJECTED = /unsupported|unknown|unrecognized|invalid|not (?:supported|available|allowed|permitted)|does(?: not|n't) support|must be|incompatible|\u4e0d\u652f\u6301|\u4e0d\u53ef\u7528|\u4e0d\u517c\u5bb9|\u65e0\u6548|\u4e0d\u5141\u8bb8/i;
const FIELD = /^(?:reasoning_effort|reasoning|reasoning\.effort|thinking|thinking\.type|thinkingLevel|thinkingBudget|thinking_level|thinking_budget|enable_thinking|output_config\.effort|service_tier|serviceTier|speed|tools|functions|model|stream|temperature|max_tokens|max_output_tokens|max_completion_tokens|input|instructions|tool_choice)$/;
const STREAM_REQUIRED = /enable_thinking (?:must be set to false for non-streaming calls|only support stream call)|this model only support stream mode|current user api does not support http call/i;

// 有些服务只在错误描述里提及档位。仅匹配与拒绝原因相邻的字段。
function rejectedField(message) {
	const reason = REJECTED.exec(message);
	if (!reason) return;
	for (const pattern of [EFFORT_FIELD, SPEED_FIELD]) {
		const field = pattern.exec(message);
		if (!field) continue;
		const before = field.index < reason.index;
		const gap = before ? message.slice(field.index + field[0].length, reason.index) : message.slice(reason.index + reason[0].length, field.index);
		if (before ? /^['"`]?[\s]*(?:is\s+)?$/i.test(gap) : /^\s*(?:(?:parameter|field|value|argument)\s*(?:for)?\s*[:\uff1a]?\s*)?(?:tools? with )?['"`]?$/i.test(gap)) {
			const name = field[0].toLowerCase();
			return FIELD.test(name) ? name : pattern === SPEED_FIELD ? "speed" : "reasoning";
		}
	}
}

/** 限流、鉴权、无关字段错误不能作为档位不受支持的依据。 */
export function modeRejected(error, mode) {
	if (!mode || !(error instanceof UpstreamError) || !(error.parameterRejected ?? ([400, 422].includes(error.status) && REJECTED.test(error.message)))) return false;
	const field = error.param ?? rejectedField(error.message);
	return !!(field && (mode.effort && EFFORT_FIELD.test(field) || mode.speed && SPEED_FIELD.test(field)));
}

function toolError(message) {
	const before = /\b(?:unsupported|unknown|unrecognized|(?:does not|doesn't|cannot) support)\s+(?:(?:parameter|field|argument)\s*:\s*)?['"]?(?:tools?|functions?)\b/i;
	const after = /\b(?:tools?|tool[_ ](?:use|calling|calls)|functions?[_ ]calling)\s+(?:(?:is|are)\s+)?(?:not supported|unsupported|not available)/i;
	return before.test(message) || after.test(message) || /\u4e0d\u652f\u6301(?:\u4f7f\u7528)?(?:\u5de5\u5177|\u51fd\u6570)/.test(message);
}

/** 仅明确拒绝工具能力时可按原策略重发。工具 Schema 或参数本身有误时禁止重发。 */
export function toolsRejected(error) {
	return error instanceof UpstreamError && [400, 404, 422].includes(error.status) && !error.modeRejected &&
		(!error.param || ["tools", "functions"].includes(error.param)) && toolError(error.message);
}

const IMAGE = /image|vision|multimodal|multi-modal|\u56fe/i;
export const imageRejected = error => error instanceof UpstreamError && [400, 415, 422].includes(error.status) && IMAGE.test(error.message);

export const failureText = (error, ...secrets) => safeError(error?.message ?? error, ...secrets);

// 原因不挂在异常对象上，避免随日志或历史记录序列化。只有测试结果会读取它。
const testReasons = new WeakMap();
const RAW_PAYLOAD = /^\s*[<{]|^\s*\[\s*\\*["']|\{\s*\\*["']|\bHTTP\/\d|data:image\//i;

export function addTestReason(metrics, error, cfg, secrets) {
	const reason = testReasons.get(error);
	if (!reason) return;
	const text = safeTestReason(reason, cfg, secrets);
	if (text) metrics.upstreamReason = text;
}

/** 宿主异常可能包含请求地址、原始报文或凭据，不直接交给用户。 */
export function networkFailure(error) {
	const value = error?.message ?? error?.error ?? error;
	const text = typeof value === "string" ? value : "";
	if (error?.kind === "script_timeout") return "脚本等待超时";
	if (error?.kind === "network_timeout" || /time(?:d\s*)?out|deadline exceeded|\u8d85\u65f6/i.test(text)) return "宿主网络超时";
	if (/\bEOF\b|connection reset|broken pipe|socket hang up|stream closed|unexpected end/i.test(text)) return "网络连接中断";
	if (/DNS|ENOTFOUND|EAI_AGAIN/i.test(text)) return "域名解析失败";
	if (/certificate|\u8bc1\u4e66/i.test(text)) return "证书验证失败";
	return "网络连接失败";
}

export function networkError(prefix, error) {
	const reason = networkFailure(error);
	const category = error?.kind === "script_timeout" ? error.kind : reason === "宿主网络超时" ? "network_timeout" : "network";
	return Object.assign(new UpstreamError(prefix + reason), { category });
}

const ACCOUNT_ERRORS = {
	subscription_sharing_usage_limit_exceeded: "已达使用上限，请查看 ChatGPT 设置中的用量。",
	subscription_sharing_user_not_eligible: "此账号或工作空间不支持 ChatGPT 套餐授权。",
	subscription_sharing_unsupported_capability: "ChatGPT 不支持所选模型或参数，请调整配置。",
	subscription_sharing_invalid_user: "请检查 ChatGPT 账号授权。",
	subscription_sharing_route_not_supported: "请检查 ChatGPT 请求接口。",
	subscription_sharing_usage_unavailable: "暂时无法检查 ChatGPT 用量，请稍后再试。",
	subscription_sharing_user_unavailable: "ChatGPT 账号暂不可用，请稍后再试。",
	chatpass_v2_scope_not_authorized: "请检查 ChatGPT 套餐授权范围。",
	chatpass_v2_invalid_authorization_context: "请检查 ChatGPT 授权配置。",
};
const REVOKED = /^(?:access_token|token|authorization)_revoked$/;
const MODEL_ERROR = "模型不可用，请重新选择模型。";

function reason(status, code, message, param, rejected) {
	if (Object.hasOwn(ACCOUNT_ERRORS, code)) {
		if (code === "subscription_sharing_unsupported_capability" && param === "model") return MODEL_ERROR;
		return ACCOUNT_ERRORS[code] + (param && param !== "other" ? "（" + param + "）" : "");
	}
	if (REVOKED.test(code)) return "授权已撤销，请重新登录。";
	if (code === "model_not_found" || /models?\b.*(?:not found|does not exist|not available)|\u6a21\u578b\u4e0d\u5b58\u5728/i.test(message)) return MODEL_ERROR;
	if (code === "invalid_api_key" || /(?:incorrect|bad|invalid) (?:api )?key|\u5bc6\u94a5\u65e0\u6548/i.test(message)) return "密钥无效";
	if (status === 429 && (code === "credit_balance_exhausted" || /^(?:you have )?no credits remaining\b/i.test(message))) return "API 账户余额不足，请充值后重试。";
	if ([403, 429].includes(status) && /concurren|\u5e76\u53d1/i.test(message)) return "并发受限，请等待当前请求结束。";
	if (code === "insufficient_quota" || /quota|balance|credits|\u989d\u5ea6|\u4f59\u989d/i.test(message)) return "额度不足，请检查可用额度。";
	if (code === "rate_limit_exceeded" || code === "rate_limit_error" || /rate[ _-]limit|too many requests|\u9650\u6d41/i.test(message)) return "请求频率受限，请稍后再试。";
	if (/organization must be verified/i.test(message)) return "请先完成组织验证。";
	if (/content_filter|safety|\u5185\u5bb9\u88ab\u62e6\u622a/i.test(message)) return "内容被拦截。";
	// 型号本身可能包含 image 或 vision，先区分未知模型和未知模型参数。
	if (code === "unknown_model" || /\bunknown\s+model\b(?!\s+(?:param(?:eter)?|field|argument)s?\b)/i.test(message)) return "无法识别该模型。请核对模型名称，大小写可能有误。";
	if ((!param || param === "tools" || param === "functions") && toolError(message)) return "模型不支持工具调用。";
	if (rejected && param && param !== "other") return "不支持或无效的参数 " + param + "。";
	if ([400, 415, 422].includes(status) && IMAGE.test(message)) return "图片输入不受支持或格式有误。";
	if (status === 401) return "请检查账号授权或 API 密钥。";
	if (status === 403) return "没有权限，请检查账号或地区限制。";
	if (status === 503 || /overloaded|\u8fc7\u8f7d/i.test(message)) return "服务繁忙，请稍后再试。";
	if (status >= 500 || !status) return "服务异常，请稍后再试。";
	if (status === 400 || status === 422) return "请检查模型和请求参数。";
	return "请求未通过，请检查服务商设置。";
}

/** HTTP 错误与流中的错误事件共用分类。仅允许已知的代码和参数名进入返回对象。 */
function classify(status, body, brief = false) {
	let raw = body;
	if (typeof body === "string") {
		try {
			raw = JSON.parse(body);
		} catch {
			// 中转有时直接返回文本。
		}
	}
	const detail = raw?.error ?? raw;
	const text = typeof detail === "string" ? detail : detail?.message ?? detail?.detail;
	const message = typeof text === "string" ? text.slice(0, 4096) : "";
	const id = detail?.code ?? raw?.code ?? detail?.type;
	const code = typeof id === "string" ? id : "";
	const param = detail?.param == null ? rejectedField(message) : typeof detail.param === "string" && FIELD.test(detail.param) ? detail.param : "other";
	const rejected = PARAMETER_CODE.test(code) || code === "subscription_sharing_unsupported_capability" ||
		([400, 422].includes(status) && (!code || code === "invalid_request_error") && REJECTED.test(message) && !STREAM_REQUIRED.test(message));
	const explanation = reason(status, code, message, param, rejected);
	if (brief) return explanation;
	const error = new UpstreamError((status ? "上游返回 " + status : "上游报错") + "：" + explanation, status, param);
	// 只取简短的错误说明和错误码。超长原文不能在脱敏前截断，避免留下半截密钥。
	const label = Number.isSafeInteger(id) || /^[\w.-]{1,64}$/.test(code) ? String(id) : "";
	const description = message && text.length <= 4096 && !RAW_PAYLOAD.test(message) ? message : "";
	if (label || description) testReasons.set(error, [label, description].filter(Boolean).join(" · "));
	if (Object.hasOwn(ACCOUNT_ERRORS, code) || REVOKED.test(code) || code === "model_not_found") error.code = code;
	error.parameterRejected = !!(rejected && param && param !== "other" && (!status || [400, 422].includes(status)));
	if (STREAM_REQUIRED.test(message)) error.streamRequired = true;
	return error;
}

export const replyError = json => classify(undefined, json);
export const responseError = (status, body) => classify(status, body);
export const errorMessage = body => classify(undefined, body, true);

export function notJsonError(status, body, contentType = "") {
	if (body.trim()) return new UpstreamError("上游返回的不是 JSON。");
	const type = typeof contentType === "string" ? contentType.split(";", 1)[0].trim() : "";
	const known = /^(?:application\/(?:octet-stream|json)|text\/(?:html|plain|event-stream))$/i.test(type);
	return new UpstreamError(`上游返回 ${status}，但内容是空的${known ? `（Content-Type: ${type}）` : ""}。可能是这个入口没开放这个接口，或被它前面的防护拦了。`);
}
