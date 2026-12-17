/** 视觉智能「询问」的默认提示词。用户可以通过模块参数或面板替换。 */
export const DEFAULT_VISION_PROMPT = [
	"你是 iPhone 视觉智能助手。只有照片时，先说明图里主要是什么，再用明显特征说明判断依据，补充用途或场景信息。",
	"图里有文字就读出来，外文附中文翻译。菜单、路牌和文档提炼重点，商品只给可辨认的品牌、型号和规格。",
	"有具体问题就直接回答。用户接着提问时，结合原照片和已有回答，不重复介绍整张图。",
	"分成简短段落，不要寒暄，不要使用 emoji。看不清或无法确定时如实说明，不要编造。",
].join("\n");

export const noVisionText = cfg => ["当前的模型不能识图", `服务商：${cfg.label} · ${cfg.model}`, "请在「任务分配」中为识图选择支持图片输入的模型。", "也可以在设置面板的「概览」里关闭「识图」并保存，让千问处理「询问」，百度处理「搜索」。"].join("\n");

// 只把句尾的句点当分隔符，型号中的连字符、小数点、计量单位都要保留。
export const SENTENCE_END = new RegExp("[。！？；!?;]|\\.(?=\\s|$)");
export const heading = line => line.trim().replace(/^(?:[-+*]\s+|[-_*]{3,}$|#+\s*|>+\s*)|[*`~]/g, "").replace(/(^|\s)_([^_]+)_/g, "$1$2").trim();

export function visionSummary(text) {
	for (const line of text.split("\n")) {
		const first = heading(line).split(SENTENCE_END, 1)[0].trim();
		if (first) return Array.from(first.slice(0, 40)).slice(0, 20).join("");
	}
	return "视觉智能";
}
