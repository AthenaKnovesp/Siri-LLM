import { EFFORTS, normalizeSpeed } from "../models/modes.mjs";
import { UpstreamError, replyError } from "./errors.mjs";

/**
 * OpenAI 返回 JSON 字符串，Claude 返回对象。坏参数不能当成空对象，否则会把用户原话当绘图提示词。
 */
export function toolCall(name, raw) {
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

// 有些中转省略结束原因。未知的显式结束原因不能证明回答完整。
export const normalFinish = reason => reason == null || ["stop", "tool_calls", "function_call", "end_turn", "stop_sequence", "tool_use", "completed"].includes(reason);

export function checkFinish(reason, text, hasTool) {
	const refused = ["content_filter", "refusal"].includes(reason);
	const truncated = ["length", "max_tokens", "incomplete"].includes(reason);
	if (refused && (hasTool || !text)) throw new UpstreamError("上游拒绝了请求，未返回可用内容。");
	if (truncated && !text) throw new UpstreamError("上游回答被截断，请检查输出长度限制。");
	return normalFinish(reason);
}

export function replyText(value) {
	if (typeof value !== "string") throw new UpstreamError("上游返回的正文格式错误。");
	return value;
}

export function chatText(content) {
	if (content == null) return "";
	if (!Array.isArray(content)) return replyText(content);
	let text = "";
	for (const part of content) {
		if (part?.text !== undefined) text += replyText(part.text);
	}
	return text;
}

/** 只留上游实际报告的枚举和计数。流式用量是累计值，后来的有效值覆盖前值。 */
export function readReport(mode, item) {
	const effort = item.thinking?.type === "disabled" ? "none" : item.reasoning_effort ?? item.reasoning?.effort ?? item.output_config?.effort;
	if (effort && EFFORTS.includes(effort)) mode.reportedEffort = effort;
	const usage = item.usage;
	const tier = usage?.speed ?? item.speed ?? item.service_tier;
	const speed = tier && normalizeSpeed(tier);
	if (speed) mode.reportedSpeed = speed;
	const tokens = usage?.completion_tokens_details?.reasoning_tokens ?? usage?.output_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens;
	if (Number.isSafeInteger(tokens) && tokens >= 0) mode.reasoningTokens = tokens;
}

// 部分中转省略 status，显式标记未完成的响应或工具不得触发执行。
export const responseFinished = status => status === undefined || status === "completed";

/**
 * 从 OpenAI Responses 的返回里取出回答和工具调用。output 是一串条目：
 * message（里面的 output_text 是回答）、function_call（工具调用）、reasoning（思考，不要）。
 * @param {{output:object[],output_text?:string,status?:string}} json 解析后的响应
 * @returns {{text:string,toolCalls:{name:string,arguments:object}[],complete:boolean}} 回答文本、工具调用与是否正常结束
 */
function extractResponses(json) {
	let text = "", refusal = "";
	const calls = [];
	let complete = responseFinished(json.status);
	for (const item of json.output) {
		if (typeof item?.type !== "string") throw new UpstreamError("上游返回的回答格式错误。");
		if (item.type === "function_call") {
			if (!responseFinished(item.status)) complete = false;
			calls.push(item);
		} else if (item.type === "message") {
			if (!responseFinished(item.status)) complete = false;
			if (!Array.isArray(item.content)) {
				text += replyText(item.content);
				continue;
			}
			for (const part of item.content) {
				if (typeof part?.type !== "string") throw new UpstreamError("上游返回的正文格式错误。");
				if (part.type === "output_text" || part.type === "text") text += replyText(part.text);
				if (part.type === "refusal") {
					refusal += replyText(part.refusal);
					complete = false;
				}
			}
		}
	}
	const answer = text || refusal || replyText(json.output_text ?? "");
	complete = checkFinish(json.status, answer, false) && complete;
	const toolCalls = complete ? calls.map(item => toolCall(item.name, item.arguments)) : [];
	return { text: answer, toolCalls, complete };
}

/** 中转的错误事件可能同时包含正常格式的 delta，必须先检查错误。 */
export function checkReplyError(json, secrets) {
	if (json.type === "error" || json.error || json.type === "response.failed" || json.response?.error) throw replyError(json.response?.error ?? json, secrets);
	const reason = json.type === "message_delta" ? json.delta?.stop_reason : json.choices?.[0]?.finish_reason ?? json.stop_reason;
	if (reason != null && (typeof reason !== "string" || !reason.trim())) throw new UpstreamError("上游返回的结束原因格式错误。");
	if (reason === "error") throw new UpstreamError("上游报错：模型生成失败。");
}

/**
 * 从一个 JSON 对象里取出回答和工具调用（OpenAI / OpenAI Responses / Anthropic 三种格式）。
 * @param {object} json 解析后的响应
 * @param {string[]} secrets 不能回显的值
 * @returns {{text:string,toolCalls:{name:string,arguments:object}[],complete:boolean}} 回答文本、工具调用与是否正常结束
 */
export function extractReply(json, secrets) {
	if (!json || typeof json !== "object" || Array.isArray(json)) throw new UpstreamError("上游返回的回答格式错误。");
	checkReplyError(json, secrets);
	if (Array.isArray(json.output)) return extractResponses(json);
	if (Array.isArray(json.content)) {
		let text = "";
		const calls = [];
		for (const block of json.content) {
			if (typeof block?.type !== "string") throw new UpstreamError("上游返回的回答格式错误。");
			if (block.type === "text") text += replyText(block.text);
			if (block.type === "tool_use") calls.push(block);
		}
		const complete = checkFinish(json.stop_reason, text, calls.length);
		return { text, toolCalls: complete ? calls.map(block => toolCall(block.name, block.input)) : [], complete };
	}
	// OpenAI：message.content 可能是字符串或分段数组；流式分片是 delta.content
	const choice = json.choices?.[0];
	const message = choice?.message ?? choice?.delta;
	const text = chatText(message?.content) || replyText(message?.refusal ?? "");
	const calls = message?.tool_calls ?? [];
	if (!Array.isArray(calls)) throw new UpstreamError("上游工具调用格式错误。");
	const complete = checkFinish(choice?.finish_reason, text, calls.length) && !message?.refusal;
	return { text, toolCalls: complete ? calls.map(call => toolCall(call?.function?.name, call?.function?.arguments)) : [], complete };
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
	let match;
	while ((match = THINK_BLOCK.exec(rest))) rest = rest.slice(match[0].length);
	return rest;
}
