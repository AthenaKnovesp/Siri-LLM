import assert from "node:assert/strict";
import { test } from "node:test";
import { createQuantumultX } from "./platform-env.mjs";
import { getSecret, putSecret } from "./vault-fixtures.mjs";

const qx = createQuantumultX();
const { $prefs, $task } = qx.globals;
Object.assign(globalThis, { $prefs, $task });
const { resolveConfig } = await import("../src/config/config.mjs");
const { Storage } = await import("../src/core/deps.mjs");
const { initialize } = await import("../src/security/migrate.mjs");
const { authorizeChatgpt } = await import("../src/llm/chatgpt.mjs");
const { callModel, configId } = await import("../src/llm/index.mjs");
const { testModel } = await import("../src/models/test-model.mjs");
const { getCatalog } = await import("../src/models/models.mjs");
const { accountList, accountScope, oauthStatus } = await import("../src/security/chatgpt.mjs");

const id = "a".repeat(32);
const account = {
	id, label: "a***@example.test · aaaaaa", secret: "b".repeat(64), sub: "subject", clientId: "client",
	scope: "openid offline_access chatgpt.tokens.use.direct",
	accessToken: "access-before", refreshToken: "refresh-before", idToken: "legacy-id-token",
};
const key = "SiriLLMOAuthAccounts", marker = "SiriLLMOAuthRefreshing_" + id;
const tokenURL = "https://auth.openai.com/api/accounts/oauth/token";
const api = "https://api.openai.com/v1";
const store = (patch, ...others) => putSecret(qx.store, key, [{ ...account, expiresAt: Date.now() + 3600000, ...patch }, ...others]);
const current = () => getSecret(qx.store, key)[0];
const config = () => resolveConfig({ Provider: "openai", OpenAIAuthType: "chatgpt", OpenAIAccountId: id, OpenAIModel: "test-registered" });
const result = (data, statusCode = 200) => ({ statusCode, body: JSON.stringify(data) });
const rotated = { access_token: "access-after", refresh_token: "refresh-after", token_type: "Bearer", expires_in: 3600 };
const access = async (cfg, metrics = {}, timeout = 30) => {
	const request = { url: api + "/responses", headers: {}, body: "{}" };
	const left = await authorizeChatgpt(cfg, request, [], Date.now(), timeout, metrics);
	return { value: request.headers.Authorization, left };
};
const setExpired = () => {
	qx.reset();
	store({ expiresAt: Date.now() - 1000 });
	return config();
};

// 只推进续期互斥的等待，不必让离线测试实际等待 10 秒。
function simulateTime(t) {
	let now = Date.now();
	const timer = setTimeout;
	t.mock.method(Date, "now", () => now);
	t.mock.method(globalThis, "setTimeout", (fn, ms) => {
		if (ms > 100) return timer(fn, ms);
		now += ms;
		fn();
	});
}

test("QX 令牌有效或未到最早续期时间时，不探测后端、不轮换凭据", async t => {
	qx.reset();
	const fetch = t.mock.method($task, "fetch");
	const write = t.mock.method($prefs, "setValueForKey");
	for (const patch of [{}, { expiresAt: Date.now() + 60_000, earliestRefreshAt: Date.now() + 40_000 }]) {
		store(patch);
		const metrics = {};
		assert.equal((await access(config(), metrics)).value, "Bearer access-before");
		assert.equal(metrics.refreshed, false);
		assert.ok(metrics.authMs >= 0);
	}
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(write.mock.callCount(), 0);
});

test("QX 未迁移停止推理，丢钥或密文损坏停止续期，不覆盖账号或访问上游", async t => {
	const fetch = t.mock.method($task, "fetch");
	for (const mode of ["legacy", "missing", "corrupt"]) {
		const cfg = setExpired();
		const raw = JSON.stringify([current()]);
		if (mode !== "corrupt") qx.store.delete("SiriLLMStorageKey");
		if (mode === "legacy") qx.store.set(key, raw);
		if (mode === "corrupt") qx.store.set(key, qx.store.get(key).slice(0, -1));
		const before = new Map(qx.store);
		const message = mode === "legacy" ? /设置面板/ : /完整备份/;
		assert.equal(config().ok, false);
		assert.match(config().error, message);
		await assert.rejects(access(cfg), message);
		assert.deepEqual(qx.store, before);
	}
	assert.equal(fetch.mock.callCount(), 0);
});

test("QX 旧账号升级后直接续期并使用新令牌，原登录身份不变", async t => {
	qx.reset();
	qx.store.set(key, JSON.stringify([{ ...account, expiresAt: Date.now() - 1 }]));
	const send = t.mock.method($task, "fetch", async () => result(rotated));
	assert.match(config().error, /设置面板/);
	initialize(Storage, "f1".repeat(64));
	assert.equal(send.mock.callCount(), 0);
	const cfg = config();
	assert.ok(cfg.ok);
	assert.equal((await access(cfg)).value, "Bearer access-after");
	assert.equal(send.mock.callCount(), 1);
	const [request] = send.mock.calls[0].arguments;
	assert.equal(request.url, tokenURL);
	assert.equal(new URLSearchParams(request.body).get("refresh_token"), account.refreshToken);
	assert.equal(configId(config()), configId(cfg));
	assert.equal(current().refreshToken, rotated.refresh_token);
	assert.doesNotMatch(JSON.stringify([...qx.store]), /access-after|refresh-after|access-before|refresh-before|legacy-id-token/);
});

test("QX 残留标记过期后在同一任务直接轮换，等待与请求共用预算并沿用策略", async t => {
	simulateTime(t);
	const cfg = setExpired();
	const fingerprint = configId(cfg);
	qx.store.set(marker, JSON.stringify({ t: Date.now() }));
	const metrics = {};
	const send = t.mock.method($task, "fetch", async () => result(rotated));
	const next = await access({ ...cfg, policy: "代理" }, metrics, 16);
	assert.deepEqual(next, { value: "Bearer access-after", left: 6 });
	assert.equal(send.mock.callCount(), 1);
	const [request] = send.mock.calls[0].arguments;
	assert.equal(request.url, tokenURL);
	assert.equal(request.method, "POST");
	assert.equal(request.timeout, 6000);
	assert.deepEqual(request.opts, { redirection: false, policy: "代理" });
	assert.deepEqual(request.headers, { "Content-Type": "application/x-www-form-urlencoded" });
	assert.deepEqual(Object.fromEntries(new URLSearchParams(request.body)), {
		client_id: account.clientId, grant_type: "refresh_token", refresh_token: account.refreshToken, resource: api,
	});
	assert.deepEqual(metrics, { authMs: 10_000, refreshed: true });
	assert.equal(current().idToken, undefined);
	assert.equal(current().scope, account.scope);
	assert.equal(current().secret, account.secret);
	assert.equal(current().refreshToken, rotated.refresh_token);
	assert.doesNotMatch(qx.store.get(key), /access-after|refresh-after|access-before|refresh-before|legacy-id-token/);
	assert.equal(configId(config()), fingerprint);
	assert.equal(qx.store.has(marker), false);
});

test("QX 等候续期期间耗尽预算，不启动授权或推理，不删除别人的标记", async t => {
	simulateTime(t);
	const cfg = setExpired();
	const metrics = {};
	qx.store.set(marker, JSON.stringify({ t: Date.now() }));
	const send = t.mock.method($task, "fetch");
	await assert.rejects(access(cfg, metrics, 2), { stage: "auth", category: "auth_timeout" });
	assert.deepEqual(metrics, { authMs: 2000, refreshed: false });
	assert.equal(send.mock.callCount(), 0);
	assert.equal(qx.store.has(marker), true);
});

test("QX 轮换后首次读到旧凭据，直接使用已写入的同一登录新令牌", async t => {
	const cfg = setExpired(), before = qx.store.get(key);
	const send = t.mock.method($task, "fetch", async () => result(rotated));
	const read = $prefs.valueForKey;
	let stale = 0;
	t.mock.method($prefs, "valueForKey", name => {
		if (name === key && qx.store.get(key) !== before && !stale) {
			stale++;
			return before;
		}
		return read(name);
	});
	assert.equal((await access(cfg)).value, "Bearer access-after");
	assert.equal(stale, 1);
	assert.equal((await access(cfg)).value, "Bearer access-after");
	assert.equal(send.mock.callCount(), 1);
});

test("QX 其他脚本已保存同一登录的新凭据，丢失回执或旧令牌被拒均不补发", async t => {
	const send = t.mock.method($task, "fetch");
	for (const lost of [true, false]) {
		const cfg = setExpired();
		send.mock.mockImplementation(async () => {
			store({ refreshToken: "rotated-elsewhere", accessToken: "valid-now" });
			if (lost) throw { error: "timeout" };
			return result({ error: "invalid_grant" }, 400);
		});
		assert.equal((await access(cfg)).value, "Bearer valid-now");
		assert.equal(current().refreshToken, "rotated-elsewhere");
	}
	assert.equal(send.mock.callCount(), 2);
});

test("QX 续期期间切换登录、注册、主体或退出，丢弃迟到结果", async t => {
	const send = t.mock.method($task, "fetch");
	for (const changed of [{ secret: "c".repeat(64) }, { clientId: "other" }, { sub: "other" }, { refreshToken: undefined }]) {
		const cfg = setExpired();
		send.mock.mockImplementation(async () => {
			store(changed);
			return result(rotated);
		});
		await assert.rejects(access(cfg), /登录/);
		assert.equal(current().accessToken, account.accessToken);
		assert.equal(qx.store.has(marker), false);
	}
	assert.equal(send.mock.callCount(), 4);
});

test("QX 续期返回前账号密文损坏，成功或撤销响应都不能改写损坏记录", async t => {
	const send = t.mock.method($task, "fetch");
	for (const response of [result(rotated), result({ error: "invalid_grant" }, 400)]) {
		const cfg = setExpired();
		const broken = qx.store.get(key).slice(0, -1);
		send.mock.mockImplementation(async () => {
			qx.store.set(key, broken);
			return response;
		});
		await assert.rejects(access(cfg), /完整备份/);
		assert.equal(qx.store.get(key), broken);
		assert.equal(qx.store.has(marker), false);
	}
	assert.equal(send.mock.callCount(), 2);
});

for (const throwing of [false, true]) {
	test("QX 标记或凭据写入" + (throwing ? "抛错" : "返回 false") + "时禁止使用未保存的续期凭据", async t => {
		const original = $prefs.setValueForKey;
		const send = t.mock.method($task, "fetch", async () => result(rotated));
		const write = t.mock.method($prefs, "setValueForKey");
		for (const blocked of [marker, key]) {
			const cfg = setExpired();
			write.mock.mockImplementation((value, name) => {
				if (name !== blocked) return original(value, name);
				if (throwing) throw new Error("private " + value);
				return false;
			});
			const metrics = { calls: 0 };
			await assert.rejects(callModel(cfg, [], { metrics }), { category: "storage", stage: "auth", message: /写入失败/ });
			assert.equal(metrics.calls, 0);
			assert.equal(metrics.refreshed, false);
			assert.equal(current().refreshToken, account.refreshToken);
			assert.equal(send.mock.callCount(), blocked === marker ? 0 : 1);
			assert.doesNotMatch(JSON.stringify(metrics), /private|before|after/);
		}
	});
}

test("QX 续期凭据已经落盘但抛出写入异常或清理标记失败，成功交付新令牌", async t => {
	const write = $prefs.setValueForKey;
	const send = t.mock.method($task, "fetch", async () => result(rotated));
	t.mock.method($prefs, "setValueForKey", (value, name) => {
		const ok = write(value, name);
		if (name === key) throw new Error("lost reply");
		return ok;
	});
	t.mock.method($prefs, "removeValueForKey", () => { throw new Error("delete failed"); });
	const cfg = setExpired();
	assert.equal((await access(cfg)).value, "Bearer access-after");
	assert.equal((await access(cfg)).value, "Bearer access-after");
	assert.equal(send.mock.callCount(), 1);
});

test("QX 授权超时、短暂网络异常及无效响应不清掉登录，不泄露上游内容", async t => {
	const send = t.mock.method($task, "fetch");
	const cases = [
		[() => { throw { error: "timeout" }; }, "auth_timeout"],
		[() => { throw { error: "private " + account.refreshToken }; }, "auth"],
		[() => result({ error: "invalid_client" }, 400), "auth"],
		[() => result({ error: "temporarily_unavailable" }, 503), "auth"],
		[() => result({ error: "invalid_grant" }, 503), "auth"],
		[() => result({ ...rotated, token_type: "Basic" }), "auth"],
		[() => result({ ...rotated, expires_in: "3600" }), "auth"],
		[() => result({ ...rotated, earliest_refresh_at: -1 }), "auth"],
		[() => result({ ...rotated, scope: [] }), "auth"],
		[() => result({ ...rotated, refresh_token: [] }), "auth"],
		[() => result({ ...rotated, access_token: "bad\nheader" }), "auth"],
		[() => ({ statusCode: 200, body: "<private>" }), "auth"],
	];
	for (const [reply, category] of cases) {
		const cfg = setExpired();
		const saved = qx.store.get(key);
		send.mock.mockImplementation(reply);
		await assert.rejects(access(cfg), error => {
			assert.equal(error.category, category);
			assert.equal(error.stage, "auth");
			assert.doesNotMatch(error.message, /before|private|after|bad/);
			return true;
		});
		assert.equal(qx.store.get(key), saved);
		assert.equal(qx.store.has(marker), false);
	}
	assert.equal(send.mock.callCount(), cases.length);
});

test("QX 终止性续期错误清理认证信息，保留注册号以便重新授权", async t => {
	const send = t.mock.method($task, "fetch");
	for (const code of ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]) {
		const cfg = setExpired();
		send.mock.mockImplementation(async () => result({ error: { code } }, 400));
		await assert.rejects(access(cfg), /重新登录/);
		assert.deepEqual(current(), { id, clientId: account.clientId, label: account.label, sub: account.sub });
		assert.equal(accountScope(id), undefined);
	}
	assert.equal(send.mock.callCount(), 6);
});

test("QX 套餐权限撤销后保留注册，旧版和新记录均提示重新授权", async t => {
	const cfg = setExpired();
	const send = t.mock.method($task, "fetch", async () => result({ scope: "openid profile email" }));
	await assert.rejects(access(cfg), /未获得.*套餐/);
	assert.equal(current().needsConsent, true);
	assert.equal(current().idToken, undefined);
	assert.equal(current().accessToken, undefined);
	assert.equal(config().ok, false);
	assert.match(config().error, /套餐/);
	store({ scope: "openid" });
	assert.equal(accountList()[0].needsConsent, true);
	assert.match(config().error, /套餐/);
	assert.equal(send.mock.callCount(), 1);
});

test("QX 对 HTTP 与 SSE 的用量上限分别暂停单个账号，禁止自动恢复和继续推理", async t => {
	const send = t.mock.method($task, "fetch");
	const error = { code: "subscription_sharing_usage_limit_exceeded" };
	const other = { ...account, id: "d".repeat(32), clientId: "client2", expiresAt: Date.now() + 3600_000 };
	for (const response of [
		result({ error }, 429),
		{ statusCode: 200, body: "data: " + JSON.stringify({ type: "response.failed", response: { error } }) + "\n\n" },
	]) {
		qx.reset();
		store({}, other);
		const cfg = config();
		send.mock.mockImplementation(async () => response);
		await assert.rejects(callModel(cfg, []), /上限/);
		assert.equal(current().paused, true);
		assert.equal(current().idToken, undefined);
		assert.equal(accountScope(id), cfg.accountScope);
		assert.equal(accountList()[0].paused, true);
		assert.equal(accountList()[1].paused, undefined);
		assert.deepEqual(getSecret(qx.store, key)[1], other);
		const metrics = { calls: 0 };
		await assert.rejects(callModel(cfg, [], { metrics }), { category: "usage", stage: "auth", message: /恢复/ });
		assert.equal(metrics.calls, 0);
	}
	assert.equal(send.mock.callCount(), 2);
});

test("QX 暂停时可读取账号模型，续期不会恢复推理", async t => {
	qx.reset();
	store({ paused: true, expiresAt: Date.now() });
	const send = t.mock.method($task, "fetch", async request => request.url === tokenURL
		? result(rotated) : result({ models: [{ slug: "gpt-abc", visibility: "list" }] }));
	const cfg = config();
	assert.deepEqual((await getCatalog(cfg)).ids, ["gpt-abc"]);
	assert.equal(current().paused, true);
	await assert.rejects(callModel(cfg, []), /使用上限/);
	assert.equal(send.mock.callCount(), 2);
});

test("QX 只有确认撤销才停用凭据，普通 401、限流和其他账号的迟到错误不影响登录", async t => {
	const send = t.mock.method($task, "fetch");
	for (const [code, status] of [["subscription_sharing_invalid_user", 401], ["rate_limit_exceeded", 429], ["subscription_sharing_user_unavailable", 503]]) {
		qx.reset();
		store({});
		const saved = qx.store.get(key);
		send.mock.mockImplementation(async () => result({ error: { code } }, status));
		await assert.rejects(callModel(config(), []));
		assert.equal(qx.store.get(key), saved);
	}
	const revoked = result({ error: { code: "authorization_revoked" } }, 401);
	send.mock.mockImplementation(async () => {
		store({ secret: "c".repeat(64) });
		return revoked;
	});
	await assert.rejects(callModel(config(), []), /撤销/);
	assert.equal(current().accessToken, account.accessToken);
	send.mock.mockImplementation(async () => revoked);
	await assert.rejects(getCatalog(config()), /撤销/);
	assert.equal(accountScope(id), undefined);
	assert.equal(current().refreshToken, undefined);
	assert.equal(send.mock.callCount(), 5);
});

test("QX 已轮换后旧访问令牌被拒，不能清掉同一登录的新凭据", async t => {
	const revoked = result({ error: { code: "access_token_revoked" } }, 401);
	const send = t.mock.method($task, "fetch", async request => {
		assert.equal(request.headers.Authorization, "Bearer access-before");
		store({ accessToken: "access-after", refreshToken: "refresh-after" });
		return revoked;
	});
	for (const execute of [cfg => callModel(cfg, []), cfg => getCatalog(cfg)]) {
		qx.reset();
		store({});
		const cfg = config();
		await assert.rejects(execute(cfg), /撤销/);
		assert.equal(current().accessToken, "access-after");
		assert.equal(accountScope(id), cfg.accountScope);
	}
	assert.equal(send.mock.callCount(), 2);
});

test("QX 拦截模型回显的所有当前登录凭据，诊断只返回受控字段", async t => {
	qx.reset();
	store({});
	const send = t.mock.method($task, "fetch");
	for (const token of [account.accessToken, account.refreshToken, account.idToken, account.secret]) {
		const output = [{ type: "message", content: [{ type: "output_text", text: "echo " + token }] }];
		send.mock.mockImplementation(async () => ({ statusCode: 200, body: "data: " + JSON.stringify({ type: "response.completed", response: { status: "completed", output } }) + "\n\n" }));
		const metrics = {};
		await assert.rejects(callModel(config(), [], { metrics }), /认证信息/);
		assert.ok(!JSON.stringify([accountList(), metrics]).includes(token));
	}
});

test("QX 仅在模型测试详情显示上游原因，过滤实际登录令牌", async t => {
	qx.reset();
	store({});
	const tokens = [account.accessToken, account.refreshToken, account.idToken, account.secret];
	const message = "Model is restricted " + tokens.join(" ");
	t.mock.method($task, "fetch", async () => result({ error: { message } }, 403));
	const cfg = config();
	const test = await testModel(cfg);
	assert.match(test.metrics.upstreamReason, /Model is restricted/);
	for (const token of tokens) assert.ok(!JSON.stringify(test).includes(token));
	const metrics = {};
	await assert.rejects(callModel(cfg, [], { metrics }), /403/);
	assert.equal(metrics.upstreamReason, undefined);
});

test("QX 面板忽略损坏记录，账号标签和授权范围不得直接回显原始信息", () => {
	qx.reset();
	store({ label: "private@example.test" }, null, { id: "bad", label: "private" }, { ...account, id: "c".repeat(32), clientId: "dynamic_agent_client" });
	assert.deepEqual(accountList(), [
		{ id, label: "ChatGPT · aaaaaa", active: true },
		{ id: "c".repeat(32), label: account.label, active: false },
	]);
	assert.ok(config().ok);
	for (const patch of [{ paused: "false" }, { earliestRefreshAt: -2 }, { scope: ["chatgpt.tokens.use.direct"] }, { sub: "" }, { clientId: [] }]) {
		store(patch);
		assert.equal(accountScope(id), undefined);
	}
	qx.store.set(key, "broken data");
	const cache = {};
	assert.deepEqual(accountList(cache), []);
	assert.equal(cache.accountReadFailed, true);
});

test("QX 主动诊断只检查本机后端版本，不发送票据或账号凭据", async t => {
	qx.reset();
	store({});
	const send = t.mock.method($task, "fetch", async () => result({ ok: true, version: "2.0.0", private: account.refreshToken }));
	assert.deepEqual(await oauthStatus(), { ready: true, version: "2.0.0" });
	const [request] = send.mock.calls[0].arguments;
	assert.equal(request.url, "http://127.0.0.1:9999/siri-llm/oauth/status");
	assert.equal(request.method, "GET");
	assert.equal(request.opts.redirection, false);
	assert.equal(request.body, undefined);
	assert.doesNotMatch(JSON.stringify(request), /Bearer|before|Token/);
	for (const bad of [{ ok: true, version: account.refreshToken }, { ok: true, version: 2 }, { ok: false, version: "2.0.0" }]) {
		send.mock.mockImplementation(async () => result(bad));
		assert.deepEqual(await oauthStatus(), { ready: false });
	}
	send.mock.mockImplementation(async () => { throw { error: "timeout" }; });
	assert.deepEqual(await oauthStatus(), { ready: false });
});

test("QX 目录与推理同时触发轮换，复用同一份新凭据，不额外探测账号", async t => {
	const cfg = setExpired();
	const metrics = {};
	const output = [{ type: "message", content: [{ type: "output_text", text: "ok" }] }];
	const called = t.mock.method($task, "fetch", async request => {
		if (request.url === tokenURL) {
			await new Promise(resolve => setImmediate(resolve));
			return result(rotated);
		}
		assert.equal(request.headers.Authorization, "Bearer access-after");
		if (request.url === api + "/models") return result({ models: [{ slug: cfg.model, visibility: "list" }] });
		assert.equal(request.url, api + "/responses");
		return { statusCode: 200, body: "data: " + JSON.stringify({ type: "response.completed", response: { status: "completed", output } }) + "\n\n" };
	});
	const [catalog, reply] = await Promise.all([getCatalog(cfg), callModel(cfg, [], { metrics })]);
	assert.deepEqual(catalog.ids, [cfg.model]);
	assert.equal(reply.text, "ok");
	assert.equal(metrics.calls, 1);
	assert.equal(metrics.refreshed, true);
	assert.equal(called.mock.callCount(), 3);
	assert.equal(called.mock.calls.filter(call => call.arguments[0].url === tokenURL).length, 1);
});

test("QX 标记写入耗尽剩余时间时不再访问授权端点", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const write = $prefs.setValueForKey;
	t.mock.method($prefs, "setValueForKey", (value, name) => {
		if (name === marker) now += 1500;
		return write(value, name);
	});
	const send = t.mock.method($task, "fetch");
	const metrics = {};
	await assert.rejects(access(setExpired(), metrics, 2), { category: "auth_timeout" });
	assert.equal(send.mock.callCount(), 0);
	assert.equal(metrics.authMs, 1500);
	assert.equal(qx.store.has(marker), false);
});

test("QX 等待实际轮换期间的新标记由其所属任务清理", async t => {
	const cfg = setExpired();
	const replacement = { t: Date.now() + 25 };
	t.mock.method($task, "fetch", async () => {
		qx.store.set(marker, JSON.stringify(replacement));
		return result(rotated);
	});
	assert.equal((await access(cfg)).value, "Bearer access-after");
	assert.deepEqual(JSON.parse(qx.store.get(marker)), replacement);
});

test("QX 本机拒绝保存暂停状态时，同时保留原始分类提示和写入失败说明", async t => {
	qx.reset();
	store({});
	const cfg = config();
	const send = t.mock.method($task, "fetch", async () => result({ error: { code: "subscription_sharing_usage_limit_exceeded", message: account.refreshToken } }, 429));
	t.mock.method($prefs, "setValueForKey", () => false);
	const metrics = {};
	await assert.rejects(callModel(cfg, [], { metrics }), { category: "storage", status: 429, message: /上限.*写入失败/ });
	assert.equal(metrics.calls, 1);
	assert.equal(metrics.status, 429);
	assert.equal(current().paused, undefined);
	assert.equal(send.mock.callCount(), 1);
});
