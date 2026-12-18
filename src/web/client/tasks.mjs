import { modeDiagnostics } from "./diagnostics.mjs";

export const TASKS = { "": "对话", Image: "绘图", Compose: "写作", Vision: "识图" };
export const taskId = prefix => prefix === "Image" ? "draw" : prefix.toLowerCase() || "chat";
export const CHECKS = { chat: "对话", compose: "写作格式", vision: "图片识别", draw: "实际绘图" };

export function confirmation(ids, targets, draft, profiles) {
	const lines = [draft ? "本次使用待保存的设置" : "本次使用已生效的设置"];
	for (const [prefix, title] of Object.entries(TASKS)) {
		const id = taskId(prefix);
		if (!ids.includes(id)) continue;
		const target = targets[id];
		const profile = profiles.find(p => p.id === target?.provider);
		// 绘图和自定义请求体可能指定另一型号。配置标签只用于区分同一品牌下的多份配置。
		const model = [profile?.brand || target?.label, target?.model].filter(Boolean).join(" / ");
		const distinguish = profile && profile.label !== target.model && profiles.some(p => p !== profile && p.brand === profile.brand);
		lines.push(title + "　" + (model || "未配置") + (distinguish ? "（配置 " + profile.label + "）" : ""));
	}
	if (ids.includes("draw")) lines.push("\n本次包含实际图片生成。");
	if (ids.includes("chat")) lines.push("对话会依次检测普通回答和多轮追问。");
	if (targets.chat?.checkTools && ids.includes("chat")) lines.push("同时检查绘图工具调用。");
	lines.push("模型调用及绘图可能消耗额度或产生费用。");
	return lines.join("\n");
}

function chatResult(chat, context) {
	const errors = [], details = [];
	const ms = (chat.ms || 0) + Math.max(context.ms || 0, context.tools?.ms || 0);
	for (const [name, result] of [["普通对话", chat], ["多轮对话", context], ["绘图工具调用", context.tools]]) {
		if (!result) continue;
		const error = result.error || result.pending;
		if (error) errors.push(name + "：" + error);
		if (result.metrics) details.push(name + " · " + modeDiagnostics(result.metrics));
	}
	return {
		ok: chat.ok && context.ok && !errors.length, error: errors.join("\n"), diagnostics: details.join("\n\n"),
		ms, label: chat.label || context.label, model: chat.model || context.model,
	};
}

// 同一次检测使用确认时的草稿。每次异步返回后先核对当前页面，才允许下一次调用。
export async function checkTask(id, api, options, current) {
	if (id === "draw") return api("draw", options);
	const result = await api("test", { ...options, capability: id === "chat" ? undefined : id });
	if (result.changed || !current() || id !== "chat") return result;
	const context = result.metrics?.mode?.accepted === false
		? { ok: false, metrics: { calls: 0 }, error: "参数被拒绝，未继续调用。" }
		: await api("test", { ...options, capability: "context", chatPassed: result.ok && !result.pending });
	return context.changed ? context : chatResult(result, context);
}
