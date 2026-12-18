import { Storage } from "../core/deps.mjs";
import { checkPassThrough } from "../security/migrate.mjs";
import { VaultError } from "../security/vault.mjs";
import { BAIDU_SEARCH_URL } from "../core/constants.mjs";
import { DEFAULT_SEARCH_PROMPT, isVisualSearch, readSearchPhoto, searchBody } from "../features/baidu.mjs";
import { BLANK_REFINEMENTS } from "../features/compose.mjs";
import { resolveConfig } from "../config/config.mjs";
import { FEATURE_NAMES, identifyFeature, isEnabled } from "../features/features.mjs";
import { headerOf } from "../core/headers.mjs";
import { configId } from "../llm/index.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { notify } from "../core/notify.mjs";
import { FIX_HINT, VERSION } from "../core/platform.mjs";
import { conversationScope, recallConversation, rememberConversation } from "./session.mjs";
import { loadArgs } from "../config/settings.mjs";
import { IMAGE_GONE, SIRI_VISION_MODEL_ID, buildComposeBody, buildSiriBody, buildSiriImageBody, deriveSummary, detectRequest, newSessionId, parseSiriRequest, sessionIdOf, stripImages } from "./siri.mjs";
import { recordPass, recordRequest } from "../core/state.mjs";
import { visionSummary } from "../features/vision.mjs";
import { runTask } from "./task.mjs";

const SSE_HEADERS = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" };
const SEARCH_HEADERS = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };
const FALLBACK_SITE = "https://m.qianwen.com/";
const ACTION = { chat: "对话", compose: "创作", vision: "视觉" };

function readRequest(raw, agent) {
	let body;
	try {
		body = typeof raw === "string" ? JSON.parse(raw) : raw;
	} catch {
		return null;
	}
	// 可省略的任务字段一旦出现就要符合协议，防止损坏的标识被解释成默认对话。
	const schema = body?.response_format?.json_schema;
	for (const value of [body, body?.configuration, body?.response_format, schema]) {
		if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) return null;
	}
	for (const id of [body?.configuration?.response_configuration_group_id, schema?.content_property]) {
		if (id !== undefined && (typeof id !== "string" || !id.trim())) return null;
	}
	const format = detectRequest(body, agent);
	if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(format.contentKey) || ["refinements", "constructor", "prototype"].includes(format.contentKey)) return null;
	const feature = format.mode === "compose" ? "compose" : identifyFeature(agent, body, format.mode);
	const messages = parseSiriRequest(body, { clean: feature === "chat" });
	// 丢弃空消息后不能把前一轮问题当成新请求，也不能连同未知输入一起转交原站。
	if (messages.at(-1)?.role !== "user" || messages.length !== body.input.length) return null;
	return { ...format, feature, messages };
}

/** 客户端若带回整段对话，只使用一份历史。失去归属时不能向新账号转交旧内容。 */
function openSession(url, asked, scope, vision, metrics) {
	const id = sessionIdOf(url);
	metrics.followUp = !!id || asked.some(message => message.role === "assistant");
	if (!id) return { session: { id: newSessionId(), resumed: false }, messages: asked };
	const session = { id, resumed: true };
	// 追问只信任归属已确认的本机历史。客户端可能再次带回已经清除或属于旧账号的消息。
	const before = recallConversation(id, scope, Date.now(), vision, metrics);
	if (!before.length) {
		log.warn("追问：找不到可用的前文，只按这一句回答");
		return { session, messages: [asked.at(-1)] };
	}
	if (log.infoEnabled) {
		let photos = 0;
		for (const message of before) for (const part of message.parts) if (part.type === "image") photos++;
		log.info(`追问：带上前文 ${before.length} 条，照片 ${photos} 张`);
	}
	return { session, messages: [...before, asked.at(-1)] };
}

function buildBody({ feature, contentKey, outcome, messages, continueUrl, session }) {
	if (feature === "compose") return buildComposeBody({ text: outcome.text, refinements: outcome.refinements ?? BLANK_REFINEMENTS, contentKey, continueUrl, session });
	if (feature === "vision") return buildSiriBody({ text: outcome.text, continueUrl, summary: visionSummary(outcome.text), model: SIRI_VISION_MODEL_ID, session });
	const summary = deriveSummary(messages);
	return outcome.ok && outcome.kind === "image" ? buildSiriImageBody({ ...outcome.image, caption: outcome.text, summary, continueUrl, session }) : buildSiriBody({ text: outcome.text, continueUrl, summary, session });
}

// 辅助操作失败不能改变已经生成的回答或触发放行。宿主异常可能包含原始写入数据。
function record(write) {
	try {
		if (write() !== false) return;
	} catch {}
	log.warn("无法保存请求统计，请检查本地存储。");
}

const local = (body, search, status = 200) => ({ response: { status, headers: search ? SEARCH_HEADERS : SSE_HEADERS, body } });

function localError(baidu, request, entered, metrics, error, status = 500) {
	const feature = request?.feature ?? (baidu ? "vision" : "chat");
	record(() => recordRequest({ ok: false, kind: "text", feature, ...(baidu && { baidu }), ms: Date.now() - entered, chars: 0, metrics, error }));
	if (baidu) return local(JSON.stringify({ error_code: status, error_msg: error }), true, status);
	return local(buildBody({ feature, contentKey: request?.contentKey, messages: [], outcome: { text: error }, continueUrl: FALLBACK_SITE }));
}

/** 只有明确关闭的有效任务和已识别的其他客户端允许放行。 */
async function handle(input, entered) {
	const baidu = typeof input.url === "string" && input.url.split("?", 1)[0] === BAIDU_SEARCH_URL;
	const metrics = { calls: 0, followUp: false, version: VERSION };
	let request;
	try {
		const agent = headerOf(input.headers, "user-agent").trim();
		if (baidu && !isVisualSearch(input)) {
			if (/^[a-z0-9._-]+\/\S+/i.test(agent) && !/^(?:SearchPartnerInferenceProvider|VisualIntelligence|Siri|WritingTools)/i.test(agent)) return {};
			return localError(true, null, entered, { ...metrics, stage: "input", category: "format" }, "无法识别搜图请求。", 400);
		}
		const photo = baidu && readSearchPhoto(input);
		if (baidu && !photo) return localError(true, null, entered, { ...metrics, stage: "input", category: "format" }, "搜图请求缺少有效的 JPEG 照片或照片过大", 400);
		request = baidu ? { feature: "vision" } : readRequest(input.body, agent);
		metrics.inputMs = Date.now() - entered;
		if (!request) {
			const error = "请求格式无法识别，已在本机停止。";
			notify("Siri 大模型", error, "请检查脚本版本和请求格式。");
			return localError(false, null, entered, { ...metrics, stage: "input", category: "format" }, error);
		}
		const { feature, contentKey } = request;
		const args = loadArgs();
		setLogLevel(args.LogLevel);
		if (!baidu && log.debugEnabled) log.debug("Siri 请求结构", feature, request.messages.length, "条消息");
		if (!isEnabled(args, feature)) {
			checkPassThrough(Storage);
			log.info(`${FEATURE_NAMES[feature]}已在设置里关闭，原样放行`);
			record(() => recordPass(feature, baidu));
			return {};
		}
		const cfg = resolveConfig(args, feature);
		if (baidu && cfg.ok && !args.VisionPrompt?.trim()) cfg.visionPrompt = DEFAULT_SEARCH_PROMPT;
		const scope = !baidu && cfg.ok ? conversationScope(cfg) : null;
		const { session, messages } = baidu
			? { messages: [{ role: "user", parts: [photo.part] }] }
			: openSession(input.url, request.messages, scope, cfg.vision, metrics);
		metrics.configMs = Date.now() - entered - metrics.inputMs;
		metrics.timeout = cfg.timeout;
		let outcome = cfg.ok ? await runTask(cfg, feature, messages, entered, metrics)
			: { ok: false, kind: "text", text: `还没配置好\n原因：${cfg.error}\n处理：${FIX_HINT}`, error: cfg.error };
		if (!cfg.ok) metrics.stage = metrics.category = "config";

		const delivery = Date.now();
		const render = () => baidu ? searchBody(photo, outcome.text) : buildBody({ feature, contentKey, outcome, messages, continueUrl: cfg.site || FALLBACK_SITE, session });
		let body = render();
		if (outcome.ok && Date.now() - entered >= cfg.timeout * 1000) {
			metrics.stage = "delivery";
			metrics.category = "script_timeout";
			const error = "本地交付超时，未能按时返回结果。";
			outcome = { ok: false, kind: outcome.kind, text: error, error };
			// 不再为超时的识图结果创建第二张搜索卡片。
			body = baidu ? JSON.stringify({ error_code: 504, error_msg: error }) : render();
		}
		metrics.deliveryMs = Date.now() - delivery;
		if (outcome.ok && !baidu) {
			const talk = cfg.vision ? messages : stripImages(messages, IMAGE_GONE);
			const answer = { role: "assistant", parts: [{ type: "text", text: outcome.text }], ...(outcome.image && { drawn: true }) };
			if (!rememberConversation(session.id, [...talk, answer], scope, Date.now(), metrics)) metrics.storage = "session";
		}
		const ms = Date.now() - entered;
		metrics.localMs = Math.max(0, ms - (metrics.modelMs ?? 0) - (metrics.imageMs ?? 0) - (metrics.downloadMs ?? 0));
		const target = outcome.kind === "image" ? cfg.image : cfg;
		if (outcome.kind === "image") metrics.chatModel = cfg.model;
		record(() => recordRequest({ ok: outcome.ok, kind: outcome.kind, feature, ...(baidu && { baidu }), provider: target.provider, label: target.label, model: target.model, configId: cfg.ok ? configId(cfg) : undefined, ms, metrics, chars: outcome.text.length, error: outcome.error }));
		log.info(`${outcome.kind === "image" ? "绘图" : ACTION[feature]} ${target.label ?? "-"} ${target.model ?? "-"} ${outcome.ok ? "成功" : "失败"} · ${ms} 毫秒 · ${outcome.text.length} 字`);
		return local(body, baidu, baidu && metrics.stage === "delivery" && metrics.category === "script_timeout" ? 504 : 200);
	} catch (error) {
		metrics.stage = baidu ? "delivery" : "config";
		metrics.category = "storage";
		return localError(baidu, request, entered, metrics, error instanceof VaultError ? error.message : baidu ? "无法生成识图结果" : "请求处理失败，请检查本地存储和设置。");
	}
}

/** 只在这里调用一次宿主交付函数。交付异常时严禁再次响应或转交原站。 */
export async function run() {
	const payload = await handle(globalThis.$request ?? {}, Date.now());
	try {
		await complete(payload);
	} catch {
		log.error("宿主未能接收响应。");
	}
}
