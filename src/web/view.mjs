import { isQX, accountList } from "../security/chatgpt.mjs";
import { describeAccount } from "../panel/account.mjs";
import { ARGUMENT_DEFAULTS } from "../config/argument-defaults.mjs";
import { cachedBalanceInfo, supportsBalance } from "../features/balance.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "../features/compose.mjs";
import { TIMEOUT, defaultSystemPrompt, resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { USER_AGENT } from "../core/constants.mjs";
import { CUSTOM_FIELDS, FORMATS, MAX_CUSTOM, TEMPLATES, customName, parseIds } from "../config/custom.mjs";
import { origin } from "../config/urls.mjs";
import { time } from "../core/deps.mjs";
import { describeFeatures } from "../features/features.mjs";
import { configId } from "../llm/index.mjs";
import { checkModes, modeContext, modeView, wireConfig } from "../models/mode-view.mjs";
import { EFFORTS, SPEEDS, TASKS, modeRestriction } from "../models/modes.mjs";
import { IMAGE_ONLY_PATTERN } from "../models/image-only.mjs";
import { describeEntry } from "../panel/panel.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";
import { settingsSnapshot } from "../config/settings.mjs";
import { passedConnections, readImageTests, readState } from "../core/state.mjs";
import { DEFAULT_VISION_PROMPT } from "../features/vision.mjs";
import { plain, balanceDetails, modeTarget, providerConfig, providerIds, imageConnectionId } from "./api-common.mjs";

/** 版本号：打包时由 esbuild 换成 package.json 里的值（见 bundle-options.mjs）；直接运行源码（测试、本地预览）时没有，面板里显示「开发版」 */
const VERSION = typeof __SIRI_LLM_VERSION__ === "undefined" ? "" : __SIRI_LLM_VERSION__;

/** 存密钥的那些参数：值不会出现在任何响应里 */
const SECRET_NAMES = new Set(Object.values(PROVIDERS).map(({ arg }) => `${arg}Key`));

/**
 * 给前端用的服务商清单。
 * @returns {{id:string,label:string,arg:string,model:string,format:string,relay:boolean,balance:boolean,image:{model:string}|null}[]} 服务商
 */
const describeProviders = () =>
	Object.entries(PROVIDERS).map(([id, { label, arg, model, format, image }]) => ({ id, label, arg, model, format, relay: id === "relay", balance: supportsBalance({ provider: id }), image: image ? { model: image.model } : null }));

/** 上次账号脚本生成的名称独立于当下的预览，旧版没有这项记录。 */
function describeLastAccount(record) {
	if (typeof record?.name !== "string" || !record.name.trim() || !Number.isSafeInteger(record.t) || record.t <= 0 || Number.isNaN(new Date(record.t).getTime())) return null;
	return { name: record.name, when: time("MM-dd HH:mm:ss", record.t) };
}

/**
 * 把配置的结果整理成给前端看的一小段（不含密钥）。
 * @param {object} cfg resolveConfig 的结果
 * @param {object|null} image resolveImageConfig 的结果（对话配置不完整时 cfg 里没有它，所以单独传）
 * @returns {{ok:boolean,error?:string,label?:string,model?:string,image:null|{ok:boolean,label?:string,model?:string,error?:string}}} 概况
 */
function summarize(cfg, image) {
	return {
		ok: cfg.ok,
		...(cfg.ok ? {} : { error: plain(cfg.error) }),
		label: cfg.label,
		model: cfg.model,
		image: image === null ? null : image.ok ? { ok: true, label: image.label, model: image.model } : { ok: false, error: plain(image.error) },
	};
}

/** 最近请求按功能和实际模型统计。耗时只看成功样本，HTTP 次数包含失败、重发和下载。 */
function performanceByModel(records) {
	const groups = new Map();
	for (const entry of records) {
		if (entry.pass || !entry.model) continue;
		const feature = entry.kind === "image" ? "image" : entry.feature ?? "chat";
		// 绘图记录的推理设置属于前置对话，不参与图片模型的分组。
		const { effort, speed } = (feature !== "image" && entry.metrics?.mode) || {};
		const key = JSON.stringify([feature, entry.provider, entry.model, effort, speed]);
		if (!groups.has(key)) groups.set(key, { feature, label: entry.label, model: entry.model, ...(effort && { effort }), ...(speed && { speed }), times: [], calls: 0, counted: 0 });
		const group = groups.get(key);
		if (entry.ok && Number.isFinite(entry.ms)) group.times.push(entry.ms);
		if (Number.isInteger(entry.metrics?.calls)) {
			group.calls += entry.metrics.calls;
			group.counted++;
		}
	}
	return Array.from(groups.values(), ({ times, ...group }) => {
		times.sort((a, b) => a - b);
		const n = times.length;
		return { ...group, samples: n, medianMs: n ? (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2 : null };
	});
}

export function taskPreviews(args, chat = resolveConfig(args), cache = {}) {
	const configs = new Map([[chat.provider, chat]]);
	const plainModes = new Map();
	const modes = {};
	for (const [task, prefix] of Object.entries(TASKS)) {
		const id = resolveProviderName(task !== "chat" && args[prefix + "Provider"] || args.Provider || DEFAULT_PROVIDER);
		const cfg = configs.get(id) ?? resolveConfig(args, task, { cache });
		configs.set(id, cfg);
		const target = modeTarget(args, task);
		const tools = target === "chat" && cfg.image?.ok;
		const info = !tools && plainModes.get(id) || modeView(cfg, target, undefined, cache);
		if (!tools) plainModes.set(id, info);
		modes[task] = task === "vision" && cfg.ok && !cfg.vision ? { ...info, warning: "当前模型不支持识图" } : info;
	}
	return modes;
}

/** 一次扫描计算普通和带工具的分配资格，指纹留在本机。 */
export function connectionStatus(args, state, cache = {}) {
	const connections = passedConnections(state);
	const draws = readImageTests(state);
	const testedProviders = [], toolProviders = [];
	for (const id of providerIds(args)) {
		const saved = connections.find(entry => entry.provider === id);
		if (!saved && !draws.some(entry => entry.provider === id)) continue;
		const cfg = providerConfig(args, id, cache);
		if (cfg.imageOnly === "provider") {
			const image = resolveImageConfig({ ...args, ImageProvider: id });
			if (!image.ok) continue;
			const fingerprint = imageConnectionId(image, args.Policy);
			if (draws.some(entry => entry.id === fingerprint && entry.ok && entry.provider === id)) testedProviders.push(id);
			continue;
		}
		if (!saved || !cfg.ok) continue;
		const context = cfg.effort || cfg.speed || cfg.body ? modeContext(cfg, cache) : null;
		if (saved.id !== configId(context ? wireConfig(cfg, context) : cfg, { connectionOnly: true })) continue;
		if (context) {
			const check = checkModes(cfg, false, context);
			if (check.conflict || check.pending) continue;
		}
		testedProviders.push(id);
		const check = context ? checkModes(cfg, true, context) : { conflict: modeRestriction(cfg, { tools: true }) };
		if (!check.conflict && !check.pending) toolProviders.push(id);
	}
	return { testedProviders, toolProviders };
}

/**
 * 面板需要的全部信息：当前生效的设置（密钥只标记是否填写）、服务商清单、内置提示词、运行状态。
 * @returns {object} 一份 JSON
 */
export function buildView({ saved, args } = settingsSnapshot(), cache = {}) {
	const cfg = resolveConfig(args, "chat", { cache });
	const features = describeFeatures(args);
	const state = readState();
	const values = {};
	const secrets = {};
	const describeValue = (name, value = "") => {
		if (name.endsWith("Key")) secrets[name] = args[name] ? { hint: "" } : null;
		else if (name.endsWith("URL") && !origin(args[name])) values[name] = "";
		else values[name] = args[name] ?? value;
	};
	for (const [name, value] of Object.entries(ARGUMENT_DEFAULTS)) describeValue(name, value);
	// 别名和大小写规范成面板里下拉选项的写法
	values.Provider = resolveProviderName(args.Provider || DEFAULT_PROVIDER) ?? values.Provider;
	values.ImageProvider = resolveProviderName(args.ImageProvider ?? "") ?? values.ImageProvider;
	const format = String(values.RelayFormat ?? "").toLowerCase();
	values.RelayFormat = format === "claude" ? "anthropic" : format || "openai";
	// 开关统一成 1 / 0（没填、填空都是打开）
	for (const item of features) values[item.arg] = item.enabled ? "1" : "0";
	for (const { arg, image } of Object.values(PROVIDERS)) {
		for (const field of ["Name", "Effort", "Speed"]) values[arg + field] = args[arg + field] ?? "";
		if (image) values[arg + "ImageModel"] = args[arg + "ImageModel"] ?? "";
	}
	// 自定义服务商：编号清单和每一份的设置；高级请求参数只在脚本内部使用
	const customIds = parseIds(args.CustomIds);
	values.CustomIds = customIds.join(",");
	for (const id of customIds) {
		for (const field of CUSTOM_FIELDS) {
			if (field !== "Headers" && field !== "Body") describeValue(customName(id, field));
		}
	}

	for (const name of ["ComposeProvider", "VisionProvider"]) values[name] = resolveProviderName(args[name]) ?? args[name] ?? "";
	values.RelayProfile = args.RelayProfile ?? "";
	if (isQX) {
		// API 默认型号只作占位，账号目录里选中同名型号也必须保存到草稿。
		describeValue("OpenAIModel");
		describeValue("OpenAIAuthType", "apikey");
		describeValue("OpenAIAccountId");
		describeValue("OpenAIAccountSpeed");
	}
	values.OpenAIFormat = args.OpenAIFormat || "responses";
	const balanceInfo = cfg.ok && supportsBalance(cfg) ? cachedBalanceInfo(cfg, state) : null;
	const balance = balanceInfo?.text;
	const records = Array.isArray(state.history) ? state.history : [];
	const finished = records.filter(entry => entry.ok === true && typeof entry.ms === "number");
	const total = (state.ok ?? 0) + (state.fail ?? 0);
	const stats = {
		ok: state.ok ?? 0,
		fail: state.fail ?? 0,
		passed: state.passed ?? 0,
		total,
		rate: total ? Math.round(((state.ok ?? 0) / total) * 100) : null,
		average: finished.length ? `${(finished.reduce((sum, entry) => sum + entry.ms, 0) / finished.length / 1000).toFixed(1)} 秒` : "",
	};
	return {
		ok: true,
		version: VERSION,
		...(isQX && { accounts: accountList(cache) }),
		values,
		secrets,
		saved: Object.keys(saved),
		fromArgs: ["Provider", ...SECRET_NAMES].filter(name => args[name] && !Object.hasOwn(saved, name)),
		providers: describeProviders(),
		imageOnlyPattern: IMAGE_ONLY_PATTERN.source,
		...connectionStatus(args, state, cache),
		builtin: { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT },
		limits: { timeout: TIMEOUT, custom: MAX_CUSTOM },
		defaults: { userAgent: USER_AGENT, accountText: ARGUMENT_DEFAULTS.AccountText },
		formats: FORMATS,
		modeOptions: { effort: EFFORTS, speed: SPEEDS },
		modes: taskPreviews(args, cfg, cache),
		customFields: CUSTOM_FIELDS,
		templates: TEMPLATES,
		features,
		stats,
		performance: performanceByModel(records),
		history: records.map(describeEntry),
		config: summarize(cfg, resolveImageConfig(args)),
		status: {
			balance: balance ?? null,
			balanceSupported: Boolean(balanceInfo),
			...(balanceInfo && { balanceInfo: balanceDetails(balanceInfo) }),
			accountName: describeAccount(cfg, balance, { args, state, cache }),
			lastAccount: describeLastAccount(state.lastAccount),
		},
	};
}
