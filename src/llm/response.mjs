import { EFFORTS, normalizeSpeed } from "../models/modes.mjs";
import { UpstreamError, replyError } from "./errors.mjs";

/** OpenAI 通常返回 JSON 字符串，Claude 返回对象。描述不可由用户原话代填。 */
export function toolCall(name, raw) {
	if (typeof raw === "string") {
		try {
			raw = JSON.parse(raw);
		} catch {
			throw new UpstreamError("上游工具调用参数不是完整的 JSON。");
		}
	}
	if (typeof name !== "string" || !name.trim() || !raw || typeof raw !== "object" || Array.isArray(raw)) throw new UpstreamError("上游工具调用格式错误。");
	if (name === "generate_image") {
		if (typeof raw.prompt !== "string" || !raw.prompt.trim() || stripThinking(raw.prompt) !== raw.prompt) throw new UpstreamError("模型没有给出有效的绘图描述。");
		if (Object.keys(raw).some(key => !["prompt", "caption"].includes(key)) ||
			raw.caption !== undefined && (typeof raw.caption !== "string" || !raw.caption.trim() || stripThinking(raw.caption) !== raw.caption)) throw new UpstreamError("上游绘图参数无效。");
	}
	return { name, arguments: raw };
}

/** 未完成的响应只保留可读文字。所有结束原因都映射到已知值，禁止将原始错误写入诊断。 */
export function partial(text, finish, hasTool = false) {
	const refused = ["content_filter", "refusal"].includes(finish);
	const truncated = ["length", "max_tokens", "incomplete", "model_context_window_exceeded"].includes(finish);
	const reason = refused ? "refused" : truncated ? "truncated" : "interrupted";
	if (!text.trim() || refused && hasTool) {
		const message = refused ? "上游拒绝了请求。" : truncated ? "上游回答被截断，请检查输出长度限制。" : "上游回答中断，未收到完整的结束标记。";
		throw Object.assign(new UpstreamError(message), { category: reason });
	}
	return { text, toolCalls: [], complete: false, reason };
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
		if (!part || typeof part !== "object" || Array.isArray(part)) throw new UpstreamError("上游返回的正文格式错误。");
		if (part.type === "text" || part.type === "output_text" || part.type == null && part.text !== undefined) text += replyText(part.text);
	}
	return text;
}

const count = n => Number.isSafeInteger(n) && n >= 0;

/** 只留上游实际报告的枚举和计数。流式用量是累计值，后来的有效值覆盖前值。 */
export function readReport(mode, item) {
	const effort = item.thinking?.type === "disabled" ? "none" : item.reasoning_effort ?? item.reasoning?.effort ?? item.output_config?.effort;
	if (effort && EFFORTS.includes(effort)) mode.reportedEffort = effort;
	const usage = item.usage;
	const metadata = item.usageMetadata;
	const tier = metadata?.serviceTier ?? usage?.speed ?? item.speed ?? item.service_tier;
	const speed = tier && normalizeSpeed(tier);
	if (speed) mode.reportedSpeed = speed;
	if (metadata) {
		if (count(metadata.promptTokenCount)) mode.inputTokens = metadata.promptTokenCount;
		if (count(metadata.candidatesTokenCount)) mode.outputTokens = metadata.candidatesTokenCount;
		if (count(metadata.thoughtsTokenCount)) mode.reasoningTokens = metadata.thoughtsTokenCount;
		if (count(metadata.cachedContentTokenCount)) mode.cachedTokens = metadata.cachedContentTokenCount;
		return;
	}
	if (!usage) return;
	const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens;
	const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens;
	const output = usage.completion_tokens ?? usage.output_tokens;
	let input = usage.prompt_tokens ?? usage.input_tokens;
	// Claude 的 input_tokens 不含缓存读写，Chat 和 Responses 已经包含。
	if (count(input) && (usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined)) {
		const read = usage.cache_read_input_tokens ?? 0;
		const written = usage.cache_creation_input_tokens ?? 0;
		input = count(read) && count(written) ? input + read + written : undefined;
	}
	if (count(input)) mode.inputTokens = input;
	if (count(output)) mode.outputTokens = output;
	if (count(reasoning)) mode.reasoningTokens = reasoning;
	if (count(cached)) mode.cachedTokens = cached;
}

// 部分中转省略非流式结束原因。显式未完成的消息或工具不允许执行。
export const chatFinished = (reason, tools) => reason === undefined || (tools ? reason === "tool_calls" : reason === "stop");
export const claudeFinished = (reason, tools) => reason === undefined || (tools ? reason === "tool_use" : reason === "end_turn" || reason === "stop_sequence");

/** 最终状态和未完成说明必须一致。正常完成时 incomplete_details 可为 null。 */
export function incompleteReason(item, pending = false) {
	if (!item) return;
	if (item.incomplete_details != null || item.type === "response.incomplete") {
		return item.incomplete_details?.reason === "content_filter" ? "content_filter" : "incomplete";
	}
	if (item.type === "response.cancelled") return "cancelled";
	if (!pending && (item.type === "response.queued" || item.type === "response.in_progress" || item.type === "response.created")) return "interrupted";
	const status = item.status;
	if (status === undefined || status === "completed" || pending && (status === "queued" || status === "in_progress")) return;
	return status || "interrupted";
}

function extractResponses(json) {
	let text = "", refusal = "";
	const calls = [];
	let incomplete = incompleteReason(json);
	for (const item of json.output) {
		if (typeof item?.type !== "string") throw new UpstreamError("上游返回的回答格式错误。");
		incomplete ??= incompleteReason(item);
		if (item.type === "function_call") {
			calls.push(item);
		} else if (item.type === "message") {
			if (!Array.isArray(item.content)) {
				text += replyText(item.content);
				continue;
			}
			for (const part of item.content) {
				if (typeof part?.type !== "string") throw new UpstreamError("上游返回的正文格式错误。");
				if (part.type === "output_text" || part.type === "text") text += replyText(part.text);
				if (part.type === "refusal") refusal += replyText(part.refusal);
			}
		}
	}
	if (refusal) return partial(refusal, "refusal");
	const answer = text || replyText(json.output_text ?? "");
	if (incomplete) return partial(answer, incomplete, calls.length);
	return { text: answer, toolCalls: calls.map(item => toolCall(item.name, item.arguments)), complete: true, reason: json.status };
}

// 多候选流可能逐个发送各自的增量。只消费序号 0，兼容单一候选没有 index 的中转。
function firstChoice(choices) {
	if (choices === undefined) return;
	if (!Array.isArray(choices)) throw new UpstreamError("上游返回的回答格式错误。");
	let first;
	for (const choice of choices) {
		const index = choices.length === 1 && choice?.index === undefined ? 0 : choice?.index;
		if (!choice || typeof choice !== "object" || Array.isArray(choice) || !Number.isSafeInteger(index) || index < 0 || index === 0 && first) {
			throw new UpstreamError("上游候选回答序号错误。");
		}
		if (index === 0) first = choice;
	}
	return first;
}

// Gemini 的 JSON 和 SSE 均返回候选内容。只消费首个候选的公开部分，思考摘要和签名不进入回答。
export function geminiChunk(item) {
	const choice = firstChoice(item.candidates);
	const finish = choice?.finishReason;
	if (finish !== undefined && (typeof finish !== "string" || !finish.trim())) throw new UpstreamError("上游返回的结束原因格式错误。");
	if (item.promptFeedback?.blockReason || ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION", "ESCALATION"].includes(finish)) {
		throw Object.assign(new UpstreamError("上游拒绝了请求。"), { category: "refused" });
	}
	const content = choice?.content;
	if (content !== undefined && (!content || typeof content !== "object" || Array.isArray(content) || content.role !== undefined && content.role !== "model")) throw new UpstreamError("上游返回的回答格式错误。");
	const parts = content?.parts === undefined ? [] : content.parts;
	if (!Array.isArray(parts)) throw new UpstreamError("上游返回的正文格式错误。");
	const calls = [];
	let text = "";
	for (const part of parts) {
		if (!part || typeof part !== "object" || Array.isArray(part) || part.thought !== undefined && typeof part.thought !== "boolean" ||
			part.functionCall !== undefined && part.text !== undefined) throw new UpstreamError("上游返回的正文格式错误。");
		if (part.thought) continue;
		if (part.text !== undefined) text += replyText(part.text);
		if (part.functionCall !== undefined) calls.push(part.functionCall);
	}
	return { text, calls, finish, choice };
}

export function geminiReply(text, calls, finish) {
	if (finish !== "STOP") return partial(text, ["MAX_TOKENS", "CONTINUATION"].includes(finish) ? "length" : "interrupted", calls.length);
	const toolCalls = calls.map(call => {
		if (!call?.args || typeof call.args !== "object" || Array.isArray(call.args)) throw new UpstreamError("上游工具调用格式错误。");
		return toolCall(call.name, call.args);
	});
	return { text, toolCalls, complete: true };
}

/** 中转的错误事件可能同时包含正常格式的 delta，必须先检查错误。 */
export function checkReplyError(json) {
	if (json.type === "error" || json.error || json.type === "response.failed" || json.status === "failed" || json.response?.error || json.response?.status === "failed") {
		throw replyError(json.response?.error ?? json);
	}
	const choice = firstChoice(json.choices);
	const reason = json.type === "message_delta" ? json.delta?.stop_reason : choice?.finish_reason ?? json.stop_reason;
	if (reason != null && (typeof reason !== "string" || !reason.trim())) throw new UpstreamError("上游返回的结束原因格式错误。");
	if (reason === "error") throw new UpstreamError("上游报错：模型生成失败。");
	return choice;
}

/** JSON 和 SSE 最终响应共用的完整性、正文和工具检查。 */
export function extractReply(json) {
	if (!json || typeof json !== "object" || Array.isArray(json)) throw new UpstreamError("上游返回的回答格式错误。");
	const choice = checkReplyError(json);
	if (json.candidates !== undefined || json.promptFeedback) {
		const { text, calls, finish } = geminiChunk(json);
		return geminiReply(text, calls, incompleteReason(json) ? undefined : finish);
	}
	if (Array.isArray(json.output)) return extractResponses(json);
	const incomplete = incompleteReason(json);
	if (Array.isArray(json.content)) {
		let text = "";
		const calls = [];
		for (const block of json.content) {
			if (typeof block?.type !== "string") throw new UpstreamError("上游返回的回答格式错误。");
			if (block.type === "text") text += replyText(block.text);
			if (block.type === "tool_use") calls.push(block);
		}
		const reason = json.stop_reason;
		if (incomplete || !claudeFinished(reason, calls.length)) return partial(text, incomplete || reason, calls.length);
		return { text, toolCalls: calls.map(block => toolCall(block.name, block.input)), complete: true, reason };
	}
	const message = choice?.message ?? choice?.delta;
	if (message?.refusal != null && message.refusal !== "") return partial(replyText(message.refusal), "refusal");
	const text = chatText(message?.content);
	const calls = message?.tool_calls ?? [];
	if (!Array.isArray(calls) || calls.some(call => call?.type !== undefined && call.type !== "function")) throw new UpstreamError("上游工具调用格式错误。");
	const reason = choice?.finish_reason;
	const issue = incomplete || incompleteReason(choice) || incompleteReason(message);
	if (issue || !chatFinished(reason, calls.length) || choice?.delta) return partial(text, issue || reason, calls.length);
	return { text, toolCalls: calls.map(call => toolCall(call?.function?.name, call?.function?.arguments)), complete: true, reason };
}

/** 仅清理开头的推理段落。结束标签丢失时丢弃整段，不朗读未结束的思考。 */
export function stripThinking(text, hasTools = false) {
	let match;
	while ((match = /^\s*<(think|thinking|thought|reasoning)>[\s\S]*?(<\/\1>|$)\s*/i.exec(text))) {
		if (!match[2] && hasTools) throw Object.assign(new UpstreamError("上游思考中断。"), { category: "interrupted" });
		text = text.slice(match[0].length);
	}
	return text;
}
