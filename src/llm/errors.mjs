import { safeError } from "../security/redact.mjs";

/** 模型服务返回的错误。message 是可以直接给用户看的中文，status 是 HTTP 状态码（网络层面的失败没有） */
export class UpstreamError extends Error {
	constructor(message, status, param) {
		super(message);
		this.name = "UpstreamError";
		this.status = status;
		if (param) this.param = param;
	}
}

const EFFORT_FIELD = /\b(?:reasoning(?!\s+models?\b)(?:[._]effort)?|thinking(?!\s+models?\b)(?:\.type)?|enable_thinking|output_config\.effort|effort)\b|\u601d\u8003|\u63a8\u7406\u5f3a\u5ea6/i;
const SPEED_FIELD = /\b(?:service_tier|speed)\b|\u901f\u5ea6\u6863\u4f4d/i;
const PARAMETER_CODE = /^(?:unsupported|invalid|unknown|unrecognized)_(?:parameter|value)$/;
const REJECTED = /unsupported|unknown|unrecognized|invalid|not (?:supported|available|allowed|permitted)|does(?: not|n't) support|must be|incompatible|\u4e0d\u652f\u6301|\u4e0d\u53ef\u7528|\u4e0d\u517c\u5bb9|\u65e0\u6548|\u4e0d\u5141\u8bb8/i;

/** 仅把明确的参数拒绝写入检测缓存。限流、鉴权等错误不能说明该档位不受支持。 */
export function modeRejected(error, mode) {
	if (!mode || !(error instanceof UpstreamError) || (!error.parameterRejected && ![400, 422].includes(error.status))) return false;
	const reason = REJECTED.exec(error.message);
	if (!error.parameterRejected && !reason) return false;
	// 没有结构化 param 时只匹配相邻的档位和拒绝原因，避免误判 Invalid temperature with reasoning_effort enabled。
	const applies = pattern => {
		if (error.param) return pattern.test(error.param);
		const field = pattern.exec(error.message);
		if (!field || !reason) return false;
		if (field.index < reason.index) {
			const gap = error.message.slice(field.index + field[0].length, reason.index);
			return /^['"`]?\s*(?:is\s+)?$/i.test(gap);
		}
		const gap = error.message.slice(reason.index + reason[0].length, field.index);
		return /^\s*(?:(?:parameter|field|value|argument)\s*(?:for)?\s*[:\uff1a]?\s*)?(?:tools? with )?['"`]?$/i.test(gap);
	};
	return !!((mode.effort && applies(EFFORT_FIELD)) || (mode.speed && applies(SPEED_FIELD)));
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

/** 错误码仅用于分类，错误对象只携带脱敏说明和可识别的参数名。 */
function errorDetails(body, secrets) {
	let message = typeof body === "string" ? body.trim() : "";
	let code, param;
	try {
		const json = typeof body === "string" ? JSON.parse(body) : body;
		const error = json?.error ?? (json?.param !== undefined ? json : json?.message ?? json?.detail ?? json);
		code = error?.code ?? json?.code;
		message = typeof error === "string" ? error : error?.message ?? error?.code ?? "";
		// 有些上游只在 param 里说明被拒绝的字段，message 仅写「Invalid value」。
		const field = error?.param;
		if (typeof field === "string" && field) {
			param = /^(?:reasoning_effort|reasoning|reasoning\.effort|thinking|thinking\.type|enable_thinking|output_config\.effort|service_tier|speed|tools|functions)$/.test(field) ? field : "other";
			if (param !== "other") {
				if (typeof code === "string" && PARAMETER_CODE.test(code) && !String(message).includes(code)) message = code + "：" + message;
				if (!String(message).includes(param)) message = param + "：" + message;
			}
		}
	} catch {
		// 中转站可能返回纯文本，和 JSON 里的报错一起脱敏。
	}
	// ChatGPT 套餐错误也可能在 SSE 最后一个 response.failed 事件里出现。
	if (code === "subscription_sharing_usage_limit_exceeded") message = "已达使用上限，请查看 ChatGPT 设置中的用量。";
	if (code === "subscription_sharing_user_not_eligible") message = "此账号或工作空间不支持 ChatGPT 套餐授权。";
	if (code === "subscription_sharing_unsupported_capability") message = "ChatGPT 不支持所选模型或参数，请调整配置。";
	if (code === "subscription_sharing_invalid_user") message = "请检查 ChatGPT 账号授权。";
	if (code === "subscription_sharing_usage_unavailable" || code === "subscription_sharing_user_unavailable") message = "ChatGPT 暂不可用，请稍后再试。";
	return { code, param, message: safeError(message, ...secrets).replace(/\s+/g, " ").slice(0, 200) || "（没有内容）" };
}

/** 已经成功建立连接的流仍可能明确拒绝参数。只保留白名单字段和拒绝标记。 */
export function replyError(json, secrets) {
	const { code, message, param } = errorDetails(json, secrets);
	const error = new UpstreamError(`上游报错：${message}`, undefined, param);
	if (param && param !== "other" && typeof code === "string" && PARAMETER_CODE.test(code)) error.parameterRejected = true;
	return error;
}

/** 对话、绘图和目录共用。429 也可能是额度或消费上限，不能只凭状态码判断。 */
export function responseError(status, body, secrets) {
	let { code, message, param } = errorDetails(body, secrets);
	if (status === 429 && (code === "credit_balance_exhausted" || /^(?:you have )?no credits remaining\b/i.test(message))) message = "API 账户余额不足，请充值后重试。";
	else if ([403, 429].includes(status) && /concurren|\u5e76\u53d1/i.test(message)) message += "（并发受限，请等待当前请求结束）";
	else if ([402, 403, 429].includes(status) && /quota|balance|credits|\u989d\u5ea6|\u4f59\u989d/i.test(message)) message += "（请检查可用额度）";
	else if (status === 429 && (code === "rate_limit_exceeded" || /rate[ _-]limit|too many requests/i.test(message))) message += "（请求频率受限）";
	return new UpstreamError(`上游返回 ${status}：${message}`, status, param);
}

/** 从错误响应体里提取脱敏后的错误信息（最多 200 字）。 */
export const errorMessage = (body, ...secrets) => errorDetails(body, secrets).message;

/** 「内容不是 JSON」的报错；内容是空的时单独说明，多半是入口没开放这个接口，或被它前面的防护拦了 */
export function notJsonError(status, body, contentType = "", ...secrets) {
	if (body.trim()) return new UpstreamError(`上游返回的不是 JSON：${errorMessage(body, ...secrets)}`);
	contentType = safeError(contentType, ...secrets);
	return new UpstreamError(`上游返回 ${status}，但内容是空的${contentType ? `（Content-Type: ${contentType}）` : ""}。可能是这个入口没开放这个接口，或被它前面的防护拦了。`);
}
