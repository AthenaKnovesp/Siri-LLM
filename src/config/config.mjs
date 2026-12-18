import { accountScope, accountNeedsConsent, isQX } from "../security/chatgpt.mjs";
import { BLOCKED, ORIGIN_ERROR } from "../security/credentials.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "../features/compose.mjs";
import { FORMAT_IDS, customName, customProviderId, parseIds, parseProviderId, readCustom, resolveCustom } from "./custom.mjs";
import { TASKS, modelProfile, PROFILES, EFFORTS, SPEEDS } from "../models/modes.mjs";
import { cachedCatalog } from "../models/model-cache.mjs";
import { isImageOnlyModel } from "../models/image-only.mjs";
import { DEFAULT_VISION_PROMPT } from "../features/vision.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "./providers.mjs";
import { isGeminiURL, normalizeRelayURL, serviceTarget } from "./urls.mjs";

export { normalizeRelayURL };

/** 内置系统提示词的几个片段（Siri 请求本身不带提示词，人设在千问服务端） */
const PROMPT_BASE = ["你是 iPhone 上 Siri 背后的智能助手。用户用什么语言提问就用什么语言回答，直接给出结果，不要寒暄和自我介绍。", "先说结论，短句便于朗读。复杂分析、代码和长文保留必要结构。不要使用 emoji。", "写作类请求（小说、文章、文案等）直接写出完整内容，不要先反问需求。"];
const PROMPT_TRIGGER = "用户是对 Siri 说「问千问」「让千问……」「帮我问千问……」这类话来唤起你的。这只是唤起方式，请忽略这些说法，直接回答问题本身，不要说你没法向千问提问。";
const PROMPT_TIME = "回答日期、星期、时间、节日、农历之类的问题时，以系统提示最后给出的「当前时间」为准，那是用户手机上的时间。";
const PROMPT_DRAW = "仅在用户明确要求画图、生成图片、换一张图时，调用 generate_image 工具。修改时保留上次主题，在完整描述中合并新要求。只能据描述重新生成，不能直接编辑原图。";
const PROMPT_NO_DRAW = "你不能直接画图。用户要求画图时，如实说明，并给一段可以交给绘图工具的提示词。";
const PROMPT_VIDEO = "用户要求生成视频时，说明目前无法生成视频，并给一段可以交给视频工具的提示词。";
const PROMPT_IMAGE_NOTICE = "如果用户消息里出现「[图片：…]」这样的占位说明，说明你看不到图片，请如实告诉用户，不要编造图片内容。";

/**
 * 生成内置系统提示词。
 * @param {boolean} canDraw 是否配置了画图
 * @returns {string} 提示词
 */
export const defaultSystemPrompt = canDraw => [...PROMPT_BASE, PROMPT_TRIGGER, PROMPT_TIME, canDraw ? PROMPT_DRAW : PROMPT_NO_DRAW, PROMPT_VIDEO, PROMPT_IMAGE_NOTICE].join("\n");

/** QX 默认显示对话服务商和脱敏邮箱，其余平台沿用模型名。余额可用时追加。 */
export const DEFAULT_ACCOUNT_TEXT = isQX ? "{provider} · {account} · {balance}" : "{model} · {balance}";

/** 等待模型的时间（秒）：默认值与允许范围。上限要小于模块里脚本自身的超时（120 秒） */
export const TIMEOUT = { default: 60, min: 10, max: 110 };
export const requestTimeout = args => Math.min(TIMEOUT.max, Math.max(TIMEOUT.min, Number.parseInt(args.Timeout, 10) || TIMEOUT.default));

/**
 * 模块模板把每个值都包成 Key="值"，并用 & 连接。
 * 按「引号 + 下一个 &Key=」来切分，所以值里可以放 & = % + 这些字符，不会被截断。
 */
const PAIR = /(?:^|&)([A-Za-z_][A-Za-z0-9_]*)="([\s\S]*?)"(?=&[A-Za-z_][A-Za-z0-9_]*="|$)/g;

/**
 * 清理一个参数值：去掉首尾空白，剥掉最外层的一对引号
 * （Surge 可能把默认值自带的引号也带进来，变成 ""值""），未替换的 {{{占位符}}} 当作空。
 * @param {unknown} value 原始值
 * @returns {string} 清理后的字符串
 */
const clean = value => {
	const text = String(value ?? "")
		.trim()
		.replace(/^"([\s\S]*)"$/, "$1")
		.trim();
	return /^\{\{\{.*\}\}\}$/.test(text) ? "" : text;
};

/** 对象形式的参数：值清理成文字，开关的 true / false 变成 1 / 0（同 Surge 参数表里开关的写法） */
const fromObject = object => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, clean(typeof value === "boolean" ? Number(value) : value)]));

/** Stash 把参数打成 JSON 文本：{"Provider":"grok","EnableChat":true,…}；不是 JSON 对象返回 null */
function jsonObject(text) {
	if (!text.trimStart().startsWith("{")) return null;
	try {
		const value = JSON.parse(text);
		return value && typeof value === "object" && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

/**
 * 解析脚本收到的 `$argument`。
 * 为什么不用 util 的 qs.parse：它会截断含 = 的值，遇到单独的 % 还会抛错，见 src/core/deps.mjs。
 * @param {string|Record<string, unknown>|undefined} raw Surge 传来的字符串、Stash 的 JSON 文本，或 Loon 的对象形式
 * @returns {Record<string, string>} 参数名 → 值
 */
export function parseArgument(raw) {
	if (raw && typeof raw === "object") return fromObject(raw);
	const text = typeof raw === "string" ? raw : "";
	const json = jsonObject(text);
	if (json) return fromObject(json);
	const result = {};
	for (const match of text.matchAll(PAIR)) result[match[1]] = clean(match[2]);
	// 没有引号的写法（如在脚本编辑器里手动试跑）：a=1&b=2；像 JSON 又解不开的（Stash 没把参数代进去）不拆
	if (text && Object.keys(result).length === 0 && !text.trimStart().startsWith("{")) {
		for (const part of text.split("&")) {
			const index = part.indexOf("=");
			if (index > 0) result[part.slice(0, index).trim()] = clean(part.slice(index + 1));
		}
	}
	return result;
}

/** 中转的多份配置由普通自定义服务商提供，官方服务商的副本则沿用品牌预设。 */
export const DUPLICABLE_PROVIDERS = Object.keys(PROVIDERS).filter(name => name !== "relay");

/** 对话和绘图共用账号。内置副本只复用品牌预设，所有用户填写的值都从该副本读取。 */
function providerAccount(args, provider) {
	const id = parseProviderId(provider);
	const prefix = id ? customName(id, "") : PROVIDERS[provider].arg;
	const builtin = id && args[prefix + "Builtin"];
	if (id && (!builtin || !parseIds(args.CustomIds).includes(id))) return { id, prefix };
	if (builtin && !DUPLICABLE_PROVIDERS.includes(builtin)) return null;
	const preset = PROVIDERS[builtin || provider];
	const key = (args[prefix + "Key"] ?? "").replace(/^Bearer\s+/i, "");
	const label = provider === "relay" && args.RelayDisplayName?.trim() || preset.label;
	return { prefix, preset, key, identity: { provider, label, ...(builtin && { builtin }) } };
}

/** 能画图的内置服务商名称（自定义服务商另算：OpenAI 兼容和 Responses 格式的都能画图） */
export const IMAGE_PROVIDERS = Object.keys(PROVIDERS).filter(name => PROVIDERS[name].image);

/** Imagen 已从 Gemini API 下线，发过去只会 404；Google 的地址配了 imagen 模型时，直接说明该换什么 */
const imagenGone = (baseURL, model) => (isGeminiURL(baseURL) && /^(?:models\/)?imagen/i.test(model) ? "Imagen 系列已经从 Gemini API 下线，请把绘图模型（ImageModel）改成 gemini-nano-banana-3。" : "");

/**
 * 整理画图配置。画图和对话共用同一家的密钥，所以只需要再选「谁来画」和模型名。
 * @param {Record<string, string>} args 参数
 * @returns {null|{ok:true,provider:string,label:string,baseURL:string,key:string,model:string,extra:object,userAgent?:string,headers?:object}|{ok:false,error:string}} null 表示没开画图
 */
function resolveImage(args) {
	const text = key => args[key] ?? "";
	const raw = text("ImageProvider");
	if (!raw) return null;
	const name = resolveProviderName(raw);
	if (args[BLOCKED]?.has(name)) return { ok: false, error: ORIGIN_ERROR };
	const account = name && providerAccount(args, name);
	if (account?.id) return resolveCustomImage(args, account.id);
	if (!account?.preset?.image) return { ok: false, error: `ImageProvider 填得不对（${raw}）。可以填：${IMAGE_PROVIDERS.join("、")}，留空表示不画图。` };

	const { prefix, preset, key, identity } = account;
	if (text(prefix + "AuthType") === "chatgpt") return { ok: false, error: "ChatGPT 账号不支持直接绘图，请单独选择绘图配置。" };
	if (name === "relay" && !["", "openai", "responses"].includes(text("RelayFormat").toLowerCase())) {
		return { ok: false, ...identity, error: "此中转接口格式不能画图，请选择 OpenAI 兼容的绘图配置。" };
	}
	const selected = text(prefix + "Model");
	const model = isImageOnlyModel(selected) ? selected : text(prefix + "ImageModel") || text("ImageModel") || preset.image.model;
	const baseURL = name === "relay" ? normalizeRelayURL(text("RelayURL")) : preset.baseURL;
	const failed = error => ({ ok: false, error, label: identity.label });
	if (!baseURL) return failed("画图用的中转地址（RelayURL）没填，或不是以 http:// 或 https:// 开头。");
	if (!model) return failed("画图的模型名称（ImageModel）没填。");
	const gone = imagenGone(baseURL, model);
	if (gone) return failed(gone);
	if (!key && name !== "relay") return failed(`${identity.label} 的密钥（${prefix}Key）没填，画图要用它。`);
	return { ok: true, ...identity, baseURL, key, model, extra: preset.image.body?.(model) ?? {} };
}

/**
 * 用自定义服务商画图：地址、密钥、请求头用它自己的，未指定绘图模型时使用模块参数 ImageModel。
 * @param {Record<string, string>} args 参数
 * @param {string} id 自定义服务商的编号
 * @returns {{ok:true,provider:string,label:string,baseURL:string,key:string,model:string,extra:object,userAgent?:string,headers?:object}|{ok:false,error:string,label:string}} 画图配置
 */
function resolveCustomImage(args, id) {
	const profile = readCustom(args, id);
	const failed = error => ({ ok: false, error, label: profile.exists ? profile.name : "自定义服务商" });
	if (!profile.exists) return failed("画图用的自定义服务商找不到了，可能已经删掉了。请在设置面板的「模型」页重新选。");
	if (profile.headerError) return failed(profile.headerError);
	if (!["openai", "responses"].includes(profile.format)) return failed(`${profile.name} 的接口格式不能画图，画图要选 OpenAI 兼容或 OpenAI Responses 格式的服务商。`);
	const baseURL = normalizeRelayURL(profile.url);
	if (!baseURL) return failed(`${profile.name} 的地址没填，或不是以 http:// 或 https:// 开头。`);
	const model = isImageOnlyModel(profile.model) ? profile.model : (args[customName(id, "ImageModel")] || args.ImageModel || "").trim();
	if (!model) return failed("画图的模型名称（ImageModel）没填。");
	const gone = imagenGone(baseURL, model);
	if (gone) return failed(gone);
	return {
		ok: true,
		provider: customProviderId(id),
		label: profile.name,
		baseURL,
		key: profile.key,
		model,
		extra: {},
		...(profile.userAgent && { userAgent: profile.userAgent }),
		...(Object.keys(profile.headers).length > 0 && { headers: profile.headers }),
	};
}

/**
 * 只整理绘图配置，不要求对话配置完整。设置面板单独测试绘图、列出绘图模型时用。
 * @param {Record<string, string>} args 参数
 * @returns {ReturnType<typeof resolveImage>} 和 resolveConfig(args).image 一样：null 表示没开画图
 */
export const resolveImageConfig = args => resolveImage(args);

/**
 * 内置服务商的地址、格式、模型和密钥。
 * @param {object} account 内置服务商或其副本的账号设置
 * @param {(key: string) => string} text 读取参数
 * @param {boolean} catalog 只查目录时无需先选模型
 * @param {object} [cache] 同一次同步面板查询内复用账号列表
 * @returns {object} 成功时 { ok: true, provider, label, format, baseURL, key, model, vision, site, maxTokensField, thirdParty }（预设带 body 时还有 body）；失败时 { ok: false, error, issue, provider, label, model }
 */
function resolveBuiltin({ prefix, preset, key, identity }, text, catalog, cache) {
	const name = identity.builtin || identity.provider;
	const chatgpt = name === "openai" && text(prefix + "AuthType") === "chatgpt";
	const model = text(prefix + "Model") || (chatgpt ? "" : preset.model);
	const failed = (issue, error) => ({ ok: false, issue, error, ...identity, model });
	if (chatgpt) {
		const accountId = text(prefix + "AccountId");
		const accounts = cache ?? {};
		const scope = accountScope(accountId, accounts);
		if (accounts.accountError) return failed("凭据不可用", accounts.accountError);
		if (!scope && accountNeedsConsent(accountId, accounts)) return failed("需授权", "未获得 ChatGPT 套餐使用权限，请重新授权。");
		if (!scope) return failed("未登录", "请选择已登录的 ChatGPT 账号。");
		if (!model && !catalog) return failed("缺少模型", "请先选择 ChatGPT 模型。");
		return {
			ok: true, ...identity, model, authType: "chatgpt", accountId, accountScope: scope,
			key: "", format: "responses", baseURL: preset.baseURL, site: preset.site, vision: true,
		};
	}
	// GPT 主配置和副本统一默认使用 Responses。
	let format = name === "openai" && text(prefix + "Format") === "openai" ? "openai" : preset.format;
	const body = format === "responses" ? {} : preset.body?.(model) ?? {};

	let baseURL = preset.baseURL, apiVersion;
	if (name === "relay") {
		const raw = text("RelayFormat").toLowerCase() || "openai";
		format = raw === "claude" ? "anthropic" : raw;
		if (!FORMAT_IDS.includes(format)) return failed("格式有误", "RelayFormat 只能填 " + FORMAT_IDS.join("、") + "。");
		const target = serviceTarget(text("RelayURL"), format);
		if (!target?.baseURL) return failed("地址有误", "中转地址（RelayURL）没填，或不是以 http:// 或 https:// 开头。");
		({ baseURL, apiVersion } = target);
		if (format === "azure" && !model) return failed("缺少部署名", "中转的部署名没填。");
	}
	if (!model) return failed("缺少模型", `${identity.label} 的模型名称（${prefix}Model）没填。`);
	// 自己部署的中转可能不需要密钥，只有官方服务商必须填
	if (!key && name !== "relay") return failed("缺少密钥", `${identity.label} 的密钥（${prefix}Key）没填。`);
	return {
		ok: true,
		...identity,
		format,
		baseURL,
		...(apiVersion && { apiVersion }),
		key,
		model,
		vision: preset.vision && !preset.textOnly?.test(model),
		site: name === "relay" ? (/^https?:\/\/[^/]+/i.exec(baseURL)?.[0] ?? "") : preset.site,
		maxTokensField: preset.maxTokensField,
		thirdParty: preset.thirdParty === true,
		...(Object.keys(body).length > 0 && { body }),
	};
}

export const providerIds = args => [...Object.keys(PROVIDERS), ...parseIds(args.CustomIds).map(customProviderId)];

// 多选生成的副本只有一份目录。仅复用相同接口、凭据的图片输出声明，测试资格仍按各配置核对。
export function drawingModels(args, cache) {
	const imageProviders = {}, declaredImages = {}, sources = [], catalogs = new Map();
	const local = { ...cache, readOnly: true };
	for (const id of providerIds(args)) {
		const account = providerAccount(args, id);
		if (!account || args[BLOCKED]?.has(id) || account.preset && !account.preset.image || args[account.prefix + "AuthType"] === "chatgpt") continue;
		const cfg = account.id ? resolveCustom(args, account.id) : resolveBuiltin(account, key => args[key] ?? "", true, cache);
		if (!cfg.ok || !["openai", "responses"].includes(cfg.format)) continue;
		const { prefix, preset } = account;
		const isolated = cfg.headers || cfg.userAgent || (!preset && cfg.body);
		const group = isolated ? id : JSON.stringify([cfg.builtin || (preset ? id : "relay"), cfg.baseURL, cfg.format, cfg.key]);
		const catalog = cachedCatalog(cfg, local);
		if (catalog && catalog.t > (catalogs.get(group)?.t ?? 0)) catalogs.set(group, catalog);
		const model = cfg.body?.model ? args[prefix + "Model"] : cfg.model;
		sources.push({ id, group, model, manual: args[prefix + "DrawModel"] === model });
	}
	for (const { id, group, model, manual } of sources) {
		const caps = catalogs.get(group)?.capabilities[model];
		// 手动标记只属于当前配置和型号，目录明确声明输出类型时始终以目录为准。
		if (caps?.image !== undefined) declaredImages[id] = model;
		const only = isImageOnlyModel(model) || !!caps?.imageOnly;
		if (caps?.image ?? only) imageProviders[id] = { model, only };
		else if (manual && caps?.image === undefined) imageProviders[id] = { model, manual: true };
	}
	return { imageProviders, declaredImages };
}

/**
 * 把参数整理成一份可直接用的配置。
 * @param {Record<string, string>} args parseArgument 的结果（再加上设置面板里保存的）
 * @param {string} [feature] compose 和 vision 可单独选服务商，其余使用对话设置
 * @param {{catalog?:boolean, cache?:object}} [options] 目录查询只使用连接信息，允许从纯绘图配置切回对话模型
 * @returns {object} 成功时 { ok: true, provider, label, format, baseURL, key, model, vision, site, maxTokensField, thirdParty, maxTokens, timeout, policy, system, composePrompt, visionPrompt, image, accountText }，
 *   自定义服务商还可能有 apiVersion（Azure）、userAgent、headers、body；
 *   失败时 { ok: false, error, issue?, provider?, label?, model?, imageOnly? }（imageOnly 区分整份配置和单独覆盖的模型）
 */
export function resolveConfig(args, feature = "chat", { catalog = false, cache } = {}) {
	const text = key => args[key] ?? "";
	const task = feature === "compose" || feature === "vision" ? TASKS[feature] : "";
	const provider = task && text(`${task}Provider`) ? `${task}Provider` : "Provider";
	const name = resolveProviderName(text(provider) || DEFAULT_PROVIDER);
	if (!name) return { ok: false, error: `${provider} 填得不对（${text(provider)}）。可以填：${Object.keys(PROVIDERS).join("、")}` };

	if (args[BLOCKED]?.has(name)) return { ok: false, provider: name, error: ORIGIN_ERROR };
	const account = providerAccount(args, name);
	if (!account) return { ok: false, error: "内置服务商类型不正确，请在设置面板重新选择。" };
	const base = account.id ? resolveCustom(args, account.id) : resolveBuiltin(account, text, catalog, cache);
	// 保留纯绘图配置的用途。
	const supportsImage = account.preset?.image || (account.id && ["", "openai", "responses"].includes(text(account.prefix + "Format")));
	const imageOnly = isImageOnlyModel(text(account.prefix + "Model")) ? "provider" : isImageOnlyModel(base.model) && "model";
	if (!catalog && supportsImage && imageOnly) {
		return { ok: false, imageOnly, issue: "仅限绘图", error: "此模型仅用于绘图，请为对话、写作和识图选择其他配置。", provider: name, label: base.label, model: base.model };
	}
	if (!base.ok) return base;

	const image = resolveImage(args);
	const manualImage = !catalog && image?.ok && text(account.prefix + "DrawModel") && drawingModels(args, cache).imageProviders[name]?.manual;
	const maxTokens = Number.parseInt(text("MaxTokens"), 10);
	const selectedProfile = text(account.prefix + "Profile");
	return {
		...base,
		...(manualImage && { manualImage: true }),
		profile: modelProfile(base, selectedProfile),
		...(base.thirdParty && PROFILES.includes(selectedProfile) && { selectedProfile }),
		effort: EFFORTS.find(value => value === text(account.prefix + "Effort")),
		speed: base.authType ? (text(account.prefix + "AccountSpeed") === "fast" ? "fast" : undefined)
			: SPEEDS.find(value => value === text(account.prefix + "Speed")),
		maxTokens: !base.authType && maxTokens > 0 ? maxTokens : undefined,
		timeout: requestTimeout(args),
		policy: text("Policy") || undefined,
		system: text("SystemPrompt") || defaultSystemPrompt(image?.ok === true),
		composePrompt: text("ComposePrompt") || DEFAULT_COMPOSE_PROMPT,
		visionPrompt: text("VisionPrompt") || DEFAULT_VISION_PROMPT,
		image,
		accountText: text("AccountText") || DEFAULT_ACCOUNT_TEXT,
	};
}
