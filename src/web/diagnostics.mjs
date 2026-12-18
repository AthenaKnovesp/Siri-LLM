import { isEnabled } from "../features/features.mjs";
import { fingerprint } from "../core/records.mjs";
import { requestSecrets } from "../security/redact.mjs";
import { describeAccount } from "../panel/account.mjs";
import { getBalanceInfo, supportsBalance } from "../features/balance.mjs";
import { drawingArgs, savedIds } from "./view.mjs";
import { testCapability } from "../models/capability.mjs";
import { saveVerification } from "../models/model-cache.mjs";
import { configId } from "../llm/index.mjs";
import { drawingModels, requestTimeout, resolveConfig, resolveImageConfig } from "../config/config.mjs";
import { generateImage, imageBase64, inspectImage } from "../features/image.mjs";
import { UpstreamError, addTestReason, failureText } from "../llm/errors.mjs";
import { loadArgs } from "../config/settings.mjs";
import { readState, recordConnection, recordImageTest, recordTest } from "../core/state.mjs";
import { testModel } from "../models/test-model.mjs";
import { WAIT, plain, balanceDetails, editorArgs, imageConnectionId, testRevision, ApiError } from "./api-common.mjs";
import { draftArgs } from "./save.mjs";

const DRAW_PROMPT = "a baby penguin on an ice floe, flat illustration";

// 临时结果只在当前页面展示，通过的任务按实际请求保存对应型号的资格。
async function checkTask(body, execute) {
	const { temporary = false, prompt, batch, editingProvider, values, capability, chatPassed } = body;
	if (prompt !== undefined && (typeof prompt !== "string" || temporary)) throw new ApiError("测试提示词无效。");
	if (typeof temporary !== "boolean") throw new ApiError("临时测试参数必须是布尔值。");
	if (chatPassed !== undefined && (typeof chatPassed !== "boolean" || capability !== "context" || !temporary || execute !== testConnection)) throw new ApiError("普通对话测试结果无效。");
	if (batch !== undefined && (!fingerprint(batch) || !temporary || editingProvider !== undefined)) throw new ApiError("批量测试参数无效。");
	const args = draftArgs(values);
	const cache = {};
	if (!temporary || editingProvider !== undefined) return execute(body, args, cache);
	const changed = { ok: false, changed: true, error: "配置已更改，检测已停止。请重新打开面板核对。" };
	const task = execute === testConnection && (capability === "compose" || capability === "vision") ? capability : "chat";
	if (batch && (!isEnabled(args, task) || testRevision(args, cache) !== batch)) return changed;
	const started = Date.now();
	const result = await execute(body, args, cache);
	if (batch ? testRevision(draftArgs(values)) !== batch : body.testRevision && testRevision(loadArgs()) !== body.testRevision) return changed;
	if (!result.metrics) return result;
	try {
		if (execute === testImage) {
			if (result.ok) {
				const image = resolveImageConfig(args);
				const assigned = !drawingModels(args, cache).imageProviders[image.provider]?.manual;
				if (!recordImageTest(imageConnectionId(image, args.Policy), true, image.provider, () => savedIds(true), started, assigned)) result.metrics.storage = "test";
			}
		} else {
			recordTaskConnection(resolveConfig(args, task, { cache }), result, task !== "chat" || chatPassed, batch, started);
		}
	} catch {
		result.metrics.storage = "test";
	}
	return result;
}

// 对话须普通回答和多轮追问均通过。写作和识图各自验证实际使用的连接。
function recordTaskConnection(cfg, result, complete, batch, started) {
	const passed = complete && result.ok && result.tools?.ok !== false;
	for (const metrics of [result.metrics, result.tools?.metrics]) {
		const mode = metrics?.mode;
		if (!mode?.effort && !mode?.speed) continue;
		// 单项请求明确拒绝档位时仍要拦截，格式检查失败不撤销其他任务的成功记录。
		if (!passed && (batch || mode.accepted !== false)) continue;
		if (saveVerification(cfg, mode, started) === false) metrics.storage = "verification";
	}
	if (!passed) return;
	const id = configId({ ...cfg, wireSpeed: result.metrics.mode.wireSpeed }, { connectionOnly: true });
	if (!recordConnection(cfg.provider, id, () => savedIds(false), started)) result.metrics.storage = "test";
}

export const test = body => checkTask(body, testConnection);
export const draw = body => checkTask(body, testImage);

/**
 * 用草稿里的设置问模型一句话，并记下结果（Surge 里的面板也会显示）。
 * @param {{values?:object,prompt?:string,capability?:string,editingProvider?:string,temporary?:boolean}} body values 是草稿；prompt 是要问的话，不填就问 pong
 * @returns {Promise<object>} { ok, label, model, ms, metrics, reply | error }
 */
async function testConnection({ prompt, capability, editingProvider, temporary, chatPassed }, args, cache) {
	if (capability !== undefined && !["vision", "compose", "context", "tools"].includes(capability)) throw new ApiError("未知的检测项目。");
	const cfg = resolveConfig(editorArgs(args, editingProvider, !capability || capability === "tools"), capability, { cache });
	if (!cfg.ok) return { ok: false, error: plain(cfg.error) };
	const timeout = Math.min(cfg.timeout, WAIT.test);
	if (chatPassed && cfg.manualImage) {
		const [context, tools] = await Promise.all([testCapability(cfg, "context", timeout, false), testCapability(cfg, "tools", timeout, false)]);
		return { ...context, tools };
	}
	if (capability) return testCapability(cfg, capability, timeout, !temporary);
	const text = typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "";
	const started = Date.now();
	const { reply, ...result } = await testModel(cfg, { ...(text && { text }), timeout, persistMode: !temporary });
	if (!temporary) {
		try {
			if (!recordTest(result, () => savedIds(false), started)) result.metrics.storage = "test";
		} catch {
			result.metrics.storage = "test";
		}
	}
	return { ok: result.ok, label: cfg.label, model: result.model, ms: result.ms, metrics: result.metrics, ...(result.pending && { pending: result.pending }), ...(result.ok ? { reply } : { error: result.error }) };
}

/**
 * 用草稿里的设置画一张图（测试绘图）。
 * @param {{values?:object,prompt?:string,editingProvider?:string,temporary?:boolean}} body 编辑器传入纯绘图配置 ID 时单独测试，不改变任务分配
 * @returns {Promise<object>} { ok, label, model, ms, mime, width, height, size, b64 | error }
 */
async function testImage({ prompt, editingProvider, temporary }, args, cache) {
	let manual = false;
	if (editingProvider !== undefined) {
		editorArgs(args, editingProvider);
		const selected = drawingModels(args, cache).imageProviders[editingProvider];
		if (!selected?.only && !selected?.manual) throw new ApiError("请先选择纯绘图模型。");
		manual = selected.manual;
		args = drawingArgs(args, editingProvider, selected.model);
	}
	const image = resolveImageConfig(args);
	if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
	if (!image.ok) return { ok: false, error: plain(image.error) };
	const text = (typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "") || DRAW_PROMPT;
	const started = Date.now();
	const timeout = Math.min(requestTimeout(args), WAIT.draw);
	const metrics = { calls: 0, timeout, policy: !!args.Policy };
	// 仅手动开启图片生成的型号同时测试普通回答和绘图工具。工具调用只验证参数，不执行出图。
	const textTest = manual && testConnection({ editingProvider, temporary }, args, cache);
	const toolTest = manual && testConnection({ editingProvider, capability: "tools", temporary }, args, cache);
	let result;
	try {
		const bytes = await generateImage(image, text, { timeout, metrics, ...(args.Policy && { policy: args.Policy }) });
		// 和 Siri 里画图走同样的检查，面板上能看到的才是真正能用的
		const info = inspectImage(bytes);
		result = { ok: true, mime: info.mime, width: info.width, height: info.height, size: bytes.length, b64: imageBase64(bytes) };
	} catch (error) {
		const secrets = requestSecrets(image);
		addTestReason(metrics, error, image, [...secrets, text]);
		result = { ok: false, error: error instanceof UpstreamError ? failureText(error, ...secrets) : "绘图测试失败，请检查本地设置。" };
	}
	const ms = Date.now() - started;
	if (manual) {
		await textTest;
		result.tools = await toolTest;
	}
	if (!temporary) {
		try {
			if (!recordImageTest(imageConnectionId(image, args.Policy), result.ok, editingProvider, () => savedIds(true), started)) metrics.storage = "test";
		} catch {
			metrics.storage = "test";
		}
	}
	return { ...result, label: image.label, model: image.model, ms, metrics };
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
