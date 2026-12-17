import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { KEEP_CHARS, KEEP_MESSAGES, KEEP_MS, KEEP_PHOTO_CHARS, KEEP_SESSIONS, clearConversations, conversationScope, recallConversation as recall, rememberConversation as remember, saveSearchCard, searchAnswer, searchPreview } from "../src/siri/session.mjs";
import { fakePng as photoPng } from "./helpers.mjs";
import { IMAGE_GONE } from "../src/siri/siri.mjs";

const recallConversation = (id, now) => recall(id, "test", now);
const rememberConversation = (id, messages, now) => remember(id, messages, "test", now);
const say = (role, text) => ({ role, parts: [{ type: "text", text }] });
const TALK = [say("user", "你好"), say("assistant", "你好，我是你的模型")];
const stored = () => JSON.parse(surge.store.get("SiriLLMSessions"));
// 用合法 PNG 做大小边界与内容替换，Base64 长度向上对齐到四个字符。
const photo = (chars, width = 1) => {
	const extra = Math.max(1, Math.ceil(chars / 4) * 3 - photoPng(width, 1).length - 12);
	return { type: "image", mime: "image/png", data: Buffer.from(photoPng(width, 1, extra)).toString("base64") };
};
const withPhoto = (chars, text = "") => ({ role: "user", parts: text ? [photo(chars), { type: "text", text }] : [photo(chars)] });
const GONE = { type: "text", text: IMAGE_GONE };

test("会话归属用 SHA-256 区分服务商、实际地址、密钥和自定义认证头；同一账号换模型可继续聊", () => {
	const cfg = { provider: "relay", format: "openai", baseURL: "https://a.example/v1/", model: "m1", key: "fake-credential", headers: { "X-Account": "账号甲", "X-Access": "demo" } };
	const scope = conversationScope(cfg);
	const fields = [["authorization", "Bearer fake-credential"], ["x-access", "demo"], ["x-account", "账号甲"]];
	const identity = JSON.stringify(["relay", "https://a.example/v1/chat/completions", cfg.key, fields]);
	assert.equal(scope, createHash("sha256").update(identity, "utf16le").digest("hex"));
	assert.equal(scope, conversationScope({ ...cfg, model: "m2", timeout: 30, baseURL: "https://a.example/v1/chat/completions", headers: { "x-access": "demo", "x-account": "账号甲" } }));
	for (const changed of [{ provider: "custom:abc" }, { format: "responses" }, { baseURL: "https://b.example/v1" }, { key: "different" }, { headers: { ...cfg.headers, "X-Account": "账号乙" } }]) {
		assert.notEqual(scope, conversationScope({ ...cfg, ...changed }));
	}
});

test("不复用无归属的旧会话、别的账号的文字和照片，存储里没有凭据", () => {
	surge.reset();
	const scope = conversationScope({ provider: "relay", format: "openai", baseURL: "https://a.example/v1", key: "demo-old-key" });
	surge.store.set("SiriLLMSessions", JSON.stringify({ sess_old: { messages: TALK, t: 1 } }));
	assert.deepEqual(recall("sess_old", scope, 2), []);
	assert.deepEqual(recall("sess_old", null, 2), []);
	assert.equal(remember("sess_a", [withPhoto(40), ...TALK], scope, 3), true);
	assert.deepEqual(Object.keys(stored()), ["sess_a"]);
	assert.deepEqual(recall("sess_a", "another", 4), []);
	assert.deepEqual(recall("sess_a", scope, 4), [withPhoto(40), ...TALK]);
	for (const data of surge.store.values()) assert.doesNotMatch(data, /demo-old-key/);
});

test("文字追问不读写无关会话的照片，照片随会话过期或被淘汰时清除", () => {
	surge.reset();
	rememberConversation("sess_image", [withPhoto(128)], 0);
	const { read, write } = globalThis.$persistentStore;
	const touched = [];
	try {
		globalThis.$persistentStore.read = key => { touched.push(key); return read(key); };
		globalThis.$persistentStore.write = (data, key) => { touched.push(key); return write(data, key); };
		rememberConversation("sess_a", TALK, 1);
		assert.deepEqual(recallConversation("sess_a", 2), TALK);
		assert.deepEqual(recall("sess_image", "other", 2), []);
		assert.ok(!touched.includes("SiriLLMPhotos"));
	} finally {
		Object.assign(globalThis.$persistentStore, { read, write });
	}
	rememberConversation("sess_a", TALK, KEEP_MS);
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
	rememberConversation("sess_image", [withPhoto(128)], KEEP_MS + 1);
	for (let i = 0; i < KEEP_SESSIONS; i++) rememberConversation("text_" + i, TALK, KEEP_MS + 2 + i);
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
});

test("单独清除会话同时清除照片，保留其他数据；照片丢失仍可追问", () => {
	surge.reset();
	surge.store.set("SiriLLM", "其他数据");
	rememberConversation("sess_a", [withPhoto(128, "照片")], 1);
	surge.store.delete("SiriLLMPhotos");
	assert.deepEqual(recallConversation("sess_a", 2)[0].parts, [GONE, { type: "text", text: "照片" }]);
	rememberConversation("sess_b", [withPhoto(128), ...TALK], 3);
	clearConversations();
	assert.deepEqual(recallConversation("sess_b", 4), []);
	assert.deepEqual(stored(), {});
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
	assert.equal(surge.store.get("SiriLLM"), "其他数据");
});

test("没存过的会话、存储里是坏数据：取回来都是空数组", () => {
	surge.reset();
	assert.deepEqual(recallConversation("sess_none"), []);
	for (const garbage of ["", "oops", "5", "null", "[]", '{"sess_a":5}', '{"sess_a":{"messages":"x","t":1}}', '{"sess_a":{"messages":[]}}']) {
		surge.store.set("SiriLLMSessions", garbage);
		assert.deepEqual(recallConversation("sess_a", 10), [], garbage);
	}
});

test("存了就能取回，内容和顺序不变；再存同一个会话是覆盖，不会多出一条", () => {
	surge.reset();
	assert.equal(rememberConversation("sess_a", TALK, 1000), true);
	assert.deepEqual(recallConversation("sess_a", 1000), TALK);
	const longer = [...TALK, say("user", "再说一句"), say("assistant", "好的")];
	assert.equal(rememberConversation("sess_a", longer, 2000), true);
	assert.deepEqual(recallConversation("sess_a", 2000), longer);
	assert.deepEqual(Object.keys(stored()), ["sess_a"]);
});

test("隔了一个小时没有后续就忘掉；写入时顺手清掉别的已过期的会话", () => {
	surge.reset();
	rememberConversation("sess_old", TALK, 0);
	assert.deepEqual(recallConversation("sess_old", KEEP_MS - 1), TALK);
	assert.deepEqual(recallConversation("sess_old", KEEP_MS), []);
	rememberConversation("sess_new", TALK, KEEP_MS + 5);
	assert.deepEqual(Object.keys(stored()), ["sess_new"]);
});

test("最多记 6 段对话：淘汰最久没有回答的；再次回答的会话挪到最新", () => {
	surge.reset();
	for (let index = 0; index < KEEP_SESSIONS + 2; index++) rememberConversation(`sess_${index}`, TALK, 100 + index);
	assert.deepEqual(Object.keys(stored()), ["sess_2", "sess_3", "sess_4", "sess_5", "sess_6", "sess_7"]);
	rememberConversation("sess_2", TALK, 200);
	rememberConversation("sess_8", TALK, 201);
	assert.deepEqual(Object.keys(stored()), ["sess_4", "sess_5", "sess_6", "sess_7", "sess_2", "sess_8"]);
	assert.deepEqual(recallConversation("sess_2", 201), TALK);
	assert.deepEqual(recallConversation("sess_3", 201), []);
});

test("消息太多：丢最早的，只留最近的，并且开头一定是用户说的话", () => {
	surge.reset();
	const messages = Array.from({ length: 31 }, (_, index) => say(index % 2 ? "assistant" : "user", `第 ${index} 条`));
	rememberConversation("sess_a", messages, 1);
	const kept = recallConversation("sess_a", 1);
	assert.ok(kept.length <= KEEP_MESSAGES);
	assert.equal(kept[0].role, "user");
	assert.deepEqual(kept.at(-1), messages.at(-1));
	assert.deepEqual(kept, messages.slice(-kept.length));
});

test("字数太多：从最早的开始丢到不超限；最近的一问一答自己就超限时不存", () => {
	surge.reset();
	const chunk = "字".repeat(KEEP_CHARS / 4);
	const messages = [say("user", chunk), say("assistant", chunk), say("user", chunk), say("assistant", chunk), say("user", "短问题"), say("assistant", "短回答")];
	rememberConversation("sess_a", messages, 1);
	const kept = recallConversation("sess_a", 1);
	assert.deepEqual(kept.map(message => message.role), ["user", "assistant", "user", "assistant"]);
	assert.deepEqual(kept.at(-1), messages.at(-1));
	assert.ok(kept.reduce((sum, message) => sum + message.parts[0].text.length, 0) <= KEEP_CHARS);

	rememberConversation("sess_b", [say("user", "问"), say("assistant", "答".repeat(KEEP_CHARS + 1))], 2);
	assert.deepEqual(recallConversation("sess_b", 2), []);
	assert.ok(!("sess_b" in stored()), "放不下的对话不留空壳");
});

test("照片跟着存：追问时原样取回，位置和内容不变，不改动传入的数组", () => {
	surge.reset();
	const messages = [{ role: "user", parts: [photo(256)] }, say("assistant", "一只猫"), say("user", "它几岁了"), say("assistant", "两岁左右")];
	rememberConversation("sess_a", messages, 1);
	assert.deepEqual(recallConversation("sess_a", 1), messages);
	assert.ok(!surge.store.get("SiriLLMSessions").includes(photo(256).data));
	assert.ok(surge.store.get("SiriLLMPhotos").includes(photo(256).data));
	assert.equal(messages[0].parts[0].type, "image");
});

test("带图会话连续文字追问只读一次照片，不重写，活跃时间和照片索引各自更新", t => {
	surge.reset();
	rememberConversation("other", [withPhoto(128)], 1);
	const initial = [withPhoto(32), ...TALK, withPhoto(64)];
	rememberConversation("chat", initial, 2);
	const read = t.mock.method($persistentStore, "read");
	const write = t.mock.method($persistentStore, "write");
	for (const now of [3, 4]) {
		const history = recallConversation("chat", now);
		assert.deepEqual(history.slice(0, initial.length), initial);
		assert.ok(rememberConversation("chat", [...history, ...TALK], now));
	}
	assert.equal(read.mock.calls.filter(call => call.arguments[0] === "SiriLLMPhotos").length, 2);
	assert.equal(write.mock.calls.filter(call => call.arguments[1] === "SiriLLMPhotos").length, 0);
	assert.deepEqual(recallConversation("chat", KEEP_MS + 3), [...initial, ...TALK, ...TALK]);
	assert.deepEqual(recallConversation("chat", KEEP_MS + 4), []);
});

test("替换相同尺寸的照片或新增照片时写回实际内容，裁剪后清除被淘汰的照片", () => {
	surge.reset();
	rememberConversation("chat", [withPhoto(8)], 1);
	const history = recallConversation("chat", 2);
	history[0].parts[0].data = photo(8, 2).data;
	assert.equal(history[0].parts[0].data.length, photo(8).data.length);
	rememberConversation("chat", history, 2);
	assert.deepEqual(recallConversation("chat", 3), history);
	const next = [...recallConversation("chat", 3), ...TALK, withPhoto(8)];
	rememberConversation("chat", next, 3);
	assert.deepEqual(recallConversation("chat", 4), next);
	const cropped = [...recallConversation("chat", 4), ...Array.from({ length: KEEP_MESSAGES - 1 }, () => TALK[0])];
	rememberConversation("chat", cropped, 4);
	assert.deepEqual(recallConversation("chat", 5), cropped.slice(-KEEP_MESSAGES));
	assert.deepEqual(Object.values(JSON.parse(surge.store.get("SiriLLMPhotos"))), [photo(8).data]);
});

test("照片合计有上限：从最新的往回留，放不下的换成一句说明；各段对话合起来算，纯文字的对话不占额度", () => {
	surge.reset();
	const size = Math.floor(KEEP_PHOTO_CHARS / 3) + 1;
	rememberConversation("sess_a", [withPhoto(size, "甲"), say("assistant", "答")], 1);
	rememberConversation("sess_text", TALK, 2);
	rememberConversation("sess_b", [withPhoto(size, "乙1"), say("assistant", "答"), withPhoto(size, "乙2"), say("assistant", "答")], 3);
	assert.deepEqual(recallConversation("sess_a", 3)[0].parts, [GONE, { type: "text", text: "甲" }], "最早的一张放不下");
	assert.deepEqual(
		recallConversation("sess_b", 3).map(message => message.parts[0]),
		[photo(size), { type: "text", text: "答" }, photo(size), { type: "text", text: "答" }],
	);
	assert.deepEqual(recallConversation("sess_text", 3), TALK);
	assert.ok(surge.store.get("SiriLLMSessions").length < 4_000_000, "整块存储不能逼近 Surge 的 4MB 上限");
});

test("同一段对话里的照片超过额度：留最新的，最早的换成一句说明", () => {
	surge.reset();
	const size = Math.floor(KEEP_PHOTO_CHARS / 3) + 1;
	rememberConversation("sess_a", [withPhoto(size, "一"), say("assistant", "答"), withPhoto(size, "二"), say("assistant", "答"), withPhoto(size, "三"), say("assistant", "答")], 1);
	const asked = recallConversation("sess_a", 1).filter(message => message.role === "user");
	assert.deepEqual(
		asked.map(message => message.parts[0]),
		[GONE, photo(size), photo(size)],
	);
});

test("额度够用：相机照片（抓包里约 25 万字符）留得下好几张；加上文字的上限，也放得进 Surge 的 4MB", () => {
	assert.ok(KEEP_PHOTO_CHARS >= 4 * 250_000);
	assert.ok(KEEP_PHOTO_CHARS + KEEP_SESSIONS * KEEP_CHARS * 6 < 4 * 1024 * 1024, "文字按最坏的每字 6 字节（全是转义）算");
});

test("单张照片超过额度：换成一句说明，也不占额度；正好等于额度还放得下", () => {
	surge.reset();
	rememberConversation("sess_a", [withPhoto(1000), say("assistant", "甲")], 1);
	rememberConversation("sess_b", [withPhoto(KEEP_PHOTO_CHARS + 1), say("assistant", "乙")], 2);
	assert.deepEqual(recallConversation("sess_b", 2)[0].parts, [GONE]);
	assert.deepEqual(recallConversation("sess_a", 2)[0].parts, [photo(1000)], "放不下的那张没有挤掉更早的小照片");
	rememberConversation("sess_c", [withPhoto(KEEP_PHOTO_CHARS), say("assistant", "丙")], 3);
	assert.deepEqual(recallConversation("sess_c", 3)[0].parts, [photo(KEEP_PHOTO_CHARS)]);
	assert.deepEqual(recallConversation("sess_a", 3)[0].parts, [GONE], "额度被最新的一张用完");
});

test("带着照片存不进去（比如太大）：去掉照片再存一次，文字前文还在", () => {
	surge.reset();
	const { write } = globalThis.$persistentStore;
	const sizes = [];
	try {
		globalThis.$persistentStore.write = (value, key) => {
			sizes.push(value.length);
			return value.length < 10_000 && write(value, key);
		};
		assert.equal(rememberConversation("sess_a", [withPhoto(50_000, "这是什么"), say("assistant", "一只猫")], 1), true);
	} finally {
		globalThis.$persistentStore.write = write;
	}
	assert.equal(sizes.length, 2, "先带着照片存，失败了再存一次文字");
	assert.ok(sizes[0] > 50_000 && sizes[1] < 10_000);
	assert.deepEqual(recallConversation("sess_a", 1), [{ role: "user", parts: [GONE, { type: "text", text: "这是什么" }] }, say("assistant", "一只猫")]);
});

test("存储里有坏掉的旧会话（消息不是数组）：不拦着新的存进去，顺手清掉", () => {
	surge.reset();
	surge.store.set("SiriLLMSessions", JSON.stringify({ sess_bad: { t: 5, messages: "x" } }));
	assert.equal(rememberConversation("sess_a", TALK, 10), true);
	assert.deepEqual(Object.keys(stored()), ["sess_a"]);
});

test("照片超出本地写入限制时不留下已失效的旧图", () => {
	surge.reset();
	rememberConversation("sess_a", [withPhoto(64)], 1);
	const { write } = globalThis.$persistentStore;
	try {
		globalThis.$persistentStore.write = (value, key) => value.length < 1000 && write(value, key);
		assert.equal(rememberConversation("sess_a", [withPhoto(2000, "新照片")], 2), true);
	} finally {
		globalThis.$persistentStore.write = write;
	}
	assert.equal(surge.store.get("SiriLLMPhotos"), "{}");
	assert.deepEqual(recallConversation("sess_a", 3)[0].parts, [GONE, { type: "text", text: "新照片" }]);
});

test("会话号里有 __proto__ 之类的怪名字也安全：取得到自己存的，别的名字取不到，不污染对象原型", () => {
	surge.reset();
	rememberConversation("__proto__", TALK, 1);
	assert.deepEqual(recallConversation("__proto__", 1), TALK);
	for (const name of ["constructor", "toString", "hasOwnProperty"]) assert.deepEqual(recallConversation(name, 1), [], name);
	assert.equal({}.messages, undefined);
});

test("存储写不进去（返回失败或抛错）：不抛出，返回 false，之前存的不受影响", () => {
	surge.reset();
	rememberConversation("sess_a", TALK, 1);
	const { write } = globalThis.$persistentStore;
	try {
		globalThis.$persistentStore.write = () => false;
		assert.equal(rememberConversation("sess_b", TALK, 2), false);
		globalThis.$persistentStore.write = () => {
			throw new Error("boom");
		};
		assert.equal(rememberConversation("sess_b", TALK, 2), false);
	} finally {
		globalThis.$persistentStore.write = write;
	}
	assert.deepEqual(recallConversation("sess_a", 2), TALK);
	assert.deepEqual(recallConversation("sess_b", 2), []);
});

test("搜图卡片：链接隔离，按照片总量和张数淘汰，过期不能访问", () => {
	surge.reset();
	const t = Date.now();
	const card = { id: "a".repeat(32), preview: "b".repeat(32), text: "第一张", photo: "a".repeat(KEEP_PHOTO_CHARS), t };
	saveSearchCard(card);
	assert.equal(searchAnswer(card.id), card.text);
	assert.equal(searchAnswer(card.preview), undefined);
	assert.equal(searchPreview(card.id), undefined);
	saveSearchCard({ ...card, id: "c".repeat(32), preview: "d".repeat(32), photo: "b" });
	assert.equal(searchAnswer(card.id), undefined);
	assert.equal(searchPreview(card.preview), undefined);
	assert.equal(surge.store.has("SiriLLMSearchPhoto_" + card.preview), false);
	for (let i = 0; i < KEEP_SESSIONS; i++) saveSearchCard({ ...card, id: String(i).repeat(32), preview: "e" + String(i).repeat(31), photo: "x" });
	assert.equal(searchAnswer("c".repeat(32)), undefined);
	assert.equal(searchPreview("e" + "0".repeat(31)), "x");
	const stored = JSON.parse(surge.store.get("SiriLLMSearchCards"));
	assert.equal(stored.length, KEEP_SESSIONS);
	assert.equal([...surge.store.keys()].filter(name => name.startsWith("SiriLLMSearchPhoto_")).length, KEEP_SESSIONS);
	assert.equal(clearConversations(), true);
	assert.equal([...surge.store.keys()].some(name => name.startsWith("SiriLLMSearchPhoto_")), false);
	surge.store.set("SiriLLMSearchCards", JSON.stringify([{ ...card, photo: "legacy" }]));
	assert.equal(searchAnswer(card.id), card.text);
	assert.equal(searchPreview(card.preview), "legacy");
	surge.store.set("SiriLLMSearchCards", JSON.stringify([{ ...card, photo: "c", t: t - KEEP_MS }]));
	assert.equal(searchAnswer(card.id), undefined);
	assert.equal(searchPreview(card.preview), undefined);
});

test("搜图卡片：详情不读大图，预览核对归属，同尺寸串图或内容缺失时拒绝读取", t => {
	surge.reset();
	const first = { id: "1".repeat(32), preview: "2".repeat(32), text: "第一张", photo: "a".repeat(500_000), t: Date.now() };
	const second = { ...first, id: "3".repeat(32), preview: "4".repeat(32), text: "第二张", photo: "b".repeat(500_000) };
	saveSearchCard(first);
	saveSearchCard(second);
	const read = t.mock.method($persistentStore, "read");
	assert.equal(searchAnswer(first.id), first.text);
	assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), ["SiriLLMSearchCards"]);
	assert.ok(surge.store.get("SiriLLMSearchCards").length < 500);
	const key = "SiriLLMSearchPhoto_" + first.preview;
	assert.equal(searchPreview(first.preview), first.photo);
	assert.equal(searchPreview(second.preview), second.photo);
	surge.store.set(key, surge.store.get("SiriLLMSearchPhoto_" + second.preview));
	assert.equal(searchPreview(first.preview), undefined);
	surge.store.set(key, JSON.stringify({ id: first.id, photo: "bad" }));
	assert.equal(searchPreview(first.preview), undefined);
	surge.store.delete(key);
	assert.equal(searchPreview(first.preview), undefined);
	assert.equal(searchAnswer(first.id), first.text);
});

test("搜图卡片：照片或索引写入失败不留下新照片，不覆盖已有卡片", t => {
	surge.reset();
	const card = { id: "1".repeat(32), preview: "2".repeat(32), text: "已有", photo: "first", t: Date.now() };
	saveSearchCard(card);
	const before = new Map(surge.store);
	const next = { ...card, id: "3".repeat(32), preview: "4".repeat(32), photo: "second" };
	const { write } = $persistentStore;
	let failure;
	t.mock.method($persistentStore, "write", (value, key) => {
		if (key === failure && value) {
			if (key === "SiriLLMSearchCards") throw new Error("sensitive");
			return false;
		}
		return write(value, key);
	});
	for (failure of ["SiriLLMSearchPhoto_" + next.preview, "SiriLLMSearchCards"]) {
		assert.throws(() => saveSearchCard(next), { message: "搜图卡片保存失败" });
		assert.deepEqual(surge.store, before);
	}
	assert.throws(() => saveSearchCard({ ...next, photo: "x".repeat(KEEP_PHOTO_CHARS + 1) }), /搜图卡片无效/);
	assert.equal(searchAnswer(card.id), "已有");
});

test("搜图卡片：清理拒写或抛错返回失败，失效链接不能再打开，保留清理所需的键", t => {
	surge.reset();
	const card = { id: "1".repeat(32), preview: "2".repeat(32), text: "示例", photo: "preview", t: Date.now() };
	saveSearchCard(card);
	const { write } = $persistentStore;
	const mock = t.mock.method($persistentStore, "write", (value, key) => {
		if (key === "SiriLLMSearchPhoto_" + card.preview) throw new Error("sensitive");
		if (key === "SiriLLMSessions") return false;
		return write(value, key);
	});
	assert.equal(clearConversations(), false);
	assert.equal(searchAnswer(card.id), undefined);
	assert.equal(searchPreview(card.preview), undefined);
	assert.deepEqual(JSON.parse(surge.store.get("SiriLLMSearchCards")), [{ preview: card.preview }]);
	mock.mock.restore();
	assert.equal(clearConversations(), true);
	assert.equal(surge.store.has("SiriLLMSearchPhoto_" + card.preview), false);
});

test("丢弃以助手发言开头的损坏绘图记录，保留有效的单条用户历史", () => {
	surge.reset();
	const record = { t: 1, scope: "test", photos: 0 };
	surge.store.set("SiriLLMSessions", JSON.stringify({
		sess_a: { ...record, messages: [{ ...TALK[1], drawn: true }] },
		sess_b: { ...record, messages: [TALK[0]] },
	}));
	assert.deepEqual(recallConversation("sess_a", 2), []);
	assert.deepEqual(recallConversation("sess_b", 2), [TALK[0]]);
});
