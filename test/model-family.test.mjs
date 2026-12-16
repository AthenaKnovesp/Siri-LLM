import assert from "node:assert/strict";
import { test } from "node:test";
import { latestModels } from "../src/models/model-family.mjs";

test("每系最新：版本逐段按数值比较，保留系列首次出现的位置和原名", () => {
	const ids = ["GPT-5.9", "o1", "claude-3-5-sonnet", "glm-4.4v", "gpt-4o", "deepseek-v3", "o4-mini", "o3", "glm-4.5v", "gpt-5.10", "deepseek-v3.1", "claude-sonnet-4-5"];
	assert.deepEqual(latestModels(ids), ["gpt-5.10", "o3", "claude-sonnet-4-5", "glm-4.5v", "gpt-4o", "deepseek-v3.1", "o4-mini"]);
});

test("每系最新：命名空间、用途、规格和免费后缀不同的系列互相独立", () => {
	const variants = ["mini", "pro", "flash", "flash-lite", "thinking", "instruct", "8b", "1.5b", "a22b", "8x7b", "32k"];
	const old = variants.map(suffix => "qwen2.5-" + suffix);
	const current = variants.map(suffix => "qwen3-" + suffix);
	const unique = ["a/qwen3", "b/qwen3", "qwen3", "qwen3:free", "qwen3-free", "123", "456", "未命名", "custom"];
	assert.deepEqual(latestModels([...old, ...unique, ...current]), [...current, ...unique]);
	assert.deepEqual(latestModels([]), []);
});

test("每系最新：版本优先，同版本优先正式版、无日期别名、较晚发布和较新快照", () => {
	const ids = ["gpt-5.1", "gpt-5.2-beta", "gemini-3-pro-preview", "gemini-3-pro-001", "grok-4-20251101", "grok-4", "r1-0528", "r1-0615", "chat-2024-08-06", "chat-2025-05-20"];
	assert.deepEqual(latestModels(ids, { "grok-4-20251101": { created: 3000 }, "r1-0528": { created: 2000 }, "r1-0615": { created: 1000 } }),
		["gpt-5.2-beta", "gemini-3-pro-001", "grok-4", "r1-0528", "chat-2025-05-20"]);
	assert.deepEqual(latestModels(["x-2-latest", "x-2", "x-2-alpha", "x-2-2025-12-25"]), ["x-2-latest"]);
});
