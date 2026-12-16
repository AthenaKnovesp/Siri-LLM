import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { resolveConfig, resolveImageConfig } from "../src/config/config.mjs";
import { buildRequest } from "../src/llm/index.mjs";
import { PROVIDERS } from "../src/config/providers.mjs";
import { conversationScope } from "../src/siri/scope.mjs";
import { readSettings, saveSettings } from "../src/config/settings.mjs";

const body = cfg => JSON.parse(buildRequest(cfg, "system", []).body);

test("同一服务商供多项任务复用，思考和速度分别覆盖旧设置，任务模型继续生效", () => {
	const args = {
		Provider: "openai", OpenAIName: "主账号", OpenAIKey: "a", OpenAIModel: "base", OpenAIEffort: "high", OpenAISpeed: "fast",
		ReasoningEffort: "medium", Speed: "ultrafast", ChatEffort: "none", ComposeSpeed: "standard", VisionEffort: "original",
		ComposeProvider: "openai", VisionProvider: "openai", ComposeModel: "writer", VisionModel: "viewer",
	};
	for (const [task, model] of [["chat", "base"], ["compose", "writer"], ["vision", "viewer"]]) {
		const cfg = resolveConfig(args, task);
		const sent = body(cfg);
		assert.deepEqual([cfg.label, sent.model, sent.reasoning_effort, sent.service_tier], ["主账号", model, "high", "fast"]);
	}
	const writer = resolveConfig({ ...args, OpenAISpeed: "" }, "compose");
	assert.deepEqual([writer.effort, writer.speed], ["high", "standard"]);
	const chat = resolveConfig({ ...args, OpenAIEffort: "", OpenAISpeed: "" });
	assert.deepEqual([chat.effort, chat.speed], ["none", "ultrafast"]);
});

test("自定义服务商 original 跳过任务和全局参数，保留原 JSON；独立指定的字段优先", () => {
	const cfg = resolveConfig({
		CustomIds: "abc", Provider: "custom:abc", Custom_abc_URL: "https://example.test", Custom_abc_Model: "m",
		Custom_abc_Body: '{"reasoning_effort":"medium","service_tier":"default"}', Custom_abc_Effort: "original", Custom_abc_Speed: "fast",
		ChatEffort: "low", ChatSpeed: "original", ReasoningEffort: "high", Speed: "standard",
	});
	const sent = body(cfg);
	assert.deepEqual([cfg.effort, cfg.speed, sent.reasoning_effort, sent.service_tier], [undefined, "fast", "medium", "fast"]);
});

const accounts = {
	Provider: "openai", OpenAIName: "主账号", OpenAIKey: "main", OpenAIModel: "old", OpenAIEffort: "high", OpenAISpeed: "fast",
	CustomIds: "abc,xyz", ComposeProvider: "custom:abc", VisionProvider: "custom:xyz",
	Custom_abc_Builtin: "openai", Custom_abc_Name: "写作", Custom_abc_Key: "Bearer writer", Custom_abc_Effort: "medium", Custom_abc_Speed: "standard",
	Custom_xyz_Builtin: "openai", Custom_xyz_Name: "视觉", Custom_xyz_Key: "viewer", Custom_xyz_Model: "visual", Custom_xyz_Format: "openai",
};

test("同品牌多份配置独立使用密钥、地址、模型及协议，副本缺密钥或删除后不能使用主账号", () => {
	const chat = resolveConfig(accounts);
	assert.deepEqual([chat.label, chat.key, chat.model, chat.format], ["主账号", "main", "old", "openai"]);
	const writer = resolveConfig({
		...accounts, Custom_abc_URL: "https://other.test", Custom_abc_UserAgent: "custom", Custom_abc_Profile: "deepseek",
		Custom_abc_Headers: "X-Test: foo", Custom_abc_Body: '{"model":"wrong"}',
	}, "compose");
	assert.deepEqual([writer.provider, writer.builtin, writer.label, writer.key], ["custom:abc", "openai", "写作", "writer"]);
	assert.deepEqual([writer.format, writer.profile, writer.baseURL, writer.model], ["responses", "openai", PROVIDERS.openai.baseURL, PROVIDERS.openai.model]);
	assert.deepEqual([writer.userAgent, writer.headers, writer.body], [undefined, undefined, undefined]);
	const sent = body(writer);
	assert.deepEqual([sent.reasoning.effort, sent.service_tier, sent.store], ["medium", "default", false]);
	const viewer = resolveConfig(accounts, "vision");
	assert.deepEqual([viewer.provider, viewer.label, viewer.key, viewer.model, viewer.format, viewer.effort, viewer.speed], ["custom:xyz", "视觉", "viewer", "visual", "openai", undefined, undefined]);
	const sameKey = resolveConfig({ ...accounts, Custom_xyz_Key: "main", Custom_xyz_Model: "old" }, "vision");
	assert.notEqual(conversationScope(chat), conversationScope(sameKey));
	assert.equal(resolveConfig({ ...accounts, Custom_abc_Key: "" }, "compose").issue, "缺少密钥");
	assert.equal(resolveConfig({ ...accounts, CustomIds: "xyz" }, "compose").ok, false);
	assert.equal(resolveConfig({ ...accounts, Custom_abc_Builtin: "relay", Custom_abc_URL: "https://other.test" }, "compose").ok, false);
});

test("品牌副本使用各自的预设与协议，模型别名和高级设置不能更改品牌", () => {
	for (const builtin of ["grok", "claude", "gemini", "deepseek"]) {
		const preset = PROVIDERS[builtin];
		const cfg = resolveConfig({ ...accounts, Custom_abc_Builtin: builtin, Custom_abc_Profile: "openai", Custom_abc_Format: "responses" }, "compose");
		assert.deepEqual([cfg.profile, cfg.format, cfg.baseURL, cfg.model, cfg.body], [builtin, preset.format, preset.baseURL, preset.model, preset.body?.(preset.model)]);
	}
	const grok = resolveConfig({ ...accounts, Custom_abc_Builtin: "grok", Custom_abc_Effort: "original", ComposeEffort: "high" }, "compose");
	assert.equal(body(grok).reasoning_effort, "low");
});

test("绘图独立使用所选账号和模型，缺省时沿用原 ImageModel 或品牌预设", () => {
	const args = {
		...accounts, OpenAIImageModel: "primary", Custom_abc_ImageModel: "gpt-image-alias", ImageModel: "legacy",
		Custom_abc_URL: "https://other.test", Custom_abc_Headers: "X-Test: foo",
	};
	const image = (provider, extra) => resolveImageConfig({ ...args, ImageProvider: provider, ...extra });
	const copy = image("custom:abc");
	assert.deepEqual([copy.provider, copy.builtin, copy.key, copy.label, copy.model], ["custom:abc", "openai", "writer", "写作", "gpt-image-alias"]);
	assert.deepEqual([copy.baseURL, copy.headers, copy.extra], [PROVIDERS.openai.baseURL, undefined, { output_format: "jpeg" }]);
	assert.equal(image("custom:abc", { Custom_abc_Key: "" }).ok, false);
	assert.equal(image("custom:abc", { Custom_abc_Builtin: "claude" }).ok, false);
	assert.equal(image("custom:xyz").model, "legacy");
	assert.equal(image("custom:xyz", { ImageModel: "" }).model, PROVIDERS.openai.image.model);
	const main = image("openai");
	assert.deepEqual([main.label, main.model], ["主账号", "primary"]);
	const relay = image("relay", { RelayURL: "https://relay.test", RelayName: "中转 A", RelayImageModel: "r" });
	assert.deepEqual([relay.label, relay.model], ["中转 A", "r"]);
	const custom = image("custom:abc", { Custom_abc_Builtin: "" });
	assert.deepEqual([custom.model, custom.headers], ["gpt-image-alias", { "X-Test": "foo" }]);
});

test("副本保存、重读和删除时，所有相关设置跟随各自的编号", () => {
	surge.reset();
	saveSettings({ set: { ...accounts, Custom_abc_ImageModel: "i" } });
	assert.equal(resolveConfig(readSettings(), "compose").key, "writer");
	saveSettings({ set: { CustomIds: "xyz" } });
	const saved = readSettings();
	assert.ok(!Object.keys(saved).some(key => key.startsWith("Custom_abc_")));
	assert.equal(saved.ComposeProvider, undefined);
	assert.equal(resolveConfig(saved, "vision").key, "viewer");
});
