import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { SIRI_HOST } from "../src/core/constants.mjs";
import { run } from "../src/siri/main.mjs";
import { argString, parseFrames, siriBody, stubHttp } from "./helpers.mjs";

const relay = { Provider: "relay", RelayURL: "https://a.example/v1", RelayModel: "m1", RelayKey: "fake-key" };
const image = { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJDRA==" } };
const ask = async (args, content, id) => {
	setInput({
		argument: argString({ ...args, LogLevel: "OFF" }),
		body: { ...siriBody(content), ...(id && { previous_choice_id: "choice_x" }) },
		url: id ? `https://${SIRI_HOST}/v1/sessions/${id}/responses` : undefined,
	});
	await run();
	const frames = parseFrames(surge.done.at(-1).response.body);
	return frames.find(frame => frame.event === "session.created")?.data["session.created"].id;
};

test("真实请求路径：换服务商、地址或密钥后同一会话只发送新问题，同账号换模型保留文字和照片", async t => {
	const calls = stubHttp(t, "post", (_, done) => done(null, { status: 200, headers: {} }, JSON.stringify({ choices: [{ message: { role: "assistant", content: "旧回答" } }] })));
	for (const change of [{ Provider: "openai", OpenAIKey: "fake-gpt-key" }, { RelayURL: "https://b.example/v1" }, { RelayURL: "https://a.example/v1?channel=2" }, { RelayKey: "fake-new-key" }, { RelayModel: "m2" }]) {
		surge.reset();
		calls.length = 0;
		const id = await ask(relay, [image, { type: "text", text: "旧问题" }]);
		assert.ok(id);
		await ask({ ...relay, ...change }, [{ type: "text", text: "新问题" }], id);
		assert.equal(calls.length, 2);
		const messages = JSON.parse(calls[1].body).messages.slice(1);
		const prior = change.RelayModel ? [{ role: "user", content: [image, { type: "text", text: "旧问题" }] }, { role: "assistant", content: "旧回答" }] : [];
		assert.deepEqual(messages, [...prior, { role: "user", content: "新问题" }]);
		if (!change.RelayModel) assert.doesNotMatch(surge.store.get("SiriLLMPhotos"), /QUJDRA==/);
		assert.deepEqual(surge.blocked, []);
	}
});
