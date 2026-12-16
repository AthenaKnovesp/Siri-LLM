// 协议能表达的候选值。服务商是否支持由元数据、工具约束和实测结果决定。
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export const SPEEDS = ["standard", "fast", "ultrafast"];
export const PROFILES = ["openai", "deepseek", "grok", "gemini"];
export const TASKS = { chat: "Chat", compose: "Compose", vision: "Vision" };

export function normalizeSpeed(value) {
	if (value === "default") return "standard";
	if (value === "priority") return "fast";
	return SPEEDS.includes(value) ? value : undefined;
}

// 中转有时会给模型名加上厂商前缀。只有判断协议限制时才取末段。
export const modelFamily = cfg => cfg.model.split("/").pop().toLowerCase();

/** 识别参数格式不等于认定模型支持某个档位。任务覆盖模型时以实际请求为准。 */
export function modelProfile(cfg, manual) {
	if (cfg.format === "anthropic") return "claude";
	if (cfg.format !== "openai") return "openai";
	const brand = cfg.builtin || cfg.provider;
	if (PROFILES.includes(brand)) return brand;
	if (PROFILES.includes(manual)) return manual;
	const name = modelFamily(cfg);
	if (name.startsWith("deepseek")) return "deepseek";
	if (name.startsWith("grok")) return "grok";
	if (name.startsWith("gemini")) return "gemini";
	return "openai";
}

export function taskModes(args, task, prefix) {
	const pick = (local, global, allowed) => {
		// 旧配置没有服务商档位，继续按任务和全局设置分别取值。
		const value = args[prefix + local] || args[task + local] || args[global];
		return allowed.includes(value) ? value : undefined; // original 不继承，也不覆盖已有 JSON
	};
	return { effort: pick("Effort", "ReasoningEffort", EFFORTS), speed: pick("Speed", "Speed", SPEEDS) };
}

/** 只合并所选字段，保留 reasoning.summary、output_config.format 等独立设置。 */
const fields = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

export function applyModes(cfg, body) {
	const { effort, speed, format, profile } = cfg;
	if (format === "responses") body.store = false;
	if (effort) {
		// 部分中转已在高级 JSON 里配置这个布尔开关。只同步已存在的开关，不给其他接口新增字段。
		if (typeof body.enable_thinking === "boolean") body.enable_thinking = effort !== "none";
		if (format === "responses") {
			body.reasoning = { ...fields(body.reasoning), effort };
			delete body.reasoning_effort;
		} else if (format === "anthropic") {
			const thinking = { ...fields(body.thinking) };
			delete thinking.budget_tokens;
			const output = { ...fields(body.output_config) };
			if (effort === "none") {
				body.thinking = { type: "disabled" };
				delete output.effort;
			} else {
				body.thinking = { ...thinking, type: "adaptive" };
				output.effort = effort;
			}
			if (Object.keys(output).length) body.output_config = output;
			else delete body.output_config;
		} else if (profile === "deepseek") {
			body.thinking = { type: effort === "none" ? "disabled" : "enabled" };
			if (effort === "none") delete body.reasoning_effort;
			else body.reasoning_effort = effort;
		} else {
			body.reasoning_effort = effort;
		}
	}
	if (speed) {
		if (format === "anthropic") body.speed = speed;
		else if (cfg.authType === "chatgpt" && speed === "fast") body.service_tier = "priority";
		else body.service_tier = speed === "standard" ? "default" : speed;
	}
	return body;
}

/** 只记录可识别的枚举，不能把自定义参数原文或密钥带进诊断。 */
export function describeMode(cfg, body) {
	const claude = cfg.format === "anthropic";
	const disabled = (claude || cfg.profile === "deepseek") && body.thinking?.type === "disabled";
	const effort = disabled ? "none" : claude ? body.output_config?.effort : cfg.format === "responses" ? body.reasoning?.effort : body.reasoning_effort;
	const speed = normalizeSpeed(claude ? body.speed : body.service_tier);
	return {
		format: cfg.format,
		tools: Array.isArray(body.tools) && body.tools.length > 0,
		...(cfg.effort && { selectedEffort: cfg.effort }),
		...(cfg.speed && { selectedSpeed: cfg.speed }),
		...(EFFORTS.includes(effort) && { effort }),
		...(speed && { speed }),
	};
}

/** 仅拦截新增设置中明确不兼容的组合。老配置和手写 JSON 沿用原行为。 */
export function modeRestriction(cfg, mode) {
	const { selectedEffort: effort, selectedSpeed: speed, tools } = mode;
	if (effort) {
		const model = modelFamily(cfg);
		if (cfg.format === "anthropic" && effort === "minimal") return "Claude Messages 不支持 Minimal 思考强度。";
		if (cfg.profile === "deepseek" && tools && effort !== "none") return "DeepSeek 带绘图工具时需关闭思考，或先关闭绘图。";
		if (cfg.profile === "openai" && cfg.format === "openai" && tools && /^gpt-6(?:[.-]|$)/.test(model) && (effort !== "none" || model !== "gpt-6-luna")) {
			return "此 GPT 模型的思考设置与绘图工具冲突，请改用 Responses 接口或关闭绘图。";
		}
	}
	if (speed === "ultrafast" && cfg.format === "anthropic") return "Claude Messages 不支持 Ultrafast。";
	return "";
}
