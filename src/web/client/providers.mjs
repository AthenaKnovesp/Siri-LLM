// 自定义字段命名见 src/config/custom.mjs。
export const fieldName = (id, field) => "Custom_" + id + "_" + field;
export const idsOf = read => read("CustomIds").split(",").filter(Boolean);
export const formatInfo = (view, id) => view.formats.find(item => item.id === id) || view.formats[0];
export const canLogin = (view, p) => view.accounts && (p.builtin || p.id) === "openai";
export const keyName = item => item.arg + "Key";
export const modelName = item => item.arg + "Model";
export const speedField = p => p.oauth ? "AccountSpeed" : "Speed";

// 只在新增通用配置时提示协议。仅识别主机和路径，查询参数不参与判断。
export function protocolForURL(value) {
	let url;
	try {
		url = new URL(value);
	} catch {
		return;
	}
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) return;
	const path = url.pathname.replace(/\/+$/, "");
	if (url.hostname.endsWith(".openai.azure.com") || /\/openai\/deployments\//i.test(path)) return "azure";
	if (/\/responses$/i.test(path)) return "responses";
	if (/\/messages$/i.test(path)) return "anthropic";
	if (/\/(?:chat\/completions|openai)$/i.test(path)) return "openai";
	if (url.hostname === "generativelanguage.googleapis.com" || /\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/i.test(path)) return "gemini";
	if (url.hostname === "api.anthropic.com") return "anthropic";
	if (url.hostname === "api.openai.com") return "responses";
	return "openai";
}

// 从已生效设置或正在编辑的草稿生成同一份配置列表。
export function providerList(view, read) {
	const customItem = id => {
		const arg = fieldName(id, "");
		const builtin = read(arg + "Builtin");
		const preset = view.providers.find(item => item.id === builtin);
		const format = read(arg + "Format") || (builtin === "openai" ? "responses" : preset?.format || "openai");
		const image = preset ? preset.image : ["openai", "responses"].includes(format) ? { model: "" } : null;
		const template = read(arg + "Template");
		const relay = !builtin && template === "relay";
		const brand = preset?.label || (relay ? "中转" : view.templates.find(t => t.id === template)?.name) || formatInfo(view, format).label;
		return { id: "custom:" + id, cid: id, custom: true, builtin, relay, brand, label: brand, arg, model: preset?.model || "", format, image };
	};
	return [
		...view.providers.map(item => ({
			...item, image: item.relay && !["openai", "responses"].includes(read("RelayFormat")) ? null : item.image,
			brand: item.label, format: read(item.arg + "Format") || item.format,
		})),
		...idsOf(read).map(customItem),
	].map(p => {
		if (p.relay) {
			const brand = read(p.arg + "DisplayName").trim() || p.brand;
			return { ...p, brand, label: brand };
		}
		return canLogin(view, p) && read(p.arg + "AuthType") === "chatgpt"
			? { ...p, oauth: true, brand: "ChatGPT", format: "responses", image: null, account: view.accounts.find(a => a.id === read(p.arg + "AccountId")) }
			: p;
	});
}

export function labelConfigs(items, autoName) {
	const names = new Set();
	for (const p of items) {
		const prefix = p.brand + "\n";
		const base = autoName(p);
		p.label = base;
		for (let i = 2; names.has(prefix + p.label); i++) {
			p.suffix = " " + i;
			p.label = base + p.suffix;
		}
		names.add(prefix + p.label);
	}
	return items;
}
