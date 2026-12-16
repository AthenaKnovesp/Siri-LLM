import { secondsLeft } from "../core/budget.mjs";
import { BAIDU_SEARCH_URL } from "../core/constants.mjs";
import { DEFAULT_SEARCH_PROMPT, isVisualSearch, readSearchPhoto, searchBody } from "../features/baidu.mjs";
import { BLANK_REFINEMENTS, composeSystem, splitCompose } from "../features/compose.mjs";
import { resolveConfig } from "../config/config.mjs";
import { FEATURE_NAMES, identifyFeature, isEnabled } from "../features/features.mjs";
import { headerOf } from "../core/headers.mjs";
import { IMAGE_TOOL, generateImage, publishImage } from "../features/image.mjs";
import { callModel, configId, failureText, imageRejected, toolsRejected } from "../llm/index.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { notify } from "../core/notify.mjs";
import { APP, FIX_HINT, PARAMS } from "../core/platform.mjs";
import { conversationScope, recallConversation, rememberConversation } from "./session.mjs";
import { loadArgs } from "../config/settings.mjs";
import { IMAGE_GONE, SIRI_VISION_MODEL_ID, buildComposeBody, buildSiriBody, buildSiriImageBody, deriveSummary, describeShape, detectRequest, newSessionId, parseSiriRequest, sessionIdOf, stripImages, userText } from "./siri.mjs";
import { recordPass, recordRequest } from "../core/state.mjs";
import { noVisionText, visionSummary } from "../features/vision.mjs";

const SSE_HEADERS = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" };
const SEARCH_HEADERS = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };
/** 配置有问题、拿不到服务商网址时，continue_url 用千问官网 */
const FALLBACK_SITE = "https://m.qianwen.com/";
/** 总共允许的时间用掉大半之后，剩下不足这么多秒就不再发起新的请求（画图、重试），直接说明原因 */
const MIN_SECONDS = 5;

const reasonOf = error => error instanceof SyntaxError ? "数据格式有误" : failureText(error);
/** 把几行字拼成一段，空的行去掉 */
const lines = (...parts) => parts.filter(Boolean).join("\n");
/** 请求失败时显示给用户的回答（显示在 Siri 的回答里，或写作工具的正文里）。hint 是原因后面补充的一行建议 */
const failure = (cfg, reason, hint = "") => ({ ok: false, kind: "text", text: lines("请求失败", `服务商：${cfg.label} · ${cfg.model}`, `原因：${reason}`, hint), error: reason });
/** 服务商说图片有问题时，提醒用户这个模型可能不能识图 */
const imageHint = error => (imageRejected(error) ? "提示：这个模型可能不能识图，请换一个能识图的模型。" : "");
/** 日志里怎么称呼这一类请求 */
const ACTION = { chat: "对话", compose: "创作", vision: "视觉" };

/**
 * 通知里能写的出错原因。通知可能显示在锁屏上，所以不写请求的内容：
 * JSON 解析错误的说明里会带上一段原文，只说「数据格式有误」；其余的截短。
 * @param {unknown} error 捕获到的错误
 * @returns {string} 一句话
 */
const safeReason = error => reasonOf(error).slice(0, 80);

/**
 * 这条请求没有用上你的模型、原样交给了千问：弹一条通知告诉你。
 * @param {string} subtitle 一句话说明发生了什么
 * @param {string} body 补充说明
 */
const notifyPassThrough = (subtitle, body) => notify("Siri 大模型", subtitle, body);

/**
 * 读出请求里的消息，并判断是 Siri 对话还是写作工具里的「撰写」（见 detectRequest）。
 * @param {string|object|undefined} raw `$request.body`
 * @param {Record<string, string>|undefined} headers `$request.headers`（里面的 User-Agent 用来认是哪一类功能，见 features.mjs）
 * @returns {{messages:{role:string,parts:object[]}[],mode:"chat"|"compose",contentKey:string,feature:"chat"|"compose"|"vision"}|null} 消息和请求种类；不是预期的格式时返回 null
 */
function readRequest(raw, headers) {
	try {
		const body = typeof raw === "string" ? JSON.parse(raw) : raw;
		if (log.debugEnabled) log.debug("Siri 请求结构：", JSON.stringify(describeShape(body)));
		const format = detectRequest(body);
		format.feature = identifyFeature(headerOf(headers, "user-agent"), body, format.mode);
		// 只有 Siri 的话是语音转写出来的，才需要去掉「问千问」这类唤起说法；写作工具里是打字输入的要求，视觉智能是照片
		const messages = parseSiriRequest(body, { clean: format.feature === "chat" });
		return messages.length ? { messages, ...format } : null;
	} catch {
		return null;
	}
}

/**
 * 请求模型。模型或中转不支持工具调用时，去掉工具再试一次（这时只能聊天，不能画图）。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} input 内部消息
 * @param {object[]|undefined} tools 可以让模型调用的工具
 * @param {() => number} left 还剩多少秒
 * @param {object} metrics 调用次数和各阶段耗时
 * @returns {Promise<{text:string,toolCalls:object[]}>} 模型的回答
 */
async function askModel(cfg, input, tools, left, metrics) {
	try {
		return await callModel(cfg, input, { tools, timeout: left(), metrics });
	} catch (error) {
		if (!tools || !toolsRejected(error) || left() < MIN_SECONDS) throw error;
		log.warn("模型或中转不支持工具调用，改用普通对话（这样不能画图）");
		return callModel(cfg, input, { tools: [], timeout: left(), metrics });
	}
}

/**
 * 模型决定要画图后：请求画图接口，把图片存到本地，拿到给 Siri 的图片地址。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息（取不到画图描述时用用户说的话）
 * @param {{arguments:{prompt?:string,caption?:string}}} call 模型的工具调用
 * @param {string} replyText 模型同时说的话（可能为空）
 * @param {() => number} left 还剩多少秒
 * @param {object} metrics 调用次数和各阶段耗时
 * @returns {Promise<object>} 本次结果
 */
async function drawImage(cfg, messages, call, replyText, left, metrics) {
	const prompt = String(call.arguments?.prompt ?? "").trim() || userText(messages);
	const caption = String(call.arguments?.caption ?? "").trim() || replyText.trim() || prompt;
	const fail = reason => ({ ok: false, kind: "image", text: lines("画图失败", `绘图：${cfg.image.label} · ${cfg.image.model}`, `原因：${reason}`), error: reason });
	if (!prompt) return fail("模型没有给出画图的描述。");
	if (left() < MIN_SECONDS) return fail(`等待时间不够了，请在${PARAMS}里把 Timeout 调大一些。`);
	try {
		const bytes = await generateImage(cfg.image, prompt, { timeout: left(), policy: cfg.policy, metrics });
		return { ok: true, kind: "image", text: caption, image: { ...publishImage(bytes), prompt } };
	} catch (error) {
		return fail(reasonOf(error));
	}
}

/**
 * 处理写作工具里的「撰写」：只请求模型写文字（不画图），回答按约定的格式拆成正文和三条修改建议。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息
 * @param {number} started 开始时间（毫秒），用来算还剩多少时间
 * @param {object} metrics 调用次数和各阶段耗时
 * @returns {Promise<{ok:boolean,kind:"text",text:string,refinements:string[],error?:string}>} 本次结果；失败时 text 是给用户看的说明
 */
async function compose(cfg, messages, started, metrics) {
	const input = cfg.vision ? messages : stripImages(messages);
	try {
		const reply = await callModel(cfg, input, { system: composeSystem(cfg.composePrompt), timeout: secondsLeft(started, cfg.timeout), metrics });
		const { body, refinements } = splitCompose(reply.text);
		return body ? { ok: true, kind: "text", text: body, refinements } : { ...failure(cfg, "模型没有返回内容。"), refinements: BLANK_REFINEMENTS };
	} catch (error) {
		return { ...failure(cfg, reasonOf(error)), refinements: BLANK_REFINEMENTS };
	}
}

/**
 * 处理视觉智能（相机识图）：用户消息里只有一张照片。模型不能识图时直接说明、不去问模型；能识图就用视觉智能提示词，不带任何工具。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息
 * @param {number} started 开始时间（毫秒），用来算还剩多少时间
 * @param {object} metrics 调用次数和各阶段耗时
 * @returns {Promise<{ok:boolean,kind:"text",text:string,error?:string}>} 本次结果；失败时 text 是给用户看的说明
 */
async function see(cfg, messages, started, metrics) {
	if (!cfg.vision) return { ok: false, kind: "text", text: noVisionText(cfg), error: "当前模型不支持识图" };
	try {
		const reply = await callModel(cfg, messages, { system: cfg.visionPrompt, timeout: secondsLeft(started, cfg.timeout), metrics });
		const text = reply.text.trim();
		return text ? { ok: true, kind: "text", text } : failure(cfg, "模型没有返回内容。");
	} catch (error) {
		return failure(cfg, reasonOf(error), imageHint(error));
	}
}

/**
 * 处理一次问话：先问模型，如果模型要画图再去画。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息
 * @param {number} started 开始时间（毫秒），用来算还剩多少时间
 * @param {object} metrics 调用次数和各阶段耗时
 * @returns {Promise<{ok:boolean,kind:"text"|"image",text:string,error?:string,image?:object}>} 本次结果；失败时 text 是给用户看的说明
 */
async function converse(cfg, messages, started, metrics) {
	const left = () => secondsLeft(started, cfg.timeout);
	const input = cfg.vision ? messages : stripImages(messages);
	const fail = reason => failure(cfg, reason);

	let reply;
	try {
		reply = await askModel(cfg, input, cfg.image?.ok ? [IMAGE_TOOL] : undefined, left, metrics);
	} catch (error) {
		return failure(cfg, reasonOf(error), imageHint(error));
	}
	const call = reply.toolCalls.find(item => item.name === IMAGE_TOOL.name);
	if (call) return drawImage(cfg, messages, call, reply.text, left, metrics);
	const text = reply.text.trim();
	return text ? { ok: true, kind: "text", text } : fail("模型没有返回内容。");
}

/**
 * 这条请求属于哪段会话、前文是什么。追问发往 /v1/sessions/<会话号>/responses，请求里只有新的一句话，
 * 前文要从自己存的对话里取回来，接在新的话前面；第一次提问就新开一个会话号。
 * @param {string|undefined} url `$request.url`
 * @param {object[]} asked 请求里的内部消息
 * @param {string|null} scope 当前服务商、地址和身份对应的会话范围
 * @param {boolean} vision 当前模型是否识图
 * @returns {{session:{id:string,resumed:boolean},messages:object[]}} 会话，以及要发给模型的完整消息
 */
function openSession(url, asked, scope, vision) {
	const id = sessionIdOf(url);
	if (!id) return { session: { id: newSessionId(), resumed: false }, messages: asked };
	// 请求里已经带着之前的回答，说明发来的就是完整的对话，不用再接
	const before = !scope || asked.some(message => message.role === "assistant") ? [] : recallConversation(id, scope, Date.now(), vision);
	if (!before.length) log.warn("追问：没找到这段对话的前文（已过期或没存下来），只按这一句回答");
	else if (log.infoEnabled) {
		let photos = 0;
		for (const message of before) for (const part of message.parts) if (part.type === "image") photos++;
		log.info(`追问：带上前文 ${before.length} 条，照片 ${photos} 张`);
	}
	return { session: { id, resumed: true }, messages: [...before, ...asked] };
}

/**
 * 按请求种类把结果包成响应体：写作工具要 {body, refinements}，Siri 要文字或图片回答。
 * @param {{mode:"chat"|"compose",feature:string,contentKey:string,outcome:object,messages:object[],continueUrl:string,session:{id:string,resumed:boolean}}} options mode 是请求种类；contentKey 是请求要求的放正文的键；outcome 是本次结果；messages 用来取标题；session 是这条响应所属的会话
 * @returns {string} 完整的 SSE 文本
 */
function buildBody({ mode, feature, contentKey, outcome, messages, continueUrl, session }) {
	if (mode === "compose") return buildComposeBody({ text: outcome.text, refinements: outcome.refinements ?? BLANK_REFINEMENTS, contentKey, continueUrl, session });
	if (feature === "vision") return buildSiriBody({ text: outcome.text, continueUrl, summary: visionSummary(outcome.text), model: SIRI_VISION_MODEL_ID, session });
	const summary = deriveSummary(messages);
	return outcome.ok && outcome.kind === "image" ? buildSiriImageBody({ ...outcome.image, caption: outcome.text, summary, continueUrl, session }) : buildSiriBody({ text: outcome.text, continueUrl, summary, session });
}

/** 返回搜图错误时，即使本机无法写入统计也要阻止原请求发出。 */
function searchError(status, error, entered) {
	try {
		recordRequest({ ok: false, kind: "text", feature: "vision", baidu: true, ms: Date.now() - entered, chars: 0, error });
	} catch {
		log.warn("无法保存百度搜图失败记录");
	}
	return { response: { status, headers: SEARCH_HEADERS, body: JSON.stringify({ error_code: status, error_msg: error }) } };
}

/**
 * 千问请求返回 SSE，百度搜图返回搜索卡片。已接管的搜图即使出错也不把照片转交百度。
 * @returns {Promise<void>} `$done` 被调用后结束
 */
export async function run() {
	const entered = Date.now();
	const input = globalThis.$request ?? {};
	const baidu = input.url?.split("?", 1)[0] === BAIDU_SEARCH_URL;
	let finished = false;
	const finish = payload => {
		if (finished) return;
		finished = true;
		complete(payload);
	};
	try {
		if (baidu && !isVisualSearch(input)) return finish({});
		const args = loadArgs();
		setLogLevel(args.LogLevel);
		const request = baidu ? { feature: "vision" } : readRequest(input.body, input.headers);
		if (!request) {
			log.warn("请求体不是预期的 Siri 格式，已原样放行");
			notifyPassThrough("请求格式看不懂，已交给千问", lines("这条请求不是预期的 Siri 对话，没有用你的模型。", "把日志等级调到 DEBUG 再问一次，日志里会有请求的结构。"));
			return finish({});
		}

		const { mode, contentKey, feature } = request;
		if (!isEnabled(args, feature)) {
			log.info(`${FEATURE_NAMES[feature]}已在设置里关闭，原样放行`);
			recordPass(feature, baidu);
			return finish({});
		}
		const photo = baidu && readSearchPhoto(input);
		if (baidu && !photo) return finish(searchError(400, "搜图请求缺少有效的 JPEG 照片或照片过大", entered));
		const cfg = resolveConfig(args, feature);
		if (baidu && cfg.ok && !args.VisionPrompt?.trim()) cfg.visionPrompt = DEFAULT_SEARCH_PROMPT;
		const scope = !baidu && cfg.ok ? conversationScope(cfg) : null;
		const { session, messages } = baidu
			? { messages: [{ role: "user", parts: [photo.part] }] }
			: openSession(input.url, request.messages, scope, cfg.vision);
		const metrics = { calls: 0 };
		const started = Date.now();
		const outcome = cfg.ok ? await (mode === "compose" ? compose : feature === "vision" ? see : converse)(cfg, messages, started, metrics) : { ok: false, kind: "text", text: lines("还没配置好", `原因：${cfg.error}`, `处理：${FIX_HINT}`), error: cfg.error };
		if (outcome.ok && !baidu) {
			// 模型看不见照片就不存：存了也用不上，还占着本地存储
			const talk = cfg.vision ? messages : stripImages(messages, IMAGE_GONE);
			rememberConversation(session.id, [...talk, { role: "assistant", parts: [{ type: "text", text: outcome.text }] }], scope);
		}

		const continueUrl = cfg.site || FALLBACK_SITE;
		const body = baidu ? searchBody(photo, outcome.text) : buildBody({ mode, feature, contentKey, outcome, messages, continueUrl, session });
		const ms = Date.now() - entered;
		metrics.localMs = Math.max(0, ms - (metrics.modelMs ?? 0) - (metrics.imageMs ?? 0) - (metrics.downloadMs ?? 0));
		const target = outcome.kind === "image" ? cfg.image : cfg;
		recordRequest({ ok: outcome.ok, kind: outcome.kind, feature, ...(baidu && { baidu }), provider: target.provider, label: target.label, model: target.model, configId: cfg.ok ? configId(cfg) : undefined, ms, metrics, chars: outcome.text.length, error: outcome.error });
		log.info(`${outcome.kind === "image" ? "绘图" : ACTION[feature]} ${target.label ?? "-"} ${target.model ?? "-"} ${outcome.ok ? "成功" : `失败：${outcome.error}`} · ${ms} 毫秒 · ${outcome.text.length} 字`);
		finish({ response: { status: 200, headers: baidu ? SEARCH_HEADERS : SSE_HEADERS, body } });
	} catch (error) {
		log.error(reasonOf(error));
		if (baidu) return finish(searchError(500, "无法生成识图结果", entered));
		// 已经交出响应之后才出的错，请求并没有放行，不用通知
		if (!finished) notifyPassThrough("脚本出错，请求已交给千问", lines(`原因：${safeReason(error)}`, `详细情况看 ${APP} 的日志。`));
		finish({});
	}
}
