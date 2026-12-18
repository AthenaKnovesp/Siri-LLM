import { cachedCatalog, readVerifications } from "./model-cache.mjs";
import { EFFORTS, SPEEDS, downgraded } from "./levels.mjs";
import { applyModes, describeMode, modeRestriction } from "./modes.mjs";
import { officialModes } from "./official.mjs";

export function cacheSummary(catalog) {
	return catalog ? { count: catalog.ids.length, t: catalog.t, status: catalog.status } : { count: 0, status: "empty" };
}

export function modeContext(cfg, cache = {}, catalog = cachedCatalog(cfg, cache)) {
	const caps = catalog && Object.hasOwn(catalog.capabilities, cfg.model) ? catalog.capabilities[cfg.model] : {};
	return { catalog, caps, official: officialModes(cfg), checks: readVerifications(cfg, cache) };
}

export const supportsVision = (cfg, caps) => cfg.vision !== false && (cfg.forceVision || caps.vision !== false);
export const hasImages = messages => messages.some(message => message.parts.some(part => part.type === "image"));

// 显示名称与 HTTP 参数分别处理。只为声明其他拼写的中转改变发送值。
export function wireConfig(cfg, { caps }) {
	if (cfg.thirdParty && cfg.format !== "anthropic" && cfg.format !== "gemini") {
		if (cfg.speed === "fast" && caps.priority) return { ...cfg, wireSpeed: "priority" };
		if (cfg.speed === "standard" && caps.standard) return { ...cfg, wireSpeed: "standard" };
	}
	return cfg;
}

function preview(cfg, tools, context) {
	return describeMode(cfg, applyModes(wireConfig(cfg, context), tools ? { tools: [{}] } : {}));
}

export const matchingVerification = ({ checks }, mode) => checks.find(test => test.tools === mode.tools && test.effort === mode.effort &&
	test.speed === mode.speed && test.wireSpeed === mode.wireSpeed);

// 分配绘图服务不会打开当前型号的「图片生成」。普通测试可验证档位，但不能覆盖实际的工具拒绝记录。
const separateToolTest = cfg => !cfg.image?.ok || cfg.manualImage;
function levelVerification(cfg, context, mode) {
	const exact = matchingVerification(context, mode);
	return exact || !mode.tools || separateToolTest(cfg) ? exact : matchingVerification(context, { ...mode, tools: false });
}

function levelStatus(cfg, { caps, official }, last, field, value, wireSpeed) {
	const effort = field === "effort";
	if (effort && value !== "none" && cfg.format === "anthropic" && caps.adaptive === false) return "unsupported";
	const denied = effort ? caps.unsupportedEffort : caps.unsupportedSpeed;
	if (denied?.includes(value)) return "unsupported";
	// Claude 的 effort 只列出开启后的强度，是否接受 disabled 由 thinking.types 单独声明。
	const disabled = effort && value === "none" && cfg.format === "anthropic";
	const declared = caps[field]?.includes(value) || disabled && caps.canDisable;
	const documented = official[field]?.includes(value);
	if (caps[field] && !declared && !(disabled && documented) ||
		official[field] && !documented && !(disabled && declared)) return "unsupported";
	if (last?.accepted === false) return "rejected";
	// 按实际发送的组合验证。上游回执只用于展示实际档位。
	if (last?.accepted) return downgraded(field, value, effort ? last.reportedEffort : last.reportedSpeed) ? "downgraded" : "tested";
	if (declared) {
		if (!effort && cfg.thirdParty && cfg.format !== "anthropic" && cfg.format !== "gemini" &&
			((value === "fast" && !!caps.priority !== (wireSpeed === "priority")) ||
			(value === "standard" && !!caps.standard !== (wireSpeed === "standard")))) return "unknown";
		return "declared";
	}
	return documented ? "documented" : "unknown";
}

// 保存、试测、任务分配与 Siri 对同一个最终请求做判断，只有主动试测可发送待验证组合。
export function assessMode(cfg, mode, context, tools) {
	if (tools && !mode.tools) return { conflict: "高级参数禁用了绘图工具，请检查 tools 和 tool_choice。" };
	if (mode.tools && context.caps.tools === false) return { conflict: "当前模型不支持工具调用，请关闭绘图或更换模型。" };
	const restriction = modeRestriction(cfg, mode);
	if (restriction) return { conflict: restriction };
	const last = levelVerification(cfg, context, mode);
	if (last?.accepted === false) return { conflict: "上游曾拒绝此组合，本机已拦截。请调整档位、刷新模型或清除模型缓存后重测。" };
	const pending = [];
	for (const field of ["effort", "speed"]) {
		const value = mode[field];
		if (!value) continue;
		const status = levelStatus(cfg, context, last, field, value, mode.wireSpeed);
		const label = (field === "effort" ? "思考强度 " : "速度 ") + value;
		if (status === "unsupported") return { conflict: "当前模型不支持" + label + "，请调整配置。" };
		if (status === "unknown") pending.push(label);
	}
	return pending.length ? { pending: pending.join("、") + (mode.tools && separateToolTest(cfg) ? " 与绘图工具的组合待验证，请测试连接。" : " 待验证，请手动测试连接。") } : {};
}

export function checkModes(cfg, tools, context = modeContext(cfg)) {
	return assessMode(cfg, preview(cfg, tools, context), context, tools);
}

export function modeView(cfg, target, catalog, cache) {
	if (!cfg.ok) return { ok: false, error: cfg.error, cache: cacheSummary() };
	const context = modeContext(cfg, cache, catalog);
	const tools = target === "tools" || (target === "chat" && cfg.image?.ok === true);
	const mode = preview(cfg, tools, context);
	const { effort, speed } = describeMode(cfg, cfg.body || {});
	const status = (field, value) => {
		const trial = { ...cfg, [field]: value };
		const sent = preview(trial, tools, context);
		if (modeRestriction(trial, { [field]: value })) return "unsupported";
		const status = levelStatus(cfg, context, levelVerification(cfg, context, sent), field, value, sent.wireSpeed);
		if (status !== "unsupported" && sent.tools && (context.caps.tools === false ||
			field === "effort" && modeRestriction(trial, { tools: true, effort: value }))) return "toolConflict";
		return status;
	};
	const options = (field, values) => values.map(value => ({ value, status: status(field, value) }));
	return {
		ok: true, model: cfg.model, format: cfg.format, profile: cfg.profile, cache: cacheSummary(context.catalog),
		effort: options("effort", EFFORTS), speed: options("speed", cfg.authType ? ["fast"] : SPEEDS),
		preview: mode, verification: matchingVerification(context, mode), ...assessMode(cfg, mode, context, tools),
		...(effort || speed ? { defaults: { effort, speed } } : {}),
		...(catalog?.error && { warning: catalog.error }),
	};
}
