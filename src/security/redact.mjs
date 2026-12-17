const SENSITIVE = /auth|key|token(?!s\b)|password|secret|cookie|credential|session|signature|(?:^|[-_])(?:pwd|sid|pass|jwt)(?:[-_]|$)/i;
const AUTH_PREFIX = /^(?:Bearer|Basic|Token|ApiKey)\s+/i;

// 只把认证字段路径和值纳入会话和缓存归属。排除 max_tokens 等普通参数。
export function bodyCredentials(body) {
	const fields = [], path = [];
	function collect(value, sensitive) {
		if (value && typeof value === "object") {
			for (const key of Object.keys(value).sort()) {
				path.push(key);
				collect(value[key], sensitive || SENSITIVE.test(key));
				path.pop();
			}
		} else if (typeof value === "string" ? sensitive || AUTH_PREFIX.test(value) : sensitive && typeof value === "number") {
			fields.push([path.slice(), value]);
		}
	}
	if (body) collect(body, false);
	return fields;
}

function addSecret(secrets, name, value) {
	secrets.push(value.replace(AUTH_PREFIX, ""));
	if (/cookie/i.test(name)) {
		for (const field of value.split(";")) {
			const i = field.indexOf("=");
			if (i > 0) secrets.push(field.slice(i + 1).trim().replace(/^"(.*)"$/, "$1"));
		}
	}
}

/** 自定义头可能使用任意名称传认证值。已知普通展示头不参与正文的凭据回显检查。 */
export function requestSecrets(cfg, credentialsOnly = false) {
	const secrets = [cfg.key];
	for (const [name, value] of Object.entries(cfg.headers ?? {})) {
		if (!credentialsOnly || !/^(?:accept|content-type|user-agent|x-title|http-referer|anthropic-version|anthropic-beta)$/i.test(name) || AUTH_PREFIX.test(value)) addSecret(secrets, name, value);
	}
	for (const [path, value] of bodyCredentials(cfg.body)) addSecret(secrets, path.join("."), String(value));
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

/** 检查完整回答和即将执行的工具参数，不改写正常的提示词、链接或示例。 */
export function echoesCredentials(cfg, reply, extra = []) {
	const credentials = requestSecrets(cfg, true).concat(extra);
	const leaked = text => typeof text === "string" && credentials.some(secret => replaceSecret(text, secret) !== text);
	return leaked(reply.text) || reply.toolCalls.some(call => leaked(call.arguments.prompt) || leaked(call.arguments.caption));
}

/** 日志、模型目录和余额等只读展示字段共用的脱敏检查。 */
export function safeError(text, ...secrets) {
	let value = String(text);
	for (const secret of secrets) value = replaceSecret(value, secret);
	return value
		.replace(/https?:\/\/[^\s"'<>]+/gi, "[地址已隐藏]")
		.replace(/\b(?:Bearer|Basic|ApiKey)\s+[^\s"',;]+/gi, "[认证已隐藏]")
		.replace(/((?:auth(?:orization)?|api[-_ ]?key|(?:access[-_]?|refresh[-_]?|id[-_]?)?token|password|credential|secret|cookie|signature|prompt|content|input|text|\u5bc6\u94a5)["']?\s*[:=\uff1a]\s*).*/gi, "$1[已隐藏]")
		.replace(/\b(?:sk-|xai-|AIza)[\w-]{8,}/g, "[已隐藏]");
}
