import { requestSecrets, safeError } from "../security/redact.mjs";
import { isQX, accountList } from "../security/chatgpt.mjs";
import { describeAccount } from "../panel/account.mjs";
import { ARGUMENT_DEFAULTS } from "../config/argument-defaults.mjs";
import { cachedBalanceInfo, supportsBalance } from "../features/balance.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "../features/compose.mjs";
import { TIMEOUT, defaultSystemPrompt, resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { USER_AGENT } from "../core/constants.mjs";
import { CUSTOM_FIELDS, FORMATS, MAX_CUSTOM, TEMPLATES, customName, parseBody, parseHeaders, parseIds, parseProviderId } from "../config/custom.mjs";
import { digest } from "../security/digest.mjs";
import { master } from "../security/vault.mjs";
import { connectionURL, origin } from "../config/urls.mjs";
import { Storage, time } from "../core/deps.mjs";
import { describeFeatures } from "../features/features.mjs";
import { configId } from "../llm/index.mjs";
import { checkModes, modeContext, modeView, supportsVision, wireConfig } from "../models/mode-view.mjs";
import { EFFORTS, SPEEDS, TASKS } from "../models/modes.mjs";
import { cachedCatalog } from "../models/model-cache.mjs";
import { IMAGE_ONLY_PATTERN, isImageOnlyModel } from "../models/image-only.mjs";
import { describeEntry } from "../panel/panel.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";
import { isSettingName } from "../config/settings-rules.mjs";
import { loadArgs, settingsSnapshot } from "../config/settings.mjs";
import { lastStorageIssue, readState } from "../core/state.mjs";
import { DEFAULT_VISION_PROMPT } from "../features/vision.mjs";
import { plain, balanceDetails, modeTarget, providerConfig, providerIds, imageConnectionId, testRevision } from "./api-common.mjs";

import { APP, VERSION } from "../core/platform.mjs";

/** 存密钥的那些参数：值不会出现在任何响应里 */
const SECRET_NAMES = new Set(Object.values(PROVIDERS).map(({ arg }) => `${arg}Key`));

/**
 * 给前端用的服务商清单。
 * @returns {{id:string,label:string,arg:string,model:string,format:string,relay:boolean,balance:boolean,image:{model:string}|null}[]} 服务商
 */
const describeProviders = () =>
	Object.entries(PROVIDERS).map(([id, { label, arg, model, format, image }]) => ({ id, label, arg, model, format, relay: id === "relay", balance: supportsBalance({ provider: id }), image: image ? { model: image.model } : null }));

/** 上次账号脚本生成的名称独立于当下的预览，旧版没有这项记录。 */
function describeLastAccount(record, secrets) {
	if (typeof record?.name !== "string" || !record.name.trim() || !Number.isSafeInteger(record.t) || record.t <= 0 || Number.isNaN(new Date(record.t).getTime())) return null;
	return { name: safeError(record.name, ...secrets), when: time("MM-dd HH:mm:ss", record.t) };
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

// 旧版历史可能含上游原文。只在确有记录时核对各配置的已知凭据，不为此读取其他会话或照片。
function historySecrets(args, ids, cache) {
	const secrets = [];
	for (const name of SECRET_NAMES) if (args[name]) secrets.push(args[name]);
	for (const id of ids) {
		const headers = args[customName(id, "Headers")], body = args[customName(id, "Body")];
		secrets.push(...requestSecrets({
			key: args[customName(id, "Key")],
			headers: headers && parseHeaders(headers).value,
			body: body && parseBody(body).value,
		}, true));
	}
	for (const a of cache.accounts ?? []) {
		for (const name of ["accessToken", "refreshToken", "idToken", "secret"]) if (typeof a[name] === "string") secrets.push(a[name]);
	}
	return secrets.filter(Boolean);
}

function historyForDisplay(history, secrets) {
	if (!secrets.length) return history;
	return history.map(item => {
		const row = { ...item };
		for (const field of ["label", "model", "error"]) {
			if (row[field]) row[field] = safeError(row[field], ...secrets);
		}
		if (row.metrics?.chatModel) row.metrics = { ...row.metrics, chatModel: safeError(row.metrics.chatModel, ...secrets) };
		return row;
	});
}

/** 最近请求按功能和实际模型统计。耗时只看成功样本，HTTP 次数包含失败、重发和下载。 */
function performanceByModel(records) {
	const groups = new Map();
	for (const entry of records) {
		if (entry.pass || !entry.model) continue;
		const feature = entry.kind === "image" ? "image" : entry.baidu ? "search" : entry.feature ?? "chat";
		// 绘图记录的推理设置属于前置对话，不参与图片模型的分组。
		const { effort, speed } = (feature !== "image" && entry.metrics?.mode) || {};
		const key = JSON.stringify([feature, entry.provider, entry.model, effort, speed]);
		if (!groups.has(key)) groups.set(key, { feature, label: entry.label, model: entry.model, ...(effort && { effort }), ...(speed && { speed }), times: [], calls: 0, counted: 0, total: 0, imageCalls: 0, downloadCalls: 0, usage: {}, failures: {} });
		const group = groups.get(key);
		group.total++;
		const { metrics } = entry;
		if (!entry.ok) {
			const category = metrics?.category || "unknown";
			group.failures[category] = (group.failures[category] ?? 0) + 1;
		}
		group.imageCalls += metrics?.imageCalls ?? 0;
		group.downloadCalls += metrics?.downloadCalls ?? 0;
		const usage = feature === "image" ? metrics?.imageUsage : metrics?.mode;
		for (const name of ["inputTokens", "outputTokens", "reasoningTokens", "cachedTokens"]) {
			const value = usage?.[name];
			if (value !== undefined) group.usage[name] = (group.usage[name] ?? 0) + value;
		}
		if (entry.ok && Number.isFinite(entry.ms)) group.times.push(entry.ms);
		if (Number.isInteger(entry.metrics?.calls)) {
			group.calls += entry.metrics.calls;
			group.counted++;
		}
	}
	return Array.from(groups.values(), ({ times, ...group }) => {
		times.sort((a, b) => a - b);
		const n = times.length;
		return { ...group, samples: n, rate: Math.round(n / group.total * 100), medianMs: n ? (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2 : null };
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
		const info = !tools && plainModes.get(id) || { ...modeView(cfg, target, undefined, cache), provider: cfg.provider, label: cfg.label };
		if (!tools) plainModes.set(id, info);
		modes[task] = task === "vision" && cfg.ok && !supportsVision(cfg, modeContext(cfg, cache).caps) ? { ...info, warning: "当前模型不支持识图" } : info;
	}
	return modes;
}

/** 只向界面提供当前草稿实际使用的服务商和型号，绝不把完整参数带回网页。 */
export function taskTargets(args, cache, modes = taskPreviews(args, resolveConfig(args, "chat", { cache }), cache)) {
	const result = {};
	for (const [id, mode] of Object.entries({ ...modes, draw: resolveImageConfig(args) })) {
		if (!mode) continue;
		const { label, provider, model, error, conflict, pending, warning } = mode;
		result[id] = { label, provider, model, issue: error || conflict || pending || warning };
	}
	return result;
}

function connectionId(cfg, context) {
	return configId(wireConfig(cfg, context), { connectionOnly: true });
}

/** 只有测试记录达到容量时才扫描已保存的配置。 */
export function savedIds(image) {
	const args = loadArgs(), cache = {}, ids = new Set();
	for (const id of providerIds(args)) {
		if (image) {
			const cfg = resolveImageConfig({ ...args, ImageProvider: id });
			if (cfg?.ok) ids.add(imageConnectionId(cfg, args.Policy));
		} else {
			const cfg = providerConfig(args, id, cache);
			if (cfg.ok) ids.add(connectionId(cfg, modeContext(cfg, cache)));
		}
	}
	return ids;
}

// 多选生成的副本只有一份目录。仅复用相同接口、凭据的图片输出声明，测试资格仍按各配置核对。
export function drawingModels(args, cache) {
	const imageProviders = {}, declaredImages = {}, sources = [], catalogs = new Map();
	const local = { ...cache, readOnly: true };
	for (const id of providerIds(args)) {
		const cfg = resolveConfig({ ...args, Provider: id }, "chat", { catalog: true, cache });
		if (!cfg.ok || cfg.authType || !["openai", "responses"].includes(cfg.format)) continue;
		const preset = PROVIDERS[cfg.builtin || id];
		if (preset && !preset.image) continue;
		const isolated = cfg.headers || cfg.userAgent || (!preset && cfg.body);
		const group = isolated ? id : JSON.stringify([cfg.builtin || (preset ? id : "relay"), cfg.baseURL, cfg.format, cfg.key]);
		const catalog = cachedCatalog(cfg, local);
		if (catalog && catalog.t > (catalogs.get(group)?.t ?? 0)) catalogs.set(group, catalog);
		const prefix = PROVIDERS[id]?.arg ?? customName(parseProviderId(id), "");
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

// 编辑器测试纯绘图别名时始终发送选中的型号，不套用旧的模块参数。
export function drawingArgs(args, id, model) {
	const prefix = PROVIDERS[id]?.arg ?? customName(parseProviderId(id), "");
	return { ...args, ImageProvider: id, [prefix + "ImageModel"]: model };
}

/** 同一组资格用于任务分配、草稿和面板提交。只接受对应指纹，不能拿草稿替代已保存配置。 */
export function connectionStatus(args, state, cache = {}) {
	const { connections = [], imageTests = [] } = state;
	const testedProviders = [], toolProviders = [], visionProviders = [], toolIssues = {};
	const { imageProviders, declaredImages } = drawingModels(args, cache);
	const addresses = {}, providerGroups = {}, groups = new Map();
	for (const id of providerIds(args)) {
		const prefix = PROVIDERS[id]?.arg ?? customName(parseProviderId(id), "");
		const url = connectionURL(args, prefix);
		// 只在本机比较连接。面板收到的分组编号来自配置 ID，不包含密钥或密钥摘要。
		if (args[prefix + "AuthType"] !== "chatgpt" && (url || args[prefix + "Key"])) {
			const headers = args[prefix + "Headers"], body = args[prefix + "Body"];
			const credentials = requestSecrets({
				key: args[prefix + "Key"] || "",
				headers: headers && parseHeaders(headers).value,
				body: body && parseBody(body).value,
			}, true);
			const group = JSON.stringify([args[prefix + "Builtin"] || (PROVIDERS[id] ? id : "relay"), url, ...credentials]);
			if (!groups.has(group)) groups.set(group, digest(id + " " + url));
			providerGroups[id] = groups.get(group);
			if (url) addresses[id] = origin(args[prefix + "URL"]).replace(/(\/\/.).*/, "$1***") + " · " + providerGroups[id].slice(0, 6);
		}
		const drawing = imageProviders[id];
		// 手动开启时，绘图和文本各自核对测试结果。仅绘图通过时不授予文本任务资格。
		if (drawing?.manual) delete imageProviders[id];
		const saved = connections.filter(entry => entry.provider === id);
		if (!saved.length && !imageTests.some(entry => entry.provider === id)) continue;
		if (drawing?.only || drawing?.manual) {
			const image = resolveImageConfig(drawingArgs(args, id, drawing.model));
			const fingerprint = image?.ok && imageConnectionId(image, args.Policy);
			if (imageTests.some(entry => entry.id === fingerprint && entry.ok && entry.provider === id)) {
				testedProviders.push(id);
				imageProviders[id] = { model: drawing.model, only: true };
			}
			if (drawing.only) continue;
		}
		if (!saved.length) continue;
		const cfg = providerConfig(args, id, cache);
		if (!cfg.ok) continue;
		const context = modeContext(cfg, cache);
		const fingerprint = connectionId(cfg, context);
		if (!saved.some(entry => entry.id === fingerprint)) continue;
		const plain = checkModes(cfg, false, context);
		if (plain.conflict || plain.pending) continue;
		if (drawing?.manual && imageProviders[id]) imageProviders[id].only = false;
		else testedProviders.push(id);
		if (supportsVision(cfg, context.caps)) visionProviders.push(id);
		const check = checkModes(cfg, true, context);
		if (check.conflict || check.pending) toolIssues[id] = check.conflict || check.pending;
		else toolProviders.push(id);
	}
	return { testedProviders, toolProviders, visionProviders, imageProviders, declaredImages, addresses, providerGroups, toolIssues };
}

/**
 * 面板需要的全部信息：当前生效的设置（密钥只标记是否填写）、服务商清单、内置提示词、运行状态。
 * @returns {object} 一份 JSON
 */
export function buildView({ saved, args } = settingsSnapshot(), cache = {}) {
	const cfg = resolveConfig(args, "chat", { cache });
	const features = describeFeatures(args);
	const state = cache.state ??= readState();
	const values = {};
	const secrets = {};
	const describeValue = (name, value = "") => {
		if (name.endsWith("Key")) secrets[name] = args[name] ? { hint: "" } : null;
		else if (name.endsWith("URL")) values[name] = "";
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
		for (const field of ["Effort", "Speed"]) values[arg + field] = args[arg + field] ?? "";
		if (image) for (const field of ["ImageModel", "DrawModel"]) describeValue(arg + field);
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
	describeValue("RelayDisplayName");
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
	const accounts = isQX && accountList(cache);
	const hidden = state.history?.length || state.lastAccount ? historySecrets(args, customIds, cache) : [];
	const records = historyForDisplay(state.history ?? [], hidden);
	const finished = records.filter(entry => entry.ok === true && typeof entry.ms === "number");
	const total = (state.ok ?? 0) + (state.fail ?? 0);
	const modes = taskPreviews(args, cfg, cache);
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
		...(isQX && { accounts }),
		values,
		secrets,
		saved: Object.keys(saved).filter(isSettingName),
		fromArgs: ["Provider", ...SECRET_NAMES].filter(name => args[name] && !Object.hasOwn(saved, name)),
		providers: describeProviders(),
		imageOnlyPattern: IMAGE_ONLY_PATTERN.source,
		...connectionStatus(args, state, cache),
		builtin: { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT },
		limits: { timeout: TIMEOUT, custom: MAX_CUSTOM },
		defaults: { userAgent: USER_AGENT, accountText: ARGUMENT_DEFAULTS.AccountText },
		formats: FORMATS,
		modeOptions: { effort: EFFORTS, speed: SPEEDS },
		modes,
		targets: taskTargets(args, cache, modes),
		testRevision: testRevision(args, cache),
		diagnostics: {
			platform: APP, requestVersion: records[0]?.metrics?.version, accountVersion: state.lastAccount?.version,
			encryptionReady: master(Storage)?.ready === true,
			accountReadFailed: !!cache.accountReadFailed, cacheFailed: !!cache.cacheFailed,
			stateFailed: !!state.readFailed, storageIssue: lastStorageIssue(),
		},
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
			lastAccount: describeLastAccount(state.lastAccount, hidden),
		},
	};
}
