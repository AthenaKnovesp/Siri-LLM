import { checkModes } from "./mode-view.mjs";
import { saveVerification } from "./model-cache.mjs";
import { composeSystem, splitCompose } from "../features/compose.mjs";
import { IMAGE_TOOL } from "../features/image.mjs";
import { callModel, failureText } from "../llm/index.mjs";
import { requestSecrets } from "../security/redact.mjs";

// 内置的纯红色 64×64 PNG。检测不会读取用户的照片或真实对话。
const RED = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC";
const say = (role, text) => ({ role, parts: [{ type: "text", text }] });

/** 每次仅检测用户选中的能力。工具测试只检查调用参数，绝不执行绘图。 */
async function check(cfg, capability, timeout, metrics) {
	const ask = (messages, options) => callModel(cfg, messages, { timeout, metrics, trial: capability === "tools", ...options });
	if (capability === "tools") {
		const reply = await ask([say("user", "请调用 generate_image 画一只小企鹅。")], { tools: [IMAGE_TOOL], system: "请按要求调用绘图工具。" });
		const call = reply.toolCalls.find(item => item.name === IMAGE_TOOL.name);
		if (typeof call?.arguments?.prompt !== "string" || !call.arguments.prompt.trim()) return "未收到带绘图描述的工具调用。";
	} else if (capability === "vision") {
		if (!cfg.vision) return "当前模型配置已关闭识图。";
		const question = say("user", "只回答图片的主要颜色。");
		question.parts.unshift({ type: "image", mime: "image/png", data: RED });
		const reply = await ask([question], { system: cfg.visionPrompt });
		if (!reply.text.includes("红") && !/\bred\b/i.test(reply.text)) return "模型未识别出测试图片的颜色。";
	} else if (capability === "compose") {
		const reply = await ask([say("user", "写一句周末问候。")], { system: composeSystem(cfg.composePrompt) });
		if (!splitCompose(reply.text, true)?.body) return "未收到正文和三条写作建议。";
	} else {
		const reply = await ask([say("user", "请记住数字 7319。"), say("assistant", "记住了。"), say("user", "只回复刚才的数字。")]);
		if (!reply.text.includes("7319")) return "模型未复述测试对话里的数字。";
	}
}

export async function testCapability(cfg, capability, timeout) {
	const start = Date.now();
	const metrics = { calls: 0 };
	let error, pending;
	try {
		error = await check(cfg, capability, timeout, metrics);
		if (capability === "tools" && !error) {
			const { mode } = metrics;
			if (!mode.accepted) error = "模型没有返回完整的工具调用。";
			else if (mode.effort || mode.speed) {
				saveVerification(cfg, mode);
				pending = checkModes(cfg, true).pending;
			}
		}
	} catch (cause) {
		error = failureText(cause, ...requestSecrets(cfg));
	}
	return { ok: !error, capability, label: cfg.label, model: cfg.model, ms: Date.now() - start, metrics, error, ...(pending && { pending }) };
}
