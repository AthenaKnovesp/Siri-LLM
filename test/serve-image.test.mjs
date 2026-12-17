import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { IMAGE_HOST, IMAGE_PATH } from "../src/core/constants.mjs";
import { publishImage } from "../src/features/image.mjs";
import { run } from "../src/features/serve-image.mjs";
import { argString, fakeJpeg, fakePng, fakeWebp } from "./helpers.mjs";

/** 触发一次图片脚本，返回 $done 的参数 */
async function fetchImage(url) {
	surge.done.length = 0;
	setInput({ url, argument: argString({ LogLevel: "WARN" }) });
	await run();
	assert.equal(surge.done.length, 1, "$done 必须恰好调用一次");
	return surge.done[0].response;
}

test("取回之前存好的图片：状态 200、格式正确、内容一字节不差、带缓存头", async () => {
	surge.reset();
	for (const [bytes, mime] of [[fakePng(800, 600, 2000), "image/png"], [fakeJpeg(300, 200), "image/jpeg"], [fakeWebp("VP8L", 12, 34), "image/webp"]]) {
		const { url } = publishImage(bytes);
		const response = await fetchImage(url);
		assert.equal(response.status, 200);
		assert.equal(response.headers["Content-Type"], mime);
		assert.equal(response.headers["Cache-Control"], "private, max-age=86400");
		assert.ok(ArrayBuffer.isView(response.body), "响应体要是字节");
		assert.deepEqual([...response.body], [...bytes]);
	}
	assert.equal(surge.calls.length, 0, "全程没有访问网络");
});

test("地址后面带查询参数也能取到", async () => {
	surge.reset();
	const bytes = fakePng(10, 10);
	const { url } = publishImage(bytes);
	assert.deepEqual([...(await fetchImage(`${url}?Expires=1&Signature=abc`)).body], [...bytes]);
});

test("没有这张图（或地址不对）：返回 404，而不是报错", async () => {
	surge.reset();
	for (const url of [`https://${IMAGE_HOST}${IMAGE_PATH}${"0".repeat(32)}.png`, `https://${IMAGE_HOST}${IMAGE_PATH}不是id.png`, `https://${IMAGE_HOST}/`]) {
		const response = await fetchImage(url);
		assert.equal(response.status, 404, url);
		assert.ok(ArrayBuffer.isView(response.body));
		assert.equal(String.fromCharCode(...response.body), "Not Found");
	}
});

test("存储里的内容坏了：也是 404", async () => {
	surge.reset();
	const id = "a".repeat(32);
	surge.store.set(`SiriLLMImage_${id}`, "不是 JSON");
	assert.equal((await fetchImage(`https://${IMAGE_HOST}${IMAGE_PATH}${id}.png`)).status, 404);
	surge.store.set(`SiriLLMImage_${id}`, JSON.stringify({ mime: "image/png" }));
	assert.equal((await fetchImage(`https://${IMAGE_HOST}${IMAGE_PATH}${id}.png`)).status, 404);
});

test("分块存的大图：取回来一字节不差；缺了一块就是 404", async () => {
	surge.reset();
	const bytes = fakePng(4000, 3000, 7_000_000);
	const { url } = publishImage(bytes);
	const response = await fetchImage(url);
	assert.equal(response.status, 200);
	assert.ok(Buffer.from(response.body).equals(Buffer.from(bytes)));
	surge.store.delete(`SiriLLMImage_${/([0-9a-f]{32})\.png$/.exec(url)[1]}_3`);
	assert.equal((await fetchImage(url)).status, 404);
});

test("图片脚本：错误主机、后缀、伪造 MIME、损坏字节或存储异常始终返回本机 404", async t => {
	surge.reset();
	const png = fakePng(32, 32);
	const { url } = publishImage(png);
	const id = /([0-9a-f]{32})\.png$/.exec(url)[1];
	for (const wrong of [url.replace(IMAGE_HOST, "other.test"), url.replace(IMAGE_PATH, "/"), url.replace(/png$/, "jpg")]) {
		assert.equal((await fetchImage(wrong)).status, 404);
	}
	const key = `SiriLLMImage_${id}`;
	const data = Buffer.from(png).toString("base64");
	for (const corrupt of [{ mime: "image/jpeg", b64: data }, { mime: "image/png", b64: data.slice(0, -4) }, { mime: "image/png", b64: "QUJD" }]) {
		surge.store.set(key, JSON.stringify(corrupt));
		assert.equal((await fetchImage(url)).status, 404);
	}
	const { read } = $persistentStore;
	t.mock.method($persistentStore, "read", name => {
		if (name === key) throw new Error("private-sample");
		return read(name);
	});
	const response = await fetchImage(url);
	assert.equal(response.status, 404);
	assert.equal(response.headers["Cache-Control"], "no-store");
	assert.equal(String.fromCharCode(...response.body), "Not Found");
	assert.equal(surge.calls.length, 0);
});

test("图片脚本：宿主交付抛错只调用一次，不回源", async t => {
	surge.reset();
	const { url } = publishImage(fakeJpeg(100, 100));
	setInput({ url });
	const done = t.mock.method(globalThis, "$done", () => { throw new Error("private sample"); });
	await run();
	assert.equal(done.mock.callCount(), 1);
	assert.equal(done.mock.calls[0].arguments[0].response.status, 200);
	assert.equal(surge.calls.length, 0);
});

test("被淘汰的旧图片取不到，最新的还在", async () => {
	surge.reset();
	const urls = Array.from({ length: 6 }, (_, i) => publishImage(fakePng(100 + i, 50)).url);
	assert.equal((await fetchImage(urls[0])).status, 404);
	assert.equal((await fetchImage(urls[5])).status, 200);
});
