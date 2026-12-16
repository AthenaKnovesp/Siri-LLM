import { credentialIdentity, modelEndpoint } from "../llm/request.mjs";
import { digest } from "../security/digest.mjs";

/** 仅在服务商、实际接口、账号一致时续聊。配置里的额外请求头也可能承担认证。 */
export function conversationScope(cfg) {
	const { url, headers } = modelEndpoint(cfg);
	const names = Object.keys(headers).filter(name => !/^(accept|content-type|user-agent)$/i.test(name));
	const fields = names.map(name => [name.toLowerCase(), headers[name]]).sort();
	return digest(JSON.stringify([cfg.provider, url, credentialIdentity(cfg), fields]));
}
