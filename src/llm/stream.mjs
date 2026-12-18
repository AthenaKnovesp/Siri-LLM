import { UpstreamError, replyError } from "./errors.mjs";
import { chatFinished, chatText, checkReplyError, claudeFinished, extractReply, geminiChunk, geminiReply, incompleteReason, partial, readReport, replyText, toolCall } from "./response.mjs";

const eventProtocol = type => type && (type.startsWith("response.") ? "responses" : /^(?:message|content_block)_/.test(type) && "claude");

/** 逐行解析 SSE，常见的单行事件只解析一次。 */
function* streamEvents(body) {
	let pending, event;
	body = body.trimStart();
	for (let pos = 0; pos < body.length;) {
		let end = body.indexOf("\n", pos);
		if (end === -1) end = body.length;
		const start = pos;
		pos = end + 1;
		if (body.startsWith("event:", start)) {
			event = body.slice(start + 6, end).trim();
			continue;
		}
		if (!body.startsWith("data:", start)) continue;
		const next = pos;
		if (body.charCodeAt(pos) === 10) pos++;
		let data = body.slice(start + 5, end).trim();
		if (!data && !pending) continue;
		if (data === "[DONE]") {
			if (pending) throw new UpstreamError("上游 SSE 事件不完整。");
			if (event === "error" || event === "response.failed") throw replyError();
			if (eventProtocol(event)) throw new UpstreamError("上游 SSE 事件格式错误。");
			yield data;
			event = undefined;
			continue;
		}
		// 兼容行间没有空行的中转。仅在同一事件内继续拼接不完整的 JSON。
		if (pending) {
			pending.push(data);
			if (body.startsWith("data:", next)) {
				// 事件内嵌套对象的右括号不代表结束。相邻的完整事件之间可以没有空行。
				if (!data.endsWith("}")) continue;
				let i = next + 5;
				while (body[i] === " " || body[i] === "\t") i++;
				if (body[i] !== "{" && body[i] !== "[") continue;
			}
			data = pending.join("\n");
		}
		let item;
		try {
			item = JSON.parse(data);
		} catch {
			if (!pending && body.startsWith("data:", next)) {
				pending = [data];
				continue;
			}
			if (event === "error" || event === "response.failed") throw replyError();
			yield null;
			return;
		}
		pending = undefined;
		if (!item || typeof item !== "object" || Array.isArray(item)) throw new UpstreamError("上游 SSE 事件格式错误。");
		if (event) {
			if (event === "error" || event === "response.failed") throw replyError(item.response?.error ?? item);
			if (item.type && item.type !== event && event !== "message") throw new UpstreamError("上游 SSE 事件格式错误。");
			item.type ??= event;
			event = undefined;
		}
		yield item;
	}
	if (event === "error" || event === "response.failed") throw replyError();
}

/** 订阅接口只允许从完整最终响应中读取授权的工具。 */
function subscription(response) {
	const issue = incompleteReason(response);
	if (response?.status !== "completed" || issue || !Array.isArray(response.output)) {
		throw Object.assign(new UpstreamError("未收到完整的 ChatGPT 回答。"), { category: issue === "incomplete" ? "truncated" : "interrupted" });
	}
	for (const item of response.output) {
		if (typeof item?.type !== "string" || incompleteReason(item)) throw new UpstreamError("ChatGPT 响应格式错误。");
		if (item.type === "message" && (!Array.isArray(item.content) || !item.content.every(part =>
			part?.type === "output_text" && typeof part.text === "string" || part?.type === "refusal" && typeof part.refusal === "string"
		))) throw new UpstreamError("ChatGPT 响应格式错误。");
		if (item.type === "function_call" && (item.namespace !== "siri" || item.name !== "generate_image" ||
			typeof item.arguments !== "string")) throw new UpstreamError("ChatGPT 工具调用无效。");
	}
	const reply = extractReply(response);
	if (reply.toolCalls.some(call => !call.arguments.caption)) throw new UpstreamError("ChatGPT 绘图参数不完整。");
	return reply;
}

/** 先检查整个回答的完成事件，再交出正文或工具。工具分片结束不代表整个回答完成。 */
export function parseStream(body, mode, chatgpt = false) {
	let text = "", refusal = "";
	let protocol, finish, incomplete, finalReply, calls;
	let blockIndex = -1, blockOpen = false, messageDelta = false;
	const geminiCalls = [];
	let ended = false, done = false;
	let multiple = false, implicit = false, implicitTool = false;
	const at = index => {
		if (!Number.isSafeInteger(index) || index < 0) throw new UpstreamError("上游工具调用序号错误。");
		calls ??= new Map();
		if (!calls.has(index)) calls.set(index, { name: "" });
		return calls.get(index);
	};
	const append = (call, delta) => {
		if (call.done || typeof delta !== "string") throw new UpstreamError("上游工具调用参数分片格式错误。");
		call.args = (call.args ?? "") + delta;
	};
	for (const item of streamEvents(body)) {
		if (item === "[DONE]") {
			if (protocol === "chat" && finish) ended = true;
			done = true;
			continue;
		}
		if (!item) {
			if (text && !chatgpt) return partial(text);
			throw Object.assign(new UpstreamError("上游 SSE 事件不完整或不是 JSON。"), { category: "interrupted" });
		}
		const choice = checkReplyError(item);
		const type = item.type;
		if (done || type !== undefined && typeof type !== "string") throw new UpstreamError("上游 SSE 事件格式错误。");
		const named = eventProtocol(type);
		const gemini = item.candidates !== undefined || item.promptFeedback;
		if (named && item.choices || gemini && (named || item.choices)) throw new UpstreamError("上游 SSE 混用了不同的接口格式。");
		const kind = named || item.choices && "chat" || gemini && "gemini";
		const chunk = gemini ? geminiChunk(item) : undefined;
		if (kind) {
			if (protocol && (kind !== protocol || type === "message_start") || ended) throw new UpstreamError("上游 SSE 事件顺序错误。");
			protocol = kind;
		}
		if (type === "message_delta") messageDelta = true;
		const choices = gemini ? item.candidates : item.choices;
		if (choices?.length) {
			if (!(chunk?.choice || choice) || choices.length > 1) multiple = true;
			else if (choices[0].index === undefined) implicit = true;
			if (multiple && implicit) throw new UpstreamError("上游候选回答序号错误。");
		}
		if (kind === "responses") {
			const pending = type !== "response.completed" && !type.endsWith(".done");
			incomplete ??= incompleteReason(item, pending) ?? incompleteReason(item.response, pending) ?? incompleteReason(item.item, pending);
		} else incomplete ??= incompleteReason(item) ?? incompleteReason(choice) ?? incompleteReason(choice?.delta ?? item.delta);
		if (mode) {
			if (type === "message_start" && item.message) readReport(mode, item.message);
			else if ((type === "response.completed" || type === "response.incomplete") && item.response) readReport(mode, item.response);
			else readReport(mode, item);
		}
		if (protocol === "gemini") {
			if (!chunk?.choice) continue;
			if (finish) throw new UpstreamError("上游 SSE 事件顺序错误。");
			text += chunk.text;
			for (const call of chunk.calls) geminiCalls.push(call);
			finish = chunk.finish;
			continue;
		}
		if (finish && (choice?.message || choice?.delta?.content || choice?.delta?.tool_calls || type?.startsWith("content_block_"))) incomplete ??= finish;
		const reason = type === "message_delta" ? item.delta?.stop_reason : type === "message_stop" ? item.stop_reason : choice?.finish_reason;
		if (kind === "claude" && reason === null) incomplete ??= "interrupted";
		if (reason) {
			if (finish && finish !== reason) incomplete ??= finish;
			finish = reason;
		}
		if (type === "response.output_text.delta") text += replyText(item.delta);
		else if (type === "response.output_text.done" && !text && item.text !== undefined) text = replyText(item.text);
		else if (type === "response.refusal.delta") refusal += replyText(item.delta);
		else if (type === "response.refusal.done" && !refusal) refusal = replyText(item.refusal);
		else if (type === "response.completed") {
			ended = true;
			if (item.response !== undefined && (!item.response || typeof item.response !== "object" || Array.isArray(item.response))) throw new UpstreamError("上游返回的回答格式错误。");
			if (chatgpt) finalReply = subscription(item.response);
			else if (item.response?.output !== undefined) {
				if (!Array.isArray(item.response.output)) throw new UpstreamError("上游返回的回答格式错误。");
				// 最终 output 明确为空时也要清除工具，后续失败事件仍优先。
				finalReply = extractReply(item.response);
			}
			if (finalReply?.text) text = finalReply.text;
		} else if (type === "response.incomplete" || type === "response.cancelled") {
			incomplete = type === "response.incomplete" ? item.response?.incomplete_details?.reason === "content_filter" ? "content_filter" : "incomplete" : "cancelled";
			if (!text && Array.isArray(item.response?.output)) text = extractReply(item.response).text;
		} else if (chatgpt) continue;
		else if (choice?.delta) {
			const { content, refusal: rejected, tool_calls } = choice.delta;
			text += chatText(content);
			if (rejected != null) refusal += replyText(rejected);
			if (tool_calls != null) {
				if (!Array.isArray(tool_calls)) throw new UpstreamError("上游工具调用格式错误。");
				const seen = tool_calls.length > 1 ? new Set() : undefined;
				for (const part of tool_calls) {
					if (!part || part.type !== undefined && part.type !== "function") throw new UpstreamError("上游工具调用格式错误。");
					if (part.index === undefined) implicitTool = true;
					const call = at(part.index === undefined && !seen ? 0 : part.index);
					if (seen?.has(part.index) || implicitTool && calls.size > 1) throw new UpstreamError("上游工具调用序号错误。");
					seen?.add(part.index);
					const fn = part.function;
					if (fn?.name != null) call.name += replyText(fn.name);
					if (fn?.arguments !== undefined) append(call, fn.arguments);
				}
			}
		} else if (type?.startsWith("content_block_")) {
			// 部分中转只发文字增量。工具必须按序开始、追加参数并结束，不能按分片补建。
			const { index, content_block, delta } = item;
			const tool = calls?.get(blockIndex);
			if (messageDelta || index !== undefined && (!Number.isSafeInteger(index) || index < 0 || index < blockIndex) ||
				blockOpen && index !== blockIndex || tool?.done && index === blockIndex) {
				throw new UpstreamError("上游工具调用序号错误。");
			}
			if (type === "content_block_start") {
				if (index === undefined || index === blockIndex) throw new UpstreamError("上游内容块顺序错误。");
				blockOpen = true;
				if (content_block?.type === "tool_use") {
					const { name, input } = content_block;
					if (input !== undefined && (!input || typeof input !== "object" || Array.isArray(input))) throw new UpstreamError("上游工具调用格式错误。");
					incomplete ??= incompleteReason(content_block);
					const call = at(index);
					call.name = name;
					call.initial = input;
				}
			} else if (type === "content_block_delta" && delta?.type === "input_json_delta") {
				if (!tool || tool.done || tool.initial && Object.keys(tool.initial).length) throw new UpstreamError("上游工具调用参数顺序错误。");
				append(tool, delta.partial_json);
			} else if (type === "content_block_stop") {
				if (index !== blockIndex) throw new UpstreamError("上游内容块顺序错误。");
				blockOpen = false;
				if (tool) tool.done = true;
			} else if (tool && !tool.done) throw new UpstreamError("上游工具调用参数分片格式错误。");
			else if (type === "content_block_delta" && delta?.type === "text_delta") text += replyText(delta.text);
			if (index !== undefined) blockIndex = index;
		} else if (type === "message_stop") ended = true;
		else if (type === "response.output_item.done" && item.item?.type === "message") {
			const reply = extractReply({ output: [item.item] });
			if (reply.reason === "refused") refusal = reply.text;
			else if (!text) text = reply.text;
		} else if ((type === "response.output_item.added" || type === "response.output_item.done") && item.item?.type === "function_call") {
			const call = at(item.output_index);
			call.name = item.item.name;
			call.done = type === "response.output_item.done";
			if (item.item.arguments !== undefined) call.args = item.item.arguments;
		} else if (type === "response.function_call_arguments.delta") append(at(item.output_index), item.delta);
		else if (type === "response.function_call_arguments.done") {
			const call = at(item.output_index);
			if (item.arguments !== undefined) call.args = item.arguments;
			if (item.name !== undefined) call.name = item.name;
			call.done = true;
		} else if (choice?.message) {
			const reply = extractReply(item);
			text += reply.text;
			if (!reply.complete) incomplete = reply.reason;
			for (const call of reply.toolCalls) {
				calls ??= new Map();
				calls.set(calls.size, { name: call.name, args: call.arguments, done: true });
			}
		}
	}
	if (chatgpt && (!finalReply || incomplete)) {
		throw Object.assign(new UpstreamError("未收到完整的 ChatGPT 回答。"), { category: incomplete === "incomplete" ? "truncated" : "interrupted" });
	}
	if (protocol === "gemini") return geminiReply(text, geminiCalls, incomplete ? undefined : finish);
	if (refusal) return partial(refusal, "refusal");
	if (incomplete || !ended || protocol === "chat" && !chatFinished(finish, calls?.size) ||
		protocol === "claude" && (blockOpen && calls?.size || !claudeFinished(finish, calls?.size))) {
		return partial(text, incomplete || finish, calls?.size);
	}
	if (finalReply) return { ...finalReply, text };
	const toolCalls = [];
	if (calls) for (const index of [...calls.keys()].sort((a, b) => a - b)) {
		const call = calls.get(index);
		if (protocol !== "chat" && !call.done) return partial(text);
		toolCalls.push(toolCall(call.name, call.args === undefined ? call.initial : call.args));
	}
	return { text, toolCalls, complete: true, reason: finish };
}
