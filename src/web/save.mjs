import { isQX } from "../security/chatgpt.mjs";
import { resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { customName, customProviderId, parseBody, parseCustomName, parseIds, parseProviderId } from "../config/custom.mjs";
import { normalizeRelayURL, origin } from "../config/urls.mjs";
import { TEMPLATE_NAMES } from "../config/templates.mjs";
import { isEnabled } from "../features/features.mjs";
import { checkModes, modeContext } from "../models/mode-view.mjs";
import { TASKS } from "../models/modes.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";
import { loadArgs, persistSettings, settingsSnapshot } from "../config/settings.mjs";
import { BLOCKED, ORIGIN_ERROR } from "../security/credentials.mjs";
import { isSettingName, normalizeValues, validateBalanceSettings } from "../config/settings-rules.mjs";
import { modeTarget, providerConfig, providerIds, ApiError } from "./api-common.mjs";
import { buildView } from "./view.mjs";

// From 仅用于草稿。已保存的地址和凭据在本机复制，前端不能指定跨站目标或覆盖已有配置。
function panelValues(raw, remove = []) {
	const input = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : raw;
	const copies = [];
	for (const name of Object.keys(input ?? {})) {
		const match = /^Custom_([a-z0-9]{3,12})_From$/.exec(name);
		if (!match) continue;
		copies.push([match[1], input[name]]);
		delete input[name];
	}
	const { values, errors } = normalizeValues(input, input?.RelayURL && loadArgs().RelayFormat);
	if (errors.length) {
		const { name } = errors[0];
		const custom = parseCustomName(name);
		const provider = custom ? customProviderId(custom.id) : Object.keys(PROVIDERS).find(id => name.startsWith(PROVIDERS[id].arg));
		throw new ApiError(errors.map(item => item.error).join("\n"), 400, provider);
	}
	if (!copies.length) return values;
	const saved = loadArgs(), sources = providerIds(saved), ids = parseIds(values.CustomIds);
	for (const [id, from] of copies) {
		const to = customName(id, "");
		if (!ids.includes(id) || sources.includes(customProviderId(id)) || !sources.includes(from) || remove.some(name => name.startsWith(to))) {
			throw new ApiError("无效的供应商连接。");
		}
		const prefix = PROVIDERS[from]?.arg ?? customName(parseProviderId(from), "");
		const builtin = PROVIDERS[from] && from !== "relay" ? from : saved[prefix + "Builtin"];
		if (saved[BLOCKED]?.has(from) || (values[to + "Builtin"] || "") !== (builtin || "") ||
			saved[prefix + "AuthType"] === "chatgpt" || values[to + "AuthType"] === "chatgpt") throw new ApiError("供应商连接已变更。");
		if (!builtin) {
			const url = saved[prefix + "URL"];
			if (url) values[to + "URL"] ??= url;
			if (origin(values[to + "URL"]) !== origin(url)) {
				// 免密连接整组改址时没有凭据需要沿用。
				if (values[prefix + "URL"] && normalizeRelayURL(values[to + "URL"]) === normalizeRelayURL(values[prefix + "URL"]) &&
					!["Key", "Headers", "Body"].some(field => saved[prefix + field])) continue;
				throw new ApiError(ORIGIN_ERROR);
			}
		}
		for (const field of ["Key", "Headers", "Body"]) {
			const value = saved[prefix + field];
			if (!value) continue;
			if (field !== "Body") values[to + field] ??= value;
			else {
				const body = parseBody(value);
				if (!body.ok) throw new ApiError(body.error);
				delete body.value.model;
				if (Object.keys(body.value).length) values[to + field] ??= JSON.stringify(body.value);
			}
		}
	}
	return values;
}

/**
 * 把面板里还没保存的修改盖在当前设置上，得到「现在保存会是什么样」的参数。
 * @param {unknown} values 草稿：名称 → 用户填的文字
 * @returns {Record<string, string>} 参数
 * @throws {ApiError} 草稿里有不合规矩的值时
 */
export function draftArgs(values) {
	const { args } = settingsSnapshot({ set: panelValues(values ?? {}) });
	validateProviders(args);
	return args;
}

// 品牌副本沿用官方接口，只有 GPT 支持手动换格式。普通自定义服务商仍可独立选择格式。
function validateProviders(args) {
	if (args[BLOCKED]) throw new ApiError(ORIGIN_ERROR, 400, args[BLOCKED].values().next().value);
	if (!isQX && (args.OpenAIAuthType === "chatgpt" || args.OpenAIAccountId || args.OpenAIAccountSpeed)) throw new ApiError("ChatGPT 账号仅支持 Quantumult X。");
	for (const id of parseIds(args.CustomIds)) {
		const builtin = args[customName(id, "Builtin")];
		if (args[customName(id, "DisplayName")] && (builtin || args[customName(id, "Template")] !== "relay")) {
			throw new ApiError("只有中转供应商可以设置中转名称。", 400, customProviderId(id));
		}
		if (["AuthType", "AccountId", "AccountSpeed"].some(field => args[customName(id, field)]) && (!isQX || builtin !== "openai")) {
			throw new ApiError("仅 QX 的 GPT 配置可绑定账号。", 400, customProviderId(id));
		}
		if (!builtin) continue;
		const format = args[customName(id, "Format")];
		if (format && !(builtin === "openai" && ["openai", "responses"].includes(format))) {
			throw new ApiError("该内置服务商不支持所选接口格式，请恢复默认格式。", 400, customProviderId(id));
		}
		if (args[customName(id, "ImageModel")] && !PROVIDERS[builtin]?.image) throw new ApiError("该内置服务商不支持绘图。", 400, customProviderId(id));
	}
}

/** 已分配的供应商按任务校验，其他供应商按普通连接校验。旧缓存失效不应影响无关的设置。 */
function validateModes(args, previous, changed, cache, view) {
	const draw = resolveProviderName(args.ImageProvider);
	const imageId = parseProviderId(args.ImageProvider);
	const imagePrefix = imageId ? customName(imageId, "") : PROVIDERS[draw]?.arg;
	if ((imageId || imagePrefix === "Relay") && ["ImageProvider", imagePrefix + "Builtin", imagePrefix + "Format"].some(key => changed.has(key))) {
		const builtin = args[imagePrefix + "Builtin"];
		const format = args[imagePrefix + "Format"] || "openai";
		const supportsImage = builtin ? PROVIDERS[builtin]?.image : ["openai", "responses"].includes(format);
		if (!supportsImage) throw new ApiError("所选配置不支持绘图，请在任务分配中更换绘图供应商或选择「不画图」。", 400, args.ImageProvider, "image");
	}
	const edited = new Map();
	const track = (id, prefix) => {
		if (["AuthType", "AccountId", "AccountSpeed", "Builtin", "Model", "DrawModel", "Profile", "Format", "Key", "URL", "UserAgent", "Headers", "Body", "Effort", "Speed"].some(field => changed.has(prefix + field))) edited.set(id, prefix);
	};
	for (const [id, { arg }] of Object.entries(PROVIDERS)) track(id, arg);
	for (const id of parseIds(args.CustomIds)) track(customProviderId(id), customName(id, ""));

	if (imagePrefix && args[imagePrefix + "AuthType"] === "chatgpt") {
		throw new ApiError("请为绘图选择独立配置或不画图。", 400, draw, "image");
	}
	for (const [id, prefix] of edited) {
		if (args[prefix + "AuthType"] !== "chatgpt") continue;
		const cfg = providerConfig(args, id, cache);
		if (!cfg.ok) throw new ApiError(cfg.error, 400, id);
	}
	if (draw && (changed.has("ImageProvider") || edited.has(draw)) && (view.imageProviders[draw]?.only || providerConfig(args, draw, cache).imageOnly === "provider") && !view.testedProviders.includes(draw)) {
		throw new ApiError("请先在该配置中通过绘图测试。", 400, draw, "image");
	}
	const active = new Set();
	for (const [task, name] of Object.entries({ chat: "普通对话", compose: "写作", vision: "视觉智能" })) {
		const cfg = resolveConfig(args, task, { cache });
		active.add(cfg.provider);
		const prefix = TASKS[task];
		const provider = task === "chat" ? "Provider" : prefix + "Provider";
		const reassigned = changed.has(provider) && args[provider] !== previous[provider];
		const modelChanged = edited.has(cfg.provider) || reassigned || (!args[provider] && changed.has("Provider"));
		if (modelChanged && (cfg.imageOnly || view.imageProviders[cfg.provider]?.only)) throw new ApiError(`${name}：${cfg.error || "该模型仅用于绘图。"}`, 400, cfg.provider, task);
		if (!cfg.ok) continue;
		const tools = modeTarget(args, task) === "chat" && !!cfg.image?.ok;
		const toolsChanged = task === "chat" && tools !== (isEnabled(previous, "chat") && !!resolveImageConfig(previous)?.ok);
		if (!modelChanged && !toolsChanged) continue;
		const { conflict, pending } = checkModes(cfg, tools, modeContext(cfg, cache));
		const issue = conflict || ((reassigned || toolsChanged && tools) && pending);
		if (issue) throw new ApiError(`${name}：${issue}`, 400, cfg.provider, task);
	}
	for (const id of edited.keys()) {
		if (active.has(id) || view.imageProviders[id]?.only) continue;
		const cfg = providerConfig(args, id, cache);
		if (!cfg.ok) continue;
		const { conflict } = checkModes(cfg, false, modeContext(cfg, cache));
		if (conflict) throw new ApiError(`${cfg.label}：${conflict}`, 400, id);
	}
}

function removedProvider(previous, args, key) {
	const provider = resolveProviderName(previous[key]);
	const id = parseProviderId(provider);
	if (id) return parseIds(previous.CustomIds).includes(id) && !parseIds(args.CustomIds).includes(id);
	const prefix = PROVIDERS[provider]?.arg;
	if (!prefix) return false;
	const configured = values => ["Key", "URL", "Effort", "Speed"].some(field => values[prefix + field]) ||
		values[prefix + "AuthType"] === "chatgpt" || values[prefix + "Model"] && values[prefix + "Model"] !== PROVIDERS[provider].model;
	return configured(previous) && !configured(args);
}

// 面板新分配的目标必须与最终配置的测试指纹匹配。旧绑定及直接保存接口继续沿用原契约。
function validateAssignments(view, args, previous) {
	const emptyDefault = !view.config.ok && (args.Provider || DEFAULT_PROVIDER) === DEFAULT_PROVIDER && !args[PROVIDERS[DEFAULT_PROVIDER].arg + "Key"];
	for (const [task, key] of Object.entries({ chat: "Provider", compose: "ComposeProvider", vision: "VisionProvider", draw: "ImageProvider" })) {
		if (args[key] === previous[key] || task === "draw" && !args[key]) continue;
		// 删除当前配置可能使对话和跟随项一起回到未配置状态。这时没有新连接可供测试。
		if (emptyDefault && (task === "chat" || !args[key]) && removedProvider(previous, args, key)) continue;
		const target = view.targets[task];
		const id = target?.provider ?? resolveProviderName(args[key]);
		const rejected = !view.testedProviders.includes(id);
		if (task === "draw" && !rejected && view.imageProviders[id]?.model !== target?.model) throw new ApiError("该模型不支持绘图。", 400, id, "image");
		if (task !== "draw" && view.imageProviders[id]?.only) throw new ApiError("该模型仅用于绘图。", 400, id, task);
		const issue = target?.issue || (rejected ? "请先用当前配置通过连接测试。" : "");
		if (issue) throw new ApiError(issue, 400, id, task === "draw" ? "image" : task);
	}
}

/**
 * 保存设置。
 * @param {{set?:Record<string,string>,remove?:string[]}} body set 是改过的项；remove 是要删掉的项（删掉后这一项重新用模块参数）
 * @returns {object} 保存后的面板信息
 * @throws {ApiError} 有不合规矩的值时（一项都不保存）
 */
export function save({ set = {}, remove = [], panel = false }) {
	if (typeof panel !== "boolean") throw new ApiError("面板保存参数无效。");
	if (!Array.isArray(remove) || remove.some(name => typeof name !== "string" || !isSettingName(name))) throw new ApiError("要恢复的设置项不对。");
	const values = panelValues(set, remove);
	const snapshot = settingsSnapshot({ set: values, remove }, true);
	const { args, previous } = snapshot;
	validateProviders(args);
	const issue = validateBalanceSettings(args);
	if (issue) throw new ApiError(issue);
	const cache = {};
	const view = buildView(snapshot, cache);
	validateModes(args, previous, new Set([...Object.keys(values), ...remove]), cache, view);
	if (panel) validateAssignments(view, args, previous);
	// 只在添加模型或修改连接时合并该供应商。分组由本机按连接信息核对，不能由网页指定。
	const groups = new Map();
	for (const [id, connection] of Object.entries(view.providerGroups)) {
		const prefix = PROVIDERS[id]?.arg ?? customName(parseProviderId(id), "");
		const brand = PROVIDERS[args[prefix + "Builtin"] || id]?.label || TEMPLATE_NAMES[args[prefix + "Template"]] ||
			(view.formats.find(f => f.id === args[prefix + "Format"]) || view.formats[0]).label;
		const group = JSON.stringify([connection, brand, args[prefix + "DisplayName"] || brand]);
		if (!groups.has(group)) groups.set(group, []);
		groups.get(group).push(prefix);
	}
	const edited = prefix => Object.hasOwn(values, prefix + "Key") || Object.hasOwn(values, prefix + "URL");
	persistSettings(snapshot, [...groups.values()].filter(group => group.length > 1 && group.some(edited)));
	return view;
}
