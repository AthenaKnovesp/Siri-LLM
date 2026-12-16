import { base64ToBytes, jpegSize } from "../core/bytes.mjs";
import { IMAGE_HOST, IMAGE_PATH, OAUTH_HOST, PANEL_PATH } from "../core/constants.mjs";
import { headerOf } from "../core/headers.mjs";
import { randomToken } from "../security/web-auth.mjs";
import { KEEP_PHOTO_CHARS, saveSearchCard } from "../siri/session.mjs";
import { visionSummary } from "./vision.mjs";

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
	const title = visionSummary(text);
	const logid = t % 1_000_000_000;
	return JSON.stringify({
		error_code: 0, error_msg: "succ", logid, support: "Siri 大模型",
		result: {
			err_code: 0, logid, intervened: 0,
			guessword_res: [{ word: title, img_url: image, type: "TYPE_MLLM_GUESSWORD", confidence: 1, width, height, word_search_url: page }],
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
