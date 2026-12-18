import { TICKET_KEY, accountList, isQX, isSecret, oauthStatus } from "../security/chatgpt.mjs";
import { VaultError, writeSecret } from "../security/vault.mjs";
import { Storage } from "../core/deps.mjs";
import { fingerprint } from "../core/records.mjs";
import { clearModelCache } from "../models/model-cache.mjs";
import { clearConversations } from "../siri/session.mjs";
import { clearSettings, loadArgs } from "../config/settings.mjs";
import { readState, resetStats } from "../core/state.mjs";
import { ApiError, testRevision } from "./api-common.mjs";
import { buildView, connectionStatus } from "./view.mjs";
import { save } from "./save.mjs";
import { modelCapabilities, models } from "./catalog.mjs";
import { test, draw, balance } from "./diagnostics.mjs";

/**
 * 设置面板的后端接口。每个操作是一个函数：收到一份 JSON，返回一份 JSON。
 * 面板里改了还没保存的值（草稿）会随「测试」「列出模型」一起提交，盖在已保存的设置上使用，
 * 所以可以先试、试好了再保存。密钥只进不出：接口永远不会把已保存的密钥发回面板。
 */

export { ApiError, buildView };

function cleared(...results) {
	if (results.includes(false)) throw new ApiError("部分数据未能清除，请检查本地存储。", 500);
}

const ACTIONS = {
	state: () => buildView(),
	oauth: async ({ ticket, diagnostics = false }) => {
		if (!isQX) throw new ApiError("仅支持 Quantumult X。");
		if (typeof diagnostics !== "boolean" || diagnostics && ticket !== undefined) throw new ApiError("授权参数无效。");
		if (ticket === undefined) {
			const cache = {};
			const accounts = accountList(cache);
			return { ok: true, accounts, ...connectionStatus(loadArgs(), readState(), cache),
				...(diagnostics && { backend: await oauthStatus(), accountReadFailed: !!cache.accountReadFailed }) };
		}
		if (!isSecret(ticket)) throw new ApiError("授权参数无效。");
		try {
			if (writeSecret(Storage, TICKET_KEY, { ticket, t: Date.now() })) return { ok: true };
		} catch (error) {
			if (error instanceof VaultError) throw error;
		}
		throw new ApiError("无法保存授权请求。");
	},
	save,
	test,
	models,
	"model-capabilities": modelCapabilities,
	"clear-model-cache": () => {
		cleared(clearModelCache());
		return buildView();
	},
	draw,
	balance,
	/** 清掉面板里保存的设置，改回用模块参数（自定义服务商没有模块参数可退，保留） */
	reset: () => {
		clearSettings({ keepCustom: true });
		return buildView();
	},
	/** 只清除请求次数和记录 */
	"clear-stats": () => {
		cleared(resetStats());
		return buildView();
	},
	"clear-conversations": () => {
		cleared(clearConversations());
		return { ok: true };
	},
	"clear-all": () => {
		cleared(clearConversations(), resetStats({ all: true }), clearModelCache());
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
	if (body.testRevision !== undefined && ["save", "test", "draw", "models", "model-capabilities"].includes(action)) {
		if (!fingerprint(body.testRevision)) throw new ApiError("配置版本无效。");
		if (testRevision(loadArgs()) !== body.testRevision) {
			const error = "配置已在其他页面更改，请刷新诊断并核对中转地址和密钥。";
			if ((action === "test" || action === "draw") && body.temporary === true && fingerprint(body.batch)) return { ok: false, changed: true, error };
			throw new ApiError(error);
		}
	}
	return handler(body);
}
