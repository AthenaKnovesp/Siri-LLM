import { fetch, wait } from "../core/deps.mjs";
import { headerOf } from "../core/headers.mjs";
import { log } from "../core/log.mjs";
import { saveVerification } from "../models/model-cache.mjs";
import { assessMode, hasImages, matchingVerification, modeContext, supportsVision, wireConfig } from "../models/mode-view.mjs";
import { describeNow } from "../core/now.mjs";
import { echoesCredentials, requestSecrets } from "../security/redact.mjs";
import { UpstreamError, addTestReason, networkError, networkFailure, modeRejected, notJsonError, responseError } from "./errors.mjs";
import { buildRequest, isDashScopeChat } from "./request.mjs";
import { extractReply, readReport, stripThinking } from "./response.mjs";
import { parseStream } from "./stream.mjs";
import { authorizeChatgpt, handleChatgptError } from "./chatgpt.mjs";

/** 上游回 503 是模型太忙（Gemini 的「high demand」就是这样）：隔一会儿再发一次，多半就通了 */
const BUSY_STATUS = 503;
const BUSY_PAUSE_MS = 1000;
/** 剩下的时间不到这么多秒，就不重发了 */
const MIN_RETRY_SECONDS = 10;
/** 计入实际模型调用次数。QX 订阅只走一次，不参与普通模型的重试。 */
async function send(request, metrics) {
	if (metrics) metrics.calls = (metrics.calls ?? 0) + 1;
	return fetch(request);
}

/** 沿用普通接口和图片下载的重试范围。生成图片、ChatGPT 推理均不进入此函数。 */
export async function fetchWithRetry(request, now = Date.now, pause = wait, metrics) {
	const started = now();
	const secondsLeft = () => Math.floor((request.timeout * 1000 - (now() - started)) / 1000);
	let response;
	try {
		response = await send(request, metrics);
	} catch (error) {
		const timeout = secondsLeft();
		if (networkFailure(error) !== "网络连接中断" || timeout < MIN_RETRY_SECONDS) throw error;
		return send({ ...request, timeout }, metrics);
	}
	if (response.status !== BUSY_STATUS) return response;
	const left = secondsLeft();
	if (left < MIN_RETRY_SECONDS) return response;
	log.info("上游回 503（太忙），1 秒后重发一次");
	await pause(BUSY_PAUSE_MS);
	const timeout = Math.min(left - BUSY_PAUSE_MS / 1000, secondsLeft());
	return timeout > 0 ? send({ ...request, timeout }, metrics) : response;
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
	if (!Number.isInteger(status) || status < 100 || status > 599) throw new UpstreamError("模型服务返回的 HTTP 状态无效。");
	if (status < 200 || status >= 300) throw responseError(status, body, secrets);
	let reply;
	if (chatgpt || /^\s*(?:data|event|id|retry)?:/.test(body)) {
		reply = parseStream(body, mode, chatgpt);
	} else {
		let json;
		try {
			json = JSON.parse(body);
		} catch {
			throw notJsonError(status, body, contentType, ...secrets);
		}
		reply = extractReply(json);
		if (mode) readReport(mode, json);
	}
	const text = stripThinking(reply.text, reply.toolCalls.length);
	if (mode) {
		if (reply.complete && (text.trim() || reply.toolCalls.length)) mode.accepted = true;
		if (!reply.complete && reply.reason) mode.finishReason = reply.reason;
	}
	return { text, toolCalls: reply.toolCalls };
}

/** 正式请求从脚本入口开始计时，独立试测从测试开始计时。 */
export async function callModel(cfg, messages, { maxTokens, timeout = cfg.timeout, tools, now = new Date(), system = cfg.system, metrics = {}, trial = false, testDetails = false, persistMode = true, deadline, context } = {}) {
	const started = Date.now();
	const chatgpt = cfg.authType === "chatgpt";
	metrics.authType = chatgpt ? "chatgpt" : cfg.key ? "apikey" : "custom";
	metrics.timeout ??= timeout;
	metrics.policy = !!cfg.policy;
	let stage = "config";
	const secrets = requestSecrets(cfg);
	const authStart = secrets.length;
	try {
		const pending = {};
		const hasImage = hasImages(messages);
		if (cfg.effort || cfg.speed || cfg.body || tools?.length || hasImage) context ??= modeContext(cfg, { readOnly: true });
		if (hasImage && !supportsVision(cfg, context.caps)) throw new UpstreamError("当前模型不支持识图。");
		const request = buildRequest(context ? wireConfig(cfg, context) : cfg, `${system}\n\n${describeNow(now)}`, messages, { maxTokens, tools, metrics: pending });
		const mode = pending.mode;
		if (context) {
			const { conflict, pending } = assessMode(cfg, mode, context, tools?.length && (trial || cfg.image?.ok));
			const issue = conflict || (!trial && pending);
			if (issue) throw new UpstreamError(issue);
		}
		const end = deadline ?? started + timeout * 1000;
		if (deadline !== undefined) timeout = Math.floor((deadline - Date.now()) / 1000);
		if (!(timeout > 0)) throw Object.assign(new UpstreamError("脚本等待超时。"), { category: "script_timeout" });
		if (chatgpt) {
			stage = "auth";
			timeout = await authorizeChatgpt(cfg, request, secrets, started, (end - started) / 1000, metrics);
		}
		metrics.mode = mode;
		const options = { ...request, method: "POST", timeout, ...(cfg.policy && { policy: cfg.policy }) };
		stage = "network";
		const sent = Date.now();
		let response;
		try {
			response = await (chatgpt ? send(options, metrics) : fetchWithRetry(options, Date.now, wait, metrics));
		} catch (error) {
			throw networkError("连不上模型服务：", error);
		} finally {
			metrics.networkMs = (metrics.networkMs ?? 0) + Date.now() - sent;
		}
		stage = "response";
		const parsing = Date.now();
		const report = {};
		let reply;
		try {
			reply = parseResponse(response.status, typeof response.body === "string" ? response.body : "", headerOf(response.headers, "content-type"), secrets, report, chatgpt);
			if (echoesCredentials(cfg, reply, secrets.slice(authStart)) || cfg.image?.ok && echoesCredentials(cfg.image, reply)) throw new UpstreamError("上游回答包含认证信息，已拦截。");
			if (reply.toolCalls.length) {
				reply.toolCalls = reply.toolCalls.filter(call => pending.allowedTools?.includes(call.name));
				if (!reply.toolCalls.length && !reply.text.trim()) delete report.accepted;
			}
			Object.assign(mode, report);
		} finally {
			metrics.parseMs = (metrics.parseMs ?? 0) + Date.now() - parsing;
		}
		if (deadline !== undefined && Date.now() >= end) throw Object.assign(new UpstreamError("脚本等待超时。"), { category: "script_timeout" });
		// 工具试测还需核对参数，检查通过后才记录。
		if (persistMode && mode.accepted && (mode.effort || mode.speed) && !(trial && tools?.length)) {
			const last = matchingVerification(context, mode);
			const changed = mode.reportedEffort && mode.reportedEffort !== last?.reportedEffort ||
				mode.reportedSpeed && mode.reportedSpeed !== last?.reportedSpeed;
			if ((trial || changed) && saveVerification(cfg, mode, started) === false) metrics.storage = "verification";
		}
		delete metrics.stage;
		delete metrics.category;
		delete metrics.status;
		return reply;
	} catch (error) {
		if (testDetails && stage === "response") {
			const inputs = messages.flatMap(message => message.parts.map(part => part.text ?? part.data));
			if (cfg.image?.ok) inputs.push(...requestSecrets(cfg.image));
			addTestReason(metrics, error, cfg, [...secrets, system, cfg.composePrompt, ...inputs]);
		}
		if (chatgpt) error = handleChatgptError(cfg, error, secrets);
		if (error.streamRequired && isDashScopeChat(cfg)) {
			error.message += "（百炼要求流式输出，请检查 stream 设置或换用支持非流式输出的模型。）";
		}
		if (modeRejected(error, metrics.mode)) {
			error.modeRejected = true;
			metrics.mode.accepted = false;
			if (persistMode && saveVerification(cfg, metrics.mode, started) === false) metrics.storage = "verification";
		}
		metrics.stage = error.stage || stage;
		metrics.category = error.category || (error.status ? "http" : stage === "response" && /\u4e2d\u65ad|\u4e0d\u5b8c\u6574/.test(error.message) ? "interrupted" : stage);
		if (Number.isInteger(error.status)) metrics.status = error.status;
		throw error;
	} finally {
		metrics.modelMs = (metrics.modelMs ?? 0) + Date.now() - started;
	}
}
