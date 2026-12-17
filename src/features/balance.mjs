import { fetch } from "../core/deps.mjs";
import { digest } from "../security/digest.mjs";
import { credentialIdentity, requestHeaders } from "../llm/request.mjs";
import { log } from "../core/log.mjs";
import { requestSecrets, safeError } from "../security/redact.mjs";
import { readState, saveBalance } from "../core/state.mjs";

/** 余额缓存多久（毫秒）。账号信息、面板每次打开都会问，缓存能避免反复请求 */
const TTL = 5 * 60 * 1000;
const SYMBOLS = { CNY: "¥", USD: "$" };

/**
 * 把金额格式化成 ¥110.00 这样的文本。
 * @param {string} currency 币种代码，如 CNY
 * @param {string|number} value 金额
 * @returns {string} 格式化后的文本；金额不是数字时返回空字符串
 */
function money(currency, value) {
	if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) || !decimal(value)) return "";
	const amount = Number(value);
	const symbol = SYMBOLS[currency];
	return symbol ? `${symbol}${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`;
}

/** 只向界面和账号名传递金额，不直接显示上游的任意文本。 */
function decimal(value) {
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
	const text = typeof value === "string" ? value.trim() : "";
	return /^-?\d+(?:\.\d+)?$/.test(text) && text.length <= 40 && Number.isFinite(Number(text)) ? text : "";
}

function customAmount(json, path) {
	let value = json;
	for (const key of path.split(".")) {
		if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return "";
		value = value[key];
	}
	return decimal(value);
}

/**
 * 各家查余额的接口。只收录有公开文档的；想再支持一家，在这里加一项，read 把返回的 JSON 变成一段文字。
 * DeepSeek：GET /user/balance，返回 { is_available, balance_infos: [{ currency, total_balance, ... }] }。
 */
const SOURCES = {
	deepseek: {
		url: "https://api.deepseek.com/user/balance",
		read(json) {
			const text = (json.balance_infos ?? [])
				.map(info => money(info.currency, info.total_balance))
				.filter(Boolean)
				.join(" / ");
			return text && json.is_available === false ? `${text}（余额不足）` : text;
		},
	},
};

/** 按账号隔离余额，自定义服务商的认证头、接口和余额字段也要匹配。 */
function balanceId(cfg) {
	const identity = credentialIdentity(cfg);
	const parts = [cfg.balance, requestHeaders(cfg)];
	if (Array.isArray(identity)) parts.push(identity);
	return `${cfg.provider}:${digest(cfg.balance ? JSON.stringify(parts) : cfg.key)}`;
}

/**
 * 这家服务商能不能查余额。
 * @param {{provider:string,balance?:object}} cfg resolveConfig 的成功结果
 * @returns {boolean} 能查返回 true
 */
export const supportsBalance = cfg => Object.hasOwn(SOURCES, cfg.builtin ?? cfg.provider) || !!cfg.balance;

const AMOUNT = /^(?:[\u00a5$]-?\d+\.\d{2}|-?\d+\.\d{2} [A-Z]{3})$/;
function validBalance(cfg, text) {
	if (typeof text !== "string" || !text || safeError(text, ...requestSecrets(cfg, true)) !== text) return false;
	if (cfg.balance) return decimal(text) === text;
	return text.replace(/\uff08\u4f59\u989d\u4e0d\u8db3\uff09$/, "").split(" / ").every(amount => AMOUNT.test(amount));
}

/** 只读本账号的余额。过期仍能显示上次结果，面板同时标明读取时间。 */
export function cachedBalanceInfo(cfg, state) {
	if (!supportsBalance(cfg) || (!cfg.balance && !cfg.key)) return { status: "unsupported" };
	const saved = (state ?? readState()).balance;
	if (saved?.id !== balanceId(cfg) || !validBalance(cfg, saved.text)) return { status: "empty" };
	return { text: saved.text, t: saved.t, status: Date.now() - saved.t < TTL ? "cached" : "stale" };
}

/**
 * 自动查询使用五分钟缓存，刷新失败保留原来的时间，不把旧数据当成实时余额。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {{force?:boolean,timeout?:number}} [options] force 为 true 时忽略缓存；timeout 是请求超时（秒）
 * @returns {Promise<{text?:string,t?:number,status:string,failed?:boolean}>} 金额、最后成功时间和查询状态
 */
export async function getBalanceInfo(cfg, { force = false, timeout = 5 } = {}) {
	const cached = cachedBalanceInfo(cfg);
	if (cached.status === "unsupported" || (!force && cached.status === "cached")) return cached;
	const source = cfg.balance ?? SOURCES[cfg.builtin ?? cfg.provider];
	try {
		const response = await fetch({
			url: source.url,
			method: "GET",
			headers: requestHeaders(cfg),
			timeout,
			...(cfg.policy && { policy: cfg.policy }),
		});
		if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
		const json = JSON.parse(response.body);
		const text = cfg.balance ? customAmount(json, source.path) : source.read(json);
		// 密钥也可能是纯数字，检查后才能缓存或拼进账号名称。
		if (!validBalance(cfg, text)) throw new Error("没有有效余额");
		const t = saveBalance({ id: balanceId(cfg), text });
		return { text, t, status: "fresh" };
	} catch {
		log.warn("余额查询失败，请检查服务商的地址、密钥和余额字段。");
		return { ...cached, status: cached.text ? "stale" : "error", failed: true };
	}
}

/** 账号名等只需要金额文本的调用方。 */
export const cachedBalance = cfg => cachedBalanceInfo(cfg).text;
export const getBalance = async (cfg, options) => (await getBalanceInfo(cfg, options)).text;
