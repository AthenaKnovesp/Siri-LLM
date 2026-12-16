import { UpstreamError } from "./errors.mjs";
import { chatText, checkFinish, checkReplyError, extractReply, normalFinish, readReport, replyText, responseFinished, toolCall } from "./response.mjs";

/**
 * 逐行处理完整的 SSE 响应，不为每一步生成中间数组。
 */
function* streamEvents(body) {
	let pending;
	for (let pos = 0; pos < body.length; ) {
		let end = body.indexOf("\n", pos);
		if (end === -1) end = body.length;
		const start = pos;
		pos = end + 1;
		if (!body.startsWith("data:", start)) continue;
		const next = pos;
		// 一般一行就是一个事件，跳过常见的空行分隔符。
		if (body.charCodeAt(pos) === 10) pos++;
		if (body.charCodeAt(end - 1) === 13) end--;
		let data = body.slice(start + 5, end).trim();
		if (!data && !pending) continue;
		if (data === "[DONE]") {
			if (pending) throw new UpstreamError("上游 SSE 事件不完整。");
			yield data;
			return;
		}
		// 中转可能逐行返回完整 JSON，行间没有空行。多行事件只在可能结束时重新解析。
		if (pending) {
			pending.push(data);
			if (!data.endsWith("}") && body.startsWith("data:", next)) continue;
			data = pending.join("\n");
			pending = undefined;
		}
		let item;
		try {
			item = JSON.parse(data);
		} catch {
			// 行尾的 } 也可能只结束了嵌套对象。仅在同一事件内继续拼接。
			if (body.startsWith("data:", next)) {
				pending = [data];
				continue;
			}
			// 解析异常可能包含上游响应原文。
			throw new UpstreamError("上游 SSE 事件不完整或不是 JSON。");
		}
		if (!item || typeof item !== "object" || Array.isArray(item)) throw new UpstreamError("上游 SSE 事件格式错误。");
		yield item;
	}
}

/** 订阅接口只从最终响应取工具，分片、[DONE] 或单个工具结束事件都不能代替 response.completed。 */
function chatgptReply(body, secrets, mode) {
	let response;
	let text = "";
	for (const item of streamEvents(body)) {
		if (item === "[DONE]") break;
		checkReplyError(item, secrets);
		if (item.type === "response.incomplete" || item.type === "response.cancelled") throw new UpstreamError("ChatGPT 回答未完成。");
		if (item.type === "response.output_text.delta") text += replyText(item.delta);
		if (item.type === "response.completed") response = item.response;
	}
	if (response?.status !== "completed" || !Array.isArray(response.output)) throw new UpstreamError("未收到完整的 ChatGPT 回答。");
	for (const item of response.output) {
		if (!item || typeof item.type !== "string") throw new UpstreamError("ChatGPT 响应格式错误。");
		if (item.type === "message") {
			if (!responseFinished(item.status)) throw new UpstreamError("ChatGPT 回答未完成。");
			if (!Array.isArray(item.content) || !item.content.every(part =>
				(part?.type === "output_text" && typeof part.text === "string") ||
				(part?.type === "refusal" && typeof part.refusal === "string")
			)) throw new UpstreamError("ChatGPT 响应格式错误。");
		}
		if (item.type === "function_call" && (item.namespace !== "siri" || item.name !== "generate_image" || !responseFinished(item.status))) {
			throw new UpstreamError("ChatGPT 工具调用无效。");
		}
	}
	const reply = extractReply(response, secrets);
	for (const { arguments: args } of reply.toolCalls) {
		if (!args.prompt?.trim() || !args.caption?.trim()) throw new UpstreamError("ChatGPT 绘图参数不完整。");
	}
	if (mode) readReport(mode, response);
	return { ...reply, text: reply.text || text };
}

/** 以工具在本次回答中的位置合并分片，只有收到结束事件、参数完整时才返回工具调用。 */
export function parseStream(body, secrets, mode, chatgpt = false) {
	if (chatgpt) return chatgptReply(body, secrets, mode);
	let text = "";
	let refusal = "";
	let complete = true;
	let finish;
	let ended = false;
	let responsePending = false;
	let finalReply;
	let calls;
	const at = index => {
		if (!Number.isSafeInteger(index) || index < 0) throw new UpstreamError("上游工具调用序号错误。");
		calls ??= new Map();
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
		checkReplyError(item, secrets);
		if (mode) {
			if (item.type === "message_start" && item.message) readReport(mode, item.message);
			else if ((item.type === "response.completed" || item.type === "response.incomplete") && item.response) readReport(mode, item.response);
			else readReport(mode, item);
		}
		const choice = item.choices?.[0];
		const reason = choice?.finish_reason ?? (item.type === "message_delta" && item.delta?.stop_reason);
		if (reason && normalFinish(finish)) finish = reason;
		if (choice?.delta) {
			const { content, refusal: rejected, tool_calls } = choice.delta;
			text += chatText(content);
			if (rejected != null) refusal += replyText(rejected);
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
			if (item.delta?.type === "text_delta") text += replyText(item.delta.text);
			if (item.delta?.type === "input_json_delta") append(at(item.index), item.delta.partial_json);
		} else if (item.type === "content_block_stop") {
			if (calls?.has(item.index)) calls.get(item.index).done = true;
		} else if (item.type === "message_stop") {
			ended = true;
		} else if (item.type === "response.output_text.delta") {
			text += replyText(item.delta);
		} else if (item.type === "response.refusal.delta") {
			refusal += replyText(item.delta);
			complete = false;
		} else if (item.type === "response.output_item.done" && item.item?.type === "message") {
			if (!responseFinished(item.item.status)) complete = false;
		} else if ((item.type === "response.output_item.added" || item.type === "response.output_item.done") && item.item?.type === "function_call") {
			const call = at(item.output_index);
			call.name = item.item.name;
			call.done = item.type === "response.output_item.done";
			if (call.done && !responseFinished(item.item.status)) complete = false;
			// done 携带完整参数，不再拼到 delta 后面。
			if (item.item.arguments) call.args = item.item.arguments;
		} else if (item.type === "response.function_call_arguments.delta") {
			append(at(item.output_index), item.delta);
		} else if (item.type === "response.function_call_arguments.done") {
			const call = at(item.output_index);
			if (item.arguments) call.args = item.arguments;
			if (item.name) call.name = item.name;
			call.done = true;
		} else if (item.type === "response.queued" || item.type === "response.in_progress") {
			responsePending = true;
		} else if (item.type === "response.completed") {
			responsePending = false;
			ended = true;
			if (!responseFinished(item.response?.status)) complete = false;
			if (item.response?.output !== undefined) {
				if (!Array.isArray(item.response.output)) throw new UpstreamError("上游返回的回答格式错误。");
				// 最终 output 里没有工具也要覆盖分片，但仍要检查后续事件是否报错。
				finalReply = extractReply(item.response, secrets);
				if (!finalReply.complete) complete = false;
				if (finalReply.text) text = finalReply.text;
			}
		} else if (item.type === "response.incomplete" || item.type === "response.cancelled") {
			complete = false;
			if (item.type === "response.incomplete") finish = "incomplete";
			if (!text && Array.isArray(item.response?.output)) text = extractReply(item.response, secrets).text;
		} else if (choice?.message) {
			const result = extractReply(item, secrets);
			if (!result.complete) complete = false;
			text += result.text;
			for (const call of result.toolCalls) {
				calls ??= new Map();
				calls.set(calls.size, { name: call.name, args: call.arguments, done: true });
			}
		}
	}
	// 明确未完成的响应只能保留文字，不能执行已收齐的工具。
	if (!checkFinish(finish, text || refusal, calls?.size) || !complete || refusal || responsePending) {
		return { text: text || refusal, toolCalls: [], complete: false };
	}
	if (finalReply) return { ...finalReply, text };
	// 没有整体结束标记时，单项 done 仍可独立结束工具分片。
	complete = ended || Boolean(finish);
	const toolCalls = [];
	if (!calls) return { text, toolCalls, complete };
	for (const index of [...calls.keys()].sort((a, b) => a - b)) {
		const call = calls.get(index);
		if (!call.done && !complete) {
			if (text.trim()) return { text, toolCalls: [], complete: false };
			throw new UpstreamError("上游工具调用中断，未收到结束标记。");
		}
		toolCalls.push(toolCall(call.name, call.args || call.initial));
	}
	return { text: text || refusal, toolCalls, complete };
}
