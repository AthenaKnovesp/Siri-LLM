import { Storage } from "../core/deps.mjs";
import { complete, log, setLogLevel } from "../core/log.mjs";
import { headerOf } from "../core/headers.mjs";
import { logLevel } from "../config/settings.mjs";
import { master, object, validKey } from "../security/vault.mjs";
import { initialize } from "../security/migrate.mjs";
import { checkChallenge, checkToken } from "../security/web-auth.mjs";
import { ApiError, handleApi } from "./web-api.mjs";
import { ORIGIN, crossSite, panelError, respond, route } from "./routes.mjs";

const json = (status, data) => respond(status, {
	"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
}, JSON.stringify(data));
const expired = () => json(401, { ok: false, error: "链接已过期，请回到设置里重新打开。" });

function setup({ headers, body }, challenge) {
	if (headerOf(headers, "origin") !== ORIGIN || !/^application\/json(?:;|$)/i.test(headerOf(headers, "content-type"))) {
		return json(403, { ok: false, error: "初始化请求来源无效。" });
	}
	const invalid = () => json(400, { ok: false, error: "初始化参数无效。" });
	if (typeof body !== "string" || body.length > 256) return invalid();
	let data;
	try {
		data = JSON.parse(body);
	} catch {
		return invalid();
	}
	if (!checkChallenge(challenge, true)) return expired();
	const installation = master(Storage);
	if (installation?.ready || !object(data)) return invalid();
	const fields = Object.keys(data);
	if (installation ? fields.length !== 0 : fields.length !== 1 || fields[0] !== "key" || !validKey(data.key)) return invalid();
	initialize(Storage, data.key);
	return json(200, { ok: true });
}

async function api(request, action) {
	if (request.method !== "POST") return json(405, { ok: false, error: "只支持 POST。" });
	if (crossSite(request)) return json(403, { ok: false, error: "不允许从别的网页调用。" });
	const token = headerOf(request.headers, "x-siri-token");
	if (action === "init") return setup(request, token);
	if (!master(Storage)?.ready || !checkToken(token)) return expired();
	return json(200, await handleApi(action, request.body));
}

export async function runApi() {
	const request = globalThis.$request ?? {};
	let result;
	try {
		const target = route(request.url);
		setLogLevel(logLevel());
		log.debug("设置面板请求", target.kind);
		result = target.kind === "api" ? await api(request, target.action)
			: json(404, { ok: false, error: "请同步更新订阅和配套脚本。" });
	} catch (error) {
		if (error instanceof ApiError) result = json(error.status, error.toJSON());
		else {
			const message = panelError(error);
			log.error(message);
			result = json(500, { ok: false, error: message });
		}
	}
	return complete(result);
}
