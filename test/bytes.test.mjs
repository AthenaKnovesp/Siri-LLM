import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_IMAGE_BYTES, base64Size, base64ToBytes, bytesToBase64, crc32, describeImage, imageBytes, randomHex, readPhoto, validPhoto } from "../src/core/bytes.mjs";
import { fakeJpeg, fakePng, fakeWebp } from "./helpers.mjs";

test("base64：各种长度（含补位、跨 3000 字节分段）的编码与 Node 的 Buffer 一致，且能还原", () => {
	for (const length of [0, 1, 2, 3, 4, 5, 100, 2999, 3000, 3001, 3002, 3003, 7000]) {
		const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) & 255);
		const expected = Buffer.from(bytes).toString("base64");
		assert.equal(bytesToBase64(bytes), expected, `编码 ${length} 字节`);
		assert.deepEqual([...base64ToBytes(expected)], [...bytes], `还原 ${length} 字节`);
		assert.equal(base64Size(expected), length);
		if (length) assert.deepEqual(imageBytes(expected), bytes);
	}
});

test("图片 Base64 严格校验字母表、补位、末字节空位及长度，超上限时不解码", () => {
	for (const data of ["aaa+", "AAA=", "AA=="]) assert.deepEqual([...imageBytes(data)], [...Buffer.from(data, "base64")]);
	for (const data of ["", null, [], {}, 123, "A", "====", "AA=A", "AB==", "AAB=", "AA__", "AA-A", "Q\nJD", "Q🙂D", "QUJD\n"]) {
		assert.equal(base64Size(data), 0);
		assert.equal(imageBytes(data), null);
	}
	assert.equal(imageBytes("A".repeat(MAX_IMAGE_BYTES * 4 / 3 + 4)), null);
	assert.equal(crc32("123456789"), 0xcbf43926);
	assert.equal(crc32(Uint8Array.from("123456789", c => c.charCodeAt(0))), 0xcbf43926);
});

test("base64ToBytes：容忍换行、缺少补位、URL 安全写法", () => {
	const bytes = Uint8Array.from([251, 255, 254, 1, 2, 3, 4]);
	const standard = Buffer.from(bytes).toString("base64");
	assert.deepEqual([...base64ToBytes(`${standard.slice(0, 4)}\r\n${standard.slice(4)}`)], [...bytes]);
	assert.deepEqual([...base64ToBytes(standard.replace(/=+$/, ""))], [...bytes]);
	assert.deepEqual([...base64ToBytes(Buffer.from(bytes).toString("base64url"))], [...bytes]);
});

test("base64ToBytes：夹着空白、换行、多余的补位和非 ASCII 字符也能还原；结果的缓冲区不多不少", () => {
	for (const length of [0, 1, 2, 3, 4, 5, 76, 77, 1000, 4097]) {
		const bytes = Uint8Array.from({ length }, (_, i) => (i * 131 + 7) & 255);
		const noisy = Buffer.from(bytes)
			.toString("base64")
			.replace(/(.{7})/g, "$1 \r\n\t中é\u{20bb7}");
		const out = base64ToBytes(`  ${noisy}=\n=`);
		assert.deepEqual([...out], [...bytes], `${length} 字节`);
		assert.equal(out.buffer.byteLength, length, `${length} 字节的缓冲区大小`);
	}
});

test("describeImage：PNG / JPEG / WebP（三种编码）的格式与宽高", () => {
	assert.deepEqual(describeImage(fakePng(1024, 768, 10)), { mime: "image/png", ext: "png", width: 1024, height: 768, known: true });
	assert.deepEqual(describeImage(fakeJpeg(640, 1136)), { mime: "image/jpeg", ext: "jpg", width: 640, height: 1136, known: true });
	for (const kind of ["VP8X", "VP8L", "VP8 "]) {
		assert.deepEqual(describeImage(fakeWebp(kind, 1536, 1024)), { mime: "image/webp", ext: "webp", width: 1536, height: 1024, known: true }, kind);
	}
});

test("describeImage：JPEG 前面有别的段（如 EXIF）也能找到尺寸；认不出的格式按 PNG 1024 处理并标记 known=false", () => {
	const app1 = [0xff, 0xe1, 0, 6, 1, 2, 3, 4];
	const jpeg = fakeJpeg(800, 600);
	const withExif = Uint8Array.from([...jpeg.slice(0, 2), ...app1, ...jpeg.slice(2)]);
	assert.deepEqual([describeImage(withExif).width, describeImage(withExif).height], [800, 600]);
	assert.deepEqual(describeImage(Uint8Array.from([1, 2, 3, 4, 5])), { mime: "image/png", ext: "png", width: 1024, height: 1024, known: false });
});

test("输入照片：内容、尺寸和 MIME 必须一致，截断、空帧或错误类型不会变成可交付图片", () => {
	for (const [bytes, mime] of [[fakePng(31, 49), "image/png"], [fakeJpeg(31, 49), "image/jpeg"], [fakeWebp("VP8X", 31, 49), "image/webp"]]) {
		const data = bytesToBase64(bytes);
		assert.equal(validPhoto(mime, data), true);
		const image = readPhoto(mime, data);
		assert.deepEqual([image.width, image.height], [31, 49]);
		assert.deepEqual(image.bytes, bytes);
		for (const wrong of ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "text/html", "", ["image/png"], undefined]) {
			if (wrong !== mime) assert.equal(validPhoto(wrong, data), false);
		}
		for (let n = 0; n < bytes.length; n++) assert.equal(describeImage(bytes.subarray(0, n)).known, false);
		const padded = new Uint8Array(bytes.length + 2);
		padded.set(bytes, 1);
		assert.equal(describeImage(padded.subarray(1, -1)).mime, mime);
	}
	for (const bytes of [
		fakePng(0, 0), fakeJpeg(0, 100), fakeJpeg(100, 0), fakePng(1, 1).subarray(0, 33), Uint8Array.of(255, 216, 255, 217),
		Uint8Array.of(255, 216, 255, 192, 0, 17, 8, 0, 1, 0, 2, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 255, 217),
		fakeWebp("XXXX", 24, 25), fakeWebp("VP8 ", 0, 50),
	]) assert.equal(describeImage(bytes).known, false);
});

test("图片完整性：PNG 校验签名、数据、CRC；JPEG 校验扫描段；WebP 核对 RIFF 长度、画布和位流", () => {
	const png = fakePng(4, 8, 40);
	for (const offset of [4, 11, 15, 22, 30, 52, png.length - 13, png.length - 1]) {
		const changed = png.slice();
		changed[offset] ^= 1;
		assert.equal(describeImage(changed).known, false);
	}
	const jpeg = fakeJpeg(4, 8);
	const offset = jpeg.length - 3;
	const emptyScan = Uint8Array.from([...jpeg.slice(0, offset), 255, 217]);
	assert.equal(describeImage(emptyScan).known, false);
	const stuffed = Uint8Array.from([...jpeg.slice(0, offset), 255, 0, 1, 255, 208, 15, 255, 217]);
	assert.equal(describeImage(stuffed).known, true);
	const webp = fakeWebp("VP8X", 20, 20);
	for (const i of [4, 16, 24, 27, 30, 38]) {
		const changed = webp.slice();
		changed[i] ^= 1;
		assert.equal(describeImage(changed).known, false);
	}
	const header = webp.slice(0, 30);
	header[4] = 22;
	assert.equal(describeImage(header).known, false);
});

test("randomHex：长度和字符集", () => {
	assert.match(randomHex(32), /^[0-9a-f]{32}$/);
	assert.notEqual(randomHex(32), randomHex(32));
});

test("CRC32 在切片偏移、各种尾段和高位字节上与逐位标准算法相同", () => {
	const bytes = Uint8Array.from({ length: 1027 }, (_, i) => i * 61);
	const text = String.fromCharCode(...bytes);
	for (let offset = 0; offset < 5; offset++) {
		for (const len of [0, 1, 2, 3, 4, 17, 254, 255, 256, 257, 1019]) {
			let crc = -1;
			for (const byte of bytes.subarray(offset, offset + len)) {
				crc ^= byte;
				for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
			}
			const expected = ~crc >>> 0;
			assert.equal(crc32(text, offset, offset + len), expected);
			assert.equal(crc32(bytes.subarray(offset, offset + len)), expected);
			assert.equal(crc32(bytes, offset, offset + len), expected);
		}
	}
});
