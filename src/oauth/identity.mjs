import sha256 from "node-forge/lib/sha256.js";
import util from "node-forge/lib/util.js";
import { base64ToBytes, bytesToBase64 } from "../core/bytes.mjs";

export const ISSUER = "https://auth.openai.com";
// forge 的 UTF-8 转换依赖宿主提供旧式 escape / unescape。用标准 URI 编码转换字节。
const utf8 = text => encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
export const hash = text => sha256.create().update(utf8(text)).digest();
export const hash64 = text => util.encode64(hash(text).getBytes());
export const challenge = verifier => hash64(verifier).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

function decode(value) {
	if (typeof value !== "string" || !/^[\w-]+$/.test(value)) throw new Error();
	const bytes = base64ToBytes(value);
	if (bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") !== value) throw new Error();
	return String.fromCharCode(...bytes);
}

const json = value => JSON.parse(decodeURIComponent(util.bytesToHex(decode(value)).replace(/../g, "%$&")));

// 只信任固定 OpenAI JWKS 中的 RS256 签名密钥。QX 脚本环境无需提供 Web Crypto、Buffer 或 atob。
export async function verifyIdentity(token, jwks, clientId, nonce) {
	const parts = token.split(".");
	if (parts.length !== 3 || !Array.isArray(jwks?.keys)) throw new Error();
	const [header, payload, signature] = parts;
	const info = json(header);
	if (info.alg !== "RS256" || !info.kid || typeof info.kid !== "string" || info.crit !== undefined) throw new Error();
	const jwk = jwks.keys.find(key => key?.kid === info.kid && key.kty === "RSA" &&
		(key.use === undefined || key.use === "sig") && (key.alg === undefined || key.alg === "RS256"));
	if (!jwk || jwk.n?.length > 1400 || jwk.e?.length > 8) throw new Error();
	// 仅在回调验签时初始化 RSA。esbuild 仍将两个模块打进同一个 QX 文件。
	const { default: rsa } = await import("node-forge/lib/rsa.js");
	const { default: jsbn } = await import("node-forge/lib/jsbn.js");
	const integer = value => new jsbn.BigInteger(util.bytesToHex(decode(value)), 16);
	const key = rsa.setPublicKey(integer(jwk.n), integer(jwk.e));
	if (key.n.bitLength() < 2048 || !key.verify(hash(header + "." + payload).getBytes(), decode(signature))) throw new Error();
	const data = json(payload);
	const audience = Array.isArray(data.aud) ? data.aud : [data.aud];
	if (data.iss !== ISSUER || !audience.includes(clientId) || ((audience.length > 1 || data.azp !== undefined) && data.azp !== clientId) ||
		!Number.isSafeInteger(data.exp) || data.exp <= Date.now() / 1000 || data.nonce !== nonce ||
		typeof data.sub !== "string" || !data.sub.trim() || data.sub.length > 512) throw new Error();
	return data;
}
