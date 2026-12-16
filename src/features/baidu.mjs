import { base64ToBytes, jpegSize } from "../core/bytes.mjs";
import { IMAGE_HOST, IMAGE_PATH, OAUTH_HOST, PANEL_PATH } from "../core/constants.mjs";
import { headerOf } from "../core/headers.mjs";
import { randomToken } from "../security/web-auth.mjs";
import { KEEP_PHOTO_CHARS, saveSearchCard } from "../siri/session.mjs";

/** 「搜索」没有追问。一次回答同时提供两处卡片文字和点开后的详情。 */
export const DEFAULT_SEARCH_PROMPT = [
	"识别照片主体，直接用中文回答。前两行按以下格式写纯文本，空一行再写详情。",
	"名称：物品名或场景名，尽量在 16 字内",
	"特征：一句最有辨识度的可见特征，尽量在 20 字内，不重复名称",
	"详情用简短段落补充有用信息，不要重复前两行。按需使用 ## 小标题、短横线列表和 **加粗**。",
	"如果主体是文字，读出重点，外文附中文翻译。无法确定品牌、型号或内容时如实说明，不要猜测。不要寒暄或使用 emoji。",
].join("\n");

/** 只有名称、特征和正文齐全才拆分。自定义提示词、旧卡片和错误消息保留全文。 */
export function parseSearchAnswer(text) {
	const [first, second, ...rest] = text.trim().split(/\r?\n/);
	const title = field(first, "名称");
	const feature = field(second, "特征");
	const body = rest.join("\n").trim();
	return title && feature && body ? { title, feature, body } : { title: "", feature: "", body: text };
}

function field(line, name) {
	const value = line?.replace(/\*\*/g, "").trim();
	return value?.startsWith(name + "：") || value?.startsWith(name + ":") ? value.slice(name.length + 1).trim() : "";
}

const SENTENCE_END = new RegExp("[。！？；!?;]|\\.(?=\\s|$)");
const PAUSE = new RegExp("[，,、]");

/** 普通回答取首句里的完整短语，型号中的连字符和小数点要保留。 */
export function searchLabels(text) {
	let { title, feature } = parseSearchAnswer(text);
	if (!title) {
		const line = text.trim().split(/\r?\n/, 1)[0].replace(/^[-#>]+\s*|[*`]/g, "");
		const [subject, detail] = line.split(SENTENCE_END, 1)[0].split(PAUSE, 2);
		title = field(line, "名称") || subject.trim();
		feature = detail?.trim();
	}
	return {
		title: title && Array.from(title).length <= 20 ? title : "识图结果",
		feature: feature && feature !== title && Array.from(feature).length <= 20 ? feature : "查看完整识别结果",
	};
}

/** 只接管 iOS 视觉智能的搜图请求，同一接口的其他客户端仍走原服务。 */
export const isVisualSearch = request => request.method === "POST" && /^SearchPartnerInferenceProvider\//i.test(headerOf(request.headers, "user-agent"));

/** 抓包中的表单只有一个 image 字段，内容为经过百分号编码的 JPEG base64。 */
export function readSearchPhoto({ headers, body }) {
	if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(headerOf(headers, "content-type"))) return null;
	if (typeof body !== "string" || !body.startsWith("image=") || body.length > 4194304 || body.includes("&")) return null;
	let data;
	try {
		data = decodeURIComponent(body.slice(6));
	} catch {
		return null;
	}
	if (!data || data.length > KEEP_PHOTO_CHARS || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
	const bytes = base64ToBytes(data);
	if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
	const size = jpegSize(bytes);
	if (!size?.width || !size.height) return null;
	return { ...size, part: { type: "image", mime: "image/jpeg", data } };
}

/** iOS 分别加载猜词图和结果缩略图。两处都指向本机，详情和预览使用独立的随机地址。 */
export function searchBody({ width, height, part }, text) {
	const id = randomToken();
	const preview = randomToken();
	const t = Date.now();
	saveSearchCard({ id, preview, t, text, photo: part.data });
	const page = `https://${OAUTH_HOST}${PANEL_PATH}vision/${id}`;
	const image = `https://${IMAGE_HOST}${IMAGE_PATH}vision/${preview}.jpg`;
	const { title, feature } = searchLabels(text);
	const logid = t % 1_000_000_000;
	return JSON.stringify({
		error_code: 0, error_msg: "succ", logid, support: "Siri 大模型",
		result: {
			err_code: 0, logid, intervened: 0,
			guessword_res: [{ word: feature, img_url: image, type: "TYPE_MLLM_GUESSWORD", confidence: 1, width, height, word_search_url: page }],
			res_data: {
				res_items: [{
					item_cate: "CATE_SIMI", site_name: "Siri 大模型", width, height, title, update_time: t,
					thumburl: image, fromurl: page, objurl: image, sim_level: 2, detail_page: page,
				}],
				sim_items: [], simi_result_page: page, result_page: page,
			},
		},
	});
}
