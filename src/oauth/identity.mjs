import rsa from "node-forge/lib/rsa.js";
import jsbn from "node-forge/lib/jsbn.js";
import sha256 from "node-forge/lib/sha256.js";
import util from "node-forge/lib/util.js";
import { base64ToBytes, bytesToBase64 } from "../core/bytes.mjs";

export const ISSUER = "https://auth.openai.com";
export const hash = text => sha256.create().update(text, "utf8").digest();
export const hash64 = text => util.encode64(hash(text).getBytes());
export const challenge = verifier => hash64(verifier).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

function decode(value) {
	if (typeof value !== "string" || !/^[\w-]+$/.test(value)) throw new Error();
	const bytes = base64ToBytes(value);
	if (bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") !== value) throw new Error();
	return String.fromCharCode(...bytes);
}

const json = value => JSON.parse(util.decodeUtf8(decode(value)));
const integer = value => new jsbn.BigInteger(util.bytesToHex(decode(value)), 16);

// 只信任固定 OpenAI JWKS 中的 RS256 签名密钥。QX 脚本环境无需提供 Web Crypto、Buffer 或 atob。
export function verifyIdentity(token, jwks, clientId, nonce) {
	const parts = token.split(".");
	if (parts.length !== 3 || !Array.isArray(jwks?.keys)) throw new Error();
	const [header, payload, signature] = parts;
	const info = json(header);
	if (info.alg !== "RS256" || !info.kid || typeof info.kid !== "string" || info.crit !== undefined) throw new Error();
	const jwk = jwks.keys.find(key => key?.kid === info.kid && key.kty === "RSA" &&
		(key.use === undefined || key.use === "sig") && (key.alg === undefined || key.alg === "RS256"));
	if (!jwk || jwk.n?.length > 1400 || jwk.e?.length > 8) throw new Error();
	const key = rsa.setPublicKey(integer(jwk.n), integer(jwk.e));
	if (key.n.bitLength() < 2048 || !key.verify(hash(header + "." + payload).getBytes(), decode(signature))) throw new Error();
	const data = json(payload);
	const audience = Array.isArray(data.aud) ? data.aud : [data.aud];
	if (data.iss !== ISSUER || !audience.includes(clientId) || ((audience.length > 1 || data.azp !== undefined) && data.azp !== clientId) ||
		!Number.isSafeInteger(data.exp) || data.exp <= Date.now() / 1000 || data.nonce !== nonce ||
		typeof data.sub !== "string" || !data.sub.trim() || data.sub.length > 512) throw new Error();
	return data;
}
