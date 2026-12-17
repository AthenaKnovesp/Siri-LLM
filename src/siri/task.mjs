import { secondsLeft } from "../core/budget.mjs";
import { log } from "../core/log.mjs";
import { PARAMS } from "../core/platform.mjs";
import { composeSystem, splitCompose } from "../features/compose.mjs";
import { IMAGE_TOOL, generateImage, publishImage } from "../features/image.mjs";
import { noVisionText } from "../features/vision.mjs";
import { UpstreamError, callModel, failureText, imageRejected, toolsRejected } from "../llm/index.mjs";
import { stripImages } from "./siri.mjs";

// 工具本身不代表用户同意计费。要求明确的动作，排除询问、教程和否定指令。
const START = "^(?:(?:能不能|能|可否|可以|麻烦|请|帮我|给我|为我|我要|我想要|想要|再|重新)\\s*)*";
const OBJECT = "(?:图片|图像|图画|图标|插图|头像|壁纸|插画|海报|肖像|照片|封面|贴纸|徽标|标志|logo|图(?:$|[，。！]))";
const DRAW = new RegExp(START + "(?:画(?!面|家|质|廊|展|法|笔|风|作|报|布|册|片|中|里|的|龙点睛)|绘制|绘图|作图|出图|生图|(?:生成|制作|设计|做|换|来).{0,30}" + OBJECT + ")", "i");
const ENGLISH = /^(?:(?:please|can you|could you|would you)\s+)*(?:(?:draw|paint|sketch|illustrate)\b|(?:make|design|generate|create)\b.*\b(?:image|picture|poster|photo|logo|illustration|portrait|wallpaper|avatar)\b)/i;
const SKIP = new RegExp("视频|动画|提示词|教程|怎么|如何|是什么|谁画|什么软件|多少钱|收费|付费|费用|要钱|的(?:方法|过程|步骤)|(?:不要|不需要|不用|无需|禁止|别)(?:再|帮我|给我|为我)*(?:画|绘|生图|生成|作图|出图)|\\b(?:video|prompt|how to|how much|(?:don['’]t|do not) (?:draw|paint|generate|make|create))\\b", "i");
const ASK_DRAWING = new RegExp(START + "(?:画画|画图|绘图|生图|出图|生成(?:图像|图片))\\s*(?:吗|么|嘛|[?？]|(?:需?要|能用|可以用|用|有|支持)(?:等|用|花|多长)?(?:多久|多长时间|什么|哪些|多少)|模型|工具|功能)");
const CAPABILITY = /^(?:can|could) you (?:draw|paint|generate|create)(?: (?:pictures?|images?|photos?|illustrations?))?[?.!]*$/i;
const REVISE = new RegExp(START + "(?:上一张|这张图)?(?:(?:把|将).{1,24}(?:换成|改成|改为|变成|调整|加上|去掉|移除|放大|缩小)|再来一张|换一张|换个(?:颜色|背景)|换成|改成|改为|重新生成|重做|加上|加个|加点|去掉|移除|变成|放大|缩小|(?:please )?(?:regenerate|redo|replace|add|remove|change)\\b)", "i");

function drawingRequest(messages) {
	const text = messages.at(-1).parts.map(part => part.text).join(" ").trim();
	return !!text && !SKIP.test(text) && !ASK_DRAWING.test(text) && !CAPABILITY.test(text) && (DRAW.test(text) || ENGLISH.test(text) || messages.at(-2)?.drawn && REVISE.test(text));
}

const failure = (cfg, reason, hint) => ({
	ok: false, kind: "text", error: reason,
	text: ["请求失败", `服务商：${cfg.label} · ${cfg.model}`, `原因：${reason}`, hint].filter(Boolean).join("\n"),
});

async function draw(cfg, call, reply, left, metrics) {
	const { prompt, caption } = call.arguments;
	const fail = reason => ({ ok: false, kind: "image", text: `画图失败\n绘图：${cfg.image.label} · ${cfg.image.model}\n原因：${reason}`, error: reason });
	metrics.stage = "image";
	if (typeof prompt !== "string" || !prompt.trim()) return fail("模型没有给出画图的描述。");
	if (left() < 5) {
		metrics.category = "script_timeout";
		return fail(`等待时间不够了，请在${PARAMS}里把 Timeout 调大一些。`);
	}
	try {
		const bytes = await generateImage(cfg.image, prompt.trim(), { timeout: left(), policy: cfg.policy, metrics });
		metrics.stage = "delivery";
		if (left() < 0) throw Object.assign(new UpstreamError("脚本等待超时。"), { category: "script_timeout" });
		const image = publishImage(bytes, metrics);
		delete metrics.stage;
		const revised = reply.revised;
		const text = (revised ? "根据描述重新生成。\n" : "") + (caption?.trim() || reply.text.trim() || prompt.trim());
		return { ok: true, kind: "image", text, image: { ...image, prompt } };
	} catch (error) {
		if (error.stage) metrics.stage = error.stage;
		metrics.category = error.category || (error.status ? "http" : metrics.stage === "delivery" ? "storage" : metrics.stage);
		if (error.status) metrics.status = error.status;
		return fail(error instanceof UpstreamError ? failureText(error) : "本地图片保存失败。");
	}
}

/** 普通对话、写作和识图共用协议与时间预算。写作、识图不携带工具。 */
export async function runTask(cfg, feature, messages, entered, metrics) {
	const vision = feature === "vision";
	const compose = feature === "compose";
	const left = () => secondsLeft(entered, cfg.timeout);
	if (vision && !cfg.vision) {
		metrics.stage = metrics.category = "config";
		return { ok: false, kind: "text", text: noVisionText(cfg), error: "当前模型不支持识图" };
	}
	const input = cfg.vision ? messages : stripImages(messages);
	const tools = !vision && !compose && cfg.image?.ok ? [IMAGE_TOOL] : undefined;
	const system = compose ? composeSystem(cfg.composePrompt) : vision ? cfg.visionPrompt : cfg.system;
	const options = { system, tools, deadline: entered + cfg.timeout * 1000, metrics };
	let reply;
	try {
		try {
			reply = await callModel(cfg, input, options);
		} catch (error) {
			if (cfg.authType === "chatgpt" || !tools || !toolsRejected(error) || left() < 5) throw error;
			log.warn("模型或中转不支持工具调用，改用普通对话（这样不能画图）");
			reply = await callModel(cfg, input, { ...options, tools: [] });
		}
	} catch (error) {
		const hint = imageRejected(error) ? "提示：这个模型可能不能识图，请换一个能识图的模型。" : "";
		return failure(cfg, error instanceof UpstreamError ? failureText(error) : "调用模型失败，请检查配置。", hint);
	}
	const result = compose ? splitCompose(reply.text) : { body: reply.text.trim() };
	const text = result?.body;
	if (!metrics.mode.accepted) {
		const reason = metrics.mode.finishReason;
		metrics.stage = "response";
		metrics.category = reason ?? "empty";
		if (!text) return failure(cfg, "模型没有返回内容。");
		const error = reason === "refused" ? "模型拒绝了请求。" : reason === "truncated" ? "回答被截断，仅显示已收到的部分。" : "响应中断，仅显示已收到的部分。";
		return { ok: false, kind: "text", text: reason === "refused" ? text : text + "\n\n" + error, error };
	}
	const call = reply.toolCalls.find(item => item.name === IMAGE_TOOL.name);
	if (call && tools && drawingRequest(input)) {
		reply.revised = input.at(-2)?.drawn === true;
		return draw(cfg, call, reply, left, metrics);
	}
	if (!text) {
		metrics.stage = "response";
		metrics.category = call ? "tools" : "empty";
		return failure(cfg, call ? "未收到明确的绘图要求，已停止绘图。" : "模型没有返回内容。");
	}
	return { ok: true, kind: "text", text, refinements: result.refinements };
}
