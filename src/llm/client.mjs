import { fetch, wait } from "../core/deps.mjs";
import { headerOf } from "../core/headers.mjs";
import { log } from "../core/log.mjs";
import { saveVerification } from "../models/model-cache.mjs";
import { assessMode, matchingVerification, modeContext, wireConfig } from "../models/mode-view.mjs";
import { describeNow } from "../core/now.mjs";
import { echoesCredentials, requestSecrets } from "../security/redact.mjs";
import { UpstreamError, failureText, modeRejected, notJsonError, responseError } from "./errors.mjs";
import { buildRequest, isDashScopeChat } from "./request.mjs";
import { extractReply, readReport, stripThinking } from "./response.mjs";
import { parseStream } from "./stream.mjs";
import { authorizeChatgpt } from "./chatgpt.mjs";

/** 连接被对方断开一类的瞬时错误（不含超时）：多半是复用了已经失效的空闲连接，重发一次就能通 */
const DROPPED = /\bEOF\b|connection reset|broken pipe|socket hang up|stream closed|unexpected end/i;
/** 上游回 503 是模型太忙（Gemini 的「high demand」就是这样）：隔一会儿再发一次，多半就通了 */
const BUSY_STATUS = 503;
const BUSY_PAUSE_MS = 1000;
/** 剩下的时间不到这么多秒，就不重发了 */
const MIN_RETRY_SECONDS = 10;
/** 百炼对非流式调用的明确拒绝，提示用户检查配置，不自动改动思考设置。 */
const STREAM_REQUIRED = /enable_thinking (?:must be set to false for non-streaming calls|only support stream call)|this model only support stream mode|current user api does not support http call/i;

/**
 * 发请求。连接被对方断开、或上游回 503（太忙），剩下的时间又够用时，自动重发一次（重发的超时是剩下的时间）。
 * 断开的连接马上重发；503 隔 1 秒再发。只重发一次，重发之后仍然失败就把第二次的结果交出去。
 * 不加 Connection: close：上游走 HTTP/2 时这是非法的头，而断掉的连接本来就已经被连接池丢掉了。
 * @param {object} request 交给 fetch 的请求，timeout 单位是秒
 * @param {() => number} [now] 当前毫秒时间，供测试注入
 * @param {(ms:number) => Promise<void>} [pause] 等待一会儿，供测试注入
 * @param {{calls?:number}} [metrics] 记录实际请求次数，包括重发
 * @param {(request:object) => Promise<number>} [reauthorize] 重发前核对账号并更新令牌，返回剩余秒数
 * @returns {Promise<object>} 响应
 */
export async function fetchWithRetry(request, now = Date.now, pause = wait, metrics, reauthorize) {
	const started = now();
	const send = options => {
		if (metrics) metrics.calls = (metrics.calls ?? 0) + 1;
		return fetch(options);
	};
	const retry = async timeout => {
		const next = { ...request, timeout };
		if (reauthorize) next.timeout = await reauthorize(next);
		return send(next);
	};
	const secondsLeft = () => Math.floor(((Number(request.timeout) || 0) * 1000 - (now() - started)) / 1000);
	let response;
	let left;
	try {
		response = await send(request);
	} catch (error) {
		left = secondsLeft();
		if (!DROPPED.test(error?.message ?? error) || left < MIN_RETRY_SECONDS) throw error;
		return retry(left);
	}
	if (response.status !== BUSY_STATUS) return response;
	left = secondsLeft();
	if (left < MIN_RETRY_SECONDS) return response;
	log.info(`上游回 ${BUSY_STATUS}（太忙），${BUSY_PAUSE_MS / 1000} 秒后重发一次`);
	await pause(BUSY_PAUSE_MS);
	return retry(left - BUSY_PAUSE_MS / 1000);
}

/**
 * 解析模型返回的内容，兼容普通 JSON 和 SSE。
 * @param {number} status HTTP 状态码
 * @param {string} body 响应体文本
 * @param {string} [contentType] 响应的 Content-Type（只用在「内容是空的」的报错里）
 * @param {string[]} [secrets] 错误里需要隐藏的值
 * @param {object} [mode] 可选的参数回执，独立于回答和工具调用
 * @param {boolean} [chatgpt] ChatGPT 套餐只接受带完整结束事件的 Responses 流
 * @returns {{text:string,toolCalls:{name:string,arguments:object}[]}} 回答文本与工具调用
 * @throws {UpstreamError} 状态码不是 2xx、内容不是 JSON、或上游返回了错误信息时
 */
export function parseResponse(status, body, contentType, secrets = [], mode, chatgpt = false) {
	if (status < 200 || status >= 300) throw responseError(status, body, secrets);
	let reply;
	if (chatgpt || /^\s*(?:data|event|id|retry)?:/.test(body)) {
		reply = parseStream(body, secrets, mode, chatgpt);
	} else {
		let json;
		try {
			json = JSON.parse(body);
		} catch {
			throw notJsonError(status, body, contentType, ...secrets);
		}
		reply = extractReply(json, secrets);
		if (mode) readReport(mode, json);
	}
	const text = stripThinking(reply.text);
	if (mode && reply.complete && (text.trim() || reply.toolCalls.length)) mode.accepted = true;
	return { text, toolCalls: reply.toolCalls };
}

/**
 * 调用模型并返回完整回答。连接被对方断开、或上游回 503（太忙）且时间够用时，会自动重发一次（见 fetchWithRetry）。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {{role:string,parts:object[]}[]} messages 内部消息
 * @param {{maxTokens?:number,timeout?:number,tools?:object[],now?:Date,system?:string,trial?:boolean,metrics?:{calls?:number,modelMs?:number,mode?:object}}} [options] 可覆盖请求配置、注入时间，或累计调用次数和耗时
 * @returns {Promise<{text:string,toolCalls:{name:string,arguments:object}[]}>} 回答文本与工具调用
 * @throws {UpstreamError} 网络失败、非 2xx、上游报错时，message 是可直接给用户看的中文
 */
export async function callModel(cfg, messages, { maxTokens, timeout = cfg.timeout, tools, now = new Date(), system = cfg.system, metrics = {}, trial = false } = {}) {
	const started = Date.now();
	const secrets = [...requestSecrets(cfg), system];
	for (const message of messages) {
		for (const part of message.parts) if (part.type === "text") secrets.push(part.text);
	}
	try {
		// 每次请求都在系统提示词最后附上手机上的当前时间（见 src/core/now.mjs）
		const pending = {};
		const context = cfg.effort || cfg.speed || cfg.body || tools?.length ? modeContext(cfg) : null;
		const request = buildRequest(context ? wireConfig(cfg, context) : cfg, `${system}\n\n${describeNow(now)}`, messages, { maxTokens, tools, metrics: pending });
		const mode = pending.mode;
		if (context) {
			const { conflict, pending } = assessMode(cfg, mode, context);
			const issue = conflict || (!trial && pending);
			if (issue) throw new UpstreamError(issue);
		}
		const chatgpt = cfg.authType === "chatgpt";
		if (chatgpt) timeout = await authorizeChatgpt(cfg, request, secrets, started, timeout);
		// 校验未通过时没有发送。工具重试在此被拦下时，也应保留上一次真正发出的档位。
		metrics.mode = mode;
		let response;
		try {
			const reauthorize = chatgpt && (next => authorizeChatgpt(cfg, next, secrets, Date.now(), next.timeout));
			response = await fetchWithRetry({ ...request, method: "POST", timeout, ...(cfg.policy && { policy: cfg.policy }) }, Date.now, wait, metrics, reauthorize);
		} catch (error) {
			throw new UpstreamError(`连不上模型服务：${failureText(error, ...secrets)}`);
		}
		const report = {};
		const reply = parseResponse(response.status, typeof response.body === "string" ? response.body : "", headerOf(response.headers, "content-type"), secrets, report, chatgpt);
		if (echoesCredentials(chatgpt ? { headers: request.headers } : cfg, reply)) throw new UpstreamError("上游回答包含认证信息，已拦截。");
		if (reply.toolCalls.length) {
			reply.toolCalls = reply.toolCalls.filter(call => pending.allowedTools?.includes(call.name));
			if (!reply.toolCalls.length && !reply.text.trim()) delete report.accepted;
		}
		Object.assign(mode, report);
		// 工具试测还需验证生成的参数，由 testCapability 在检查通过后记录。
		if (mode.accepted && (mode.effort || mode.speed) && !(trial && tools?.length)) {
			// 正式请求只写入有变化的回执，避免连续追问反复重写整份实测记录。
			const last = matchingVerification(context, mode);
			const changed = mode.reportedEffort && mode.reportedEffort !== last?.reportedEffort ||
				mode.reportedSpeed && mode.reportedSpeed !== last?.reportedSpeed;
			if (trial || changed) saveVerification(cfg, mode);
		}
		return reply;
	} catch (error) {
		if (error instanceof UpstreamError && STREAM_REQUIRED.test(error.message) && isDashScopeChat(cfg)) {
			error.message += "（百炼要求流式输出，请检查 stream 设置或换用支持非流式输出的模型。）";
		}
		if (modeRejected(error, metrics.mode)) {
			error.modeRejected = true;
			metrics.mode.accepted = false;
			saveVerification(cfg, metrics.mode);
		}
		throw error;
	} finally {
		metrics.modelMs = (metrics.modelMs ?? 0) + Date.now() - started;
	}
}
