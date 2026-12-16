import { describeAccount } from "./account.mjs";
import { ARGUMENTS } from "./arguments.mjs";
import { cachedBalanceInfo, getBalanceInfo, supportsBalance } from "./balance.mjs";
import { bytesToBase64 } from "./bytes.mjs";
import { testCapability } from "./capability.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "./compose.mjs";
import { TIMEOUT, defaultSystemPrompt, maskKey, resolveConfig, resolveImageConfig } from "./config.mjs";
import { USER_AGENT } from "./constants.mjs";
import { CUSTOM_FIELDS, FORMATS, MAX_CUSTOM, TEMPLATES, customName, customProviderId, parseIds, parseProviderId } from "./custom.mjs";
import { time } from "./deps.mjs";
import { describeFeatures, isEnabled } from "./features.mjs";
import { generateImage, inspectImage } from "./image.mjs";
import { configId, failureText } from "./llm.mjs";
import { cacheSummary, modeView } from "./mode-view.mjs";
import { clearModelCache } from "./model-cache.mjs";
import { latestModels } from "./model-family.mjs";
import { getCatalog, isChatModel } from "./models.mjs";
import { EFFORTS, SPEEDS, TASKS } from "./modes.mjs";
import { describeEntry, describeTest } from "./panel.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "./providers.mjs";
import { requestSecrets } from "./redact.mjs";
import { clearConversations } from "./session.mjs";
import { clearSettings, loadArgs, pruneCustom, readSettings, saveSettings } from "./settings.mjs";
import { isSettingName, normalizeValues, validateBalanceSettings } from "./settings-rules.mjs";
import { passedConnections, readState, recordTest, resetStats } from "./state.mjs";
import { matchingTest, testModel } from "./test-model.mjs";
import { DEFAULT_VISION_PROMPT } from "./vision.mjs";

/**
 * 设置面板的后端接口。每个操作是一个函数：收到一份 JSON，返回一份 JSON。
 * 面板里改了还没保存的值（草稿）会随「测试」「列出模型」一起提交，盖在已保存的设置上使用，
 * 所以可以先试、试好了再保存。密钥只进不出：接口永远不会把已保存的密钥发回面板。
 */

/** 各个操作最多等多少秒。浏览器等不到数据超过一分钟就会放弃，所以都要比 60 小 */
const WAIT = { test: 50, models: 15, draw: 55, balance: 8 };
const DRAW_PROMPT = "a baby penguin on an ice floe, flat illustration";
/** 版本号：打包时由 esbuild 换成 package.json 里的值（见 bundle-options.mjs）；直接运行源码（测试、本地预览）时没有，面板里显示「开发版」 */
const VERSION = typeof __SIRI_LLM_VERSION__ === "undefined" ? "" : __SIRI_LLM_VERSION__;

/** 请求有问题（令牌不对、内容不合规矩）。message 直接给用户看，status 是 HTTP 状态码 */
export class ApiError extends Error {
	constructor(message, status = 400, providerId, task) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.providerId = providerId;
		this.task = task;
	}

	toJSON() {
		return { ok: false, error: this.message, ...(this.providerId && { providerId: this.providerId }), ...(this.task && { task: this.task }) };
	}
}

/**
 * 配置错误的说明里带着模块参数名，如「Grok 的密钥（GrokKey）没填」。在面板里这个括号没用，去掉。
 * 括号用 Unicode 转义写，保证打包后的脚本全是 ASCII。
 * @param {string} text 错误说明
 * @returns {string} 去掉括号里参数名的说明
 */
const plain = text => text.replace(/\uff08[A-Za-z]+\uff09/g, "");

/** 每个参数的默认值（来自模块参数表） */
const DEFAULTS = Object.fromEntries(ARGUMENTS.map(({ name, value }) => [name, value]));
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

/** 保留原 balance 字符串，并补充读数来源和最后成功时间。 */
const balanceDetails = info => ({ status: info.status, failed: Boolean(info.failed), updatedAt: info.t ?? null, when: info.t ? time("MM-dd HH:mm:ss", info.t) : "" });

function taskConfigs(args, chat = resolveConfig(args)) {
	return { chat, compose: resolveConfig(args, "compose"), vision: resolveConfig(args, "vision") };
}

// 关闭 Siri 对话后，分配图片模型不再给普通连接附加绘图工具约束。
const modeTarget = (args, task) => task === "chat" && !isEnabled(args, "chat") ? "test" : task;

function taskPreviews(args, configs = taskConfigs(args)) {
	return Object.fromEntries(Object.entries(configs).map(([target, cfg]) => {
		const info = modeView(cfg, modeTarget(args, target));
		if (target === "vision" && cfg.ok && !cfg.vision) info.warning = "当前模型不支持识图";
		return [target, info];
	}));
}

function matchesConnection(cfg, saved) {
	return cfg.ok && saved.id === configId(cfg, { connectionOnly: !saved.legacy });
}

const providerIds = args => [...Object.keys(PROVIDERS), ...parseIds(args.CustomIds).map(customProviderId)];

/** 未分配给对话的配置独立测试，不带入当前对话的旧档位和绘图工具。 */
function providerConfig(args, id) {
	if (id === resolveProviderName(args.Provider || DEFAULT_PROVIDER)) return resolveConfig(args);
	return resolveConfig({ ...args, Provider: id, ChatEffort: "", ChatSpeed: "", ImageProvider: "" });
}

/** 只把仍然匹配的配置编号发给面板，指纹留在本机。 */
function testedProviders(args, state) {
	const connections = passedConnections(state);
	return providerIds(args).filter(id => {
		const saved = connections.find(entry => entry.provider === id);
		if (!saved) return false;
		return matchesConnection(providerConfig(args, id), saved);
	});
}

/**
 * 面板需要的全部信息：当前生效的设置（密钥只给遮蔽后的样子）、服务商清单、内置提示词、运行状态。
 * @returns {object} 一份 JSON
 */
export function buildView() {
	const saved = readSettings();
	const args = loadArgs(saved);
	const cfg = resolveConfig(args);
	const features = describeFeatures(args);
	const state = readState();
	const values = {};
	const secrets = {};
	for (const { name, value } of ARGUMENTS) {
		if (SECRET_NAMES.has(name)) {
			const key = (args[name] ?? "").replace(/^Bearer\s+/i, "");
			// 只给前端「有没有填」和遮住的样子；太短的密钥连遮住的样子也不给
			secrets[name] = key ? { hint: key.length > 12 ? maskKey(key) : "" } : null;
		} else {
			values[name] = args[name] ?? value;
		}
	}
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
	// 自定义服务商：编号清单和每一份的设置；密钥和上面一样，只给「有没有填」和遮住的样子
	const customIds = parseIds(args.CustomIds);
	values.CustomIds = customIds.join(",");
	for (const id of customIds) {
		for (const field of CUSTOM_FIELDS) {
			const name = customName(id, field);
			if (field === "Key") {
				const key = (args[name] ?? "").replace(/^Bearer\s+/i, "");
				secrets[name] = key ? { hint: key.length > 12 ? maskKey(key) : "" } : null;
			} else values[name] = args[name] ?? "";
		}
	}

	for (const name of ["ComposeProvider", "VisionProvider"]) values[name] = resolveProviderName(args[name]) ?? args[name] ?? "";
	for (const name of ["ComposeModel", "VisionModel", "RelayProfile", "ReasoningEffort", "Speed"]) values[name] = args[name] ?? "";
	values.OpenAIFormat = args.OpenAIFormat || "openai";
	for (const task of Object.values(TASKS)) {
		for (const suffix of ["Effort", "Speed"]) values[task + suffix] = args[task + suffix] ?? "";
	}
	const balanceInfo = cfg.ok && supportsBalance(cfg) ? cachedBalanceInfo(cfg) : null;
	const balance = balanceInfo?.text;
	const test = matchingTest(cfg, state.test);
	const configs = taskConfigs(args, cfg);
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
		values,
		secrets,
		saved: Object.keys(saved),
		fromArgs: ["Provider", ...SECRET_NAMES].filter(name => args[name] && !Object.hasOwn(saved, name)),
		providers: describeProviders(),
		testedProviders: testedProviders(args, state),
		builtin: { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT },
		limits: { timeout: TIMEOUT, custom: MAX_CUSTOM },
		defaults: { userAgent: USER_AGENT },
		formats: FORMATS,
		modeOptions: { effort: EFFORTS, speed: SPEEDS },
		modes: taskPreviews(args, configs),
		customFields: CUSTOM_FIELDS,
		templates: TEMPLATES,
		features,
		stats,
		performance: performanceByModel(records),
		history: records.map(describeEntry),
		config: summarize(cfg, resolveImageConfig(args)),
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

/**
 * 把面板里还没保存的修改盖在当前设置上，得到「现在保存会是什么样」的参数。
 * @param {unknown} values 草稿：名称 → 用户填的文字
 * @returns {Record<string, string>} 参数
 * @throws {ApiError} 草稿里有不合规矩的值时
 */
function draftArgs(values) {
	const { values: clean, errors } = normalizeValues(values ?? {});
	if (errors.length > 0) throw new ApiError(errors.map(item => item.error).join("\n"));
	const args = { ...loadArgs(), ...clean };
	validateBuiltinCopies(args);
	return args;
}

// 品牌副本沿用官方接口，只有 GPT 支持手动换格式。普通自定义服务商仍可独立选择格式。
function validateBuiltinCopies(args) {
	for (const id of parseIds(args.CustomIds)) {
		const builtin = args[customName(id, "Builtin")];
		if (!builtin) continue;
		const format = args[customName(id, "Format")];
		if (format && !(builtin === "openai" && ["openai", "responses"].includes(format))) {
			throw new ApiError("该内置服务商不支持所选接口格式，请恢复默认格式。", 400, customProviderId(id));
		}
		if (args[customName(id, "ImageModel")] && !PROVIDERS[builtin]?.image) throw new ApiError("该内置服务商不支持绘图。", 400, customProviderId(id));
	}
}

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

/** 已分配的供应商按任务校验，其他供应商按普通连接校验。旧缓存失效不应影响无关的设置。 */
function validateModes(args, previous, changed) {
	const imageId = parseProviderId(args.ImageProvider);
	if (imageId && ["ImageProvider", customName(imageId, "Builtin"), customName(imageId, "Format")].some(key => changed.has(key))) {
		const builtin = args[customName(imageId, "Builtin")];
		const format = args[customName(imageId, "Format")] || "openai";
		const supportsImage = builtin ? PROVIDERS[builtin]?.image : ["openai", "responses"].includes(format);
		if (!supportsImage) throw new ApiError("所选配置不支持绘图，请在任务分配中更换绘图供应商或选择「不画图」。", 400, args.ImageProvider, "image");
	}
	const edited = new Map();
	const track = (id, prefix) => {
		if (["Builtin", "Model", "Profile", "Format", "Key", "URL", "UserAgent", "Headers", "Body", "Effort", "Speed"].some(field => changed.has(prefix + field))) edited.set(id, prefix);
	};
	for (const [id, { arg }] of Object.entries(PROVIDERS)) track(id, arg);
	for (const id of parseIds(args.CustomIds)) track(customProviderId(id), customName(id, ""));

	const active = new Set();
	for (const [task, name] of Object.entries({ chat: "普通对话", compose: "写作", vision: "视觉智能" })) {
		const cfg = resolveConfig(args, task);
		active.add(cfg.provider);
		if (!cfg.ok || (!cfg.effort && !cfg.speed)) continue;
		const prefix = TASKS[task];
		const provider = task === "chat" ? "Provider" : prefix + "Provider";
		const fields = [provider, prefix + "Model", prefix + "Effort", prefix + "Speed", "ReasoningEffort", "Speed"];
		if (!args[provider]) fields.push("Provider");
		const target = modeTarget(args, task);
		const toolsChanged = target === "chat" && !!cfg.image?.ok !== (isEnabled(previous, "chat") && !!resolveImageConfig(previous)?.ok);
		if (!edited.has(cfg.provider) && !toolsChanged && previous[provider] === args[provider] && !fields.some(field => changed.has(field))) continue;
		const { conflict } = modeView(cfg, target);
		if (conflict) throw new ApiError(`${name}：${conflict}`, 400, cfg.provider, task);
	}
	for (const [id, prefix] of edited) {
		if (active.has(id) || (!args[prefix + "Effort"] && !args[prefix + "Speed"])) continue;
		const cfg = providerConfig(args, id);
		if (!cfg.ok || (!cfg.effort && !cfg.speed)) continue;
		const { conflict } = modeView(cfg, "test");
		if (conflict) throw new ApiError(`${cfg.label}：${conflict}`, 400, id);
	}
}

/**
 * 保存设置。
 * @param {{set?:Record<string,string>,remove?:string[]}} body set 是改过的项；remove 是要删掉的项（删掉后这一项重新用模块参数）
 * @returns {object} 保存后的面板信息
 * @throws {ApiError} 有不合规矩的值时（一项都不保存）
 */
function save({ set = {}, remove = [] }) {
	const { values, errors } = normalizeValues(set);
	if (errors.length > 0) throw new ApiError(errors.map(item => item.error).join("\n"));
	if (!Array.isArray(remove) || remove.some(name => !isSettingName(name))) throw new ApiError("要恢复的设置项不对。");
	const saved = readSettings();
	const next = { ...saved, ...values };
	for (const name of remove) delete next[name];
	pruneCustom(next);
	const args = loadArgs(next);
	validateBuiltinCopies(args);
	const issue = validateBalanceSettings(args);
	if (issue) throw new ApiError(issue);
	validateModes(args, loadArgs(saved), new Set([...Object.keys(values), ...remove]));
	saveSettings({ set: values, remove });
	return buildView();
}

/**
 * 用草稿里的设置问模型一句话，并记下结果（Surge 里的面板也会显示）。
 * @param {{values?:object,prompt?:string,capability?:string}} body values 是草稿；prompt 是要问的话，不填就问 pong
 * @returns {Promise<object>} { ok, label, model, ms, metrics, reply | error }
 */
async function test({ values, prompt, capability }) {
	if (capability !== undefined && !["vision", "compose", "context", "tools"].includes(capability)) throw new ApiError("未知的检测项目。");
	const cfg = resolveConfig(draftArgs(values), capability);
	if (!cfg.ok) return { ok: false, error: plain(cfg.error) };
	if (capability) return testCapability(cfg, capability, Math.min(cfg.timeout, WAIT.test));
	const text = typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "";
	const { reply, ...result } = await testModel(cfg, { ...(text && { text }), timeout: Math.min(cfg.timeout, WAIT.test) });
	recordTest(result);
	return { ok: result.ok, label: cfg.label, model: result.model, ms: result.ms, metrics: result.metrics, ...(result.ok ? { reply } : { error: result.error }) };
}

/** 读草稿或本地缓存不发请求。仅主动获取能力时访问上游的模型列表。 */
async function modelCapabilities({ values, target = "chat", editingProvider, force = false, cacheOnly = false }) {
	if (typeof target !== "string" || !Object.hasOwn(TASKS, target)) throw new ApiError("未知的任务类型。");
	if (typeof force !== "boolean" || typeof cacheOnly !== "boolean" || (force && cacheOnly)) throw new ApiError("能力刷新参数无效。");
	const args = draftArgs(values);
	if (editingProvider !== undefined && (target !== "chat" || !providerIds(args).includes(editingProvider))) throw new ApiError("要编辑的供应商无效。");
	const cfg = editingProvider ? providerConfig(args, editingProvider) : resolveConfig(args, target);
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
 * @param {{values?:object,target?:"chat"|"image"|"compose"|"vision",force?:boolean}} body values 是草稿，target 指定任务，force 表示手动刷新
 * @returns {Promise<object>} { ok, models, hidden, latest?, features?, cache, warning? } 或 { ok: false, error }。对话列表默认隐藏嵌入、语音等模型，绘图列表展示所有模型。
 */
async function models({ values, target = "chat", force = false }) {
	if (!["chat", "image", "compose", "vision"].includes(target)) throw new ApiError("未知的模型类型。");
	if (typeof force !== "boolean") throw new ApiError("模型刷新参数必须是布尔值。");
	const args = draftArgs(values);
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

/**
 * 用草稿里的设置画一张图（测试绘图）。
 * @param {{values?:object,prompt?:string}} body values 是草稿；prompt 是画图的描述，不填就画一只小企鹅
 * @returns {Promise<object>} { ok, label, model, ms, mime, width, height, size, b64 | error }
 */
async function draw({ values, prompt }) {
	const args = draftArgs(values);
	const image = resolveImageConfig(args);
	if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
	if (!image.ok) return { ok: false, error: plain(image.error) };
	const text = (typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "") || DRAW_PROMPT;
	const started = Date.now();
	const base = { label: image.label, model: image.model };
	try {
		const bytes = await generateImage(image, text, { timeout: WAIT.draw, ...(args.Policy && { policy: args.Policy }) });
		// 和 Siri 里画图走同样的检查，面板上能看到的才是真正能用的
		const info = inspectImage(bytes);
		return { ok: true, ...base, ms: Date.now() - started, mime: info.mime, width: info.width, height: info.height, size: bytes.length, b64: bytesToBase64(bytes) };
	} catch (error) {
		return { ok: false, ...base, ms: Date.now() - started, error: failureText(error, ...requestSecrets(image)) };
	}
}

/**
 * 自动查询共用五分钟缓存，手动刷新才忽略缓存。
 * @param {{force?:boolean}} body 是否强制刷新
 * @returns {Promise<{ok:true,balance:string|null,accountName?:string}>} balance 为 null 表示这家查不了或没查到
 */
async function balance({ force = false }) {
	if (typeof force !== "boolean") throw new ApiError("余额刷新参数必须是布尔值。");
	const args = loadArgs();
	const cfg = resolveConfig(args);
	if (!cfg.ok || !supportsBalance(cfg)) return { ok: true, balance: null };
	const info = await getBalanceInfo(cfg, { force, timeout: WAIT.balance });
	return { ok: true, balance: info.text ?? null, balanceInfo: balanceDetails(info), accountName: describeAccount(cfg, info.text, { args, state: readState() }) };
}

const ACTIONS = {
	state: () => buildView(),
	save,
	test,
	models,
	"model-capabilities": modelCapabilities,
	"clear-model-cache": () => {
		clearModelCache();
		return { ok: true, modes: taskPreviews(loadArgs()) };
	},
	draw,
	balance,
	/** 清掉面板里保存的设置，改回用模块参数（自定义服务商没有模块参数可退，保留） */
	reset: () => {
		clearSettings({ keepCustom: true });
		return buildView();
	},
	/** 清除累计次数、请求记录、账号响应和测试结果 */
	"clear-stats": () => {
		resetStats();
		return buildView();
	},
	"clear-conversations": () => {
		clearConversations();
		return { ok: true };
	},
	"clear-all": () => {
		clearConversations();
		resetStats();
		clearModelCache();
		return buildView();
	},
};

/** 面板能调用的全部操作名 */
export const ACTION_NAMES = Object.freeze(Object.keys(ACTIONS));

/**
 * 处理一次面板接口请求。
 * @param {string} action 操作名，如 save
 * @param {string|undefined} rawBody 请求体（JSON 文本）
 * @returns {Promise<object>} 响应内容（JSON）
 * @throws {ApiError} 操作不存在、请求体不是 JSON、值不合规矩时
 */
export async function handleApi(action, rawBody) {
	const handler = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
	if (!handler) throw new ApiError("没有这个操作。", 404);
	let body = {};
	if (rawBody) {
		try {
			body = JSON.parse(rawBody);
		} catch {
			throw new ApiError("提交的内容不是 JSON。");
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("提交的内容格式不对。");
	}
	return handler(body);
}
