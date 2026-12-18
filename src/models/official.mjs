import { PROVIDERS } from "../config/providers.mjs";
import { GEMINI_ROOT } from "../config/urls.mjs";

// 仅适用于官方 API。账号目录、中转的同名模型以及未知型号不能借用这些声明。
// 型号与协议依据见 docs/API-COMPATIBILITY.md，空数组表示不提供可设置的档位。
const basic = ["low", "medium", "high"];
const extended = [...basic, "xhigh"];
const full = [...extended, "max"];
const standard = ["standard"];
const fast = [...standard, "fast"];
const off = values => ["none", ...values];

// 仅把模型页列出的快照与对应的短名称匹配，发送时仍保留原始 ID。
const snapshots = new Set([
	"gpt-5.5-2026-04-23", "gpt-5.5-pro-2026-04-23", "gpt-5.4-2026-03-05", "gpt-5.4-pro-2026-03-05",
	"gpt-5.4-mini-2026-03-17", "gpt-5.4-nano-2026-03-17", "gpt-5.2-2025-12-11", "gpt-5.2-pro-2025-12-11",
	"gpt-5.1-2025-11-13", "gpt-5-pro-2025-10-06", "gpt-5-2025-08-07", "gpt-5-mini-2025-08-07", "gpt-5-nano-2025-08-07",
	"gpt-4.1-2025-04-14", "gpt-4.1-mini-2025-04-14", "gpt-4.1-nano-2025-04-14", "gpt-4o-mini-2024-07-18",
	"gpt-4o-2024-11-20", "gpt-4o-2024-08-06", "gpt-4o-2024-05-13",
]);

export function officialModes(cfg, model = cfg.model) {
	const nativeGemini = cfg.format === "gemini" && cfg.baseURL === GEMINI_ROOT;
	const brand = nativeGemini ? "gemini" : cfg.builtin || cfg.provider;
	const preset = PROVIDERS[brand];
	if (!nativeGemini && (cfg.authType || cfg.thirdParty || !preset || preset.thirdParty || cfg.baseURL !== preset.baseURL ||
		(cfg.format !== preset.format && !(brand === "openai" && cfg.format === "openai")))) return {};
	if (nativeGemini) model = model.replace(/^models\//, "");
	if (brand === "openai") {
		if (snapshots.has(model)) model = model.slice(0, -11);
		const ultra = cfg.format === "responses" && /^gpt-6(?:-astra|\.1-sol|\.2-(?:astra|sol))$/.test(model);
		const speed = ultra ? [...fast, "ultrafast"] : fast;
		if (/^gpt-6(?:-(?:luna|sol)|\.1-terra)$/.test(model)) return { effort: off(full), speed };
		if (/^gpt-6(?:-astra|\.1-sol|\.2-(?:astra|sol)|\.3-astra)$/.test(model)) return { effort: full, speed };
		if (/^gpt-5\.6(?:-(?:luna|sol|terra))?$/.test(model)) return { effort: off(full), speed };
		if (/^gpt-5\.(?:[245]|4-mini)$/.test(model)) return { effort: off(extended), speed };
		if (model === "gpt-5.4-nano") return { effort: off(extended), speed: standard };
		if (cfg.format === "responses" && /^gpt-5\.[245]-pro$/.test(model)) return { effort: ["medium", "high", "xhigh"], speed: standard };
		if (cfg.format === "responses" && model === "gpt-5-pro") return { effort: ["high"], speed: standard };
		if (cfg.format === "responses" && model === "gpt-5.3-codex") return { effort: extended, speed: fast };
		if (cfg.format === "responses" && model === "gpt-5.2-codex") return { effort: extended, speed: standard };
		if (model === "gpt-5.1") return { effort: off(basic), speed };
		if (/^gpt-5(?:-mini|-nano)?$/.test(model)) return { effort: ["minimal", ...basic], speed: standard };
		if (/^gpt-4(?:o|\.1)(?:-mini)?$/.test(model)) return { effort: [], speed };
		if (model === "gpt-4.1-nano") return { effort: [], speed: standard };
	}
	if (brand === "claude") {
		if (/^claude-(?:(?:fable|mythos)-5-2|opus-5-5)$/.test(model)) return { effort: full, speed: fast };
		if (model === "claude-opus-5") return { effort: off(full), speed: fast };
		if (/^claude-(?:(?:fable|mythos)-5(?:-1)?|sonnet-5-5)$/.test(model)) return { effort: full, speed: standard };
		if (/^claude-(?:haiku-5-5|opus-4-[78]|sonnet-5)$/.test(model)) return { effort: off(full), speed: standard };
		if (/^claude-(?:opus|sonnet)-4-6$/.test(model)) return { effort: off([...basic, "max"]), speed: standard };
		if (model === "claude-mythos-preview") return { effort: [...basic, "max"], speed: standard };
		if (/^claude-(?:opus-4-5(?:-20251101)?|haiku-4-5(?:-20251001)?|sonnet-4-5)$/.test(model)) return { effort: ["none"], speed: standard };
	}
	if (brand === "deepseek" && /^deepseek-(?:flash|v4-(?:flash(?:-vision-exp)?|pro))$/.test(model)) return { effort: ["none", "low", "high", "max"], speed: [] };
	if (brand === "grok") {
		if (/^grok-4\.3(?:-latest)?$/.test(model)) return { effort: ["none", "low", "medium"], speed: fast };
		if (/^grok-4\.5(?:-latest)?$/.test(model) || model === "grok-build-latest") return { effort: basic, speed: fast };
		if (/^grok-4\.[67](?:-latest)?$/.test(model)) return { effort: extended, speed: fast };
	}
	if (brand === "gemini") {
		if (/^gemini-4-(?:argon|carbon|neon|hydrogen)$/.test(model)) return { effort: /-(?:neon|hydrogen)$/.test(model) ? extended : basic, speed: fast };
		if (/^gemini-3(?:\.[15]-flash-lite|\.6-flash|-flash-preview)$/.test(model)) return { effort: ["minimal", ...basic], speed: fast };
		if (/^gemini-3(?:\.8-flash|\.1-pro-preview)$/.test(model)) return { effort: basic, speed: fast };
		if (model === "gemini-3-pro-preview") return { effort: ["low", "high"], speed: standard };
		if (/^gemini-2\.5-(?:flash(?:-lite)?|pro)$/.test(model)) return { effort: model.endsWith("-pro") ? basic : off(basic), speed: model.endsWith("-lite") ? fast : standard };
	}
	return {};
}
