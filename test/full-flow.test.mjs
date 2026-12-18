import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { test } from "node:test";
import { BAIDU_SEARCH_URL, ENTRY_PATH, IMAGE_HOST, IMAGE_PATH, OAUTH_HOST, PANEL_PATH, PATTERNS, SIRI_HOST } from "../src/core/constants.mjs";
import { AGENTS, fakePng, joinDeltas, parseFrames, siriBody } from "./helpers.mjs";
import { answer, cases, completed, createDevice, generate, jpeg, json, message, responses, token } from "./qx-device.mjs";

const panel = "https://" + OAUTH_HOST;
const local = "http://127.0.0.1:9999";
const backend = local + "/siri-llm/oauth/";
const siri = "https://" + SIRI_HOST + "/v1/sessions/";
const keyName = "SiriLLMStorageKey";
const settings = "SiriLLMSettings";
const accountKey = "SiriLLMOAuthAccounts";
const random = (bytes = 32) => randomBytes(bytes).toString("hex");

// 真实路由和打包脚本。只有上游和宿主接口使用模拟环境。
function installation(upstream) {
	const { qx, logs, run, idle } = createDevice();
	const { store, calls } = qx;
	qx.globals.$task.fetch = async request => {
		calls.push(request);
		return upstream(request);
	};
	const request = (url, body, headers = {}) => {
		const names = Object.keys(PATTERNS).filter(name => new RegExp(PATTERNS[name]).test(url));
		assert.equal(names.length, 1, "每个地址必须恰好命中一条订阅规则");
		return run(names[0], url, typeof body === "string" ? body : JSON.stringify(body), headers);
	};
	const enter = async () => {
		const entry = await request(panel + ENTRY_PATH);
		assert.equal(entry.status, "HTTP/1.1 302 Found");
		const url = new URL(entry.headers.Location);
		assert.equal(url.origin + url.pathname, panel + PANEL_PATH);
		const ticket = url.searchParams.get("t");
		assert.match(ticket, /^[0-9a-f]{32}$/);
		const page = await request(url.href);
		assert.equal(page.status, "HTTP/1.1 200 OK");
		assert.equal(page.headers["Cache-Control"], "no-store");
		return { ticket, html: page.body };
	};
	const api = (ticket, action, data, extra = {}) => request(panel + PANEL_PATH + "api/" + action, data, {
		Origin: panel, "Content-Type": "application/json", "x-siri-token": ticket, ...extra,
	});
	const hidden = (secrets, ...responses) => {
		const data = JSON.stringify([logs, qx.notifications, [...store].filter(([name]) => name !== keyName), responses]);
		for (const secret of secrets) assert.ok(!data.includes(secret), "凭据不能出现在存储、日志、通知和面板响应中");
	};
	async function initialize() {
		const { ticket, html } = await enter();
		assert.match(html, /getRandomValues/);
		const key = random(64);
		const result = await api(ticket, "init", { key });
		assert.deepEqual(JSON.parse(result.body), { ok: true });
		assert.deepEqual(JSON.parse(store.get(keyName)), { key, v: 1, ready: true });
		const ready = await enter();
		assert.notEqual(ready.ticket, ticket);
		assert.ok(ready.html.includes('"app":"Quantumult X"'));
		hidden([ticket, key], result, ready.html);
		const post = async (action, data = {}) => {
			const response = await api(ready.ticket, action, data);
			assert.equal(response.status, "HTTP/1.1 200 OK");
			hidden([ticket, ready.ticket, key], response);
			return JSON.parse(response.body);
		};
		return { ticket, access: ready.ticket, post };
	}
	const ask = async (question, session = "") => {
		const result = await request(siri + session + "responses", siriBody(question));
		const frames = parseFrames(result.body);
		return { answer: joinDeltas(frames).json.content, id: frames.find(f => f.event === "session.created")?.data["session.created"].id };
	};
	return { request, enter, api, ask, initialize, hidden, idle, run, store, calls, prefs: qx.globals.$prefs };
}

test("全流程：挑战仅能初始化，拒绝过期、跨站、错误格式、重放和重置密钥", async () => {
	const { api, enter, initialize, idle, store, calls, hidden } = installation();
	const { ticket } = await enter();
	const key = random(64);
	const denied = async (proof, action = "init", data = { key }, headers) => {
		const before = store.get(keyName);
		const result = await api(proof, action, data, headers);
		assert.match(result.status, /^HTTP\/1\.1 4\d\d /);
		assert.equal(JSON.parse(result.body).ok, false);
		assert.equal(store.get(keyName), before);
		hidden([proof, key], result.body);
	};
	await denied(ticket, "state", {});
	await denied(ticket, "save", { set: { GrokKey: key } });
	assert.equal(store.has(settings), false);
	await denied(random(16));
	await denied(ticket, "init", { key }, { Origin: "https://other.example" });
	await denied(ticket, "init", { key }, { "Sec-Fetch-Site": "cross-site" });
	await denied(ticket, "init", { key }, { Origin: "" });
	await denied(ticket, "init", { key }, { "Content-Type": "text/plain" });
	idle(1);
	await denied(ticket);
	for (const malformed of [key.slice(2), "A".repeat(128), 123, [key], null]) await denied((await enter()).ticket, "init", { key: malformed });
	assert.equal(store.has(keyName), false);
	const ready = await initialize();
	await denied(ready.ticket);
	await denied(ready.access);
	assert.equal(calls.length, 0);
});

test("全流程：同一空库配置对话和绘图服务、列模型、测试、分配、八类任务、维护与重置", async () => {
	const chat = { Provider: "openai", OpenAIModel: "gpt-6-luna", OpenAIKey: random() };
	const relay = { ImageProvider: "relay", RelayURL: "https://images.example.test/v1", RelayModel: "gpt-image-2", RelayKey: random() };
	const png = Buffer.from(fakePng(64, 48));
	let output = message("pong");
	const { initialize, request, hidden, store, calls } = installation(({ url }) => {
		if (url === relay.RelayURL + "/models") return json({ data: [relay.RelayModel] });
		if (url === responses) return completed(output);
		if (url === generate) return json({ data: [{ b64_json: png.toString("base64") }] });
		throw new Error("非预期上游");
	});
	const { post } = await initialize();
	assert.deepEqual((await post("models", { target: "image", values: relay })).models, [relay.RelayModel]);
	assert.equal((await post("test", { editingProvider: "openai", values: chat })).ok, true);
	assert.equal((await post("draw", { editingProvider: "relay", values: relay })).ok, true);
	const saved = await post("save", { panel: true, set: { ...chat, ...relay } });
	assert.equal(saved.ok, true);
	assert.deepEqual(calls.map(c => c.url), [relay.RelayURL + "/models", responses, generate]);
	let total = 0;
	for (const task of cases) {
		output = task.output ?? message(answer);
		const headers = { "User-Agent": AGENTS[task.feature ?? "chat"] };
		let url = siri + "responses";
		if (task.follow) {
			const first = parseFrames((await request(url, task.follow, headers)).body);
			const entry = first.find(frame => frame.event === "session.created");
			url = siri + entry.data["session.created"].id + "/responses";
			total++;
		}
		total++;
		if (task.search) {
			const result = await request(BAIDU_SEARCH_URL, "image=" + encodeURIComponent(jpeg),
				{ "User-Agent": "SearchPartnerInferenceProvider/297.15", "Content-Type": "application/x-www-form-urlencoded" });
			const [item] = JSON.parse(result.body).result.res_data.res_items;
			assert.match((await request(item.detail_page)).body, /杯口朝上/);
			assert.equal(Buffer.from((await request(item.thumburl)).bodyBytes).toString("base64"), jpeg);
			continue;
		}
		const frames = parseFrames((await request(url, task.body, headers)).body);
		const data = joinDeltas(frames).json;
		assert.equal(task.feature === "compose" ? data.body : data.content, answer, task.label);
		if (task.follow) assert.equal(JSON.parse(calls.at(-1).body).input.length, 3);
		if (task.draw) {
			const image = frames.find(frame => frame.event.endsWith("images[].added"));
			assert.deepEqual(Buffer.from((await request(image.data[image.event].image.url)).bodyBytes), png);
		}
	}
	assert.equal(calls.length, 3 + total + 1, "每次任务只推理一次，绘图额外生成一次");
	for (const call of calls) assert.equal(call.headers.Authorization, "Bearer " + (call.url === responses ? chat.OpenAIKey : relay.RelayKey));
	const state = await post("state");
	assert.equal(state.stats.total, total);
	hidden([chat.OpenAIKey, relay.RelayKey], state, saved);
	const record = store.get(settings);
	assert.deepEqual((await post("clear-all")).history, []);
	assert.equal(store.get(settings), record);
	assert.equal((await post("reset")).ok, true);
	assert.equal(store.has(settings), false);
	assert.ok(store.has(keyName));
});

test("全流程：空库启用面板、管理票据、PKCE 回调验签、分配账号、Siri 追问续期、清理、退出和移除", async () => {
	const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const jwk = { ...publicKey.export({ format: "jwk" }), alg: "RS256", use: "sig", kid: "local" };
	const auth = { state: random(), verifier: random(), nonce: random(), host: randomUUID() };
	const issuer = "https://auth.openai.com";
	const aud = "oaiapp_test";
	const encode = data => Buffer.from(JSON.stringify(data)).toString("base64url");
	const payload = encode({ iss: issuer, aud, sub: "test-subject", email: "alice@example.test", nonce: auth.nonce, exp: Math.floor(Date.now() / 1000) + 600 });
	const signed = encode({ alg: jwk.alg, kid: jwk.kid }) + "." + payload;
	const identity = signed + "." + sign("sha256", Buffer.from(signed), privateKey).toString("base64url");
	const first = { access_token: random(), refresh_token: random(), id_token: identity };
	const next = { access_token: random(), refresh_token: random() };
	const { run, initialize, hidden, idle, ask, calls, store } = installation(request => {
		if (request.url === token) {
			const grant = new URLSearchParams(request.body).get("grant_type");
			return json({ token_type: "Bearer", expires_in: 3600, scope: "openid offline_access chatgpt.tokens.use.direct",
				...(grant === "authorization_code" ? first : next) });
		}
		if (request.url === issuer + "/.well-known/jwks.json") return json({ keys: [jwk] });
		if (request.url === issuer + "/api/accounts/oauth/revoke") return json({});
		if (request.url === responses) return completed(message("杯子是蓝色的"));
		throw new Error("非预期上游");
	});
	const { post } = await initialize();
	const session = random();
	const secrets = [...Object.values(first), ...Object.values(next), session, auth.state, auth.nonce, auth.verifier, "alice@example.test"];
	const manage = async (action, body) => JSON.parse((await run("oauth", backend + action, JSON.stringify(body),
		{ Origin: local, "Content-Type": "application/json", "X-Siri-Management": session })).body);
	const open = async () => {
		const ticket = random();
		secrets.push(ticket);
		assert.deepEqual(await post("oauth", { ticket }), { ok: true });
		hidden(secrets);
		const result = await manage("open", { ticket });
		assert.equal(result.ok, true);
		assert.equal(store.has("SiriLLMOAuthTicket"), false);
		hidden(secrets, result);
	};
	await open();
	const url = new URL((await manage("authorize", auth)).url);
	assert.equal(url.origin, issuer);
	assert.equal(url.searchParams.get("state"), auth.state);
	assert.equal(url.searchParams.get("code_challenge_method"), "S256");
	hidden(secrets);
	const callback = await run("oauth", backend + "callback?code=test-code&state=" + auth.state + "&client_id=" + aud);
	assert.match(callback.body, /已授权/);
	assert.equal(store.has("SiriLLMOAuthPending"), false);
	assert.equal(new URLSearchParams(calls[0].body).get("code_verifier"), auth.verifier);
	const { accounts } = await post("oauth");
	const [{ id, label, active }] = accounts;
	assert.equal(active, true);
	assert.match(label, /^a\*\*\*@example.test/);
	hidden(secrets, callback, accounts);
	const values = { Provider: "openai", OpenAIAuthType: "chatgpt", OpenAIAccountId: id, OpenAIModel: "gpt-first" };
	assert.equal((await post("test", { values, editingProvider: "openai" })).ok, true);
	const saved = await post("save", { set: values, panel: true });
	assert.ok(saved.testedProviders.includes("openai"));
	const result = await ask("问千问杯子是什么颜色");
	assert.equal(result.answer, "杯子是蓝色的");
	assert.ok(result.id);
	idle(56);
	assert.equal((await ask("再说一次", result.id + "/")).answer, result.answer);
	assert.deepEqual(calls.map(c => c.url), [token, issuer + "/.well-known/jwks.json", responses, responses, token, responses]);
	assert.equal(calls[3].headers.Authorization, "Bearer " + first.access_token);
	assert.equal(new URLSearchParams(calls[4].body).get("refresh_token"), first.refresh_token);
	assert.equal(calls[5].headers.Authorization, "Bearer " + next.access_token);
	assert.equal(JSON.parse(calls[5].body).input.length, 3);
	const state = await post("state");
	assert.equal(state.stats.total, 2);
	assert.equal(state.history[0].metrics.refreshed, true);
	hidden(secrets, state, saved);
	const retained = [keyName, settings, accountKey].map(key => store.get(key));
	assert.deepEqual((await post("clear-all")).history, []);
	assert.deepEqual([keyName, settings, accountKey].map(key => store.get(key)), retained);
	assert.equal((await manage("logout", { id })).ok, false, "旧管理会话已过期");
	await open();
	assert.equal((await manage("logout", { id })).accounts[0].signedIn, false);
	assert.equal((await post("oauth")).accounts[0].active, false);
	assert.equal(calls.at(-1).url, issuer + "/api/accounts/oauth/revoke");
	assert.equal(new URLSearchParams(calls.at(-1).body).get("token"), next.refresh_token);
	assert.deepEqual((await manage("remove", { id })).accounts, []);
	assert.deepEqual((await post("oauth")).accounts, []);
	assert.equal(calls.length, 7);
	hidden(secrets, await post("state"));
});

test("全流程：已关闭接管的任务在旧凭据迁移前仍在本机停止，完成后按原开关放行", async () => {
	const off = { EnableChat: "0", EnableCompose: "0", EnableVision: "0", EnableAccount: "0" };
	const inputs = [
		...[cases[0], ...cases.filter(c => c.feature && !c.search)].map(task =>
			[siri + "responses", task.body, { "User-Agent": AGENTS[task.feature ?? "chat"] }]),
		[BAIDU_SEARCH_URL, "image=" + encodeURIComponent(jpeg), { "User-Agent": "SearchPartnerInferenceProvider/1", "Content-Type": "application/x-www-form-urlencoded" }],
		[panel + "/gateway/oauth2/me"],
	];
	for (const legacy of [
		{ [settings]: { ...off, GrokKey: random() } },
		{ [settings]: off, SiriLLMPanelToken: { token: random(16), t: Date.now() - 1000 } },
		{ [settings]: off, [accountKey]: [{ id: random(16), sub: "old", clientId: "client", label: "a***@example.test" }] },
	]) {
		const { calls, request, store, initialize } = installation(() => json({ forwarded: true }));
		for (const [name, value] of Object.entries(legacy)) store.set(name, JSON.stringify(value));
		for (const args of inputs) assert.match((await request(...args)).body, /设置面板/);
		assert.equal(calls.length, 0);
		const { post } = await initialize();
		assert.equal((await post("state")).diagnostics.encryptionReady, true);
		for (const args of inputs) assert.deepEqual(JSON.parse((await request(...args)).body), { forwarded: true });
		assert.deepEqual(calls.map(call => call.url), inputs.map(([url]) => url));
	}
});

test("全流程：旧库在面板迁移前暂停，完成后继续使用来源绑定的密钥、请求头和请求体，丢钥保留数据", async () => {
	const { initialize, ask, calls, hidden, request, store } = installation(() => json({ choices: [{ message: { content: "原配置正常" } }] }));
	const credentials = { Key: random(), Headers: "X-Token: " + random(), Body: JSON.stringify({ nested: { api_key: random() } }) };
	const source = "https://example.test";
	const record = {
		Provider: "custom:abc", CustomIds: "abc", Custom_abc_URL: source + "/v1", Custom_abc_Model: "m",
		credentials: Object.fromEntries(Object.entries(credentials).map(([name, value]) => ["Custom_abc_" + name, { origin: source + ":443", value }])),
	};
	store.set(settings, JSON.stringify(record));
	assert.match((await ask("问千问第一次")).answer, /设置面板/);
	assert.equal(calls.length, 0);
	assert.equal(store.get(settings), JSON.stringify(record));
	const { post } = await initialize();
	const secrets = [credentials.Key, credentials.Headers.slice(9), JSON.parse(credentials.Body).nested.api_key];
	const migrated = await post("state");
	assert.equal(migrated.diagnostics.encryptionReady, true);
	hidden(secrets, migrated);
	assert.equal((await ask("问千问第二次")).answer, "原配置正常");
	assert.equal(calls[0].url, source + "/v1/chat/completions");
	assert.equal(calls[0].headers.Authorization, "Bearer " + credentials.Key);
	assert.equal(calls[0].headers["X-Token"], secrets[1]);
	assert.equal(JSON.parse(calls[0].body).nested.api_key, secrets[2]);
	hidden(secrets, await post("state"));
	const backup = new Map(store);
	store.delete(keyName);
	const before = new Map(store);
	const blocked = await request(panel + ENTRY_PATH);
	assert.match(blocked.status, /^HTTP\/1\.1 500 /);
	assert.equal(blocked.headers.Location, undefined);
	assert.match(blocked.body, /完整备份/);
	assert.doesNotMatch(blocked.body, /getRandomValues/);
	assert.deepEqual(store, before, "不签发挑战，不改写原数据");
	assert.match((await ask("问千问缺钥")).answer, /完整备份/);
	assert.equal(store.has(keyName), false);
	for (const name of [settings, "SiriLLMPanelToken"]) assert.equal(store.get(name), backup.get(name));
	assert.equal(calls.length, 1);
	for (const [name, raw] of backup) store.set(name, raw);
	assert.equal((await ask("问千问恢复")).answer, "原配置正常");
	assert.equal(calls.length, 2);

	// 即使挑战已签发，随后出现一条脱离安装密钥的密文，提交时仍要拒绝重建。
	const fresh = installation();
	const pending = await fresh.enter();
	fresh.store.set(settings, backup.get(settings));
	const replacement = await fresh.api(pending.ticket, "init", { key: random(64) });
	assert.match(replacement.status, /^HTTP\/1\.1 500 /);
	assert.match(replacement.body, /完整备份/);
	assert.equal(fresh.store.has(keyName), false);
	assert.equal(fresh.store.get(settings), backup.get(settings));
});

test("全流程：旧账号迁移写入中断后沿用安装密钥，恢复原登录，生成图片和搜图旧链接始终可读", async () => {
	const { api, ask, calls, enter, hidden, prefs, request, store } = installation(() => completed(message("登录正常")));
	const t = Date.now() - 1000;
	const account = {
		id: random(16), clientId: "oaiapp_old", sub: "previous", label: "p***@example.test",
		secret: random(), accessToken: random(), refreshToken: random(), scope: "openid offline_access chatgpt.tokens.use.direct", expiresAt: t + 3600_000,
	};
	store.set(accountKey, JSON.stringify([account]));
	store.set(settings, JSON.stringify({ Provider: "openai", OpenAIModel: "gpt-first", OpenAIAccountId: account.id, OpenAIAuthType: "chatgpt", EnableAccount: "0" }));
	const id = random(16), preview = random(16), image = random(16);
	const images = "https://" + IMAGE_HOST + IMAGE_PATH;
	store.set("SiriLLMImage_" + image, JSON.stringify({ mime: "image/jpeg", b64: jpeg }));
	store.set("SiriLLMSearchCards", JSON.stringify([{ id, preview, t, text: "蓝色杯子", size: jpeg.length }]));
	store.set("SiriLLMSearchPhoto_" + preview, JSON.stringify({ id, photo: jpeg }));
	async function oldLinks() {
		for (const path of [image, "vision/" + preview]) {
			const out = await request(images + path + ".jpg");
			assert.equal(Buffer.from(out.bodyBytes).toString("base64"), jpeg);
		}
		assert.match((await request(panel + PANEL_PATH + "vision/" + id)).body, /蓝色杯子/);
	}
	assert.match((await ask("问千问旧凭据")).answer, /设置面板/);
	await oldLinks();
	const key = random(64);
	const write = prefs.setValueForKey;
	prefs.setValueForKey = (value, name) => name === accountKey ? false : write(value, name);
	const interrupted = await api((await enter()).ticket, "init", { key });
	assert.match(interrupted.status, /^HTTP\/1\.1 500 /);
	assert.deepEqual(JSON.parse(store.get(keyName)), { v: 1, key, ready: false });
	assert.equal(store.get(accountKey), JSON.stringify([account]));
	assert.match((await ask("问千问迁移中")).answer, /设置面板/);
	assert.match((await request(panel + "/gateway/oauth2/me")).body, /设置面板/);
	await oldLinks();
	assert.equal(calls.length, 0);
	prefs.setValueForKey = write;
	assert.equal(JSON.parse((await api((await enter()).ticket, "init", { key: random(64) })).body).ok, false);
	const resumed = await api((await enter()).ticket, "init", {});
	assert.deepEqual(JSON.parse(resumed.body), { ok: true });
	assert.deepEqual(JSON.parse(store.get(keyName)), { v: 1, key, ready: true });
	assert.equal((await ask("问千问恢复登录")).answer, "登录正常");
	assert.equal(calls[0].headers.Authorization, "Bearer " + account.accessToken);
	await oldLinks();
	assert.equal(calls.length, 1);
	hidden([key, account.secret, account.accessToken, account.refreshToken], interrupted, resumed);
});
