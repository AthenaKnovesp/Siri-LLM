import { resolveConfig } from "../config/config.mjs";
import { connectionURL } from "../config/urls.mjs";
import { buildImageRequest } from "../features/image.mjs";
import { digest } from "../security/digest.mjs";
import { accountScope, isQX } from "../security/chatgpt.mjs";
import { customProviderId, parseIds } from "../config/custom.mjs";
import { time } from "../core/deps.mjs";
import { isEnabled } from "../features/features.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "../config/providers.mjs";

/** 各个操作最多等多少秒。浏览器等不到数据超过一分钟就会放弃，所以都要比 60 小 */
export const WAIT = { test: 50, models: 15, draw: 55, balance: 8 };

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
export const plain = text => text.replace(/\uff08[A-Za-z]+\uff09/g, "");

/** 保留原 balance 字符串，并补充读数来源和最后成功时间。 */
export const balanceDetails = info => ({ status: info.status, failed: Boolean(info.failed), updatedAt: info.t ?? null, when: info.t ? time("MM-dd HH:mm:ss", info.t) : "" });

// 关闭 Siri 对话后，分配图片模型不再给普通连接附加绘图工具约束。
export const modeTarget = (args, task) => task === "chat" && !isEnabled(args, "chat") ? "test" : task;

// 页面可能同时打开多份。按确认时的生效参数和登录归属核对，不随普通令牌轮换改变。
export function testRevision(args, cache = {}) {
	// 合并连接引用后，相同地址的尾斜杠和未填写的密钥不应让刚保存的配置失效。
	const settings = Object.keys(args).filter(key => !key.endsWith("Key") || args[key]).sort().map(key => {
		const value = key === "RelayURL" || key.endsWith("_URL") ? connectionURL(args, key.slice(0, -3)) : args[key];
		return isQX && value && key.endsWith("AccountId") ? [key, value, accountScope(value, cache)] : [key, value];
	});
	return digest(JSON.stringify(settings));
}

export const providerIds = args => [...Object.keys(PROVIDERS), ...parseIds(args.CustomIds).map(customProviderId)];

/** 未分配给对话的配置独立测试，不带入当前对话的绘图工具。 */
function isolatedArgs(args, id) {
	if (id === resolveProviderName(args.Provider || DEFAULT_PROVIDER)) return args;
	return { ...args, Provider: id, ImageProvider: "" };
}

export const providerConfig = (args, id, cache) => resolveConfig(isolatedArgs(args, id), "chat", { cache });

// 使用实际绘图接口、模型和请求头核对连接，不与同一供应商的文本测试混用。
export const imageConnectionId = (image, policy) => digest(JSON.stringify(["draw", image.provider, policy || "", buildImageRequest(image, "")]));

export function editorArgs(args, id, allowed = true) {
	if (id === undefined) return args;
	if (!allowed || !providerIds(args).includes(id)) throw new ApiError("要编辑的供应商无效。");
	return isolatedArgs(args, id);
}
