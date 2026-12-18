import { checkModes } from "./mode-view.mjs";
import { saveVerification } from "./model-cache.mjs";
import { composeSystem, splitCompose } from "../features/compose.mjs";
import { parseSearchAnswer, searchLabels } from "../features/baidu.mjs";
import { IMAGE_TOOL } from "../features/image.mjs";
import { callModel, UpstreamError } from "../llm/index.mjs";

// 内置的纯红色 64×64 PNG。检测不会读取用户的照片或真实对话。
const RED = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC";
const say = (role, text) => ({ role, parts: [{ type: "text", text }] });
const SEARCH_SAMPLE = "名称：色卡\n特征：纯红色\n\n正方形。";

/** 每次仅检测用户选中的能力。工具测试只检查调用参数，绝不执行绘图。 */
async function check(cfg, capability, timeout, metrics, persistMode) {
	const ask = (messages, options) => callModel(cfg, messages, { timeout, metrics, persistMode, trial: capability === "tools", testDetails: true, ...options });
	if (capability === "tools") {
		const reply = await ask([say("user", "请调用 generate_image 画一只小企鹅。")], { tools: [IMAGE_TOOL], system: "请按要求调用绘图工具。" });
		const call = reply.toolCalls.find(item => item.name === IMAGE_TOOL.name);
		if (typeof call?.arguments?.prompt !== "string" || !call.arguments.prompt.trim()) return "未收到带绘图描述的工具调用。";
	} else if (capability === "vision") {
		if (!cfg.vision) return "当前模型配置已关闭识图。";
		const question = say("user", "只回答图片的主要颜色。");
		question.parts.unshift({ type: "image", mime: "image/png", data: RED });
		const reply = await ask([question], { system: cfg.visionPrompt });
		if (!/^(?:\u7eaf?\u7ea2\u8272?|(?:pure )?red|#ff0000)[.\u3002!\uff01]?$/i.test(reply.text.trim())) return "模型未识别出测试图片的颜色。";
		// 只验证同一次识图所需的本地卡片解析，不再次调用模型或保存照片。
		const { title, feature } = searchLabels(SEARCH_SAMPLE);
		if (title !== "色卡" || feature !== "纯红色" || parseSearchAnswer(SEARCH_SAMPLE).body !== "正方形。") return "搜索卡片解析失败。";
	} else if (capability === "compose") {
		const reply = await ask([say("user", "写一句周末问候。")], { system: composeSystem(cfg.composePrompt) });
		if (!splitCompose(reply.text, true)?.body) return "未收到正文和三条写作建议。";
	} else {
		const reply = await ask([say("user", "请记住数字 7319。"), say("assistant", "记住了。"), say("user", "只回复刚才的数字。")]);
		if (reply.text.trim() !== "7319") return "模型未复述测试对话里的数字。";
	}
}

export async function testCapability(cfg, capability, timeout, persistMode = true) {
	const start = Date.now();
	const metrics = { calls: 0 };
	let error, pending;
	try {
		error = await check(cfg, capability, timeout, metrics, persistMode);
		if (!error && !metrics.mode.accepted) error = "模型没有返回完整回答。";
		if (persistMode && capability === "tools" && !error) {
			const { mode } = metrics;
			if (mode.effort || mode.speed) {
				if (saveVerification(cfg, mode, start) === false) metrics.storage = "verification";
				pending = checkModes(cfg, true).pending;
			}
		}
	} catch (cause) {
		error = cause instanceof UpstreamError ? cause.message : "任务检测失败，请检查服务商设置。";
	}
	return { ok: !error, capability, label: cfg.label, model: cfg.model, ms: Date.now() - start, metrics, error,
		...(!error && capability === "vision" && { searchChecked: true }), ...(pending && { pending }) };
}
