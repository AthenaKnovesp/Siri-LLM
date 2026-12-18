import { DASHSCOPE_ROOT, splitServiceURL } from "../config/urls.mjs";
import { PROVIDERS } from "../config/providers.mjs";
import { EFFORTS, SPEEDS } from "./levels.mjs";

export { EFFORTS, SPEEDS };
export const PROFILES = ["openai", "deepseek", "grok", "gemini"];
export const TASKS = { chat: "Chat", compose: "Compose", vision: "Vision" };

export function normalizeSpeed(value) {
	if (value === "default") return "standard";
	if (value === "priority") return "fast";
	return SPEEDS.includes(value) ? value : undefined;
}

// 中转有时会给模型名加上厂商前缀。只有判断协议限制时才取末段。
const modelFamily = cfg => cfg.model.split("/").pop().toLowerCase();

/** 识别参数格式不等于认定模型支持某个档位。 */
export function modelProfile(cfg, manual) {
	if (cfg.format === "anthropic") return "claude";
	if (cfg.format === "gemini") return "gemini";
	if (cfg.format !== "openai") return "openai";
	const brand = cfg.builtin || cfg.provider;
	if (PROFILES.includes(brand)) return brand;
	if (PROFILES.includes(manual)) return manual;
	const name = modelFamily(cfg);
	if (/^deepseek-(?:flash|v4-(?:flash(?:-vision-exp)?|pro))$/.test(name)) return "deepseek";
	if (name.startsWith("grok")) return "grok";
	if (name.startsWith("gemini")) return "gemini";
	return "openai";
}

// 旧版把 deepseek 开头的中转都归入同一规格。未选档位时请求未变，仅沿用连接摘要中的旧名称。
export function connectionProfile(cfg) {
	if (cfg.thirdParty && cfg.format === "openai" && cfg.profile === "openai" && !cfg.selectedProfile &&
		!cfg.effort && !cfg.speed && modelFamily(cfg).startsWith("deepseek")) return "deepseek";
	return cfg.profile;
}

export function isDashScopeChat(cfg) {
	if (cfg.format !== "openai") return false;
	const [base] = splitServiceURL(cfg.baseURL);
	return base === DASHSCOPE_ROOT || base === DASHSCOPE_ROOT + "/chat/completions";
}

export const requiresStream = cfg => ["qwen3.5-122b-a10b", "qwen3.5-27b"].includes(cfg.model) && isDashScopeChat(cfg);

/** 只合并所选字段，保留 reasoning.summary、output_config.format 等独立设置。 */
const fields = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

// 高级参数只可保留任务已授权的绘图工具。校验声明后沿用内置参数结构，避免替换成本机未授权的工具。
function drawingTool(format, tool) {
	if (format === "gemini") return Array.isArray(tool?.functionDeclarations) &&
		tool.functionDeclarations.some(fn => drawingSchema(fn, fn?.parametersJsonSchema ?? fn?.parameters));
	const claude = format === "anthropic";
	if (!claude && tool?.type !== "function") return false;
	const fn = claude || format === "responses" ? tool : tool.function;
	const schema = claude ? fn?.input_schema : fn?.parameters;
	return drawingSchema(fn, schema);
}

function drawingSchema(fn, schema) {
	return fn?.name === "generate_image" && schema?.type === "object" &&
		schema.properties?.prompt?.type === "string" && schema.properties?.caption?.type === "string" &&
		Array.isArray(schema.required) && schema.required.includes("prompt");
}

// Gemini 2.5 使用 token 预算，按 Google 兼容接口的档位映射。3 及之后直接发送枚举。
const budgets = { none: 0, low: 1024, medium: 8192, high: 24576 };
const budgetModel = cfg => /^gemini-2\.5-/.test(modelFamily(cfg));

export function applyModes(cfg, initial) {
	const { effort, speed, format, profile } = cfg;
	const body = { ...initial, ...cfg.body };
	delete body.functions;
	delete body.function_call;
	const tools = cfg.body?.tools;
	if (initial.tools && (tools === undefined || Array.isArray(tools) && tools.some(tool => drawingTool(format, tool))) &&
		body.tool_choice !== "none" && body.tool_choice?.type !== "none" &&
		(format !== "gemini" || body.toolConfig?.functionCallingConfig?.mode !== "NONE")) body.tools = initial.tools;
	else {
		delete body.tools;
		if (format === "gemini") delete body.toolConfig;
		delete body.tool_choice;
		delete body.parallel_tool_calls;
	}
	if (format === "gemini") {
		if (initial.generationConfig || body.generationConfig || effort) {
			body.generationConfig = { ...initial.generationConfig, ...body.generationConfig };
		}
		if (effort) {
			const thinking = { ...body.generationConfig.thinkingConfig };
			delete thinking.thinkingBudget;
			delete thinking.thinkingLevel;
			if (effort === "none" || budgetModel(cfg) && Object.hasOwn(budgets, effort)) thinking.thinkingBudget = budgets[effort];
			else thinking.thinkingLevel = effort.toUpperCase();
			body.generationConfig.thinkingConfig = thinking;
		}
		if (speed) body.serviceTier = speed === "fast" ? "priority" : speed;
		return body;
	}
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
		else if (speed === "fast" && (cfg.authType === "chatgpt" || !cfg.thirdParty && ["gemini", "grok"].includes(profile))) body.service_tier = "priority";
		else if (!cfg.thirdParty && profile === "gemini" && speed === "standard") body.service_tier = "standard";
		else body.service_tier = cfg.wireSpeed ?? (speed === "standard" ? "default" : speed);
	}
	return body;
}

/** 只记录可识别的枚举，不能把自定义参数原文或密钥带进诊断。 */
export function describeMode(cfg, body) {
	const claude = cfg.format === "anthropic";
	const native = cfg.format === "gemini";
	const thinking = body.generationConfig?.thinkingConfig;
	const level = thinking?.thinkingLevel;
	const budget = thinking?.thinkingBudget;
	const disabled = !native && body.thinking?.type === "disabled";
	let selected = claude ? body.output_config?.effort : cfg.format === "responses" ? body.reasoning?.effort : body.reasoning_effort;
	if (native) selected = typeof level === "string" ? level.toLowerCase() : Object.keys(budgets).find(key => budgets[key] === budget);
	const effort = disabled ? "none" : selected;
	const tier = claude ? body.speed : native ? body.serviceTier : body.service_tier;
	const speed = claude && !SPEEDS.includes(tier) ? undefined : normalizeSpeed(tier);
	const gemini = cfg.profile === "gemini" && body.extra_body?.google?.thinking_config;
	// 错误协议或互相矛盾的额外字段不能绕过档位检查，也不能靠另一个字段的回执解锁。
	const invalid = (effort !== undefined && !EFFORTS.includes(effort)) || (tier !== undefined && !speed) ||
		(native && (body.service_tier !== undefined || body.thinking !== undefined ||
			tier !== undefined && !["priority", "standard"].includes(tier) ||
			level !== undefined && (typeof level !== "string" || level !== level.toUpperCase() || selected === "none" || budget !== undefined) ||
			budget !== undefined && (!Number.isSafeInteger(budget) || budget < -1 || budget > 2147483647))) ||
		(!native && (level !== undefined || budget !== undefined || body.serviceTier !== undefined)) ||
		(effort && (gemini?.thinking_level !== undefined || gemini?.thinking_budget !== undefined)) ||
		(disabled && selected !== undefined && selected !== "none") ||
		(effort && typeof body.enable_thinking === "boolean" && body.enable_thinking !== (effort !== "none")) ||
		((native || claude || cfg.format === "responses") && body.reasoning_effort !== undefined) ||
		(cfg.format !== "responses" && body.reasoning?.effort !== undefined) ||
		(!claude && body.output_config?.effort !== undefined) ||
		(claude ? body.service_tier : body.speed) !== undefined;
	return {
		format: cfg.format,
		tools: Array.isArray(body.tools) && body.tools.length > 0,
		...(cfg.effort && { selectedEffort: cfg.effort }),
		...(cfg.speed && { selectedSpeed: cfg.speed }),
		...(EFFORTS.includes(effort) && { effort }),
		...(speed && { speed }),
		...(!cfg.authType && !claude && ["priority", "standard"].includes(body.service_tier) && { wireSpeed: body.service_tier }),
		...(invalid && { invalid: true }),
	};
}

export function modeRestriction(cfg, { effort, speed, tools, invalid }) {
	if (invalid) return "额外请求参数的思考强度或速度无效，请检查配置。";
	if (cfg.body?.stream === false && requiresStream(cfg)) return "此百炼模型仅支持流式输出，请开启 stream。";
	const choice = cfg.body?.tool_choice;
	if (tools && choice && (choice === "required" || typeof choice === "object") && cfg.body.enable_thinking !== undefined &&
		(effort ? effort !== "none" : cfg.body.enable_thinking) && isDashScopeChat(cfg)) return "百炼开启思考时不能强制指定工具，请检查 tool_choice。";
	if (tools && cfg.format === "anthropic" && ["any", "tool"].includes(choice?.type) &&
		(!cfg.effort && cfg.body.thinking?.type === "enabled" || cfg.baseURL === PROVIDERS.claude.baseURL &&
		/^claude-(?:(?:opus|sonnet)-5-5|(?:fable|mythos)-5-[12])$/.test(cfg.model))) return "当前 Claude 设置不支持强制指定工具，请检查 tool_choice。";
	if (cfg.format === "anthropic" && effort === "minimal") return "Claude Messages 不支持 Minimal 思考强度。";
	if (cfg.format === "gemini" && effort && budgetModel(cfg) && !Object.hasOwn(budgets, effort)) return "Gemini 2.5 不支持此思考强度。";
	if (cfg.profile === "deepseek" && tools && effort !== "none") return "DeepSeek 带绘图工具时需关闭思考，或先关闭绘图。";
	if ((cfg.builtin || cfg.provider) === "openai" && cfg.format === "openai" && tools &&
		/^gpt-6(?:-(?:luna|sol|astra)|\.1-(?:terra|sol)|\.2-(?:sol|astra)|\.3-astra)$/.test(cfg.model) &&
		(effort !== "none" || !["gpt-6-luna", "gpt-6-sol"].includes(cfg.model))) {
		return "此 GPT 模型的思考设置与绘图工具冲突，请改用 Responses 接口或关闭绘图。";
	}
	if (speed === "ultrafast" && cfg.format !== "responses") return "此接口不支持 Ultrafast。";
	if (cfg.authType === "chatgpt" && speed && speed !== "fast") return "ChatGPT 账号仅支持默认速度或 Fast。";
}
