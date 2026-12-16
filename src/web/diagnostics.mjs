import { requestSecrets } from "../security/redact.mjs";
import { describeAccount } from "../panel/account.mjs";
import { getBalanceInfo, supportsBalance } from "../features/balance.mjs";
import { bytesToBase64 } from "../core/bytes.mjs";
import { testCapability } from "../models/capability.mjs";
import { resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { generateImage, inspectImage } from "../features/image.mjs";
import { failureText } from "../llm/index.mjs";
import { loadArgs } from "../config/settings.mjs";
import { readState, recordTest } from "../core/state.mjs";
import { testModel } from "../models/test-model.mjs";
import { WAIT, plain, balanceDetails, editorArgs, ApiError } from "./api-common.mjs";
import { draftArgs } from "./save.mjs";

const DRAW_PROMPT = "a baby penguin on an ice floe, flat illustration";

/**
 * 用草稿里的设置问模型一句话，并记下结果（Surge 里的面板也会显示）。
 * @param {{values?:object,prompt?:string,capability?:string,editingProvider?:string}} body values 是草稿；prompt 是要问的话，不填就问 pong
 * @returns {Promise<object>} { ok, label, model, ms, metrics, reply | error }
 */
export async function test({ values, prompt, capability, editingProvider }) {
	if (capability !== undefined && !["vision", "compose", "context", "tools"].includes(capability)) throw new ApiError("未知的检测项目。");
	const cfg = resolveConfig(editorArgs(draftArgs(values), editingProvider, !capability), capability);
	if (!cfg.ok) return { ok: false, error: plain(cfg.error) };
	if (capability) return testCapability(cfg, capability, Math.min(cfg.timeout, WAIT.test));
	const text = typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "";
	const { reply, ...result } = await testModel(cfg, { ...(text && { text }), timeout: Math.min(cfg.timeout, WAIT.test) });
	recordTest(result);
	return { ok: result.ok, label: cfg.label, model: result.model, ms: result.ms, metrics: result.metrics, ...(result.ok ? { reply } : { error: result.error }) };
}

/**
 * 用草稿里的设置画一张图（测试绘图）。
 * @param {{values?:object,prompt?:string}} body values 是草稿；prompt 是画图的描述，不填就画一只小企鹅
 * @returns {Promise<object>} { ok, label, model, ms, mime, width, height, size, b64 | error }
 */
export async function draw({ values, prompt }) {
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
export async function balance({ force = false }) {
	if (typeof force !== "boolean") throw new ApiError("余额刷新参数必须是布尔值。");
	const args = loadArgs();
	const cfg = resolveConfig(args);
	if (!cfg.ok || !supportsBalance(cfg)) return { ok: true, balance: null };
	const info = await getBalanceInfo(cfg, { force, timeout: WAIT.balance });
	return { ok: true, balance: info.text ?? null, balanceInfo: balanceDetails(info), accountName: describeAccount(cfg, info.text, { args, state: readState() }) };
}
