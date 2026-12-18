import { EFFORTS, SPEEDS } from "../models/modes.mjs";
import { safeError } from "../security/redact.mjs";

export const count = value => Number.isSafeInteger(value) && value >= 0;
export const stamp = value => count(value) && value > 0 && value <= 8.64e15;
export const version = value => typeof value === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value);
export const fingerprint = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const shortText = value => typeof value === "string" && value.length <= 512 && !!value.trim() && !/[\0-\x1f\x7f]/.test(value);
const stages = ["input", "config", "auth", "network", "response", "image", "download", "delivery"];
const categories = [...stages, "format", "auth_timeout", "network_timeout", "script_timeout", "http", "interrupted", "truncated", "refused", "usage", "empty", "tools", "storage"];
const usage = ["inputTokens", "outputTokens", "reasoningTokens", "cachedTokens"];
const times = ["inputMs", "configMs", "authMs", "networkMs", "parseMs", "modelMs", "imageMs", "downloadMs", "deliveryMs", "localMs"];
const metrics = {
	authType: ["chatgpt", "apikey", "custom"], context: ["identity", "expired", "missing", "invalid", "storage", "photo"],
	stage: stages, category: categories, storage: ["session", "photo", "verification", "image", "test", "cache"],
};
const modes = {
	format: ["openai", "anthropic", "responses", "gemini", "azure"], finishReason: ["refused", "interrupted", "truncated"],
	effort: EFFORTS, selectedEffort: EFFORTS, reportedEffort: EFFORTS,
	speed: SPEEDS, selectedSpeed: SPEEDS, reportedSpeed: SPEEDS, wireSpeed: ["priority", "standard"],
};

function fields(raw, numbers, flags, choices) {
	const output = {};
	for (const key of numbers) if (count(raw[key])) output[key] = raw[key];
	for (const key of flags) if (typeof raw[key] === "boolean") output[key] = raw[key];
	for (const [name, values] of Object.entries(choices)) if (values.includes(raw[name])) output[name] = raw[name];
	return output;
}

// 不复制上游 usage、任意参数或历史版本写入的额外字段。
function diagnostics(data) {
	const clean = fields(data, [...times, "calls", "imageCalls", "downloadCalls", "timeout"], ["followUp", "refreshed", "policy"], metrics);
	if (version(data.version)) clean.version = data.version;
	if (shortText(data.chatModel)) clean.chatModel = safeError(data.chatModel);
	if (count(data.status) && data.status >= 100 && data.status <= 599) clean.status = data.status;
	if (data.mode && typeof data.mode === "object") clean.mode = fields(data.mode, usage, ["tools", "accepted", "invalid"], modes);
	if (data.imageUsage && typeof data.imageUsage === "object") clean.imageUsage = fields(data.imageUsage, usage, [], {});
	return clean;
}

export function readRecord(value, test = false) {
	if (!stamp(value?.t)) return;
	const { t, ok, ms, feature, kind } = value;
	const entry = { t };
	if (feature !== undefined) {
		if (!["chat", "compose", "vision"].includes(feature)) return;
		entry.feature = feature;
	}
	if (value.baidu === true && feature === "vision") entry.baidu = true;
	if (!test && value.pass === true && feature) {
		// 放行也执行过请求脚本，但没有模型调用指标。
		if (version(value.metrics?.version)) entry.metrics = { version: value.metrics.version };
		return { ...entry, pass: true };
	}
	if (typeof ok !== "boolean" || !count(ms)) return;
	entry.ok = ok;
	entry.ms = ms;
	if (shortText(value.provider)) entry.provider = value.provider;
	if (shortText(value.model)) entry.model = safeError(value.model);
	if (fingerprint(value.configId)) entry.configId = value.configId;
	if (typeof value.error === "string") entry.error = safeError(value.error.slice(0, 200)).slice(0, 200);
	if (test) {
		if (value.pending === true) entry.pending = true;
	} else {
		if (kind !== undefined && !["text", "image"].includes(kind)) return;
		if (kind) entry.kind = kind;
		if (count(value.chars)) entry.chars = value.chars;
		if (shortText(value.label)) entry.label = safeError(value.label);
		if (value.metrics && typeof value.metrics === "object") entry.metrics = diagnostics(value.metrics);
	}
	return entry;
}
