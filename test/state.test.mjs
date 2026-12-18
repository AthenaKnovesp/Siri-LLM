import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { CHUNK_CHARS, KEEP_HISTORY, MAX_CHUNKS, loadImage, readImageTests, readState, recordImageTest, recordPass, recordRequest, recordTest, resetStats, saveBalance, saveImage } from "../src/core/state.mjs";

const ID = "a".repeat(32);

test("更新请求、放行、测试和图片记录时只读取一次状态", t => {
	surge.reset();
	const read = t.mock.method(globalThis.$persistentStore, "read");
	recordRequest({ ok: true, kind: "text", ms: 10, chars: 5 });
	recordPass("chat");
	recordTest({ ok: true, ms: 20, provider: "grok", connectionId: "1".repeat(64) });
	saveImage({ id: ID, mime: "image/png", b64: "QUJD" });
	assert.equal(read.mock.callCount(), 4);
	const state = readState();
	assert.deepEqual([state.ok, state.passed, state.test.ok, state.images[0].id], [1, 1, true, ID]);
});

const imageKeys = () => [...surge.store.keys()].filter(key => key.startsWith("SiriLLMImage_")).sort();
const GROUPS = ["QUJD", "REVG", "R0hJ", "SktM"];
/** 凑一段 chunks 块的 base64：每块内容不同（好查拼接顺序），最后一块不满 */
const fakeB64 = chunks => GROUPS.slice(0, chunks).map((group, i) => group.repeat(i < chunks - 1 ? CHUNK_CHARS / 4 : 5)).join("");

test("readState：没有数据、数据不是对象时给空对象", () => {
	surge.reset();
	assert.deepEqual(readState(), {});
	for (const garbage of ["", "oops", "5", "null"]) {
		surge.store.set("SiriLLM", garbage);
		assert.deepEqual(readState(), {}, garbage);
	}
});

test("recordRequest：累加成功和失败次数，记下最近一次（错误说明最多 200 字）", () => {
	surge.reset();
	recordRequest({ ok: true, kind: "text", ms: 10, chars: 5 });
	recordRequest({ ok: false, kind: "image", ms: 20, chars: 0, error: "错".repeat(500) });
	const state = readState();
	assert.deepEqual([state.ok, state.fail], [1, 1]);
	assert.equal(state.last.kind, "image");
	assert.equal(state.last.error.length, 200);
	assert.ok(state.last.t > 0);
});

test("recordTest：只存结果的几项，多余的字段（比如模型的回答）不存；错误说明最多 200 字；不计入累计次数", () => {
	surge.reset();
	recordTest({ ok: true, ms: 800, provider: "grok", model: "grok-4", reply: "不该被存下来的回答", extra: 1 });
	let state = readState();
	assert.deepEqual(Object.keys(state.test).sort(), ["error", "model", "ms", "ok", "provider", "t"].filter(key => key !== "error").sort());
	assert.equal(state.test.ok, true);
	assert.ok(!JSON.stringify(state).includes("不该被存下来"));
	assert.equal(state.ok, undefined);
	recordTest({ ok: false, ms: 5, provider: "grok", model: "grok-4", error: "错".repeat(300) });
	state = readState();
	assert.equal(state.test.error.length, 200);
});

test("同一供应商保留不同草稿的连接指纹，最多 26 份，优先保留已保存配置", () => {
	surge.reset();
	for (let n = 100; n < 130; n++) recordTest({ ok: true, provider: "custom:" + n, connectionId: n.toString(16).padStart(64, "0"), ms: 1 });
	const id = "abcd".repeat(16);
	recordTest({ ok: true, provider: "custom:117", connectionId: id, ms: 1 }, () => new Set(["68".padStart(64, "0")]));
	const { connections } = readState();
	assert.equal(connections.length, 26);
	assert.deepEqual(connections[0], { provider: "custom:117", id });
	assert.equal(connections.at(-1).provider, "custom:104");
	assert.equal(connections.filter(entry => entry.provider === "custom:117").length, 2);
	assert.equal(connections.some(entry => entry.provider === "custom:105"), false);
	recordTest({ ok: false, provider: "custom:117", connectionId: id, ms: 2 });
	assert.deepEqual(readState().connections.filter(entry => entry.provider === "custom:117"), [{ provider: "custom:117", id: "75".padStart(64, "0") }]);
});

test("相同连接换提示词或穿插其他草稿检测，迟到的通过和失败都不能覆盖新结果", () => {
	const first = { provider: "grok", model: "m", ms: 1, connectionId: "a".repeat(64), configId: "1".repeat(64) };
	const other = { ...first, connectionId: "b".repeat(64), configId: "2".repeat(64) };
	for (const ok of [false, true]) {
		surge.reset();
		recordTest({ ...first, ok, configId: "3".repeat(64) }, undefined, 200);
		recordTest({ ...first, ok: !ok }, undefined, 100);
		assert.equal(readState().connections.length, Number(ok));
		recordTest({ ...other, ok: true }, undefined, 300);
		recordPass("chat");
		const state = readState();
		recordTest({ ...first, ok: !ok }, undefined, 150);
		assert.deepEqual(readState(), state);
		recordTest({ ...first, ok: !ok }, undefined, 250);
		assert.equal(readState().connections.some(item => item.id === first.connectionId), !ok);
		assert.deepEqual(readState().test, state.test, "允许更新自己的资格，保留全局最近测试");
	}
});

test("一键清除后拒绝迟到的普通和绘图检测，后续测试仍能生效，清除统计不影响测试", t => {
	surge.reset();
	let now = 500;
	t.mock.method(Date, "now", () => now);
	const entry = { ok: true, ms: 1, provider: "relay", connectionId: "a".repeat(64) };
	const record = started => {
		recordTest(entry, undefined, started);
		recordImageTest("b".repeat(64), true, "relay", undefined, started);
	};
	resetStats();
	record(400);
	assert.equal(readState().connections.length, 1);
	assert.equal(readState().imageTests.length, 1);
	resetStats({ all: true });
	record(450);
	record(500);
	const state = readState();
	assert.deepEqual([state.test, state.connections, state.imageTests], [undefined, undefined, undefined]);
	now = 600;
	record(550);
	assert.equal(readState().connections.length, 1);
	assert.equal(readState().imageTests.length, 1);
});

test("保留旧版连接资格，满 26 份后已保存连接的时间和资格一起保留", () => {
	surge.reset();
	const provider = "relay", id = "a".repeat(64);
	surge.store.set("SiriLLM", JSON.stringify({ connections: [{ provider, id }], connectionStarts: [null, { id, t: "300" }, { id: "bad", t: 200 }] }));
	assert.deepEqual(readState().connections, [{ provider, id }]);
	assert.deepEqual(readState().connectionStarts, []);
	let reads = 0;
	const saved = () => {
		reads++;
		return new Set([id]);
	};
	const entry = { provider, ok: true, ms: 1, connectionId: id };
	recordTest(entry, saved, 200);
	for (let n = 1; n <= 26; n++) recordTest({ ...entry, connectionId: String(n).padStart(64, "0") }, saved, 200 + n);
	const state = readState();
	assert.equal(reads, 1);
	assert.equal(state.connectionStarts.length, 26);
	assert.deepEqual(state.connections.at(-1), { provider, id });
	recordTest({ ...entry, ok: false }, saved, 100);
	assert.deepEqual(readState(), state);
});

test("绘图测试按请求保留最近 26 条，忽略损坏记录，清除统计后保留", () => {
	surge.reset();
	const id = n => n.toString(16).padStart(64, "0");
	for (let n = 0; n < 30; n++) recordImageTest(id(n), true, "openai");
	recordImageTest(id(15), false);
	const tests = readImageTests(readState());
	assert.equal(tests.length, 26);
	assert.deepEqual(tests[0], { id: id(15), ok: false });
	assert.equal(tests.filter(item => item.id === id(15)).length, 1);
	assert.equal(tests.at(-1).id, id(4));
	assert.deepEqual(readImageTests({ imageTests: [null, { id: "bad", ok: true }, { id: id(1), ok: "true" }, { id: id(2), ok: true, provider: [] }] }), []);
	resetStats();
	assert.deepEqual(readState().imageTests, tests);
});

test("resetStats：只清请求次数和记录，保留测试结果、连接资格、余额和已生成的图片", () => {
	surge.reset();
	recordRequest({ ok: true, kind: "text", ms: 10, chars: 5 });
	recordTest({ ok: true, ms: 800, provider: "grok", model: "grok-4", connectionId: "a".repeat(64) });
	const before = readState();
	saveBalance({ id: "deepseek:abc", text: "¥1.00" });
	saveImage({ id: "a".repeat(32), mime: "image/png", b64: "QUJD" });
	resetStats();
	const state = readState();
	assert.deepEqual([state.ok, state.fail, state.last], [0, 0, undefined]);
	assert.deepEqual(state.test, before.test);
	assert.deepEqual(state.connections, before.connections);
	assert.equal(state.balance.text, "¥1.00");
	assert.deepEqual(state.images, [{ id: ID, n: 1 }]);
	resetStats();
	assert.deepEqual([readState().ok, readState().fail], [0, 0], "重复清除也没问题");
});

test("recordRequest：每次都记进请求记录，最新的在最前面，最多留 20 条；记录里带着功能", () => {
	surge.reset();
	for (let i = 0; i < 25; i++) recordRequest({ ok: i % 5 !== 0, kind: "text", feature: i % 2 ? "compose" : "chat", ms: i, chars: i });
	const state = readState();
	assert.equal(state.history.length, KEEP_HISTORY);
	assert.equal(KEEP_HISTORY, 20);
	assert.deepEqual([state.history[0].ms, state.history[0].feature, state.history.at(-1).ms], [24, "chat", 5], "最新的在最前面，最老的被挤掉");
	assert.deepEqual(state.last, state.history[0]);
	assert.deepEqual([state.ok, state.fail], [20, 5], "累计次数不受 20 条的限制");
});

test("recordPass：只累加放行次数、留一条记录；不算成功也不算失败，也不动「最近一次请求」", () => {
	surge.reset();
	recordRequest({ ok: true, kind: "text", feature: "chat", ms: 5, chars: 1 });
	recordPass("vision");
	recordPass("compose");
	const state = readState();
	assert.deepEqual([state.ok, state.fail, state.passed], [1, 0, 2]);
	assert.deepEqual(
		state.history.map(entry => [entry.pass ?? false, entry.feature]),
		[
			[true, "compose"],
			[true, "vision"],
			[false, "chat"],
		],
	);
	assert.equal(state.last.feature, "chat", "最近一次请求仍是上一次真正处理过的");
	assert.ok(state.history[0].t > 0);
});

test("放行历史只保留有效脚本版本，忽略伪造的模型指标与凭据", () => {
	surge.reset();
	const entry = { pass: true, feature: "vision", baidu: true, t: 100 };
	const extra = { calls: 3, category: "auth", stage: "network", authType: "apikey", chatModel: "private-model", token: "private-value" };
	for (const version of [undefined, null, ["1.2.3"], "1.2", "1.2.3\nsecret", "12345.2.3", "1.2.3"]) {
		const row = { ...entry, model: "private-model", error: "private-value", metrics: { ...extra, version } };
		surge.store.set("SiriLLM", JSON.stringify({ history: [row] }));
		const expected = version === "1.2.3" ? { ...entry, metrics: { version } } : entry;
		assert.deepEqual(readState().history, [expected]);
	}
});

test("resetStats：放行次数和请求记录也一起清掉", () => {
	surge.reset();
	recordRequest({ ok: true, kind: "text", ms: 1, chars: 1 });
	recordPass("chat");
	resetStats();
	const state = readState();
	assert.deepEqual([state.ok, state.fail, state.passed, state.history], [0, 0, 0, undefined]);
	recordPass("chat");
	assert.equal(readState().history.length, 1, "清掉之后能重新记");
});

test("记录坏了（不是数组）也不报错，重新开始记", () => {
	surge.reset();
	surge.store.set("SiriLLM", JSON.stringify({ history: "坏的", ok: 1 }));
	recordRequest({ ok: true, kind: "text", ms: 1, chars: 1 });
	assert.equal(readState().history.length, 1);
	surge.store.set("SiriLLM", JSON.stringify({ history: { a: 1 } }));
	recordPass("compose");
	assert.equal(readState().history.length, 1);
});

test("saveImage / loadImage：大图拆成几块存（每块不超过 Surge 的 4MB），读回来一字节不差", () => {
	surge.reset();
	const b64 = fakeB64(3);
	saveImage({ id: ID, mime: "image/jpeg", b64 });
	assert.deepEqual(imageKeys(), [`SiriLLMImage_${ID}`, `SiriLLMImage_${ID}_1`, `SiriLLMImage_${ID}_2`]);
	assert.deepEqual(JSON.parse(surge.store.get(`SiriLLMImage_${ID}`)), { mime: "image/jpeg", b64: b64.slice(0, CHUNK_CHARS), parts: 3, crc32: 2947807561 });
	assert.deepEqual(loadImage(ID), { mime: "image/jpeg", b64 });
	assert.deepEqual(readState().images, [{ id: ID, n: 1 + 2 }]);
});

test("saveImage：刚好一块不多拆，多一点才拆成两块，最大的图正好 MAX_CHUNKS 块", () => {
	for (const [chars, count] of [
		[CHUNK_CHARS, 1],
		[CHUNK_CHARS + 4, 2],
		[CHUNK_CHARS * MAX_CHUNKS, MAX_CHUNKS],
	]) {
		surge.reset();
		saveImage({ id: ID, mime: "image/png", b64: "QUJD".repeat(chars / 4) });
		assert.equal(imageKeys().length, count, String(chars));
		assert.equal(loadImage(ID).b64.length, chars);
	}
});

test("loadImage：一块的图仍省略 parts，旧版本没有校验值的图照样读得出来", () => {
	surge.reset();
	saveImage({ id: ID, mime: "image/png", b64: "QUJD" });
	assert.deepEqual(JSON.parse(surge.store.get(`SiriLLMImage_${ID}`)), { mime: "image/png", b64: "QUJD", crc32: 1134918022 });
	surge.store.set(`SiriLLMImage_${"b".repeat(32)}`, JSON.stringify({ mime: "image/webp", b64: "REVG" }));
	assert.deepEqual(loadImage("b".repeat(32)), { mime: "image/webp", b64: "REVG" });
});

test("loadImage：缺了一块、块的内容坏了、parts 不合理，都当作没有这张图", () => {
	surge.reset();
	assert.equal(loadImage(ID), null);
	saveImage({ id: ID, mime: "image/png", b64: fakeB64(2) });
	surge.store.delete(`SiriLLMImage_${ID}_1`);
	assert.equal(loadImage(ID), null);
	surge.store.set(`SiriLLMImage_${ID}_1`, "不是 JSON");
	assert.equal(loadImage(ID), null);
	for (const parts of [null, 0, -1, 1.5, "2", MAX_CHUNKS + 1]) {
		surge.store.set(`SiriLLMImage_${ID}`, JSON.stringify({ mime: "image/png", b64: "QUJD", parts }));
		assert.equal(loadImage(ID), null, String(parts));
	}
});

test("图片存储：拒绝非法 ID、MIME、Base64、超限图片和长度错误的分块", () => {
	surge.reset();
	const before = [...surge.store];
	const image = { id: ID, mime: "image/jpeg", b64: "QUJD" };
	for (const extra of [{ id: "bad" }, { mime: "text/html" }, { b64: "" }, { b64: "K???" }, { b64: "AB==" }, { b64: "A".repeat(CHUNK_CHARS * MAX_CHUNKS + 4) }]) {
		assert.throws(() => saveImage({ ...image, ...extra }), /图片数据无效/);
	}
	assert.deepEqual([...surge.store], before);
	const key = `SiriLLMImage_${ID}`;
	surge.store.set(key + "_1", JSON.stringify({ b64: "QUJD" }));
	for (const extra of [
		{ mime: "text/html" }, { b64: "AB==" }, { b64: "QUJD\n" }, { b64: "A".repeat(CHUNK_CHARS + 4) }, { parts: 2 },
		{ parts: 2, b64: "A".repeat(CHUNK_CHARS - 2) + "==" },
	]) {
		surge.store.set(key, JSON.stringify({ ...image, ...extra }));
		assert.equal(loadImage(ID), null);
	}
	surge.store.set(key, JSON.stringify({ mime: "image/jpeg", parts: 2, b64: "Q".repeat(CHUNK_CHARS) }));
	assert.equal(loadImage(ID).b64, "Q".repeat(CHUNK_CHARS) + "QUJD", "旧版有效分块可读取");
});

test("loadImage：同长度替换、缺少索引、索引块数不符和校验值损坏都会拒绝", () => {
	surge.reset();
	const image = { id: ID, mime: "image/webp", b64: fakeB64(2) };
	saveImage(image);
	const key = `SiriLLMImage_${ID}`;
	const head = JSON.parse(surge.store.get(key));
	const tail = surge.store.get(key + "_1");
	surge.store.set(key + "_1", JSON.stringify({ b64: "QUJD".repeat(5) }));
	assert.equal(loadImage(ID), null);
	surge.store.set(key + "_1", tail);
	assert.equal(loadImage(ID).b64, image.b64);
	surge.store.set(key, JSON.stringify({ ...head, crc32: "wrong" }));
	assert.equal(loadImage(ID), null);
	surge.store.set(key, JSON.stringify(head));
	for (const images of [[], [{ id: ID, n: 1 }], [{ id: "b".repeat(32), n: 2 }]]) {
		surge.store.set("SiriLLM", JSON.stringify({ images }));
		assert.equal(loadImage(ID), null);
	}
});

test("saveImage：写入抛错时撤回可清除的各块，拒绝访问未入索引的残块", t => {
	surge.reset();
	const { write } = $persistentStore;
	t.mock.method($persistentStore, "write", (value, key) => {
		if (key === "SiriLLM" || (value === null && !key.endsWith("_1"))) throw new Error("private value");
		return write(value, key);
	});
	assert.throws(() => saveImage({ id: ID, mime: "image/png", b64: fakeB64(2) }), { message: "图片没能写进 Surge 本地存储。" });
	assert.deepEqual(imageKeys(), [`SiriLLMImage_${ID}`]);
	assert.equal(loadImage(ID), null);
});

test("saveImage：淘汰旧图拒写或抛错，不影响新图和其他块的清理", t => {
	surge.reset();
	saveImage({ id: ID, mime: "image/png", b64: fakeB64(3) });
	saveImage({ id: "b".repeat(32), mime: "image/png", b64: fakeB64(3) });
	const { write } = $persistentStore;
	t.mock.method($persistentStore, "write", (value, key) => {
		if (value === null && key.endsWith("_1")) throw new Error("private value");
		if (value === null && key.endsWith(ID)) return false;
		return write(value, key);
	});
	const id = "c".repeat(32);
	assert.equal(saveImage({ id, mime: "image/png", b64: "REVG" }), false);
	assert.equal(loadImage(id).b64, "REVG");
	assert.equal(loadImage(ID), null);
	assert.ok(!surge.store.has(`SiriLLMImage_${ID}_2`));
});

test("saveImage：有一块写不进去时撤回已经写的，不留残块、不进图片列表，并说明原因", () => {
	surge.reset();
	const kept = "b".repeat(32);
	saveImage({ id: kept, mime: "image/png", b64: "QUJD" });
	const write = globalThis.$persistentStore.write;
	globalThis.$persistentStore.write = (data, key) => (key.endsWith("_2") ? false : write(data, key));
	try {
		assert.throws(() => saveImage({ id: ID, mime: "image/png", b64: fakeB64(3) }), /没能写进 Surge 本地存储/);
	} finally {
		globalThis.$persistentStore.write = write;
	}
	assert.deepEqual(imageKeys(), [`SiriLLMImage_${kept}`]);
	assert.deepEqual(readState().images, [{ id: kept, n: 1 }]);
});

test("saveImage：图片索引写入失败时保留原来的五张图，撤掉新分块", t => {
	surge.reset();
	for (let i = 0; i < 5; i++) saveImage({ id: String(i).repeat(32), mime: "image/png", b64: "QUJD" });
	const before = new Map(surge.store);
	const { write } = $persistentStore;
	t.mock.method($persistentStore, "write", (value, key) => key !== "SiriLLM" && write(value, key));
	assert.throws(() => saveImage({ id: ID, mime: "image/png", b64: fakeB64(2) }), /没能写进 Surge 本地存储/);
	assert.deepEqual(surge.store, before);
});

test("saveImage：跳过损坏的旧索引，不按异常分块数清理图片", () => {
	surge.reset();
	const kept = "b".repeat(32);
	surge.store.set("SiriLLM", JSON.stringify({ images: [null, { id: kept, n: 1 }, { id: kept, n: 12 }, { id: "bad-id", n: 2 }] }));
	saveImage({ id: ID, mime: "image/png", b64: "QUJD" });
	assert.deepEqual(readState().images, [{ id: kept, n: 1 }, { id: ID, n: 1 }]);
});

test("saveImage：淘汰旧图时把它的所有块一起删掉；所有图加起来超过 6 块也淘汰最旧的", () => {
	surge.reset();
	const [a, b, c] = ["a", "b", "c"].map(char => char.repeat(32));
	saveImage({ id: a, mime: "image/png", b64: fakeB64(3) });
	saveImage({ id: b, mime: "image/png", b64: fakeB64(3) });
	assert.deepEqual(readState().images, [{ id: a, n: 3 }, { id: b, n: 3 }], "正好 6 块，不淘汰");
	saveImage({ id: c, mime: "image/png", b64: "QUJD" });
	assert.deepEqual(readState().images, [{ id: b, n: 3 }, { id: c, n: 1 }], "7 块了，最旧的整张删掉");
	assert.deepEqual(imageKeys(), [`SiriLLMImage_${b}`, `SiriLLMImage_${b}_1`, `SiriLLMImage_${b}_2`, `SiriLLMImage_${c}`]);
	assert.equal(loadImage(a), null);
});

test("saveImage：旧版本留下的图片列表（只有 ID）也认，淘汰时照样删", () => {
	surge.reset();
	const old = "d".repeat(32);
	surge.store.set(`SiriLLMImage_${old}`, JSON.stringify({ mime: "image/png", b64: "QUJD" }));
	surge.store.set("SiriLLM", JSON.stringify({ images: [old] }));
	saveImage({ id: ID, mime: "image/png", b64: "QUJD" });
	assert.deepEqual(readState().images, [{ id: old, n: 1 }, { id: ID, n: 1 }]);
	for (let i = 0; i < 4; i++) saveImage({ id: String(i).repeat(32), mime: "image/png", b64: "QUJD" });
	assert.equal(readState().images.length, 5);
	assert.equal(surge.store.has(`SiriLLMImage_${old}`), false);
});
