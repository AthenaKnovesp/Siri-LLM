import { checkModes, modeContext, wireConfig } from "./mode-view.mjs";
import { UpstreamError, callModel, configId } from "../llm/index.mjs";

/** 最简单的测试问题：回答越短越快、越省钱 */
export const PING = "只回复：pong";

/** 测试可能使用未保存的草稿，只有配置一致时才能显示为当前结果。 */
export const matchingTest = (cfg, test) => cfg.ok && test?.configId && test.configId === configId(cfg) ? test : null;

/**
 * 向模型发一次真实的提问，看密钥、地址、模型名是否都对。
 * 面板脚本（点刷新按钮）和设置面板的「测试」按钮都用它，走的就是 Siri 提问时同一条路。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {{text?:string,timeout?:number}} [options] text 是要问的话（默认 PING）；timeout 是最多等多少秒（默认用配置里的）
 * @returns {Promise<{provider:string,model:string,configId:string,connectionId:string,ok:boolean,ms:number,metrics:object,reply?:string,error?:string}>} 测试结果；成功时有模型的回答，失败时有原因
 */
export async function testModel(cfg, { text = PING, timeout = cfg.timeout, persistMode = true } = {}) {
	const started = Date.now();
	const metrics = { calls: 0 };
	const sent = cfg.thirdParty && cfg.speed ? wireConfig(cfg, modeContext(cfg)) : cfg;
	const base = { provider: cfg.provider, model: cfg.model, configId: configId(cfg), connectionId: configId(sent, { connectionOnly: true }), metrics };
	try {
		const result = await callModel(cfg, [{ role: "user", parts: [{ type: "text", text }] }], { timeout, metrics, trial: true, testDetails: true, persistMode });
		const reply = result.text.trim();
		const ms = Date.now() - started;
		if (!reply) return { ...base, ok: false, ms, error: "模型没有返回内容。" };
		if (!metrics.mode.accepted) return { ...base, ok: false, ms, error: "模型没有返回完整回答。" };
		const { pending, conflict } = persistMode ? checkModes(cfg, false) : {};
		return { ...base, ok: true, ms, reply, ...((pending || conflict) && { pending: pending || conflict }) };
	} catch (error) {
		return { ...base, ok: false, ms: Date.now() - started, error: error instanceof UpstreamError ? error.message : "测试失败，请检查本地设置。" };
	}
}
