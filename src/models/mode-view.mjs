import { cachedCatalog, readVerifications } from "./model-cache.mjs";
import { EFFORTS, SPEEDS, applyModes, describeMode, modelFamily, modeRestriction } from "./modes.mjs";

export function cacheSummary(catalog) {
	return catalog ? { count: catalog.ids.length, t: catalog.t, status: catalog.status } : { count: 0, status: "empty" };
}

function preview(cfg, tools) {
	const body = { ...(tools && { tools: [{}] }), ...cfg.body };
	return describeMode(cfg, applyModes(cfg, body));
}

// 缺少元数据时只限制已知协议约束。中转的未知型号仍可实测，不能据名字认定支持。
function candidate(cfg, field, value) {
	const { profile, format } = cfg;
	const name = modelFamily(cfg);
	if (field === "speed") {
		if (["deepseek", "gemini", "grok"].includes(profile)) return false;
		if (profile === "claude" && /^claude-(?:sonnet|haiku)-/.test(name)) return false;
		if (value === "ultrafast" && format !== "responses") return false;
		if (value === "ultrafast" && /^gpt-6(?:\.3-astra|-luna|\.1-terra)$/.test(name)) return false;
	} else {
		if (profile === "deepseek") return ["none", "low", "high", "max"].includes(value);
		if (profile === "grok") {
			if (/^grok-4\.[567]$/.test(name) && value === "none") return false;
			if (/^grok-4\.[35]$/.test(name) && value === "xhigh") return false;
			return !["minimal", "max"].includes(value);
		}
		if (profile === "gemini") return ["minimal", "low", "medium", "high"].includes(value) || (value === "none" && /^gemini-2\.5-/.test(name));
		if (profile === "openai" && /^gpt-6(?:[.-]|$)/.test(name)) {
			if (value === "minimal" || (value === "none" && name !== "gpt-6-luna")) return false;
		}
		if (profile === "claude" && value === "none" && /^claude-(?:sonnet|opus)-5-5/.test(name)) return false;
	}
	return true;
}

const capabilitiesFor = (catalog, model) => catalog && Object.hasOwn(catalog.capabilities, model) ? catalog.capabilities[model] : {};
const matchingVerification = (checks, mode) => checks.find(test => test.tools === mode.tools && test.effort === mode.effort && test.speed === mode.speed);

function levelStatus(cfg, caps, last, field, value) {
	// Claude 的非关闭档位会发送 thinking.type=adaptive。仅支持手动预算时不能发送该组合。
	if (field === "effort" && value !== "none" && cfg.format === "anthropic" && caps.adaptive === false) return "unsupported";
	const denied = field === "effort" ? caps.unsupportedEffort : caps.unsupportedSpeed;
	const declared = caps[field];
	if (denied?.includes(value) || (declared && !declared.includes(value)) || last?.accepted === false) return "unsupported";
	if (last && (field === "effort" ? last.reportedEffort : last.reportedSpeed) === value) return "tested";
	if (declared) return "declared";
	return candidate(cfg, field, value) ? "unknown" : "unsupported";
}

/** 保存、检测和请求前共用同一判定。只读本机，按实际工具状态检查已选择的档位。 */
export function modeConflict(cfg, mode, caps = capabilitiesFor(cachedCatalog(cfg), cfg.model), checks = readVerifications(cfg)) {
	const restriction = modeRestriction(cfg, mode);
	if (restriction) return restriction;
	const last = matchingVerification(checks, mode);
	if (last?.accepted === false) return "上游曾拒绝此组合，本机已拦截。请调整档位或" +
		(cfg.authType === "chatgpt" ? "点「选择 → 刷新模型」后重测。" : "清除模型缓存后重测。");
	if (cfg.effort && levelStatus(cfg, caps, last, "effort", cfg.effort) === "unsupported") return `当前模型不支持思考强度 ${cfg.effort}，请调整或沿用服务商原配置。`;
	if (cfg.speed && levelStatus(cfg, caps, last, "speed", cfg.speed) === "unsupported") return `当前模型不支持速度 ${cfg.speed}，请调整或沿用服务商原配置。`;
}

/** 带工具与不带工具、不同推理和速度组合的实测不能混用。 */
export function modeView(cfg, target, catalog, cache) {
	if (!cfg.ok) return { ok: false, error: cfg.error, cache: cacheSummary() };
	catalog ??= cachedCatalog(cfg, cache);
	const model = cfg.model;
	const tools = target === "tools" || (target === "chat" && cfg.image?.ok === true);
	const mode = preview(cfg, tools);
	// 「默认」沿用预设或高级 JSON。只返回可识别的档位，不暴露请求体。
	const { effort: defaultEffort, speed: defaultSpeed } = describeMode(cfg, cfg.body || {});
	const caps = capabilitiesFor(catalog, model);
	const checks = readVerifications(cfg, cache);
	const status = (field, value) => {
		const trial = { ...cfg, [field]: value };
		const sent = preview(trial, tools);
		const selection = field === "effort" ? { selectedEffort: value } : { selectedSpeed: value };
		if (modeRestriction(trial, { tools: sent.tools, ...selection })) return "unsupported";
		return levelStatus(cfg, caps, matchingVerification(checks, sent), field, value);
	};
	const options = (field, values) => values.map(value => ({ value, status: status(field, value) }));
	const effort = options("effort", EFFORTS);
	const speed = options("speed", SPEEDS);
	const conflict = (cfg.effort || cfg.speed) && modeConflict(cfg, mode, caps, checks);
	return {
		ok: true, model, format: cfg.format, profile: cfg.profile, cache: cacheSummary(catalog),
		effort, speed, preview: mode, verification: matchingVerification(checks, mode),
		...(defaultEffort || defaultSpeed ? { defaults: { effort: defaultEffort, speed: defaultSpeed } } : {}),
		...(conflict && { conflict }),
		...(catalog?.error && { warning: catalog.error }),
	};
}
