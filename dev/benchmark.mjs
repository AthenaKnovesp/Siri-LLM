import assert from "node:assert/strict";
import { surge } from "../test/surge-global.mjs";
import { parseResponse } from "../src/llm.mjs";
import * as sessions from "../src/session.mjs";

// 离线运行，使用与单元测试相同的内存存储。旧版本没有会话归属参数。
const scope = sessions.conversationScope ? "bench" : undefined;
const message = (role, text) => ({ role, parts: [{ type: "text", text }] });
const turns = Array.from({ length: 24 }, (_, i) => message(i % 2 ? "assistant" : "user", "问题与回答".repeat(100)));
const photo = [{ role: "user", parts: [{ type: "image", mime: "image/jpeg", data: "A".repeat(2_000_000) }] }];
const event = "data: " + JSON.stringify({ choices: [{ delta: { content: "你好" } }] }) + "\n\n";
const stream = event.repeat(10000) + "data: [DONE]\n\n";

function measure(label, run, count) {
	const samples = [];
	for (let round = 0; round < 36; round++) {
		const start = performance.now();
		for (let i = 0; i < count; i++) run();
		if (round >= 5) samples.push((performance.now() - start) / count);
	}
	const median = samples.sort((a, b) => a - b)[15];
	console.log(label, median.toFixed(4), "ms");
}

function conversation(label, messages, otherPhoto = false) {
	surge.reset();
	if (otherPhoto) assert.ok(sessions.rememberConversation("photo", photo, scope));
	assert.ok(sessions.rememberConversation("chat", messages, scope));
	measure(label, () => {
		const history = sessions.recallConversation("chat", scope);
		assert.equal(history.length, messages.length);
		assert.ok(sessions.rememberConversation("chat", history, scope));
	}, messages === photo || otherPhoto ? 2 : 100);
	assert.deepEqual(sessions.recallConversation("chat", scope), messages);
	if (otherPhoto) assert.deepEqual(sessions.recallConversation("photo", scope), photo);
}

conversation("文字", turns.slice(0, 2));
conversation("多轮", turns);
conversation("大图", photo);
conversation("其他会话有大图时的文字", turns.slice(0, 2), true);
measure("SSE 10000 个事件", () => assert.equal(parseResponse(200, stream).text.length, 20000), 3);
