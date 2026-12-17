import { stripThinking } from "../llm/response.mjs";

/**
 * 创作（iOS 写作工具里的「撰写」）：提示词、输出格式、把模型的回答拆成「正文 + 修改建议」。
 *
 * 写作工具发来的请求和 Siri 发到同一个地址，区别是要求的返回格式：
 * {"body": "正文", "refinements": ["修改建议", "修改建议", "修改建议"]}。
 * 模型只管按约定的格式写出「正文 + 三条建议」，拆分和包装由脚本负责。
 */

/** 内置的创作提示词。可以用模块参数 ComposePrompt 或设置面板换成自己的 */
export const DEFAULT_COMPOSE_PROMPT = [
	"你是写作助手，帮用户写文字、改文字。用户会说想写什么，或者给出一段文字并说明怎么改。",
	"直接给出完整的成品，不要寒暄，不要解释你做了什么，不要在前后加说明。",
	"用户用什么语言提要求，就用什么语言写；用户指定了语言的除外。",
	"信息不够时按常理补全；确实要用户自己填的地方，用【】标出来，不要反问。",
	"改写时保留原文的事实、数字和专有名词。用户要求修改之前写的内容时，输出修改后的完整全文。",
	"续写时承接上文的人物、时间和语气，按用户要求决定是否保留前文。",
	"需要写日期、星期时，以系统提示最后给出的「当前时间」为准。",
	"用纯文本写，不要使用 Markdown 的标题和加粗，需要列表时用数字或短横线开头，除非用户明确要求；不要使用 emoji。",
].join("\n");

/**
 * 输出格式的要求。不管提示词是不是自定义的，都会附在后面：脚本靠这个格式拆分模型的回答，所以不能让用户改掉。
 * 分隔行用 @@@，因为它几乎不会出现在正文里。
 */
const FORMAT = [
	"回答的格式：先写正文；正文写完后，另起一行只写 @@@，再写 3 行，每行一条后续修改建议。",
	"修改建议是用户可能想接着提的要求，比如「改成更简短的版本」「换成更正式的语气」「改成要点列表」。每条不超过 15 个字，不要编号，和正文用同一种语言。",
	"除了正文、@@@ 和这 3 行建议，不要写别的内容。",
].join("\n");

/**
 * 创作请求用的系统提示词：提示词 + 输出格式的要求。
 * @param {string} persona 提示词（内置的或自己写的）
 * @returns {string} 交给模型的系统提示词
 */
export const composeSystem = persona => `${persona}\n\n${FORMAT}`;

/** 模型没给出建议（或给得不够三条）时补上的建议 */
export const DEFAULT_REFINEMENTS = ["改成更简短的版本", "换成更正式的语气", "换成更口语化的语气"];
/** 出错、没有真正的内容时用的建议：和 Siri 回答里的 suggestions 一样，三个空字符串 */
export const BLANK_REFINEMENTS = ["", "", ""];

/** 单独写着 @@@ 的一行；模型有时会给它加上 Markdown 的加粗、引用符号，一并认 */
const DIVIDER = /^[\s*_`>-]*@{3,}[\s*_`-]*$/;
/** 建议前面可能带的列表符号、引号；后面可能带的引号。中文放在数组里：打包时字符串里的中文会被转义成纯 ASCII，写在正则字面量里则不会 */
const LEADING = new Set(["-", "*", ">", "•", "·", "–", "—", "「", "“", '"', "'", " ", "\t"]);
const TRAILING = new Set(["」", "”", '"', "'", " "]);
/** 编号：1.  1)  1、  1）  1． */
const NUMBERING = new RegExp(`^\\d{1,2}\\s*[.)${["、", "）", "．"].join("")}]\\s*`);
/** 一条建议最多多少个字 */
const MAX_REFINEMENT = 30;

/**
 * 整理一行建议：去掉列表符号、编号、引号，过长的截断。
 * @param {string} line 模型写的一行
 * @returns {string} 整理后的建议；整理完是空的返回空字符串
 */
function cleanRefinement(line) {
	const chars = Array.from(stripThinking(line).trim());
	while (chars.length > 0 && LEADING.has(chars[0])) chars.shift();
	while (chars.length > 0 && TRAILING.has(chars.at(-1))) chars.pop();
	return Array.from(chars.join("").replace(NUMBERING, "").trim()).slice(0, MAX_REFINEMENT).join("");
}

/**
 * 把模型的回答拆成「正文」和「三条修改建议」。
 * 约定的格式是：正文，单独一行 @@@，再是 3 行建议。没有 @@@ 时整段都是正文；建议不够三条时用 DEFAULT_REFINEMENTS 补齐。
 * 以最后一个单独成行的 @@@ 为界，所以正文里即使写了一行 @@@ 也不会被误拆。
 * @param {string} raw 模型的回答
 * @param {boolean} [strict] 检测写作能力时要求三条来自模型的建议
 * @returns {{body:string,refinements:string[]}|null} 正文和三条建议；严格检测未通过时返回 null
 */
export function splitCompose(raw, strict = false) {
	raw = stripThinking(raw);
	const text = raw.trim().replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/i, "$1");
	// 有些模型直接返回 iOS 的 JSON 格式。只提取合规正文，绝不照读破损的信封。
	if (/^\{/.test(text) && /"(?:body|refinements)"\s*:/.test(text)) {
		let json;
		try { json = JSON.parse(text); } catch { return null; }
		if (typeof json.body !== "string" || !Array.isArray(json.refinements) || !json.refinements.every(line => typeof line === "string" && !/[\r\n]/.test(line))) return null;
		const body = stripThinking(json.body).trim();
		if (!body || strict && json.refinements.length !== 3) return null;
		raw = [body, "@@@", ...json.refinements].join("\n");
	}
	const lines = raw.trim().split(/\r?\n/);
	const at = lines.findLastIndex(line => DIVIDER.test(line));
	if (at < 0) return strict ? null : { body: lines.join("\n").trim(), refinements: [...DEFAULT_REFINEMENTS] };
	const suggestions = lines.slice(at + 1).map(cleanRefinement).filter(Boolean);
	const refinements = [...new Set(suggestions)].slice(0, 3);
	if (strict && (at === 0 || suggestions.length !== 3 || refinements.length < 3)) return null;
	for (const fallback of DEFAULT_REFINEMENTS) if (refinements.length < 3 && !refinements.includes(fallback)) refinements.push(fallback);
	return { body: lines.slice(0, at).join("\n").trim(), refinements };
}
