import { UpstreamError } from "./errors.mjs";
import { checkFinish, extractReply, readReport, responseFinished, toolCall } from "./response.mjs";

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
export function parseStream(body, secrets, mode) {
	let text = "";
	let refusal = "";
	let complete = true;
	let finish;
	let ended = false;
	let responsePending = false;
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
			if (Array.isArray(item.response?.output)) {
				const final = extractReply(item.response, secrets);
				complete = complete && final.complete;
				if (complete && !refusal && final.toolCalls.length) return { ...final, text: final.text || text };
				if (!text) text = final.text;
			}
		} else if (item.type === "response.incomplete" || item.type === "response.cancelled") {
			complete = false;
			if (item.type === "response.incomplete") finish = "incomplete";
			if (!text && Array.isArray(item.response?.output)) text = extractReply(item.response, secrets).text;
		} else if (item.error || item.type === "error" || item.type === "response.failed" || choice?.message) {
			const result = extractReply(item, secrets);
			if (!result.complete) complete = false;
			text += result.text;
			for (const call of result.toolCalls) calls.set(calls.size, { name: call.name, args: call.arguments, done: true });
		}
	}
	// 单项 done 可以独立结束工具分片，但不能推翻响应明确给出的失败状态。
	complete = complete && !refusal && !responsePending;
	if (!complete) calls.clear();
	complete = checkFinish(finish, text || refusal, calls.size) && complete && (ended || Boolean(finish));
	const toolCalls = [];
	for (const index of [...calls.keys()].sort((a, b) => a - b)) {
		const call = calls.get(index);
		if (!call.done && !ended && !finish) throw new UpstreamError("上游工具调用中断，未收到结束标记。");
		toolCalls.push(toolCall(call.name, call.args || call.initial));
	}
	return { text: text || refusal, toolCalls, complete };
}
