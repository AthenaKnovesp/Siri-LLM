const SENSITIVE = /auth|key|token|password|secret|cookie|credential/i;
const AUTH_PREFIX = /^(?:Bearer|Basic)\s+/i;

function bodySecrets(value, secrets, sensitive = false) {
	if (value && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) bodySecrets(item, secrets, sensitive || SENSITIVE.test(key));
	} else if (typeof value === "string" && (sensitive || AUTH_PREFIX.test(value))) secrets.push(value.replace(AUTH_PREFIX, ""));
}

/** 额外请求头也可能用自定义名称传密钥。错误中可能只回显 Bearer 后面的值。 */
export function requestSecrets(cfg, credentialsOnly = false) {
	const secrets = [cfg.key];
	for (const [name, value] of Object.entries(cfg.headers ?? {})) {
		if (!credentialsOnly || SENSITIVE.test(name) || AUTH_PREFIX.test(value)) secrets.push(value.replace(AUTH_PREFIX, ""));
	}
	if (cfg.body) bodySecrets(cfg.body, secrets);
	return secrets;
}

/** 自建中转可能用很短的口令，避免把常见单词中的单个字母当成口令。 */
function replaceSecret(text, secret) {
	if (!secret || !text.includes(secret)) return text;
	if (secret.length >= 4) return text.replaceAll(secret, "[已隐藏]");
	return text.replaceAll(secret, (matched, pos) => {
		const before = text.charAt(pos - 1);
		const after = text.charAt(pos + matched.length);
		return /\w/.test(before + after) ? matched : "[已隐藏]";
	});
}

/** 拦住模型回显的实际凭据，普通回答中的链接、示例代码和用户提示词不做改写。 */
export function echoesCredentials(cfg, reply) {
	const credentials = requestSecrets(cfg, true);
	const leaked = text => typeof text === "string" && credentials.some(secret => replaceSecret(text, secret) !== text);
	return leaked(reply.text) || reply.toolCalls.some(call => leaked(call.arguments.prompt) || leaked(call.arguments.caption));
}

/** 上游可能把请求信息写进报错。先替换再截断，避免留下半截密钥。 */
export function safeError(text, ...secrets) {
	let value = String(text);
	for (const secret of secrets) value = replaceSecret(value, secret);
	return value
		.replace(/https?:\/\/[^\s"'<>]+/gi, "[地址已隐藏]")
		.replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, "[认证已隐藏]")
		.replace(/((?:authorization|api[-_ ]?key|(?:access[-_]?|refresh[-_]?)?token|password|secret|cookie|prompt|content|input|text|\u5bc6\u94a5)["']?\s*[:=\uff1a]\s*).*/gi, "$1[已隐藏]")
		.replace(/\b(?:sk-|xai-|AIza)[\w-]{8,}/g, "[已隐藏]");
}
