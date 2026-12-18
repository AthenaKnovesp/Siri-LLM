import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { bundleOptions } from "../bundle-options.mjs";
import { createQuantumultX } from "./platform-env.mjs";
import { AGENTS, composeBody, fakeJpeg, joinDeltas, parseFrames, siriBody, visionBody } from "./helpers.mjs";
import { SIRI_HOST } from "../src/core/constants.mjs";
import { digest, digestUtf8 } from "../src/security/digest.mjs";
import { getSecret, putSecret } from "./vault-fixtures.mjs";

const { outputFiles, metafile } = await build({ ...bundleOptions, write: false, metafile: true });
const script = outputFiles.find(file => file.path.endsWith("SiriLLM.oauth.js")).text;
const issuer = "https://auth.openai.com";
const origin = "http://127.0.0.1:9999";
const root = origin + "/siri-llm/oauth/";
const key = "SiriLLMOAuthAccounts";
const ticket = "e".repeat(64);
const session = "d".repeat(64);
const management = { Origin: origin, "X-Siri-Management": session };
const params = { state: "a".repeat(64), verifier: "b".repeat(64), nonce: "c".repeat(64), host: "3e63d186-f3a8-4f47-b264-5426acc6eca0" };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), alg: "RS256", kid: "key1", use: "sig" };

function identity(claims = {}, alg = "RS256") {
	const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
	const head = encode({ alg, kid: jwk.kid });
	const payload = encode({
		iss: issuer, sub: "example-id", aud: "oaiapp_demo", nonce: params.nonce,
		email: "alice@example.test", exp: Math.floor(Date.now() / 1000) + 600, ...claims,
	});
	const signed = head + "." + payload;
	return signed + "." + sign("sha256", Buffer.from(signed), privateKey).toString("base64url");
}

const response = (body, statusCode = 200) => ({ statusCode, body: JSON.stringify(body), headers: {} });
// QX 通过脚本参数提供能力，不应探测跨平台、DOM 或 Node 环境。
const restricted = {
	globalThis: undefined, window: { postMessage() {} }, MutationObserver: class {},
	process: { versions: { node: "unavailable" } }, navigator: null,
};
function setup(constrained = false) {
	const { store, globals } = createQuantumultX();
	const logs = [];
	const calls = [];
	const tokens = {
		access_token: "access-test", refresh_token: "refresh-test", id_token: identity(), scope: "offline_access chatgpt.tokens.use.direct",
		token_type: "Bearer", expires_in: 3600,
	};
	putSecret(store, "SiriLLMOAuthTicket", { ticket, t: Date.now() });
	globals.$task.fetch = async request => {
		calls.push(request);
		assert.equal(request.opts.redirection, false);
		if (request.url === issuer + "/.well-known/jwks.json") return response({ keys: [jwk] });
		if (request.url === issuer + "/api/accounts/oauth/revoke") return { statusCode: 200, body: "", headers: {} };
		assert.equal(request.url, issuer + "/api/accounts/oauth/token");
		return response(tokens);
	};
	const run = (path, body, headers = management) => new Promise(resolve => {
		const $request = { url: root + path, method: body ? "POST" : "GET", headers: { Host: "127.0.0.1:9999" } };
		if (body) {
			Object.assign($request.headers, { "Content-Type": "application/json" }, headers);
			$request.body = JSON.stringify(body);
		}
		vm.runInNewContext(constrained ? "Object.freeze(Object.prototype);\n" + script : script, {
			...globals, ...(constrained && restricted), $request, $done: resolve, escape: undefined, unescape: undefined,
			console: { log: (...values) => logs.push(values) } });
	});
	const post = async (...args) => JSON.parse((await run(...args)).body);
	const accounts = () => getSecret(store, key) ?? [];
	const open = () => post("open", { ticket });
	const finish = (state = params.state) => run("callback?code=demo-code&state=" + state + "&client_id=oaiapp_demo");
	const login = async () => {
		await open();
		assert.ok((await post("authorize", params)).ok);
		const result = await finish();
		assert.match(result.body, /已授权/);
		return accounts()[0];
	};
	return { accounts, calls, finish, globals, login, logs, open, post, run, store, tokens };
}

test("QX 管理会话密文损坏时拒绝换发，提示恢复完整备份", async () => {
	const { store, open, calls } = setup();
	const name = "SiriLLMOAuthManagement";
	const invalid = store.get("SiriLLMOAuthTicket");
	store.set(name, invalid);
	const result = await open();
	assert.equal(result.ok, false);
	assert.equal(store.get(name), invalid);
	assert.deepEqual(calls, []);
	assert.match(result.error, /完整备份/);
});

test("QX 授权中间记录损坏时拒绝覆盖，提示恢复完整备份", async () => {
	const { store, open, post, calls } = setup();
	assert.ok((await open()).ok);
	const name = "SiriLLMOAuthPending";
	const invalid = store.get("SiriLLMOAuthManagement");
	store.set(name, invalid);
	const result = await post("authorize", params);
	assert.equal(result.ok, false);
	assert.equal(store.get(name), invalid);
	assert.deepEqual(calls, []);
	assert.match(result.error, /完整备份/);
});

test("QX Backend 直接接收宿主参数，本机操作同步返回标准 HTTP 响应", () => {
	const { globals, store } = createQuantumultX();
	const request = {
		url: root, path: "/siri-llm/oauth/",
		headers: { Host: "127.0.0.1:9999", Connection: "keep-alive", "Sec-Fetch-Mode": "navigate" },
	};
	const results = [];
	const run = body => vm.runInNewContext(
		"(function($request, $done, $task, $prefs) {\n" + script + "\n})(req, done, task, prefs)",
		{ req: body, done: response => results.push(response), task: globals.$task, prefs: globals.$prefs,
			globalThis: Object.freeze({}), console: undefined, escape: undefined, unescape: undefined },
	);
	run(request);
	assert.equal(results.length, 1);
	const [page] = results;
	assert.deepEqual(Object.keys(page).sort(), ["body", "headers", "status"]);
	assert.equal(page.status, "HTTP/1.1 200 OK");
	assert.equal(page.headers.Connection, "Close");
	assert.match(page.body, /ChatGPT 账号管理/);
	assert.equal(store.size, 0);
	putSecret(store, "SiriLLMOAuthTicket", { ticket, t: Date.now() });
	run({ ...request, url: root + "open", path: request.path + "open",
		headers: { ...request.headers, ...management, "Content-Type": "application/json" }, body: JSON.stringify({ ticket }) });
	assert.equal(results.length, 2);
	assert.equal(results[1].status, "HTTP/1.1 200 OK");
	assert.deepEqual(JSON.parse(results[1].body), { ok: true, accounts: [] });
	assert.equal(store.has("SiriLLMOAuthTicket"), false);
	run({ ...request, url: root + "authorize", path: request.path + "authorize",
		headers: { ...request.headers, ...management, "Content-Type": "application/json" }, body: JSON.stringify(params) });
	assert.equal(results.length, 3);
	assert.equal(new URL(JSON.parse(results[2].body).url).origin, issuer);
});

test("QX 独立诊断脚本仅返回能力和匹配结果，不读存储或回显请求", () => {
	const probe = readFileSync(new URL("../dev/qx-backend-check.js", import.meta.url), "utf8");
	const replies = [];
	vm.runInNewContext(probe, {
		$request: { url: root + "?code=hidden", path: "/siri-llm/oauth/", headers: { Host: "127.0.0.1:9999", Authorization: "hidden" }, body: "hidden" },
		$done: res => replies.push(res), $prefs: { valueForKey: () => assert.fail("不允许读存储") },
		$task: { fetch: () => assert.fail("不允许发请求") },
	});
	assert.equal(replies.length, 1);
	assert.equal(replies[0].status, "HTTP/1.1 200 OK");
	assert.match(replies[0].body, /^Siri-LLM QX CHECK/);
	assert.doesNotMatch(replies[0].body, /hidden|Authorization|code=|127\.0\.0\.1/);
});

test("OAuth UTF-8 摘要与既有 UTF-16LE 指纹分别匹配标准 SHA-256", () => {
	for (const text of ["", "你好，Siri 🌙 %", ...[55, 56, 63, 64, 65, 2048].map(n => "a".repeat(n))]) {
		assert.equal(digestUtf8(text), createHash("sha256").update(text, "utf8").digest("hex"));
		assert.equal(digest(text), createHash("sha256").update(text, "utf16le").digest("hex"));
	}
});

test("QX 首页不加载跨平台工具，也不读取全局对象或浏览器环境", () => {
	const host = new Proxy({}, { has() { throw new Error("不应探测平台"); } });
	for (const env of [{ globalThis: host }, { globalThis: undefined }, restricted]) {
		const replies = [];
		vm.runInNewContext(script, { ...env, $request: { url: root }, $done: value => replies.push(value) });
		assert.equal(replies.length, 1);
		assert.equal(replies[0].status, "HTTP/1.1 200 OK");
		assert.match(replies[0].body, /ChatGPT 账号管理/);
	}
	const inputs = Object.entries(metafile.outputs["dist/SiriLLM.oauth.js"].inputs);
	assert.deepEqual(inputs.filter(([name, info]) => name.includes("@nsnanocat") && info.bytesInOutput), []);
});

test("QX 冻结内置原型且缺少全局对象时，首页、PKCE 和 RSA 回调均正常，伪造签名仍拒绝", async () => {
	const { run, login, post, finish, accounts, tokens } = setup(true);
	const home = await run("");
	assert.equal(home.status, "HTTP/1.1 200 OK");
	for (const [, content] of home.body.matchAll(/<(?:script|style)>(.*?)<\/(?:script|style)>/gs)) {
		assert.ok(home.headers["Content-Security-Policy"].includes(createHash("sha256").update(content).digest("base64")));
	}
	const account = await login();
	assert.equal(account.secret, createHash("sha256").update(params.nonce + tokens.refresh_token).digest("hex"));
	tokens.id_token = tokens.id_token.replace(/\.[^.]+$/, "." + Buffer.alloc(256).toString("base64url"));
	await post("authorize", { ...params, id: account.id });
	assert.match((await finish()).body, /身份验证失败/);
	assert.deepEqual(accounts(), [account]);
});

test("QX 请求异常只返回固定诊断代号，不把错误和原始请求带到页面", () => {
	const replies = [];
	vm.runInNewContext(script, {
		$request: { get headers() { throw new Error("private runtime value"); }, url: root + "callback?code=private" },
		$done: value => replies.push(value),
	});
	assert.equal(replies.length, 1);
	assert.equal(replies[0].body, "Siri-LLM QX-REQUEST");
	assert.equal(replies[0].headers["Cache-Control"], "no-store");
});

test("QX 只有路径时校验本机 Host，外部地址不能借本机路径访问", () => {
	const path = "/siri-llm/oauth/";
	const local = { Host: "127.0.0.1:9999" };
	for (const [request, allowed] of [
		[{ path, headers: local }, true],
		[{ url: path, headers: local }, true],
		[{ path, headers: {} }, false],
		[{ path, headers: { Host: "other.invalid" } }, false],
		[{ path, url: "https://other.invalid" + path, headers: local }, false],
		[{ path, url: root, headers: { Host: "other.invalid" } }, false],
	]) {
		let response;
		vm.runInNewContext(script, { $request: request, $done: value => { response = value; } });
		assert.equal(response.status, allowed ? "HTTP/1.1 200 OK" : "HTTP/1.1 403 Forbidden");
	}
});

test("QX 直接打开首页只显示本机后端就绪，不发送管理请求", async () => {
	const { run } = setup();
	const content = (await run("")).body.match(/<script>(.*?)<\/script>/s)[1];
	const status = {};
	vm.runInNewContext(content, {
		location: { hash: "", pathname: "/siri-llm/oauth/" }, history: { replaceState() {} },
		document: { querySelector: () => status },
	});
	assert.match(status.textContent, /本机后端已就绪/);
});

test("QX 本机管理页仅凭一次性面板票据打开，拦截跨站操作与过期票据", async () => {
	const { open, run, post, store } = setup();
	const page = await run("");
	assert.match(page.body, /Continue with ChatGPT/);
	assert.match(page.body, /\$prefs/);
	const content = page.body.match(/<script>(.*?)<\/script>/s)[1];
	assert.equal(page.headers["Referrer-Policy"], "no-referrer");
	assert.ok(page.headers["Content-Security-Policy"].includes(createHash("sha256").update(content).digest("base64")));
	assert.equal(page.headers["Cache-Control"], "no-store");
	assert.equal((await post("open", { ticket }, { ...management, Origin: "https://test.invalid" })).ok, false);
	assert.equal((await post("open", { ticket }, { ...management, Host: "test.invalid" })).ok, false);
	assert.equal((await post("authorize", params)).ok, false);
	assert.deepEqual(await open(), { ok: true, accounts: [] });
	assert.equal((await open()).ok, false);
	putSecret(store, "SiriLLMOAuthTicket", { ticket, t: Date.now() - 120000 });
	assert.equal((await open()).ok, false);
	assert.equal((await post("authorize", { ...params, nonce: params.state })).ok, false);
});

test("QX 管理页在本地使用安全随机数，清空票据并跳转指定授权页面", async () => {
	const { run, post } = setup();
	const content = (await run("")).body.match(/<script>(.*?)<\/script>/s)[1];
	let button, redirected;
	const location = { hash: "#" + ticket, pathname: "/siri-llm/oauth/", replace: url => { redirected = new URL(url); } };
	const main = { append: el => { button = el; }, replaceChildren() {} };
	const status = {};
	vm.runInNewContext(content, {
		crypto, location, history: { replaceState: () => { location.hash = ""; } },
		document: { querySelector: name => name === "main" ? main : status, createElement: () => ({}) },
		async fetch(action, options) {
			assert.equal(options.referrerPolicy, "same-origin");
			assert.equal(options.mode, "same-origin");
			const result = await post(action, JSON.parse(options.body), { ...options.headers, Origin: origin });
			return { json: async () => result };
		},
	});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(status.textContent, "");
	assert.equal(location.hash, "");
	assert.equal(button.textContent, "Continue with ChatGPT");
	await button.onclick();
	assert.equal(redirected.origin, issuer);
	assert.match(redirected.searchParams.get("state"), /^[a-f0-9]{64}$/);
	assert.notEqual(redirected.searchParams.get("state"), redirected.searchParams.get("nonce"));
});

test("QX 动态注册校验 PKCE、JWT 和授权状态，一次性回调不向页面或日志返回凭据", async () => {
	const { calls, tokens, open, finish, accounts, run, post, logs, store } = setup();
	await open();
	const auth = new URL((await post("authorize", params)).url);
	for (const secret of [ticket, session, params.state, params.verifier, params.nonce]) assert.ok(!JSON.stringify([...store]).includes(secret));
	assert.equal(auth.origin + auth.pathname, issuer + "/api/accounts/authorize");
	assert.equal(auth.searchParams.get("client_id"), "dynamic_agent_client");
	assert.equal(auth.searchParams.get("agent_name_hint"), "Siri-LLM");
	assert.equal(auth.searchParams.get("code_challenge"), createHash("sha256").update(params.verifier).digest("base64url"));
	assert.equal(auth.searchParams.get("redirect_uri"), root + "callback");
	assert.equal(auth.searchParams.get("ext_agent_host_id"), "urn:uuid:" + params.host);
	await finish(session);
	await run("callback?error=access_denied&state=" + params.state + "&state=" + params.state);
	assert.equal(calls.length, 0);
	const result = await finish();
	assert.match(result.body, /已授权/);
	const account = accounts()[0];
	assert.match(account.id, /^[a-f0-9]{32}$/);
	assert.match(account.label, /^a\*\*\*@example.test/);
	assert.equal(account.accessToken, tokens.access_token);
	assert.equal(account.clientId, "oaiapp_demo");
	assert.equal(account.sub, "example-id");
	const form = new URLSearchParams(calls[0].body);
	assert.equal(form.get("code_verifier"), params.verifier);
	assert.equal(form.get("client_id"), account.clientId);
	assert.equal(form.get("redirect_uri"), root + "callback");
	assert.equal(store.has("SiriLLMOAuthPending"), false);
	assert.doesNotMatch((await finish()).body, /已授权/);
	assert.equal(calls.length, 2);
	assert.equal(account.idToken, undefined);
	assert.ok(!store.get(key).includes(tokens.id_token));
	for (const secret of [account.accessToken, account.refreshToken, tokens.id_token, account.secret, account.sub, "demo-code", "alice@"]) {
		assert.ok(!JSON.stringify([logs, result, [...store]]).includes(secret));
	}
});

test("QX 拒绝伪造签名、错误身份、缺少续期凭据和过期回调", async () => {
	const { accounts, calls, finish, open, post, run, store, tokens } = setup();
	await open();
	await post("authorize", params);
	const pending = "SiriLLMOAuthPending";
	putSecret(store, pending, { ...getSecret(store, pending), t: 1 });
	await finish();
	await post("authorize", params);
	await run("callback?error=access_denied&state=" + params.state);
	await finish();
	assert.equal(calls.length, 0);
	const parts = identity().split(".");
	for (const jwt of [
		identity({ nonce: "mismatch" }), identity({ iss: "x" }), identity({ aud: "x" }), identity({ exp: 123 }),
		identity({}, "none"), parts[0] + "." + parts[1] + "." + Buffer.alloc(256).toString("base64url"),
	]) {
		tokens.id_token = jwt;
		await post("authorize", params);
		assert.match((await finish()).body, /身份验证失败/);
	}
	tokens.id_token = identity();
	tokens.scope = "openid chatgpt.tokens.use.direct";
	delete tokens.refresh_token;
	await post("authorize", params);
	assert.match((await finish()).body, /离线访问权限/);
	assert.deepEqual(accounts(), []);
});

test("QX 只授予身份权限时保留注册，授权套餐后可用，再次收回权限立即停用", async () => {
	const { accounts, open, post, finish, tokens, run } = setup();
	await open();
	const full = { ...tokens };
	tokens.scope = "openid profile";
	delete tokens.refresh_token;
	await post("authorize", params);
	assert.match((await finish()).body, /套餐使用权限/);
	const [saved] = accounts();
	assert.equal(saved.clientId, "oaiapp_demo");
	assert.equal(saved.accessToken, undefined);
	assert.equal(saved.secret, undefined);
	const body = { ...params, id: saved.id };
	const url = new URL((await post("authorize", body)).url);
	assert.equal(url.searchParams.get("client_id"), saved.clientId);
	assert.equal(url.searchParams.get("prompt"), "consent");
	Object.assign(tokens, full);
	await run("callback?code=code&state=" + params.state);
	const [active] = accounts();
	assert.equal(active.accessToken, full.access_token);
	tokens.scope = "openid";
	tokens.id_token = identity({ sub: "another" });
	await post("authorize", body);
	await finish();
	assert.deepEqual(accounts(), [active]);
	tokens.id_token = full.id_token;
	await post("authorize", body);
	await finish();
	assert.deepEqual(accounts(), [saved]);
});

test("QX 续期明确撤回套餐权限时清除旧推理凭据", async () => {
	const { accounts, login, post, store, tokens } = setup();
	const account = await login();
	putSecret(store, key, [{ ...account, expiresAt: Date.now() }]);
	tokens.scope = "openid profile";
	const result = await post("refresh", { id: account.id }, { "X-Siri-Refresh": account.secret });
	assert.equal(result.ok, false);
	const [saved] = accounts();
	assert.equal(saved.clientId, account.clientId);
	assert.equal(saved.secret, undefined);
	assert.equal(saved.accessToken, undefined);
	assert.equal(saved.refreshToken, undefined);
});

test("QX 同一身份的两个工作空间按注册号独立管理，退出其中一个不影响另一个", async () => {
	const { accounts, login, post, run, tokens } = setup();
	const first = await login();
	const next = { ...params, nonce: "5".repeat(64), state: "6".repeat(64), verifier: "7".repeat(64) };
	await post("authorize", next);
	tokens.id_token = identity({ aud: "oaiapp_other", nonce: next.nonce });
	tokens.access_token = "other-access";
	tokens.refresh_token = "other-refresh";
	await run("callback?client_id=oaiapp_other&code=other-code&state=" + next.state);
	const [original, second] = accounts();
	assert.deepEqual(original, first);
	assert.equal(second.sub, first.sub);
	assert.notEqual(second.id, first.id);
	assert.equal(second.clientId, "oaiapp_other");
	assert.equal(second.accessToken, tokens.access_token);
	const result = await post("logout", { id: first.id });
	assert.deepEqual(result.accounts.map(a => a.signedIn), [false, true]);
	assert.deepEqual(accounts()[1], second);
});

test("QX 发起新授权后，旧的换码响应不能覆盖当前账号，也不能清理新请求", async () => {
	const { accounts, finish, globals, login, post, tokens, store } = setup();
	const original = await login();
	const fetch = globals.$task.fetch;
	let respond;
	globals.$task.fetch = request => request.url.endsWith("/token")
		? new Promise(resolve => { respond = resolve; })
		: fetch(request);
	await post("authorize", { ...params, id: original.id });
	const old = finish();
	await post("authorize", { ...params, id: original.id, state: session });
	respond(response({ ...tokens, access_token: "stale" }));
	assert.match((await old).body, /过期/);
	assert.deepEqual(accounts(), [original]);
	assert.equal(getSecret(store, "SiriLLMOAuthPending").state, session);
});

test("QX 换码期间中间记录损坏，回调不能覆盖账号或清理损坏记录", async () => {
	const { login, finish, post, globals, store } = setup();
	const { id } = await login();
	const original = store.get(key);
	assert.ok((await post("authorize", { ...params, id })).ok);
	const fetch = globals.$task.fetch;
	const name = "SiriLLMOAuthPending";
	globals.$task.fetch = request => {
		if (request.url.endsWith("/token")) store.set(name, original);
		return fetch(request);
	};
	assert.match((await finish()).body, /完整备份/);
	assert.equal(store.get(key), original);
	assert.equal(store.get(name), original);
});

test("QX 重新授权绑定账号，退出后保留注册，移除删除记录", async () => {
	const { login, accounts, post, tokens, finish, calls, store, globals } = setup();
	const first = await login();
	const body = { ...params, id: first.id, host: "7e63d186-f3a8-4f47-b264-5426acc6eca0" };
	const url = new URL((await post("authorize", body)).url);
	assert.equal(url.searchParams.get("client_id"), first.clientId);
	assert.equal(url.searchParams.has("agent_name_hint"), false);
	assert.equal(url.searchParams.get("ext_agent_host_id"), "urn:uuid:" + params.host);
	tokens.id_token = identity({ sub: "different" });
	await finish();
	assert.deepEqual(accounts(), [first]);
	await post("authorize", body);
	tokens.id_token = identity();
	tokens.refresh_token = "new-refresh-test";
	await finish();
	assert.equal(accounts()[0].id, first.id);
	assert.notEqual(accounts()[0].secret, first.secret);
	store.set("SiriLLMSettings", JSON.stringify({ OpenAIAuthType: "chatgpt", OpenAIAccountId: first.id, Custom_abc_AuthType: "chatgpt", Custom_abc_AccountId: first.id }));
	const info = await post("logout", { id: first.id });
	assert.equal(info.accounts[0].count, 2);
	assert.equal(accounts()[0].clientId, first.clientId);
	assert.equal(accounts()[0].secret, undefined);
	assert.equal(accounts()[0].idToken, undefined);
	assert.equal(new URLSearchParams(calls.at(-1).body).get("token"), tokens.refresh_token);
	await post("authorize", body);
	await finish();
	globals.$task.fetch = async () => response({}, 503);
	const removed = await post("remove", { id: first.id });
	assert.match(removed.warning, /远程撤销未确认/);
	assert.deepEqual(accounts(), []);
});

test("QX 两个脚本同时续期只交换一次，临时错误保留原凭据，终止型错误清理凭据", async () => {
	const { accounts, login, post, store, globals, tokens } = setup();
	const first = await login();
	first.expiresAt = Date.now() + 10000;
	putSecret(store, key, [first]);
	const headers = { "X-Siri-Refresh": first.secret };
	const refresh = () => post("refresh", { id: first.id }, headers);
	let count = 0;
	globals.$task.fetch = async request => {
		count++;
		assert.equal(new URLSearchParams(request.body).get("refresh_token"), first.refreshToken);
		await new Promise(resolve => setTimeout(resolve, 50));
		return response({ ...tokens, scope: undefined, access_token: "new-access", refresh_token: "new-refresh" });
	};
	assert.equal((await post("refresh", { id: first.id }, { ...headers, Origin: origin })).ok, false);
	assert.equal((await post("refresh", { id: first.id }, { "X-Siri-Refresh": ticket })).ok, false);
	assert.equal(count, 0);
	assert.deepEqual(await Promise.all([refresh(), refresh()]), [{ ok: true }, { ok: true }]);
	assert.equal(count, 1);
	const current = accounts()[0];
	assert.equal(current.secret, first.secret);
	assert.equal(current.scope, first.scope);
	assert.equal(current.refreshToken, "new-refresh");
	assert.equal(current.accessToken, "new-access");
	current.expiresAt = Date.now();
	putSecret(store, key, [current]);
	globals.$task.fetch = async () => response({}, 503);
	assert.equal((await refresh()).ok, false);
	assert.deepEqual(accounts(), [current]);
	globals.$task.fetch = async () => response({ error: "invalid_grant" }, 400);
	assert.equal((await refresh()).ok, false);
	assert.equal(accounts()[0].refreshToken, undefined);
});

test("QX 迟到的续期结果不恢复已退出账号", async () => {
	const { accounts, login, post, store, globals, tokens } = setup();
	const account = await login();
	putSecret(store, key, [{ ...account, expiresAt: Date.now() }]);
	let finish;
	globals.$task.fetch = async request => request.url.endsWith("/revoke") ? response({}) : new Promise(resolve => { finish = resolve; });
	const refresh = post("refresh", { id: account.id }, { "X-Siri-Refresh": account.secret });
	await post("logout", { id: account.id });
	finish(response(tokens));
	assert.equal((await refresh).ok, false);
	assert.equal(accounts()[0].accessToken, undefined);
});

test("QX 授权后的账号由 Siri 调用，跨脚本续期后继续写作和识图，不暴露长期凭据", async () => {
	const { login, globals, store, tokens, accounts, logs, calls } = setup();
	const account = await login();
	store.set("SiriLLMSettings", JSON.stringify({
		Provider: "openai", OpenAIAuthType: "chatgpt", OpenAIAccountId: account.id, OpenAIModel: "gpt-example", LogLevel: "DEBUG",
	}));
	const requests = [];
	const renew = globals.$task.fetch;
	globals.$task.fetch = async request => {
		assert.notEqual(request.url, root + "refresh");
		if (request.url.startsWith(issuer + "/")) return renew(request);
		assert.equal(request.url, "https://api.openai.com/v1/responses");
		const data = JSON.parse(request.body);
		requests.push({ token: request.headers.Authorization, data });
		const text = data.instructions.includes("@@@") ? "周末快乐\n@@@\n简短\n正式\n幽默" : "红色";
		const output = [{ type: "message", content: [{ type: "output_text", text }] }];
		return { statusCode: 200, headers: {}, body: "data: " + JSON.stringify({ type: "response.completed", response: { status: "completed", output } }) + "\n\n" };
	};
	const main = outputFiles.find(file => file.path.endsWith("SiriLLM.request.js")).text;
	const ask = async (input, agent) => {
		const $request = { url: `https://${SIRI_HOST}/v1/sessions/responses`, body: JSON.stringify(input), headers: { "User-Agent": agent } };
		const output = await new Promise(resolve => vm.runInNewContext(main, {
			...globals, $request, $done: resolve, console: { log: (...values) => logs.push(values) },
		}));
		return joinDeltas(parseFrames(output.body)).json;
	};
	const text = [{ type: "text", text: "写一段周末祝福" }];
	assert.equal((await ask(siriBody(text), AGENTS.chat)).content, "红色");
	putSecret(store, key, [{ ...account, expiresAt: Date.now() }]);
	tokens.access_token = "renewed-access";
	tokens.refresh_token = "renewed-refresh";
	assert.equal((await ask(composeBody(text), AGENTS.compose)).body, "周末快乐");
	assert.equal((await ask(visionBody([{ type: "image_url", image_url: { url: "data:image/jpeg;base64," + Buffer.from(fakeJpeg(64, 64)).toString("base64") } }]), AGENTS.vision)).content, "红色");
	assert.equal(requests[2].data.input[0].content[0].type, "input_image");
	assert.deepEqual(requests.map(item => item.token), ["Bearer access-test", "Bearer renewed-access", "Bearer renewed-access"]);
	assert.equal(accounts()[0].refreshToken, tokens.refresh_token);
	assert.equal(calls.filter(call => new URLSearchParams(call.body).get("grant_type") === "refresh_token").length, 1);
	for (const value of [account.accessToken, account.refreshToken, tokens.id_token, account.secret, tokens.access_token, tokens.refresh_token]) {
		assert.ok(!JSON.stringify([logs, [...store]]).includes(value));
	}
});

test("QX 用量暂停只允许从同源管理页恢复，保留登录且没有隐式模型调用", async () => {
	const { login, store, accounts, post, calls, run } = setup();
	const account = await login();
	const before = calls.length;
	const { id } = account;
	putSecret(store, key, [{ ...account, paused: true }]);
	const home = await run("");
	assert.match(home.body, /https:\/\/chatgpt\.com\/settings\/usage/);
	for (const headers of [
		{ ...management, Origin: "https://example.org" },
		{ ...management, "Sec-Fetch-Site": "cross-site" },
		{ ...management, "X-Siri-Management": ticket },
	]) assert.equal((await post("resume", { id }, headers)).ok, false);
	assert.equal((await post("resume", { id: "bad" })).ok, false);
	assert.equal((await post("resume", { id: "9".repeat(32) })).ok, false);
	assert.equal(accounts()[0].paused, true);
	const content = home.body.match(/<script>(.*?)<\/script>/s)[1];
	const elements = [], status = {};
	const main = { append() {}, replaceChildren: () => elements.splice(0) };
	let result;
	putSecret(store, "SiriLLMOAuthTicket", { ticket, t: Date.now() });
	vm.runInNewContext(content, {
		crypto, history: { replaceState() {} }, location: { hash: "#" + ticket, pathname: "/siri-llm/oauth/" },
		document: {
			querySelector: name => name === "main" ? main : status,
			createElement() {
				const element = { append() {} };
				elements.push(element);
				return element;
			},
		},
		async fetch(action, options) {
			result = await post(action, JSON.parse(options.body), { ...options.headers, Origin: origin });
			return { json: async () => result };
		},
	});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(status.textContent, "");
	assert.equal(result.accounts[0].paused, true);
	assert.equal(elements.find(el => el.textContent === "查看用量").href, "https://chatgpt.com/settings/usage");
	await elements.find(el => el.textContent === "恢复使用").onclick();
	assert.equal(elements.some(el => el.textContent === "恢复使用"), false);
	assert.equal(result.ok, true);
	assert.equal(result.accounts[0].signedIn, true);
	assert.equal(result.accounts[0].paused, false);
	assert.deepEqual(accounts(), [account]);
	assert.equal((await post("resume", { id })).ok, false);
	assert.equal(calls.length, before);
	assert.doesNotMatch(JSON.stringify(result), /Token|secret|sub|clientId/);
});

test("QX OAuth 后端就绪检查只返回版本，不读账号、票据或访问网络", async () => {
	const { run, globals } = setup();
	globals.$task.fetch = () => assert.fail("不应发网络请求");
	globals.$prefs.valueForKey = () => assert.fail("不应读账号");
	const status = await run("status");
	const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.deepEqual(JSON.parse(status.body), { ok: true, version });
	assert.equal(status.headers["Cache-Control"], "no-store");
	assert.equal(status.headers["Access-Control-Allow-Origin"], undefined);
});

test("QX 管理会话必须成功保存，过期或拒写时不发起登录且不回显宿主异常", async () => {
	for (const throwing of [false, true]) {
		const { open, post, globals, calls, store } = setup();
		const write = globals.$prefs.setValueForKey;
		globals.$prefs.setValueForKey = (value, name) => {
			if (name !== "SiriLLMOAuthManagement") return write(value, name);
			if (throwing) throw new Error("sensitive " + value);
			return false;
		};
		const result = await open();
		assert.equal(result.ok, false);
		assert.match(result.error, /写入失败/);
		assert.doesNotMatch(result.error, /sensitive/);
		assert.ok(!result.error.includes(session));
		assert.equal(store.has("SiriLLMOAuthTicket"), false);
		assert.equal((await post("authorize", params)).ok, false);
		putSecret(store, "SiriLLMOAuthManagement", { session, t: Date.now() - 601000 });
		assert.equal((await post("authorize", params)).ok, false);
		assert.equal(store.has("SiriLLMOAuthPending"), false);
		assert.equal(calls.length, 0);
	}
});

test("QX 旧版未授权记录仍能重新请求同意，授权后和退出均不保留完整身份令牌", async () => {
	const { accounts, login, post, store, finish, tokens } = setup();
	const { id, label, clientId, sub } = await login();
	putSecret(store, key, [{ id, label, clientId, sub, idToken: tokens.id_token }]);
	const url = new URL((await post("authorize", { ...params, id })).url);
	assert.equal(url.searchParams.get("prompt"), "consent");
	assert.equal(url.searchParams.get("client_id"), clientId);
	assert.equal(url.searchParams.has("id_token_hint"), false);
	assert.match((await finish()).body, /已授权/);
	assert.equal(accounts()[0].idToken, undefined);
	assert.equal(accounts()[0].accessToken, tokens.access_token);
	await post("logout", { id });
	assert.deepEqual(accounts(), [{ id, sub, clientId, label }]);
	assert.equal(new URL((await post("authorize", { ...params, id })).url).searchParams.has("prompt"), false);
});

test("QX 换码后辅助标记清理失败不改变登录结果，残留记录没有验证码或重放能力", async () => {
	const { accounts, calls, finish, globals, open, post, store } = setup();
	await open();
	await post("authorize", params);
	globals.$prefs.removeValueForKey = () => { throw new Error("storage unavailable"); };
	assert.match((await finish()).body, /已授权/);
	assert.ok(accounts()[0].accessToken);
	assert.deepEqual(Object.keys(getSecret(store, "SiriLLMOAuthPending")).sort(), ["state", "t"]);
	assert.doesNotMatch((await finish()).body, /已授权/);
	assert.equal(calls.length, 2);
});
