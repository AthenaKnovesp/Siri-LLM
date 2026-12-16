import { getBalance } from "../features/balance.mjs";
import { base64ToBytes } from "../core/bytes.mjs";
import { resolveConfig } from "../config/config.mjs";
import { isEnabled } from "../features/features.mjs";
import { configId } from "../llm/index.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { loadArgs } from "../config/settings.mjs";
import { readState, recordAccount } from "../core/state.mjs";
import { maskedAccountEmail } from "../security/chatgpt.mjs";

/** 读不出账号 ID 时用的占位值 */
const FALLBACK_ID = "0";
const SEPARATOR = " · ";
const USES_HISTORY = /\{(?:status|latency)\}/;

/**
 * 从请求头 `Authorization: Bearer <JWT>` 里读出账号 ID（JWT 里的 sub）。
 * 真实的账号接口返回的 id 就是这个值，所以本地生成也一样。
 * @param {Record<string, string>|undefined} headers 请求头（不区分大小写）
 * @returns {string} 账号 ID；读不出来时是 "0"
 */
export function accountId(headers) {
	try {
		const entry = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "authorization");
		const payload = String(entry?.[1] ?? "").split(" ").pop().split(".")[1];
		const sub = JSON.parse(String.fromCharCode(...base64ToBytes(payload))).sub;
		return sub ? String(sub) : FALLBACK_ID;
	} catch {
		return FALLBACK_ID;
	}
}

/**
 * 按模板生成账号名。模板用「 · 」分成几段，哪一段里有内容为空的占位符，这一段就整段不显示。
 * @param {string} template 如 "{model} · {balance}"
 * @param {{provider?:string,account?:string,model?:string,balance?:string,status?:string,latency?:string,count?:string}} values 各占位符的值
 * @returns {string} 生成的账号名；全部为空时返回空字符串
 */
export function renderAccountName(template, values) {
	return template
		.split(SEPARATOR)
		.map(segment => {
			let empty = false;
			const text = segment.replace(/\{(\w+)\}/g, (_, name) => {
				const value = Object.hasOwn(values, name) ? values[name] : "";
				if (!value) empty = true;
				return value;
			});
			return empty ? "" : text.trim();
		})
		.filter(Boolean)
		.join(SEPARATOR);
}

/** 历史记录从新到旧排列，状态看最近一次，耗时只看最近一次成功的请求。 */
function requestDetails(cfg, args, state) {
	if (!["chat", "compose", "vision"].some(id => isEnabled(args, id))) return { status: "已关闭接管" };
	const history = Array.isArray(state.history) ? state.history : [];
	if (!history.length) return { status: "已配置" };
	const id = configId(cfg);
	let status, latency;
	for (const entry of history) {
		if (entry?.configId !== id || entry.pass || typeof entry.ok !== "boolean") continue;
		status ??= entry.ok ? "上次请求成功" : "上次请求失败";
		if (!entry.ok) continue;
		if (Number.isFinite(entry.ms) && entry.ms >= 0) latency = `${(entry.ms / 1000).toFixed(1)} 秒`;
		break;
	}
	return { status: status ?? "已配置", latency };
}

/**
 * 设置页里显示的账号名。
 * @param {object} cfg resolveConfig 的结果（成功或失败都可以）
 * @param {string} [balance] 余额文本；查不到或这家不支持时不传
 * @param {{args?:Record<string,string>,state?:object}} [context] 当前生效的参数和请求记录
 * @returns {string} 按 AccountText 模板生成，全部为空时退回服务商名称，没配好显示简短原因
 */
export function describeAccount(cfg, balance, { args = {}, state = {}, cache } = {}) {
	if (!cfg.ok) return cfg.issue ? `${cfg.label}${SEPARATOR}${cfg.issue}` : "请检查模型设置";
	const chatgpt = cfg.authType === "chatgpt";
	const values = { provider: chatgpt ? "ChatGPT" : cfg.label, model: cfg.model, balance };
	if (chatgpt && cfg.accountText.includes("{account}")) values.account = maskedAccountEmail(cfg.accountId, cache);
	if (USES_HISTORY.test(cfg.accountText)) Object.assign(values, requestDetails(cfg, args, state));
	if (cfg.accountText.includes("{count}")) values.count = String((state.ok ?? 0) + (state.fail ?? 0));
	return renderAccountName(cfg.accountText, values) || values.provider;
}

/**
 * http-request 脚本入口：拦下 Siri 设置页取账号信息的请求，按账号名模板读取余额和请求记录。
 * 不会请求千问；出任何问题都原样放行。
 * @returns {Promise<void>} `$done` 被调用后结束
 */
export async function run() {
	try {
		const args = loadArgs();
		setLogLevel(args.LogLevel);
		if (!isEnabled(args, "account")) {
			log.info("设置页账号名已在设置里关闭，原样放行");
			return complete({});
		}
		const cfg = resolveConfig(args);
		const balance = cfg.ok && cfg.accountText.includes("{balance}") ? await getBalance(cfg) : undefined;
		const state = cfg.ok && (USES_HISTORY.test(cfg.accountText) || cfg.accountText.includes("{count}")) ? readState() : undefined;
		const name = describeAccount(cfg, balance, { args, state });
		log.info("已生成账号显示名");
		// 手动访问 /me?check=1 核对配置时，不覆盖待排查的账号响应。
		if (!/[?&]check=1(?:&|$)/.test(globalThis.$request?.url)) recordAccount(name, state);
		// 账号地址固定，保存模型或修改模板后不应复用先前的账号名。
		const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
		complete({ response: { status: 200, headers, body: JSON.stringify({ id: accountId(globalThis.$request?.headers), name }) } });
	} catch (error) {
		log.error(error?.message ?? error);
		complete({});
	}
}
