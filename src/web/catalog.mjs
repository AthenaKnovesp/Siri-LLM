import { requestSecrets } from "../security/redact.mjs";
import { resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { customName, parseProviderId } from "../config/custom.mjs";
import { isGeminiURL } from "../config/urls.mjs";
import { failureText } from "../llm/index.mjs";
import { cacheSummary, modeView } from "../models/mode-view.mjs";
import { latestModels } from "../models/model-family.mjs";
import { isImageOnlyModel } from "../models/image-only.mjs";
import { getCatalog, isChatModel } from "../models/models.mjs";
import { officialModes } from "../models/official.mjs";
import { TASKS } from "../models/modes.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";
import { readState } from "../core/state.mjs";
import { WAIT, plain, modeTarget, editorArgs, testRevision, ApiError } from "./api-common.mjs";
import { connectionStatus, taskTargets } from "./view.mjs";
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
	const cache = {};
	const cfg = resolveConfig(editorArgs(args, editingProvider, target === "chat"), target, { cache });
	const result = catalog => {
		const state = readState();
		return { ...modeView(cfg, modeTarget(args, target), catalog, cache), ...connectionStatus(args, state, cache), targets: taskTargets(args, cache), testRevision: testRevision(args, cache) };
	};
	if (!cfg.ok || cacheOnly || cfg.format === "azure") return result();
	try {
		const catalog = await getCatalog(cfg, { force, timeout: WAIT.models });
		return result(catalog);
	} catch (error) {
		return { ...result(), warning: failureText(error, ...requestSecrets(cfg)) };
	}
}

// 参考 Magpie，将 models.dev 和官方文档的常用型号资料与实时目录按 ID 合并。
// 只补充图标，不写入账号的档位声明或实测记录。
function catalogHints(id) {
	const model = id.split("/").pop().toLowerCase().replace(/-20\d\d-?\d\d-?\d\d$/, "");
	const known = /^gpt-(?:4(?:o|\.1)(?:-mini)?|5\.[12456]|5\.4-mini|5\.6-(?:luna|sol|terra)|6-(?:luna|sol|astra)|6\.1-(?:terra|sol)|6\.2-(?:sol|astra)|6\.3-astra)$/.test(model)
		|| /^claude-(?:opus-5(?:-5)?|fable-5-2)$/.test(model)
		|| /^(?:chat-latest|gpt-4\.1-nano|gpt-5(?:-mini|-nano|\.4-nano|\.[245]-pro)?|grok-4\.[3567]|deepseek-(?:flash|v4-(?:flash|pro)))$/.test(model)
		|| /^gemini-(?:2\.5-(?:flash|flash-lite|pro)|3\.[5-8]-flash|3\.[15]-flash-lite|3\.1-pro-preview|3-flash-preview|4-(?:argon|carbon|neon|hydrogen)|(?:flash|flash-lite|pro)-latest)$/.test(model)
		|| /^claude-(?:opus-4-[5-8]|sonnet-4-[56]|haiku-4-5|sonnet-5(?:-5)?|haiku-5-5|fable-5(?:-1)?)$/.test(model);
	return known ? { vision: model !== "deepseek-v4-pro", tools: true } : {};
}

// 中转常见的绘图型号只用于筛选绘图目录，不因此改变对话配置的测试方式。
const IMAGE_SERIES = /(?:^|\/)(?:chatgpt-image|imagen|flux|stable-diffusion|sdxl|seedream|nano-banana)(?:[-.][\w.-]+)?$/i;

function modelFeatures(catalog, source, drawing) {
	const chatgpt = source.authType;
	const features = {};
	for (const id of catalog.ids) {
		const caps = catalog.capabilities[id] ?? {};
		const hints = catalogHints(id);
		const official = officialModes(source, id);
		const names = [];
		if (caps.vision ?? hints.vision) names.push("vision");
		const thinking = (caps.effort ?? official.effort)?.some(level => level !== "none" && !caps.unsupportedEffort?.includes(level)
			&& (!official.effort || official.effort.includes(level))) ?? caps.thinking;
		if (thinking && !(source.format === "anthropic" && caps.adaptive === false)) names.push("thinking");
		if (caps.tools ?? hints.tools) names.push("tools");
		const fast = (caps.speed ?? official.speed)?.some(level => (level === "fast" || level === "ultrafast" && source.format === "responses" && !chatgpt)
			&& !caps.unsupportedSpeed?.includes(level) && (!official.speed || official.speed.includes(level)));
		if (fast) names.push("fast");
		const image = caps.image ?? (isImageOnlyModel(id) || drawing && IMAGE_SERIES.test(id));
		if (!chatgpt && image) names.push("image");
		if (names.length) features[id] = names;
	}
	return features;
}

// 仅给绘图候选排序，保留原始 ID 和所有可手选的旧版本。GPT Image 同版优先标准版或 Sunburst。
function imageModels(catalog, features, baseURL) {
	const gemini = isGeminiURL(baseURL);
	const ids = catalog.ids.filter(id => features[id]?.includes("image") && !(gemini && /^imagen/i.test(id)));
	const newest = new Set(latestModels(ids, catalog.capabilities));
	const ranked = ids.map(id => {
		const model = id.split("/").pop();
		const [, major = 0, minor = 0] = /^gpt-image-(\d+)(?:\.(\d+))?(?:-|$)/i.exec(model) ?? [];
		const variant = !major || /-mini\b/i.test(model) ? 0 : /-flare\b/i.test(model) ? 1 : 2;
		return { id, major, minor, variant };
	});
	ranked.sort((a, b) => b.major - a.major || b.minor - a.minor || b.variant - a.variant || newest.has(b.id) - newest.has(a.id));
	return ranked.map(item => item.id);
}

/**
 * 向服务商要模型列表，让面板里可以直接选。
 * @param {{values?:object,target?:"chat"|"image"|"compose"|"vision",force?:boolean,editingProvider?:string}} body values 是草稿，target 指定任务，force 表示手动刷新
 * @returns {Promise<object>} { ok, models, hidden, latest?, features?, imageModels?, cache, warning? } 或 { ok: false, error }。绘图目录另附按推荐顺序排列的候选。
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
		source = resolveConfig(withPlaceholderModels(args), target, { catalog: true });
		if (!source.ok) return { ok: false, error: plain(source.error) };
	}
	try {
		const catalog = await getCatalog(source, { force, timeout: WAIT.models });
		const all = source.authType ? catalog.ids.filter(id => !isImageOnlyModel(id)) : catalog.ids;
		const features = modelFeatures(catalog, source, target === "image");
		const latest = latestModels(all, catalog.capabilities);
		return {
			ok: true,
			...(catalog.labels && { labels: catalog.labels }),
			models: target === "image" || source.authType ? all : all.filter(isChatModel),
			hidden: target === "image" || source.authType ? [] : all.filter(id => !isChatModel(id)),
			...(target === "image" && { imageModels: imageModels(catalog, features, source.baseURL) }),
			...(latest.length < all.length && { latest }),
			...(Object.keys(features).length && { features }),
			cache: cacheSummary(catalog),
			...(catalog.error && { warning: catalog.error }),
		};
	} catch (error) {
		return { ok: false, error: failureText(error, ...requestSecrets(source)) };
	}
}
