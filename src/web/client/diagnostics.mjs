import { downgraded } from "../../models/levels.mjs";

const SEP = " · ";
export const modeLabel = value => !value || value === "original" ? "默认" : value === "xhigh" ? "XHigh" : value[0].toUpperCase() + value.slice(1);
const apiLabel = format => ({ openai: "Chat Completions", responses: "Responses", anthropic: "Claude Messages", gemini: "Gemini 原生", azure: "Azure OpenAI" })[format];
const auth = { chatgpt: "ChatGPT 账号", apikey: "API Key", custom: "自定义认证或无密钥" };
const stages = { input: "请求解析", config: "检查配置", auth: "账号授权", network: "模型网络请求", response: "回答解析", image: "生成图片", download: "下载图片", delivery: "本机交付" };
const storage = { photo: "照片", session: "会话", verification: "档位验证", test: "测试资格", image: "旧图片清理", cache: "模型缓存" };
const context = { identity: "身份或接口已变更", expired: "会话已过期", missing: "未找到本机会话", invalid: "会话损坏", photo: "原照片不可用", storage: "会话读取失败" };
const reasons = {
	network_timeout: "宿主网络超时，请检查线路并对照再次执行的耗时。",
	script_timeout: "脚本等待超时，请检查等待上限和各阶段耗时。",
	auth_timeout: "授权超时，请检查网络及账号状态。", auth: "请核对账号和授权范围。",
	usage: "用量已达上限，请在管理账号中查看用量并手动恢复。",
	http: "服务端拒绝或异常，请按状态码和错误提示处理。",
	interrupted: "响应中断，请检查网络或服务端流式输出。",
	truncated: "回答被截断，请检查回答长度上限。", refused: "模型拒绝回答，请调整问题。",
	network: "连接失败，请核对服务地址和代理策略。", storage: "请检查本机存储空间。",
	config: "请在模型页检查配置及任务分配。", format: "请求格式异常，已在本机停止。",
	tools: "工具调用不符合当前任务。", empty: "没有有效正文，请检查模型输出。",
};

const tokens = data => ["输入", "输出", "思考", "缓存命中"].map((title, i) =>
	title + " Token " + (data?.[["inputTokens", "outputTokens", "reasoningTokens", "cachedTokens"][i]] ?? "未知")).join(SEP);

function compare(field, sent, actual) {
	const label = field === "effort" ? "思考" : "速度";
	const request = label + "：发送 " + (sent ? modeLabel(sent) : "未指定");
	if (sent === actual) return request;
	const parts = [request, "实际 " + (actual ? modeLabel(actual) : "未确认")];
	if (sent && actual) parts.push(downgraded(field, sent, actual) ? "上游降档" : "档位不一致");
	return parts.join(SEP);
}

/** 分项耗时属于总耗时的一部分。缺失的用量不折算为零。 */
export function modeDiagnostics(m, image = false) {
	if (!m) return "";
	const lines = [];
	const elapsed = [m.calls == null ? "调用次数未知" : m.calls ? "调用 " + m.calls + " 次" : m.imageCalls ? "" : "未发送模型请求"];
	for (const [key, title] of [["modelMs", "模型"], ["imageMs", "绘图"], ["downloadMs", "下载"], ["localMs", "本地"]]) {
		if (Number.isFinite(m[key])) elapsed.push(title + " " + m[key] + " ms");
	}
	lines.push(elapsed.filter(Boolean).join(SEP));
	if (m.imageCalls || m.downloadCalls) lines.push("生成 " + (m.imageCalls ?? 0) + " 次" + SEP + "下载 " + (m.downloadCalls ?? 0) + " 次");
	const base = [m.followUp === true ? "追问" : m.followUp === false ? "首问" : "", auth[m.authType],
		m.refreshed === true ? "已续期" : m.refreshed === false ? "未续期" : "",
		m.timeout && "上限 " + m.timeout + " 秒", m.policy === true ? "指定策略" : m.policy === false ? "默认策略" : ""];
	lines.push(base.filter(Boolean).join(SEP));
	const times = { inputMs: "请求解析", configMs: "配置", authMs: "授权", networkMs: "网络", parseMs: "回答解析", deliveryMs: "交付" };
	lines.push(Object.entries(times).filter(([key]) => Number.isFinite(m[key])).map(([key, name]) => name + " " + m[key] + " ms").join(SEP));
	if (m.stage) lines.push(["失败阶段 " + stages[m.stage], m.status && "HTTP " + m.status, reasons[m.category] || stages[m.category]].filter(Boolean).join(SEP));
	if (m.upstreamReason) lines.push("上游原因" + SEP + m.upstreamReason);
	if (m.context) lines.push("前文缺失" + SEP + context[m.context]);
	if (m.storage) lines.push("本地存储异常" + SEP + storage[m.storage]);
	if (m.imageCalls) lines.push("绘图用量" + SEP + tokens(m.imageUsage));
	const mode = m.mode;
	if (mode && m.calls) {
		lines.push([image && "绘图前的对话模型", m.chatModel, apiLabel(mode.format),
			mode.tools && "已声明工具", mode.accepted === true ? "请求已接受" : mode.accepted === false ? "参数被拒绝" : "", tokens(mode)].filter(Boolean).join(SEP));
		lines.push(compare("effort", mode.effort, mode.reportedEffort), compare("speed", mode.speed, mode.reportedSpeed));
	}
	return lines.filter(Boolean).join("\n");
}

export function diagnosticRows(view, backend) {
	const { diagnostics: info, accounts, history, version } = view;
	const rows = [["面板版本", (version || "开发版") + SEP + info.platform]];
	const compared = value => value + (version && version !== value ? SEP + "与面板不同" : "");
	// 版本和时间必须来自同一次执行。刷新诊断不会运行请求或账号脚本。
	const recorded = (name, value, event, when) => rows.push([
		name, value ? compared(value) : when ? "未记录版本" : "暂无记录", when && event + " " + when,
	]);
	recorded("请求脚本", info.requestVersion, history[0]?.pass ? "上次放行" : "上次请求", history[0]?.when);
	recorded("账号脚本", info.accountVersion, "上次响应", view.status.lastAccount?.when);
	if (accounts) {
		if (backend?.ready) rows.push(["OAuth 后端", "已就绪" + SEP + compared(backend.version)]);
		else rows.push(["OAuth 后端", backend ? "未就绪，请检查主配置" : "点刷新诊断检查"]);
	}
	const timeout = history.find(item => item.metrics?.category?.endsWith("_timeout"));
	const m = timeout?.metrics;
	rows.push(["最近超时", m ? [timeout.when, timeout.model, stages[m.stage], timeout.seconds, reasons[m.category]].filter(Boolean).join(SEP) : "近期无记录"]);
	for (const [task, title] of Object.entries({ chat: "对话", compose: "写作", vision: "识图" })) {
		const cache = view.modes[task]?.cache;
		rows.push([title + "目录", cache?.t ? cache.count + " 个" + SEP + new Date(cache.t).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "未缓存"]);
	}
	const issues = [info.accountReadFailed && "账号读取失败，请检查本地存储或恢复完整备份", info.stateFailed && "统计读取失败", info.cacheFailed && "模型缓存读写失败", info.storageIssue && "上次记录失败 " + new Date(info.storageIssue).toLocaleString()];
	const saved = history.find(item => item.metrics?.storage);
	if (saved) issues.push(storage[saved.metrics.storage] + SEP + saved.when);
	rows.push(["本地存储", issues.filter(Boolean).join(SEP) || "未记录异常"]);
	rows.push(["凭证加密", info.encryptionReady ? "已启用" + (info.accountReadFailed ? SEP + "账号凭证读取失败" : "") : "未完成初始化"]);
	return rows;
}

/** 只汇总可核实的字段。没有上报 Token 时不推断用量。 */
export function groupSummary(group) {
	const task = { chat: "对话", compose: "写作", vision: "视觉询问", search: "视觉搜索", image: "绘图" };
	const heading = [task[group.feature], group.label, group.model, ...[group.effort, group.speed].filter(Boolean).map(modeLabel)];
	const summary = [group.total + " 次", "成功率 " + group.rate + "%", group.samples && "耗时中位 " + Math.round(group.medianMs) + " ms"];
	const calls = [];
	if (group.counted) calls.push("模型调用 " + group.calls + " 次");
	if (group.total > group.counted) calls.push("旧记录缺少调用次数");
	if (group.imageCalls) calls.push("生成 " + group.imageCalls + " 次", "下载 " + group.downloadCalls + " 次");
	const usage = [["inputTokens", "输入"], ["outputTokens", "输出"], ["reasoningTokens", "思考"], ["cachedTokens", "缓存命中"]]
		.filter(([key]) => group.usage[key] != null).map(([key, label]) => label + " " + group.usage[key]);
	const errors = Object.entries(group.failures).map(([key, count]) => (reasons[key] || stages[key] || "原因未知") + " " + count + " 次");
	return [heading.filter(Boolean).join(SEP), summary.filter(Boolean).join(SEP), calls.join(SEP),
		usage.length && "Token：" + usage.join(SEP), ...errors].filter(Boolean).join("\n");
}
