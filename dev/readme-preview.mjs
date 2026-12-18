/** README 截图用的只读面板。运行 node dev/readme-preview.mjs，示例数据仅存于内存。 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { putSecret } from "../test/vault-fixtures.mjs";
import { createQuantumultX } from "../test/platform-env.mjs";

const qx = createQuantumultX();
const id = "a".repeat(32);
putSecret(qx.store, "SiriLLMOAuthAccounts", [{
	id, label: "z***@hotmail.com · 7ef142", sub: "demo", clientId: "demo", secret: "b".repeat(64),
	scope: "chatgpt.tokens.use.direct", accessToken: "demo", refreshToken: "demo", expiresAt: Date.now() + 3600_000,
}]);
// 先注入 QX 环境，再加载会识别宿主的模块。
Object.assign(globalThis, qx.globals);
globalThis.__SIRI_LLM_VERSION__ = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
globalThis.$argument = { ClaudeKey: "demo", DeepSeekKey: "demo", GeminiKey: "demo", GrokKey: "demo" };
const { loadArgs, saveSettings } = await import("../src/config/settings.mjs");
const { providerConfig } = await import("../src/web/api-common.mjs");
const { modeView } = await import("../src/models/mode-view.mjs");
const { saveVerification } = await import("../src/models/model-cache.mjs");
const { configId } = await import("../src/llm/index.mjs");
const { recordTest } = await import("../src/core/state.mjs");
const { buildView, handleApi } = await import("../src/web/web-api.mjs");
const { pageHeaders, renderPanelPage } = await import("../src/web/web-page.mjs");

saveSettings({ set: {
	Provider: "relay", RelayDisplayName: "B.Ai", RelayURL: "https://a.example/v1", RelayModel: "gemini-3.5-flash-lite",
	ComposeProvider: "custom:terra", VisionProvider: "custom:terra",
	OpenAIAuthType: "chatgpt", OpenAIAccountId: id, OpenAIModel: "gpt-6-luna", OpenAIEffort: "none", OpenAIAccountSpeed: "fast",
	CustomIds: "terra,scnet", Custom_terra_Builtin: "openai", Custom_terra_AuthType: "chatgpt",
	Custom_terra_AccountId: id, Custom_terra_Model: "gpt-6.1-terra", Custom_terra_Effort: "low", Custom_terra_AccountSpeed: "fast",
	Custom_scnet_Template: "relay", Custom_scnet_DisplayName: "SCNet", Custom_scnet_URL: "https://api.example/v1", Custom_scnet_Model: "deepseek-flash",
	ClaudeModel: "claude-opus-5-5", ClaudeEffort: "high", ClaudeSpeed: "fast",
	DeepSeekModel: "deepseek-v4-pro", DeepSeekEffort: "max",
	GeminiModel: "gemini-3.8-flash", GeminiEffort: "medium",
	GrokModel: "grok-4.7", GrokEffort: "low",
} });

const args = loadArgs();
const replies = new Map();
for (const provider of ["relay", "custom:scnet", "openai", "custom:terra", "claude", "deepseek", "gemini", "grok"]) {
	const cfg = providerConfig(args, provider);
	const { preview } = modeView(cfg, "chat");
	const mode = { ...preview, accepted: true, reportedEffort: preview.effort, reportedSpeed: cfg.authType ? "standard" : preview.speed };
	if (cfg.authType) saveVerification(cfg, mode);
	recordTest({ ok: true, ms: 1400, provider, model: cfg.model, connectionId: configId(cfg, { connectionOnly: true }) });
	replies.set(provider, { ok: true, label: cfg.label, model: cfg.model, ms: 1400, reply: "pong", metrics: { calls: 1, modelMs: 1390, mode } });
}

// 原图第一条只显示了型号前缀，保留省略号。
const history = [
	[23, 53, 1500, 42, "custom:scnet", "DeepSeek-V4.1-Flash-1…"],
	[22, 40, 1600, 69], [22, 40, 1000, 52],
	[22, 39, 1300, 84], [22, 39, 1200, 49], [22, 39, 1900, 17],
].map(([hour, minute, ms, chars, provider = "relay", model = args.RelayModel], i) => ({
	t: new Date(2026, 11, 17, hour, minute, 50 - 10 * i).getTime(), ok: true, feature: "chat", kind: "text",
	provider, model, ms, chars, metrics: { ...replies.get(provider).metrics, modelMs: ms - 10, version: __SIRI_LLM_VERSION__ },
}));
const state = JSON.parse(qx.store.get("SiriLLM"));
qx.store.set("SiriLLM", JSON.stringify({ ...state, ok: history.length, history }));

const view = buildView();
// 使用截图中的脱敏标识和目录摘要，不读取真实连接、账号或模型目录。
view.addresses.relay = "https://a*** · 64ed4b";
view.addresses["custom:scnet"] = "https://a*** · d178cd";
view.diagnostics.accountVersion = view.version;
view.modes.chat.cache = { count: 75, t: new Date(2026, 11, 17, 19, 21).getTime() };
view.modes.compose.cache = view.modes.vision.cache = { count: 9, t: new Date(2026, 11, 18, 10, 22).getTime() };
const modes = new Map();
for (const editingProvider of replies.keys()) {
	modes.set(editingProvider, await handleApi("model-capabilities", JSON.stringify({ editingProvider, cacheOnly: true })));
}

createServer(async (req, res) => {
	if (req.url === "/") {
		const nonce = randomBytes(16).toString("hex");
		res.writeHead(200, pageHeaders(nonce, { script: true }));
		return res.end(renderPanelPage({ token: nonce, nonce }));
	}
	if (req.method !== "POST") return res.writeHead(404).end();
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	let body;
	try {
		body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
	} catch {
		return res.writeHead(400).end();
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return res.writeHead(400).end();
	const { editingProvider, capability, values = {} } = body;
	if (editingProvider !== undefined && !replies.has(editingProvider)) return res.writeHead(400).end();
	const provider = editingProvider ?? (capability === "vision" ? args.VisionProvider : capability === "compose" ? args.ComposeProvider : args.Provider);
	let data;
	if (req.url === "/api/state") data = view;
	else if (req.url === "/api/oauth" && body.diagnostics === true) data = { ok: true, backend: { ready: true, version: view.version } };
	else if (req.url === "/api/model-capabilities") data = modes.get(provider);
	else if (req.url === "/api/test" && [undefined, "context", "compose", "vision"].includes(capability)
		&& values && typeof values === "object" && !Array.isArray(values) && !Object.keys(values).length) {
		data = replies.get(provider);
	}
	res.writeHead(200, { "Content-Type": "application/json" });
	res.end(JSON.stringify(data ?? { ok: false, error: "截图预览不支持此操作。" }));
}).listen(5192, "127.0.0.1", () => console.log("截图预览：http://127.0.0.1:5192/"));
