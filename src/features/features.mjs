/**
 * 接管项：模块替换掉的几类请求。
 *
 * iOS 里不同的功能向千问发请求时，User-Agent 里会写明自己是谁，抓包里看到的有三种：
 *   Siri (iPhone - Version 27.3.0)                 Siri 对话
 *   WritingTools (iPhone - Version 27.3.0)         写作工具里的「撰写」
 *   VisualIntelligence (iPhone - Version 27.3.0)   视觉智能（相机识图）
 * 所以按 User-Agent 的开头来认，版本号不管。User-Agent 没认出来时，再看请求体里的
 * response_configuration_group_id（siri.…、compose_…、siri.visualIntelligence…）。
 *
 * 视觉智能的「搜索」走百度搜图接口，与千问的「询问」共用识图开关。默认全部打开。
 * 另外「设置页账号名」不是模型请求，而是 iOS 设置里千问账号信息的接口，也能单独开关。
 */

/**
 * 认得出的几类请求。顺序有讲究：视觉智能的 group id 也以 siri. 开头，所以要排在 Siri 对话前面。
 * 设置接口保留完整说明，概览页按任务显示接管开关。
 */
export const FEATURES = [
	{
		id: "vision",
		arg: "EnableVision",
		name: "视觉智能",
		agent: "VisualIntelligence 或 SearchPartnerInferenceProvider",
		userAgent: /^VisualIntelligence\b/i,
		group: /visualintelligence/i,
		summary: "视觉智能的「询问」和「搜索」共用识图开关。",
		on: "打开：「询问」和「搜索」都把照片交给你设置的识图模型。",
		off: "关闭：「询问」交给千问，「搜索」交给百度。",
	},
	{
		id: "compose",
		arg: "EnableCompose",
		name: "写作工具",
		agent: "WritingTools",
		userAgent: /^WritingTools\b/i,
		group: /^compose/i,
		summary: "在备忘录、邮件、信息等里使用「写作工具」的「撰写」，让千问替你写文字。",
		on: "打开：由你设置的模型来写，并给出三条修改建议。",
		off: "关闭：原样交给千问。",
	},
	{
		id: "chat",
		arg: "EnableChat",
		name: "Siri 对话",
		agent: "Siri",
		userAgent: /^Siri\b/i,
		group: /^siri\./i,
		summary: "对 Siri 说「问千问……」「让千问……」这类话，Siri 会把问题交给千问回答。",
		on: "打开：由你设置的模型回答，还能画图。",
		off: "关闭：原样交给千问，和没装模块时一样。",
	},
	{
		id: "account",
		arg: "EnableAccount",
		name: "设置页账号名",
		agent: "",
		summary: "iOS 设置里千问的账号，原来显示的是手机号。",
		on: "打开：按「设置」页的账号名格式显示，默认是「模型名 · 余额」。",
		off: "关闭：显示千问原来的账号。",
	},
];

/** 功能 id → 名字，如 compose → 写作工具 */
export const FEATURE_NAMES = Object.freeze(Object.fromEntries(FEATURES.map(({ id, name }) => [id, name])));

/** 认不出是哪一类时，按 Siri 对话处理（和只有这一种请求的时候一样） */
const FALLBACK = "chat";

/**
 * 判断一条发往千问对话接口的请求是哪一类功能发的。
 * @param {string} userAgent 请求头里的 User-Agent
 * @param {object} [body] 请求体 JSON（User-Agent 认不出来时才看它）
 * @param {"chat"|"compose"} [mode] 请求头、分组均未知时采用响应格式识别出的功能
 * @returns {"chat"|"compose"|"vision"} 功能 id
 */
export function identifyFeature(userAgent, body, mode = FALLBACK) {
	const agent = String(userAgent ?? "").trim();
	const byAgent = FEATURES.find(feature => feature.userAgent?.test(agent));
	if (byAgent) return byAgent.id;
	const group = String(body?.configuration?.response_configuration_group_id ?? "");
	return FEATURES.find(feature => feature.group?.test(group))?.id ?? mode;
}

/**
 * 这一类功能是不是打开着。没填、填空、填别的都当成打开，只有明确是 0 才算关闭。
 * @param {Record<string, string>} args 当前生效的参数
 * @param {string} id 功能 id
 * @returns {boolean} 打开着返回 true
 */
export function isEnabled(args, id) {
	const feature = FEATURES.find(item => item.id === id);
	return feature ? args[feature.arg] !== "0" : true;
}

/**
 * 给设置面板用的清单：每一项的名字、说明、识别依据、现在开没开。
 * @param {Record<string, string>} args 当前生效的参数
 * @returns {{id:string,arg:string,name:string,summary:string,on:string,off:string,basis:string,enabled:boolean}[]} 清单
 */
export const describeFeatures = args =>
	FEATURES.map(({ id, arg, name, agent, summary, on, off }) => ({
		id,
		arg,
		name,
		summary,
		on,
		off,
		basis: agent ? `请求的 User-Agent 以 ${agent} 开头` : "请求账号信息的接口",
		enabled: isEnabled(args, id),
	}));
