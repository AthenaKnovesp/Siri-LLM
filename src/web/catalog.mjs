import { requestSecrets } from "../security/redact.mjs";
import { resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { customName, parseProviderId } from "../config/custom.mjs";
import { failureText } from "../llm/index.mjs";
import { cacheSummary, modeView } from "../models/mode-view.mjs";
import { latestModels } from "../models/model-family.mjs";
import { getCatalog, isChatModel } from "../models/models.mjs";
import { TASKS } from "../models/modes.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";
import { readState } from "../core/state.mjs";
import { WAIT, plain, modeTarget, editorArgs, ApiError } from "./api-common.mjs";
import { testedProviders } from "./view.mjs";
import { draftArgs } from "./save.mjs";

/**
 * 列模型之前，给「必填但还没填的模型名」补一个占位。自建中转没有默认模型名，
 * 不补的话，用户想先看看有哪些模型再选，却被「模型名称没填」挡住了。
 * @param {Record<string, string>} args 参数
 * @returns {Record<string, string>} 补了占位的参数
 */
function withPlaceholderModels(args) {
	const patch = {};
	const chat = resolveProviderName(args.Provider || DEFAULT_PROVIDER);
	const customId = chat && parseProviderId(chat);
	if (customId) {
		if (!args[customName(customId, "Builtin")] && !args[customName(customId, "Model")]) patch[customName(customId, "Model")] = "-";
	} else if (chat && !PROVIDERS[chat].model && !args[`${PROVIDERS[chat].arg}Model`]) patch[`${PROVIDERS[chat].arg}Model`] = "-";
	const image = resolveProviderName(args.ImageProvider ?? "");
	if (image && !args.ImageModel) {
		const id = parseProviderId(image);
		const preset = id ? PROVIDERS[args[customName(id, "Builtin")]] : PROVIDERS[image];
		const name = id ? customName(id, "ImageModel") : preset.arg + "ImageModel";
		if (!args[name] && !preset?.image?.model) patch.ImageModel = "-";
	}
	return { ...args, ...patch };
}

/** 读草稿或本地缓存不发请求。仅主动获取能力时访问上游的模型列表。 */
export async function modelCapabilities({ values, target = "chat", editingProvider, force = false, cacheOnly = false }) {
	if (typeof target !== "string" || !Object.hasOwn(TASKS, target)) throw new ApiError("未知的任务类型。");
	if (typeof force !== "boolean" || typeof cacheOnly !== "boolean" || (force && cacheOnly)) throw new ApiError("能力刷新参数无效。");
	const args = draftArgs(values);
	const cfg = resolveConfig(editorArgs(args, editingProvider, target === "chat"), target);
	const result = catalog => ({ ...modeView(cfg, modeTarget(args, target), catalog), testedProviders: testedProviders(args, readState()) });
	if (!cfg.ok || cacheOnly || cfg.format === "azure") return result();
	try {
		const catalog = await getCatalog(cfg, { force, timeout: WAIT.models });
		return result(catalog);
	} catch (error) {
		return { ...result(), warning: failureText(error, ...requestSecrets(cfg)) };
	}
}

/** 只给模型列表标注上游声明的能力，未知的能力不按模型名推断。 */
function modelFeatures(catalog) {
	const features = {};
	for (const id of catalog.ids) {
		const caps = catalog.capabilities[id];
		if (!caps) continue;
		const names = [];
		if (caps.vision) names.push("vision");
		if (caps.thinking || caps.effort?.some(level => level !== "none")) names.push("thinking");
		if (caps.tools) names.push("tools");
		if (caps.speed?.some(level => level === "fast" || level === "ultrafast")) names.push("fast");
		if (caps.image) names.push("image");
		if (names.length) features[id] = names;
	}
	return features;
}

/**
 * 向服务商要模型列表，让面板里可以直接选。
 * @param {{values?:object,target?:"chat"|"image"|"compose"|"vision",force?:boolean,editingProvider?:string}} body values 是草稿，target 指定任务，force 表示手动刷新
 * @returns {Promise<object>} { ok, models, hidden, latest?, features?, cache, warning? } 或 { ok: false, error }。对话列表默认隐藏嵌入、语音等模型，绘图列表展示所有模型。
 */
export async function models({ values, target = "chat", force = false, editingProvider }) {
	if (!["chat", "image", "compose", "vision"].includes(target)) throw new ApiError("未知的模型类型。");
	if (typeof force !== "boolean") throw new ApiError("模型刷新参数必须是布尔值。");
	const args = editorArgs(draftArgs(values), editingProvider, target === "chat");
	if (target === "compose" || target === "vision") args.Provider = args[TASKS[target] + "Provider"] || args.Provider;
	let source;
	if (target === "image") {
		const image = resolveImageConfig(withPlaceholderModels(args));
		if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
		if (!image.ok) return { ok: false, error: plain(image.error) };
		// 画图接口是 OpenAI 风格的，列模型也用 OpenAI 的写法
		source = { ...image, format: "openai", ...(args.Policy && { policy: args.Policy }) };
	} else {
		source = resolveConfig(withPlaceholderModels(args), target);
		if (!source.ok) return { ok: false, error: plain(source.error) };
	}
	try {
		const catalog = await getCatalog(source, { force, timeout: WAIT.models });
		const all = catalog.ids;
		const features = modelFeatures(catalog);
		const latest = latestModels(all, catalog.capabilities);
		return {
			ok: true,
			models: target === "image" ? all : all.filter(isChatModel),
			hidden: target === "image" ? [] : all.filter(id => !isChatModel(id)),
			...(latest.length < all.length && { latest }),
			...(Object.keys(features).length && { features }),
			cache: cacheSummary(catalog),
			...(catalog.error && { warning: catalog.error }),
		};
	} catch (error) {
		return { ok: false, error: failureText(error, ...requestSecrets(source)) };
	}
}
