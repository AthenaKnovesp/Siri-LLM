import { customName, customProviderId, parseCustomName, parseProviderId } from "../config/custom.mjs";
import { PROVIDERS } from "../config/providers.mjs";
import { origin } from "../config/urls.mjs";

const keys = new Map(Object.entries(PROVIDERS).map(([id, { arg }]) => [arg + "Key", id]));

// 来源只由服务商预设和实际接口决定。自定义请求头、请求体都可能包含认证信息。
export function credentialProvider(name) {
	if (keys.has(name)) return keys.get(name);
	const item = parseCustomName(name);
	if (item && ["Key", "Headers", "Body"].includes(item.field)) return customProviderId(item.id);
}

function source(args, provider) {
	if (provider === "relay") return origin(args.RelayURL);
	if (PROVIDERS[provider]) return origin(PROVIDERS[provider].baseURL);
	const prefix = customName(parseProviderId(provider), "");
	const preset = args[prefix + "Builtin"];
	return origin(preset ? PROVIDERS[preset]?.baseURL : args[prefix + "URL"]);
}

export const BLOCKED = Symbol();
export const ORIGIN_ERROR = "服务地址已变更，请重新填写密钥。含额外请求头或请求体时请新建配置。";

/**
 * 模块参数按同一份参数中的地址绑定。面板保存的凭据每次读取时核对来源，
 * 只有本次显式填写的值才能绑定新来源。空值继续覆盖模块参数。
 */
export function bindCredentials(args, defaults, saved, credentials, set) {
	for (const [name, value] of Object.entries(args)) {
		const provider = credentialProvider(name);
		if (!provider) continue;
		const target = source(args, provider);
		if (Object.hasOwn(set, name) && Object.hasOwn(saved, name)) credentials[name] = { origin: target, value };
		const expected = Object.hasOwn(saved, name) ? credentials[name]?.origin : source(defaults, provider);
		if (value && (!target || target !== expected)) {
			(args[BLOCKED] ??= new Set()).add(provider);
			delete args[name];
		}
	}
}
