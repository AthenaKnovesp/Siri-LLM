/**
 * 字节与 base64、图片格式识别。不依赖 atob / btoa / Buffer / TextDecoder，Surge 的各个脚本引擎里都能用。
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// 每块给 Surge 的 4 MB 单值限制留出余量。四块共能容纳 9 MB 图片。
export const CHUNK_CHARS = 3_000_000;
export const MAX_CHUNKS = 4;
export const MAX_IMAGE_BYTES = CHUNK_CHARS * MAX_CHUNKS * 3 / 4;
/** 字符 → 6 位数值；同时接受 URL 安全写法的 - 和 _。不是 base64 的字符（空白、换行、= 补位）是 255 */
const LOOKUP = (() => {
	const table = new Uint8Array(128).fill(255);
	for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
	table[45] = 62;
	table[95] = 63;
	return table;
})();

/** 一个字符的 6 位数值；不是 base64 字符（含非 ASCII）时是 255 */
const sextet = code => (code < 128 ? LOOKUP[code] : 255);

/** 图片只接受标准 Base64，补位及末字节的空位也要合法。无效或空内容返回 0。 */
export function base64Size(text) {
	if (typeof text !== "string" || !text || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return 0;
	const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
	if (pad && (sextet(text.charCodeAt(text.length - pad - 1)) & (pad === 2 ? 15 : 3))) return 0;
	return text.length * 3 / 4 - pad;
}

/** 照片和绘图都先校验、限长，再按确定的长度分配一次缓冲区；凭据等仍用宽松解码。 */
export function imageBytes(text) {
	if (typeof text !== "string" || text.length > CHUNK_CHARS * MAX_CHUNKS) return null;
	const size = base64Size(text);
	if (!size) return null;
	const out = new Uint8Array(size);
	for (let i = 0, j = 0; i < text.length; i += 4) {
		const a = LOOKUP[text.charCodeAt(i)], b = LOOKUP[text.charCodeAt(i + 1)];
		const c = LOOKUP[text.charCodeAt(i + 2)], d = LOOKUP[text.charCodeAt(i + 3)];
		out[j++] = a << 2 | b >> 4;
		if (j < size) out[j++] = b << 4 | c >> 2;
		if (j < size) out[j++] = c << 6 | d;
	}
	return out;
}

/**
 * 字节 → base64 文本。
 * @param {Uint8Array} bytes 原始字节
 * @returns {string} 带 = 补位的 base64
 */
export function bytesToBase64(bytes) {
	const parts = [];
	// 3000 字节编码成 4000 个 ASCII 字符；复用临时缓冲区，避免逐个拼接大图字符串。
	const out = new Uint8Array(Math.min(4000, Math.ceil(bytes.length / 3) * 4));
	for (let start = 0; start < bytes.length; start += 3000) {
		const end = Math.min(start + 3000, bytes.length);
		let j = 0;
		for (let i = start; i < end; i += 3) {
			const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
			out[j++] = ALPHABET.charCodeAt(a >> 2);
			out[j++] = ALPHABET.charCodeAt((a & 3) << 4 | b >> 4);
			out[j++] = i + 1 < end ? ALPHABET.charCodeAt((b & 15) << 2 | c >> 6) : 61;
			out[j++] = i + 2 < end ? ALPHABET.charCodeAt(c & 63) : 61;
		}
		parts.push(String.fromCharCode.apply(null, j === out.length ? out : out.subarray(0, j)));
	}
	return parts.join("");
}

/**
 * base64 文本 → 字节。空白、换行、= 补位都会被忽略，也接受 URL 安全写法。
 * 边读边跳过，不先生成一份清洗过的长字符串：几 MB 的图片多一份拷贝，手机上的脚本内存就吃紧了。
 * @param {string} text base64 文本
 * @returns {Uint8Array} 解码后的字节
 */
export function base64ToBytes(text) {
	let valid = 0;
	for (let i = 0; i < text.length; i++) if (sextet(text.charCodeAt(i)) !== 255) valid++;
	const out = new Uint8Array(Math.floor((valid * 3) / 4));
	let written = 0;
	let buffer = 0;
	let bits = 0;
	for (let i = 0; i < text.length; i++) {
		const value = sextet(text.charCodeAt(i));
		if (value === 255) continue;
		buffer = (buffer << 6) | value;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[written++] = (buffer >> bits) & 0xff;
			buffer &= (1 << bits) - 1;
		}
	}
	return out;
}

/**
 * 随机的十六进制字符串，用作各种 ID。不涉及安全，所以直接用 Math.random。
 * @param {number} length 字符数
 * @returns {string} 小写十六进制
 */
export const randomHex = length => Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join("");

/** JPEG 必须包含完整的帧、扫描数据和 EOI。扫描内允许转义字节及重启标记。 */
export function jpegSize(bytes) {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
	const be16 = i => (bytes[i] << 8) | bytes[i + 1];
	let width, height, components, scanned = false;
	for (let i = 2; i + 1 < bytes.length;) {
		if (bytes[i++] !== 0xff) return null;
		while (bytes[i] === 0xff) i++;
		const marker = bytes[i++];
		if (marker === 0xd9) return scanned && i === bytes.length ? { width, height } : null;
		if (marker === 1) continue;
		const size = be16(i);
		if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || size < 2 || i + size > bytes.length) return null;
		if (marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
			height = be16(i + 3);
			width = be16(i + 5);
			components = bytes[i + 7];
			if (!width || !height || !components || size !== 8 + 3 * components) return null;
		}
		if (marker !== 0xda) {
			i += size;
			continue;
		}
		const count = bytes[i + 2];
		if (!components || !count || count > components || size !== 6 + 2 * count) return null;
		const start = i + size;
		i = bytes.indexOf(0xff, start);
		while (i >= 0 && (bytes[i + 1] === 0 || (bytes[i + 1] >= 0xd0 && bytes[i + 1] <= 0xd7))) i = bytes.indexOf(0xff, i + 2);
		if (i <= start) return null;
		scanned = true;
	}
	return null;
}

const tag = (bytes, offset) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
// CRC32 slicing-by-4。只在首次检查图片时创建四张 1 KiB 表，普通文字请求不分配。
let crcTables;
function makeCrcTables() {
	const a = Uint32Array.from({ length: 256 }, (_, n) => {
		for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
		return n;
	});
	const next = n => (n >>> 8) ^ a[n & 255];
	const b = a.map(next), c = b.map(next);
	return [a, b, c, c.map(next)];
}

/** PNG 块和本地图片的标准 Base64 都用 CRC32 检出意外损坏。 */
export function crc32(bytes, start = 0, end = bytes.length) {
	const [a, b, c, d] = crcTables ??= makeCrcTables();
	const text = typeof bytes === "string";
	const view = text ? null : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let crc = -1, i = start;
	for (; i + 4 <= end; i += 4) {
		crc ^= text ? bytes.charCodeAt(i) | bytes.charCodeAt(i + 1) << 8 | bytes.charCodeAt(i + 2) << 16 | bytes.charCodeAt(i + 3) << 24 : view.getUint32(i, true);
		crc = d[crc & 255] ^ c[crc >>> 8 & 255] ^ b[crc >>> 16 & 255] ^ a[crc >>> 24];
	}
	for (; i < end; i++) crc = (crc >>> 8) ^ a[(crc ^ (text ? bytes.charCodeAt(i) : bytes[i])) & 255];
	return ~crc >>> 0;
}

/** PNG 从 IHDR 到 IEND 逐块检查长度及 CRC，至少要有一段图像数据。 */
function pngSize(bytes, view) {
	const be32 = i => view.getUint32(i);
	if (bytes.length < 45 || be32(0) !== 0x89504e47 || be32(4) !== 0x0d0a1a0a || be32(8) !== 13 || tag(bytes, 12) !== "IHDR") return null;
	const width = be32(16), height = be32(20);
	const depth = bytes[24], color = bytes[25];
	const depths = [[1, 2, 4, 8, 16], null, [8, 16], [1, 2, 4, 8], [8, 16], null, [8, 16]];
	if (!width || !height || (width | height) < 0 || !depths[color]?.includes(depth) || bytes[26] || bytes[27] || bytes[28] > 1) return null;
	let data = 0, palette = false;
	for (let i = 8; i + 12 <= bytes.length;) {
		const n = be32(i), kind = tag(bytes, i + 4);
		const end = i + 8 + n;
		if (end + 4 > bytes.length || be32(end) !== crc32(bytes, i + 4, end)) return null;
		if (kind === "IHDR" && i !== 8) return null;
		if (kind === "PLTE") palette = n > 0 && n <= 768 && n % 3 === 0;
		if (kind === "IDAT") data += n;
		if (kind === "IEND") return !n && data > 6 && end + 4 === bytes.length && (color !== 3 || palette) ? { width, height } : null;
		i = end + 4;
	}
	return null;
}

/** WebP 的扩展头只声明画布大小，还需要实际图像或动画帧。 */
function webpSize(bytes, view) {
	const le32 = i => view.getUint32(i, true);
	const le24 = i => bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
	if (bytes.length < 26 || tag(bytes, 0) !== "RIFF" || tag(bytes, 8) !== "WEBP" || le32(4) !== bytes.length - 8) return null;
	function raster(kind, i, n) {
		if (kind === "VP8L" && n > 5 && bytes[i] === 0x2f && !(bytes[i + 4] & 0xe0)) {
			const bits = le32(i + 1);
			return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
		}
		if (kind === "VP8 " && n > 10 && !(bytes[i] & 1) && le24(i + 3) === 0x2a019d) {
			const width = view.getUint16(i + 6, true) & 0x3fff, height = view.getUint16(i + 8, true) & 0x3fff;
			if (width && height) return { width, height };
		}
		return null;
	}
	let canvas, pixels, animated, animation;
	for (let i = 12; i < bytes.length;) {
		if (i + 8 > bytes.length) return null;
		const kind = tag(bytes, i), n = le32(i + 4);
		const p = i + 8;
		i = p + n + (n & 1);
		if (i > bytes.length) return null;
		if (kind === "VP8X") {
			if (p !== 20 || n !== 10) return null;
			animated = bytes[p] & 2;
			canvas = { width: le24(p + 4) + 1, height: le24(p + 7) + 1 };
			if (canvas.width * canvas.height > 0xffffffff) return null;
		} else if (kind === "VP8L" || kind === "VP8 ") {
			if (animated || pixels) return null;
			pixels = raster(kind, p, n);
			if (!pixels || canvas && (pixels.width !== canvas.width || pixels.height !== canvas.height)) return null;
		} else if (kind === "ANIM" && animated) {
			animation = n === 6;
		} else if (kind === "ANMF" && animated) {
			if (!animation || n < 24) return null;
			const w = le24(p + 6) + 1, h = le24(p + 9) + 1;
			if (2 * le24(p) + w > canvas.width || 2 * le24(p + 3) + h > canvas.height) return null;
			let frame = p + 16;
			if (tag(bytes, frame) === "ALPH") {
				const alpha = le32(frame + 4);
				frame += 8 + alpha + (alpha & 1);
			}
			if (frame + 8 > p + n) return null;
			const length = le32(frame + 4);
			if (frame + 8 + length > p + n) return null;
			const size = raster(tag(bytes, frame), frame + 8, length);
			if (size?.width !== w || size.height !== h) return null;
			pixels = canvas;
		}
	}
	return pixels;
}

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** 只根据实际数据认定格式和尺寸。known=false 的占位信息不可用于交付。 */
export function describeImage(bytes) {
	if (ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1) {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
		const mime = bytes[0] === 0xff ? "image/jpeg" : bytes[0] === 0x89 ? "image/png" : "image/webp";
		const size = mime === "image/jpeg" ? jpegSize(bytes) : mime === "image/png" ? pngSize(bytes, view) : webpSize(bytes, view);
		if (size) return { mime, ext: EXTENSIONS[mime], ...size, known: true };
	}
	return { mime: "image/png", ext: "png", width: 1024, height: 1024, known: false };
}

/** 从输入或本地存储读取照片。声明的 MIME 必须与实际内容匹配。 */
export function readPhoto(mime, data) {
	if (typeof mime !== "string" || !Object.hasOwn(EXTENSIONS, mime)) return null;
	const bytes = imageBytes(data);
	if (!bytes) return null;
	const info = describeImage(bytes);
	return info.known && info.mime === mime ? { ...info, bytes } : null;
}

export const validPhoto = (mime, data) => !!readPhoto(mime, data);
