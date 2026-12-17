// 自定义字段命名见 src/config/custom.mjs。
export const fieldName = (id, field) => "Custom_" + id + "_" + field;
export const idsOf = read => read("CustomIds").split(",").filter(Boolean);
export const formatInfo = (view, id) => view.formats.find(item => item.id === id) || view.formats[0];
export const canLogin = (view, p) => view.accounts && (p.builtin || p.id) === "openai";
export const keyName = item => item.arg + "Key";
export const modelName = item => item.arg + "Model";
export const speedField = p => p.oauth ? "AccountSpeed" : "Speed";

// 从已生效设置或正在编辑的草稿生成同一份配置列表。
export function providerList(view, read) {
	const customItem = id => {
		const arg = fieldName(id, "");
		const builtin = read(arg + "Builtin");
		const preset = view.providers.find(item => item.id === builtin);
		const format = read(arg + "Format") || (builtin === "openai" ? "responses" : preset?.format || "openai");
		const image = preset ? preset.image : ["openai", "responses"].includes(format) ? { model: "" } : null;
		const template = read(arg + "Template");
		const brand = preset?.label || (template === "relay" ? "中转" : view.templates.find(t => t.id === template)?.name) || formatInfo(view, format).label;
		return { id: "custom:" + id, cid: id, custom: true, builtin, brand, label: read(arg + "Name").trim() || brand, arg, model: preset?.model || "", format, image };
	};
	return [
		...view.providers.map(item => ({
			...item, image: item.relay && read("RelayFormat") !== "openai" ? null : item.image,
			brand: item.label, label: read(item.arg + "Name").trim() || item.label, format: read(item.arg + "Format") || item.format,
		})),
		...idsOf(read).map(customItem),
	].map(p => canLogin(view, p) && read(p.arg + "AuthType") === "chatgpt"
		? { ...p, oauth: true, format: "responses", image: null, account: view.accounts.find(a => a.id === read(p.arg + "AccountId")) }
		: p);
}

export function labelConfigs(items, val, autoName) {
	const names = new Set(items.map(p => val(p.arg + "Name").trim()));
	for (const p of items) {
		if (val(p.arg + "Name").trim()) continue;
		const base = autoName(p);
		p.label = base;
		for (let i = 2; names.has(p.label); i++) {
			p.suffix = " " + i;
			p.label = base + p.suffix;
		}
		names.add(p.label);
	}
	return items;
}
