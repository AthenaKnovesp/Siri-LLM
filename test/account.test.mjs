import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { accountId, describeAccount, renderAccountName, run } from "../src/panel/account.mjs";
import { resolveConfig } from "../src/config/config.mjs";
import { configId } from "../src/llm/index.mjs";
import { readState, recordPass, recordRequest, recordTest, resetStats } from "../src/core/state.mjs";
import { argString, startFakeProvider } from "./helpers.mjs";

const ACCOUNT_URL = "https://oauth2-open.qianwen.com/gateway/oauth2/me";
/** 造一个 JWT（只有载荷有意义，签名随便写） */
const jwt = payload => `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature`;

/** 触发一次账号信息脚本，返回 $done 的参数和解析好的 JSON */
async function ask({ args, headers = { authorization: `Bearer ${jwt({ sub: "1793813883774883824" })}` } }) {
	surge.done.length = 0;
	setInput({ url: ACCOUNT_URL, headers, argument: argString(args) });
	await run();
	assert.equal(surge.done.length, 1, "$done 必须恰好调用一次");
	const out = surge.done[0];
	return { out, json: out.response ? JSON.parse(out.response.body) : undefined };
}

test("accountId：从 JWT 的 sub 里取（请求头名称不区分大小写），取不到就用 0", () => {
	assert.equal(accountId({ Authorization: `Bearer ${jwt({ sub: "1793813883774883824" })}` }), "1793813883774883824");
	assert.equal(accountId({ authorization: `Bearer ${jwt({ sub: 42 })}` }), "42");
	assert.equal(accountId({ authorization: "Bearer not-a-jwt" }), "0");
	assert.equal(accountId({ authorization: `Bearer ${jwt({ aud: "x" })}` }), "0");
	assert.equal(accountId({}), "0");
	assert.equal(accountId(undefined), "0");
});

test("renderAccountName：按「 · 」分段，哪一段里有空的占位符，这一段整段不显示", () => {
	const values = { provider: "DeepSeek", model: "deepseek-chat", balance: "¥110.00" };
	assert.equal(renderAccountName("{model} · {balance}", values), "deepseek-chat · ¥110.00");
	assert.equal(renderAccountName("{model} · {balance}", { ...values, balance: undefined }), "deepseek-chat");
	assert.equal(renderAccountName("{provider} · 余额 {balance} · {model}", { ...values, balance: "" }), "DeepSeek · deepseek-chat");
	assert.equal(renderAccountName("{balance}", { model: "m" }), "");
	assert.equal(renderAccountName("固定文字 · {model}", values), "固定文字 · deepseek-chat");
	assert.equal(renderAccountName("{unknown}", values), "");
	assert.equal(renderAccountName("{constructor} · {model}", values), "deepseek-chat");
});

test("账号信息：DeepSeek 显示模型名和余额；id 沿用 JWT 里的账号 ID；响应格式与真实接口一致", async t => {
	const up = await startFakeProvider({ other: () => ({ body: { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "110.00" }] } }) });
	t.after(() => up.close());
	surge.reset();
	surge.route = url => url.replace("https://api.deepseek.com", up.url);
	const { out, json } = await ask({ args: { Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890" } });
	assert.deepEqual(json, { id: "1793813883774883824", name: "deepseek-flash · ¥110.00" });
	assert.deepEqual(Object.keys(json), ["id", "name"], "字段顺序和真实接口一样");
	assert.equal(out.response.status, 200);
	assert.match(out.response.headers["Content-Type"], /^application\/json/);
	assert.equal(surge.calls.length, 1, "只请求了余额接口，没有请求千问");
});

test("账号信息：不能查余额的服务商只显示模型名；可以自定义文字", async () => {
	surge.reset();
	assert.equal((await ask({ args: { Provider: "claude", ClaudeKey: "k" } })).json.name, "claude-sonnet-5-5");
	assert.equal((await ask({ args: { Provider: "claude", ClaudeKey: "k", ClaudeModel: "claude-haiku-5-5", AccountText: "{provider} · {model}" } })).json.name, "Claude · claude-haiku-5-5");
	assert.equal(surge.calls.length, 0);
});

test("账号信息：关闭日志仍只存最后一次的名称和时间，原样放行不改记录", async () => {
	surge.reset();
	const args = { Provider: "openai", OpenAIKey: "secret-key", LogLevel: "OFF" };
	await ask({ args: { LogLevel: "OFF" } });
	const { json } = await ask({ args });
	assert.equal(json.name, "gpt-6-luna");
	const { lastAccount } = readState();
	assert.ok(lastAccount.t > 0);
	assert.deepEqual(readState(), { lastAccount: { name: json.name, t: lastAccount.t } });
	await ask({ args: { ...args, EnableAccount: "0" } });
	assert.deepEqual(readState(), { lastAccount });
	assert.equal(surge.calls.length, 0);
});

test("账号信息：余额查不到时不显示余额，也不会卡住", async () => {
	surge.reset();
	surge.route = () => "http://127.0.0.1:1/user/balance";
	const { json } = await ask({ args: { Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890" } });
	assert.equal(json.name, "deepseek-flash");
});

test("账号信息：模板不用余额时跳过查询，读取计数和记录显示名共用一次状态读取", async t => {
	surge.reset();
	const read = t.mock.method($persistentStore, "read");
	const args = { Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890", AccountText: "{model} · {status} · {latency} · 累计 {count} 次" };
	assert.equal((await ask({ args })).json.name, "deepseek-flash · 已配置 · 累计 0 次");
	assert.equal(read.mock.calls.filter(call => call.arguments[0] === "SiriLLM").length, 1);
	assert.equal(surge.calls.length, 0);
});

test("账号信息：只采用同一配置的真实请求，状态看最新，耗时看最近成功，次数统计所有配置", async () => {
	surge.reset();
	const args = { GrokKey: "key-a", AccountText: "{provider} · {status} · {latency} · 共 {count} 次" };
	const name = async (extra = {}) => (await ask({ args: { ...args, ...extra } })).json.name;
	const entry = { provider: "grok", model: "grok-4.7", ok: true, kind: "text", ms: 1849, chars: 10 };
	const active = { ...entry, configId: configId(resolveConfig(args)) };
	recordRequest(entry);
	recordTest(active);
	assert.equal(await name(), "Grok · 已配置 · 共 1 次", "没有指纹的旧记录只计次数，测试不算真实请求");
	recordRequest({ ...active, ms: 2900 });
	recordRequest(active);
	assert.equal(await name(), "Grok · 上次请求成功 · 1.8 秒 · 共 3 次");
	recordRequest({ ...active, ok: false, ms: 500, error: "超时" });
	recordRequest({ ...entry, configId: configId(resolveConfig({ GrokKey: "key-b" })), ms: 1000 });
	recordPass("chat");
	assert.equal(await name(), "Grok · 上次请求失败 · 1.8 秒 · 共 5 次");
	assert.equal(await name({ GrokKey: "key-b" }), "Grok · 上次请求成功 · 1.0 秒 · 共 5 次");
	assert.equal(await name({ GrokKey: "key-c" }), "Grok · 已配置 · 共 5 次");
	assert.equal(await name({ EnableChat: "0", EnableCompose: "0", EnableVision: "0" }), "Grok · 已关闭接管 · 共 5 次");
	resetStats();
	assert.equal(await name(), "Grok · 已配置 · 共 0 次");
	assert.equal(surge.calls.length, 0);
});

test("账号信息：配置有误时说明原因，请求头里没有 JWT 时 id 是 0", async () => {
	surge.reset();
	const { json } = await ask({ args: { Provider: "grok" }, headers: {} });
	assert.deepEqual(json, { id: "0", name: "Grok · 缺少密钥" });
	assert.equal((await ask({ args: { Provider: "bard" } })).json.name, "请检查模型设置");
	assert.equal((await ask({ args: { Provider: "relay", RelayURL: "example.com" } })).json.name, "中转 · 地址有误");
	assert.equal((await ask({ args: { Provider: "relay", RelayURL: "https://example.com" } })).json.name, "中转 · 缺少模型");
	assert.equal((await ask({ args: { Provider: "relay", RelayURL: "https://example.com", RelayFormat: "nope" } })).json.name, "中转 · 格式有误");
	assert.equal((await ask({ args: { Provider: "custom:abc" } })).json.name, "请检查模型设置");
	assert.equal(surge.calls.length, 0);
});

test("describeAccount：配置好了按模板生成，模板算出来是空的就退回服务商名", () => {
	const cfg = resolveConfig({ Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890" });
	assert.equal(describeAccount(cfg, "¥10.00"), "deepseek-flash · ¥10.00");
	assert.equal(describeAccount(cfg), "deepseek-flash");
	assert.equal(describeAccount({ ...cfg, accountText: "{balance}" }), "DeepSeek");
});

test("账号名脚本的开关：EnableAccount 为 0 时原样放行，不请求任何服务；默认和填其他值时照常改账号名", async t => {
	const up = await startFakeProvider({ other: () => ({ body: { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "9.00" }] } }) });
	t.after(() => up.close());
	surge.reset();
	surge.route = url => url.replace("https://api.deepseek.com", up.url);
	t.after(() => {
		surge.route = url => url;
	});
	const args = { Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890" };

	const off = await ask({ args: { ...args, EnableAccount: "0" } });
	assert.deepEqual(off.out, {}, "原样放行");
	assert.equal(surge.calls.length, 0, "连余额都不查");

	for (const value of [undefined, "", "1", "乱写"]) {
		const on = await ask({ args: value === undefined ? args : { ...args, EnableAccount: value } });
		assert.equal(on.json.name, "deepseek-flash · ¥9.00", String(value));
	}
});
