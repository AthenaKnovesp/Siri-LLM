import { readPhoto } from "../core/bytes.mjs";
import { IMAGE_HOST, IMAGE_PATH } from "../core/constants.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { loadArgs } from "../config/settings.mjs";
import { loadImage } from "../core/state.mjs";
import { searchPreview } from "../siri/session.mjs";

const PREFIX = `https://${IMAGE_HOST}${IMAGE_PATH}`;
const NOT_FOUND = {
	status: 404,
	headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
	body: Uint8Array.from("Not Found", char => char.charCodeAt(0)),
};

function localImage(url) {
	if (typeof url !== "string" || !url.startsWith(PREFIX)) return null;
	const match = /^(vision\/)?([0-9a-f]{32})\.(png|jpg|webp)$/.exec(url.slice(PREFIX.length).split("?", 1)[0]);
	if (!match) return null;
	const [, preview, id, ext] = match;
	const stored = preview ? { mime: "image/jpeg", b64: searchPreview(id) } : loadImage(id);
	const image = stored && readPhoto(stored.mime, stored.b64);
	if (!image || ext !== image.ext) return null;
	log.info(`返回本地图片 · ${image.bytes.length} 字节`);
	return {
		status: 200,
		headers: { "Content-Type": image.mime, "Cache-Control": preview ? "no-store" : "private, max-age=86400" },
		body: image.bytes,
	};
}

/** 地址无效、读取异常或数据损坏均在本机结束。交付一次，严禁回源。 */
export function run() {
	let response;
	try {
		setLogLevel(loadArgs().LogLevel);
		response = localImage(globalThis.$request?.url);
		if (!response) log.warn("本地图片不存在或已损坏");
	} catch {
		log.error("无法读取本地图片");
	}
	try {
		return complete({ response: response ?? NOT_FOUND });
	} catch {
		log.error("宿主未能接收图片响应。");
	}
}
