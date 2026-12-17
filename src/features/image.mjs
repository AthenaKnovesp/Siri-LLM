import { secondsLeft } from "../core/budget.mjs";
import { MAX_IMAGE_BYTES, bytesToBase64, describeImage, imageBytes } from "../core/bytes.mjs";
import { IMAGE_HOST, IMAGE_PATH, USER_AGENT } from "../core/constants.mjs";
import { fetch } from "../core/deps.mjs";
import { headerOf } from "../core/headers.mjs";
import { saveImage } from "../core/state.mjs";
import { apiRoot, endpoint, fetchWithRetry, mergeHeaders } from "../llm/index.mjs";
import { UpstreamError, networkError, notJsonError, replyError, responseError } from "../llm/errors.mjs";
import { readReport } from "../llm/response.mjs";
import { echoesCredentials } from "../security/redact.mjs";
import { randomToken } from "../security/web-auth.mjs";
import { GEMINI_ROOT, isGeminiURL, origin, splitServiceURL } from "../config/urls.mjs";

export { MAX_IMAGE_BYTES };

export const IMAGE_TOOL = {
	name: "generate_image",
	description: "只在用户明确要求画图、制作头像或壁纸、重新出图时调用。追问时把原主题和改动写进描述。根据描述重新生成一张图，不能直接修改原图。",
	parameters: {
		type: "object",
		properties: {
			prompt: { type: "string", description: "给绘图模型的完整英文描述，写明主体、风格、构图、光线和色调。" },
			caption: { type: "string", description: "用用户的语言写一两句话，向用户说明画了什么。" },
		},
		required: ["prompt", "caption"],
		additionalProperties: false,
	},
};

/** Gemini 使用原生 generateContent。其余按各自预设调用 images/generations，不代改用户选择的型号或画质。 */
export function buildImageRequest(image, prompt) {
	const headers = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": image.userAgent || USER_AGENT };
	if (isGeminiURL(image.baseURL)) {
		const [, query] = splitServiceURL(image.baseURL);
		return {
			url: `${GEMINI_ROOT}/models/${encodeURIComponent(image.model.replace(/^models\//, ""))}:generateContent${query}`,
			headers: mergeHeaders({ ...headers, ...(image.key && { "x-goog-api-key": image.key }) }, image.headers),
			body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["IMAGE"] } }),
		};
	}
	if (image.extra?.n !== undefined && image.extra.n !== 1) throw new UpstreamError("每次只能生成一张图片。");
	return {
		url: endpoint(apiRoot(image.baseURL), "/images/generations"),
		headers: mergeHeaders({ ...headers, ...(image.key && { Authorization: `Bearer ${image.key}` }) }, image.headers),
		body: JSON.stringify({ model: image.model, prompt, ...image.extra }),
	};
}

// 只显示已知的结束原因，不回显上游文字、思考草图或不明错误码。
const imageReason = reason => ["PROHIBITED_CONTENT", "SAFETY", "IMAGE_SAFETY", "NO_IMAGE", "IMAGE_OTHER", "MAX_TOKENS", "RECITATION"].includes(reason) ? `（${reason}）` : "";
const missing = () => new UpstreamError("上游没有返回图片。");

function geminiImage(json) {
	const blocked = json.promptFeedback?.blockReason;
	if (blocked) throw new UpstreamError(`上游拦截了这个描述${imageReason(blocked)}，换个说法再试。`);
	const candidate = json.candidates?.[0];
	const reason = candidate?.finishReason;
	if (reason !== undefined && reason !== "STOP") throw new UpstreamError(`上游没有出图${imageReason(reason)}。`);
	const parts = candidate?.content?.parts;
	if (!Array.isArray(parts)) throw missing();
	let said = false;
	for (const part of parts) {
		if (!part || part.thought) continue;
		const blob = part.inlineData ?? part.inline_data;
		if (typeof blob?.data === "string" && blob.data) return { b64: blob.data, mime: blob.mimeType ?? blob.mime_type };
		if (typeof part.text === "string" && part.text.trim()) said = true;
	}
	if (said) throw new UpstreamError("上游只回了文字，没有出图。");
	throw missing();
}

/** 支持普通图片响应及 Gemini 原生响应，绘图用量与首次对话的用量分别记录。 */
export function parseImageResponse(status, body, contentType, metrics) {
	if (!Number.isInteger(status)) throw missing();
	if (status < 200 || status >= 300) throw responseError(status, body);
	let json;
	try {
		json = JSON.parse(body);
	} catch {
		throw notJsonError(status, typeof body === "string" ? body : "", contentType);
	}
	if (json?.error || json?.status === "failed") throw replyError(json);
	if (!json || json.status === "incomplete") throw missing();
	if (metrics && (json.usage || json.usageMetadata)) {
		const counts = json.usageMetadata;
		const report = {};
		readReport(report, { usage: json.usage ?? {
			input_tokens: counts.promptTokenCount, output_tokens: counts.candidatesTokenCount,
			reasoning_tokens: counts.thoughtsTokenCount, input_tokens_details: { cached_tokens: counts.cachedContentTokenCount },
		} });
		if (Object.keys(report).length) metrics.imageUsage = report;
	}
	if (Array.isArray(json.candidates) || json.promptFeedback) return geminiImage(json);
	// OpenAI 风格是 data[]，硅基流动等是 images[]。
	const items = json.data ?? json.images;
	if (!Array.isArray(items)) throw missing();
	const item = items[0];
	const b64 = item?.b64_json ?? item?.b64;
	if (typeof b64 === "string" && b64) return { b64 };
	if (item?.url !== undefined) {
		if (!origin(item.url)) throw new UpstreamError("图片下载地址无效。");
		return { url: item.url };
	}
	throw missing();
}

/** 下载只带公共请求头，GET 沿用已验证的下载重试规则，次数和耗时与生成分开。 */
async function downloadImage(url, timeout, policy, metrics) {
	const started = Date.now();
	const count = { calls: 0 };
	let response;
	try {
		response = await fetchWithRetry({ url, method: "GET", headers: { Accept: "image/*", "User-Agent": USER_AGENT }, timeout, "binary-mode": true, ...(policy && { policy }) }, Date.now, undefined, count);
	} catch (error) {
		throw networkError("下载图片失败：", error);
	} finally {
		metrics.downloadCalls = count.calls;
		metrics.downloadMs = Date.now() - started;
	}
	if (!Number.isInteger(response.status)) throw missing();
	if (response.status < 200 || response.status >= 300) throw new UpstreamError(`下载图片失败：HTTP ${response.status}`, response.status);
	const data = response.bodyBytes ?? response.body;
	if (!ArrayBuffer.isView(data)) throw new UpstreamError("下载图片失败：拿到的不是图片数据。");
	const mime = headerOf(response.headers, "content-type").split(";", 1)[0].trim().toLowerCase();
	return { bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), mime: mime.startsWith("image/") ? mime : undefined };
}

const megabytes = size => (Math.ceil(size / 1e5) / 10).toFixed(1);
function limit(size) {
	if (size > MAX_IMAGE_BYTES) throw new UpstreamError(`图片太大（${megabytes(size)} MB），超过了本地能存的 ${megabytes(MAX_IMAGE_BYTES)} MB。请换更小的尺寸，或让绘图服务返回 JPEG。`);
}

// 同一次调用只读地使用生成结果，面板和 Siri 直接复用已验证的标准编码及格式。
const generated = new WeakMap();
export const imageBase64 = bytes => generated.get(bytes)?.b64 ?? bytesToBase64(bytes);

export function inspectImage(bytes) {
	limit(bytes.length);
	const info = generated.get(bytes)?.info ?? describeImage(bytes);
	if (!info.known) throw new UpstreamError("上游返回的图片格式不支持或数据不完整（只支持 PNG、JPEG、WebP）。");
	return info;
}

function checkTime(remaining) {
	if (!Number.isFinite(remaining) || remaining <= 0) throw Object.assign(new UpstreamError("脚本等待超时。"), { category: "script_timeout" });
}

/** 每个任务最多发一次计费 POST。生成、解析、下载和图片校验共用本次剩余时间。 */
export async function generateImage(image, prompt, { timeout, policy, metrics = {} }) {
	const started = Date.now();
	metrics.stage = "image";
	try {
		if (typeof prompt !== "string" || !prompt.trim()) throw new UpstreamError("缺少有效的绘图描述。");
		if (echoesCredentials(image, { text: prompt, toolCalls: [] })) throw new UpstreamError("绘图描述包含认证信息，已拦截。");
		const request = buildImageRequest(image, prompt);
		checkTime(timeout);
		let response;
		try {
			metrics.imageCalls = (metrics.imageCalls ?? 0) + 1;
			response = await fetch({ ...request, method: "POST", timeout, ...(policy && { policy }) });
		} catch (error) {
			throw networkError("连不上画图服务：", error);
		}
		const result = parseImageResponse(response.status, response.body, headerOf(response.headers, "content-type"), metrics);
		let bytes, mime;
		if (result.b64) {
			limit(result.b64.length * 3 / 4);
			bytes = imageBytes(result.b64);
			if (!bytes) throw new UpstreamError("上游图片的 Base64 格式无效。");
			mime = result.mime;
		} else {
			metrics.stage = "download";
			let url;
			try {
				url = decodeURIComponent(result.url);
			} catch {
				throw new UpstreamError("图片下载地址无效。");
			}
			if (echoesCredentials(image, { text: url, toolCalls: [] })) throw new UpstreamError("图片下载地址包含认证信息，已拦截。");
			const left = secondsLeft(started, timeout);
			checkTime(left);
			({ bytes, mime } = await downloadImage(result.url, left, policy, metrics));
		}
		const info = inspectImage(bytes);
		if (mime !== undefined && mime !== info.mime) throw new UpstreamError("图片格式与声明的类型不符。");
		checkTime(started + timeout * 1000 - Date.now());
		generated.set(bytes, { info, b64: result.b64 });
		delete metrics.stage;
		return bytes;
	} catch (error) {
		metrics.category = error.category || (error.status ? "http" : metrics.stage);
		if (error.status) metrics.status = error.status;
		throw error;
	} finally {
		metrics.imageMs = Math.max(0, Date.now() - started - (metrics.downloadMs ?? 0));
	}
}

export function publishImage(bytes, metrics) {
	const info = inspectImage(bytes);
	const id = randomToken();
	if (saveImage({ id, mime: info.mime, b64: imageBase64(bytes) }) === false && metrics) metrics.storage = "image";
	return { url: `https://${IMAGE_HOST}${IMAGE_PATH}${id}.${info.ext}`, width: info.width, height: info.height };
}
