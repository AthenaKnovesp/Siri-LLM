import { base64ToBytes } from "../core/bytes.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { loadArgs } from "../config/settings.mjs";
import { loadImage } from "../core/state.mjs";
import { searchPreview } from "../siri/session.mjs";

/** 返回给 Surge 的 404 内容（binary-body-mode 下响应体要是字节） */
const NOT_FOUND = Uint8Array.from("Not Found", char => char.charCodeAt(0));

/**
 * http-request 脚本入口：从本机读取生成的图片或搜图预览。
 * @returns {void}
 */
export function run() {
	const path = (globalThis.$request?.url ?? "").split("?", 1)[0];
	const preview = /\/vision\/([0-9a-f]{32})\.jpg$/.exec(path)?.[1];
	try {
		setLogLevel(loadArgs().LogLevel);
		const id = /\/([0-9a-f]+)\.(?:png|jpg|webp)$/.exec(path)?.[1];
		const image = preview ? { mime: "image/jpeg", b64: searchPreview(preview) } : id ? loadImage(id) : null;
		if (!image?.b64) {
			log.warn(id ? "本地没有这张图片" : "图片地址格式不对");
			return complete({ response: { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: NOT_FOUND } });
		}
		const bytes = base64ToBytes(image.b64);
		log.info(`返回本地图片 · ${bytes.length} 字节`);
		complete({ response: { status: 200, headers: { "Content-Type": image.mime, "Cache-Control": preview ? "no-store" : "public, max-age=86400" }, body: bytes } });
	} catch (error) {
		log.error(error?.message ?? error);
		complete(preview ? { response: { status: 404, body: NOT_FOUND } } : {});
	}
}
