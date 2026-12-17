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
		let label = target?.label;
		if (profile) {
			if (profiles.some(p => p !== profile && p.label === profile.label)) label = profile.label + "（" + profile.id + "）";
			else if (profile.custom || profile.suffix) label = profile.label;
		}
		const model = [label, target?.model].filter(Boolean).join(" / ");
		lines.push(title + "　" + (model || target?.issue || "未配置"));
	}
	if (ids.includes("draw")) lines.push("\n本次包含实际图片生成。");
	if (ids.includes("chat")) lines.push("对话会依次检测普通回答和多轮追问。");
	lines.push("模型调用及绘图可能消耗额度或产生费用。");
	return lines.join("\n");
}

function chatResult(chat, context) {
	const errors = [], details = [];
	let ms;
	for (const [name, result] of [["普通对话", chat], ["多轮对话", context]]) {
		const error = result.error || result.pending;
		if (result.ms !== undefined) ms = (ms || 0) + result.ms;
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
		: await api("test", { ...options, capability: "context" });
	return context.changed ? context : chatResult(result, context);
}
