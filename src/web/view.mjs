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
import { modeView } from "../models/mode-view.mjs";
import { IMAGE_ONLY_PATTERN } from "../models/image-only.mjs";
import { EFFORTS, SPEEDS, TASKS } from "../models/modes.mjs";
import { describeEntry, describeTest } from "../panel/panel.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";
import { settingsSnapshot } from "../config/settings.mjs";
import { passedConnections, readImageTests, readState } from "../core/state.mjs";
import { matchingTest } from "../models/test-model.mjs";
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
 * @returns {{ok:boolean,error?:string,label?:string,model?:string,image:null|{ok:boolean,label?:string,model?:string,error?:string,testOk?:boolean}}} 概况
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

function taskConfigs(args, chat = resolveConfig(args)) {
	return { chat, compose: resolveConfig(args, "compose"), vision: resolveConfig(args, "vision") };
}

export function taskPreviews(args, configs = taskConfigs(args), cache = {}) {
	return Object.fromEntries(Object.entries(configs).map(([target, cfg]) => {
		const info = modeView(cfg, modeTarget(args, target), undefined, cache);
		if (target === "vision" && cfg.ok && !cfg.vision) info.warning = "当前模型不支持识图";
		return [target, info];
	}));
}

function matchesConnection(cfg, saved) {
	return cfg.ok && saved.id === configId(cfg, { connectionOnly: !saved.legacy });
}

/** 只把仍然匹配的配置编号发给面板，指纹留在本机。 */
export function testedProviders(args, state, connections = passedConnections(state), draws = readImageTests(state)) {
	return providerIds(args).filter(id => {
		const saved = connections.find(entry => entry.provider === id);
		if (!saved && !draws.some(entry => entry.provider === id)) return false;
		const cfg = providerConfig(args, id);
		if (cfg.imageOnly !== "provider") return saved && matchesConnection(cfg, saved);
		const image = resolveImageConfig({ ...args, ImageProvider: id });
		if (!image.ok) return false;
		const fingerprint = imageConnectionId(image, args.Policy);
		const result = draws.find(entry => entry.id === fingerprint);
		// 旧版的专用绘图测试保存在 connections 中。
		return result?.ok !== false && (result?.provider === id || saved?.id === fingerprint);
	});
}

/**
 * 面板需要的全部信息：当前生效的设置（密钥只标记是否填写）、服务商清单、内置提示词、运行状态。
 * @returns {object} 一份 JSON
 */
export function buildView({ saved, args } = settingsSnapshot(), cache) {
	const cfg = resolveConfig(args);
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
	for (const name of ["ComposeModel", "VisionModel", "RelayProfile", "ReasoningEffort", "Speed"]) values[name] = args[name] ?? "";
	if (isQX) {
		// API 默认型号只作占位，账号目录里选中同名型号也必须保存到草稿。
		describeValue("OpenAIModel");
		describeValue("OpenAIAuthType", "apikey");
		describeValue("OpenAIAccountId");
		describeValue("OpenAIAccountSpeed");
	}
	values.OpenAIFormat = args.OpenAIFormat || "openai";
	for (const task of Object.values(TASKS)) {
		for (const suffix of ["Effort", "Speed"]) values[task + suffix] = args[task + suffix] ?? "";
	}
	const balanceInfo = cfg.ok && supportsBalance(cfg) ? cachedBalanceInfo(cfg, state) : null;
	const balance = balanceInfo?.text;
	const test = matchingTest(cfg, state.test);
	const configs = taskConfigs(args, cfg);
	const image = resolveImageConfig(args);
	const config = summarize(cfg, image);
	const draws = readImageTests(state);
	if (image?.ok && draws.length) {
		const id = imageConnectionId(image, args.Policy);
		config.image.testOk = draws.find(entry => entry.id === id)?.ok;
	}
	const connections = passedConnections(state);
	// 同一供应商可以有不同的任务模型和档位，按实际连接核对通过记录。
	const testedTasks = Object.keys(configs).filter(task => {
		const config = configs[task];
		if (task === "vision" && !config.vision) return false;
		return connections.some(entry => entry.provider === config.provider && matchesConnection(config, entry));
	});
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
		...(isQX && { accounts: accountList() }),
		values,
		secrets,
		saved: Object.keys(saved),
		fromArgs: ["Provider", ...SECRET_NAMES].filter(name => args[name] && !Object.hasOwn(saved, name)),
		providers: describeProviders(),
		imageOnlyPattern: IMAGE_ONLY_PATTERN.source,
		testedProviders: testedProviders(args, state, connections, draws),
		builtin: { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT },
		limits: { timeout: TIMEOUT, custom: MAX_CUSTOM },
		defaults: { userAgent: USER_AGENT, accountText: ARGUMENT_DEFAULTS.AccountText },
		formats: FORMATS,
		modeOptions: { effort: EFFORTS, speed: SPEEDS },
		modes: taskPreviews(args, configs, cache),
		customFields: CUSTOM_FIELDS,
		templates: TEMPLATES,
		features,
		stats,
		performance: performanceByModel(records),
		history: records.map(describeEntry),
		config,
		status: {
			testedTasks,
			test: test ? describeTest(test) : "",
			testOk: test ? test.ok : null,
			balance: balance ?? null,
			balanceSupported: Boolean(balanceInfo),
			...(balanceInfo && { balanceInfo: balanceDetails(balanceInfo) }),
			accountName: describeAccount(cfg, balance, { args, state }),
			lastAccount: describeLastAccount(state.lastAccount),
		},
	};
}
