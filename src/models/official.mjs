import { PROVIDERS } from "../config/providers.mjs";

// 仅适用于官方 API。账号目录、中转的同名模型以及未知型号不能借用这些声明。
// 型号与协议依据见 docs/API-COMPATIBILITY.md，空数组表示不提供可设置的档位。
const basic = ["low", "medium", "high"];
const extended = [...basic, "xhigh"];
const full = [...extended, "max"];
const fast = ["standard", "fast"];
const off = values => ["none", ...values];

export function officialModes(cfg, model = cfg.model) {
	const brand = cfg.builtin || cfg.provider;
	const preset = PROVIDERS[brand];
	if (cfg.authType || cfg.thirdParty || !preset || preset.thirdParty || cfg.baseURL !== preset.baseURL ||
		(cfg.format !== preset.format && !(brand === "openai" && cfg.format === "openai"))) return {};
	if (brand === "openai") {
		const ultra = cfg.format === "responses" && /^gpt-6(?:-astra|\.1-sol|\.2-(?:astra|sol))$/.test(model);
		const speed = ultra ? [...fast, "ultrafast"] : fast;
		if (/^gpt-6(?:-(?:luna|sol)|\.1-terra)$/.test(model)) return { effort: off(full), speed };
		if (/^gpt-6(?:-astra|\.1-sol|\.2-(?:astra|sol)|\.3-astra)$/.test(model)) return { effort: full, speed };
		if (/^gpt-5\.6(?:-(?:luna|sol|terra))?$/.test(model)) return { effort: off(full), speed };
		if (/^gpt-5\.(?:[245]|4-mini)$/.test(model)) return { effort: off(extended), speed };
		if (model === "gpt-5.4-nano") return { effort: off(extended) };
		if (cfg.format === "responses" && /^gpt-5\.[245]-pro$/.test(model)) return { effort: ["medium", "high", "xhigh"] };
		if (cfg.format === "responses" && model === "gpt-5-pro") return { effort: ["high"] };
		if (model === "gpt-5.1") return { effort: off(basic), speed };
		if (/^gpt-5(?:-mini|-nano)?$/.test(model)) return { effort: ["minimal", ...basic] };
		if (/^gpt-4(?:o|\.1)(?:-mini)?$/.test(model)) return { effort: [], speed };
		if (model === "gpt-4.1-nano") return { effort: [] };
	}
	if (brand === "claude") {
		if (/^claude-(?:(?:fable|mythos)-5-2|opus-5-5)$/.test(model)) return { effort: full, speed: fast };
		if (model === "claude-opus-5") return { effort: off(full), speed: fast };
		if (/^claude-(?:(?:fable|mythos)-5(?:-1)?|sonnet-5-5)$/.test(model)) return { effort: full, speed: [] };
		if (/^claude-(?:haiku-5-5|opus-4-[78]|sonnet-5)$/.test(model)) return { effort: off(full), speed: [] };
		if (/^claude-(?:opus|sonnet)-4-6$/.test(model)) return { effort: off([...basic, "max"]), speed: [] };
		if (/^claude-(?:opus|sonnet|haiku)-4-5$/.test(model)) return { effort: ["none"], speed: [] };
	}
	if (brand === "deepseek" && /^deepseek-(?:flash|v4-(?:flash|pro))$/.test(model)) return { effort: ["none", "low", "high", "max"], speed: [] };
	if (brand === "grok") {
		if (model === "grok-4.3") return { effort: ["none", "low", "medium"], speed: fast };
		if (/^grok-4\.[567]$/.test(model)) return { effort: model === "grok-4.5" ? basic : extended, speed: fast };
	}
	if (brand === "gemini") {
		if (/^gemini-4-(?:argon|carbon|neon|hydrogen)$/.test(model)) return { effort: /-(?:neon|hydrogen)$/.test(model) ? extended : basic, speed: fast };
		if (/^gemini-3(?:\.[15]-flash-lite|\.6-flash|-flash-preview)$/.test(model)) return { effort: ["minimal", ...basic], speed: fast };
		if (/^gemini-3(?:\.8-flash|\.1-pro-preview)$/.test(model)) return { effort: basic, speed: fast };
		if (model === "gemini-3-pro-preview") return { effort: ["low", "high"], speed: [] };
		if (/^gemini-2\.5-(?:flash(?:-lite)?|pro)$/.test(model)) return { effort: model.endsWith("-pro") ? basic : off(basic), speed: model.endsWith("-lite") ? fast : [] };
	}
	return {};
}
