import { $app } from "@nsnanocat/util/lib/app.mjs";
import { StatusTexts } from "@nsnanocat/util/polyfill/StatusTexts.mjs";
import { qxFetch } from "./qx-fetch.mjs";

// 只引入平台识别和通用常量，避免 util 入口解析并在 DEBUG 打印带凭据的 $argument。
export { $app };
export { time } from "@nsnanocat/util/lib/time.mjs";
export { wait } from "@nsnanocat/util/lib/wait.mjs";

const qx = $app === "Quantumult X";
const rawItem = key => qx ? $prefs.valueForKey(key) : $persistentStore.read(key);

// 脚本只共享顶层 JSON 键。宿主读写异常由调用方按设置、图片或辅助记录分别处理。
export const Storage = {
	rawItem,
	getItem(key, initial = null) {
		const raw = rawItem(key);
		if (!raw) return initial;
		try {
			return JSON.parse(raw) ?? initial;
		} catch {
			return initial;
		}
	},
	setItem(key, value) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		return qx ? $prefs.setValueForKey(text, key) : $persistentStore.write(text, key);
	},
	// 清除时必须能识别损坏的 JSON。QX 删除不存在的键也会返回 false。
	clearItem(key) {
		return !rawItem(key) || Storage.removeItem(key) !== false;
	},
	removeItem(key) {
		if (qx) return $prefs.removeValueForKey(key);
		return $persistentStore.write($app === "Loon" ? undefined : $app === "Stash" ? "" : null, key);
	},
};

/** 凭据只发给配置中指定的地址。二进制图片下载无认证头，按原路径处理跳转。 */
export function fetch({ headers = {}, method = "GET", timeout = 5, ...request }) {
	const sent = {};
	for (const [name, value] of Object.entries(headers)) {
		if (!/^(?:host|:authority|content-length)$/i.test(name)) sent[name] = value;
	}
	const options = { ...request, method, timeout, headers: sent };
	if (qx) return qxFetch(options);
	if (!request["binary-mode"]) options["auto-redirect"] = false;
	if ($app === "Loon") {
		options.timeout *= 1000;
		if (request.policy) options.node = request.policy;
	} else if ($app === "Stash" && request.policy) sent["X-Stash-Selected-Proxy"] = encodeURI(request.policy);
	return new Promise((resolve, reject) => {
		$httpClient[method.toLowerCase()](options, (error, response, body) => {
			if (error) return reject(error);
			resolve({ status: response.status, headers: response.headers, body });
		});
	});
}

export const forwardFetch = request => qxFetch(request, true);

/** QX echo 需要状态行和独立的二进制字段，其他平台接受原生响应对象。 */
export function done(payload) {
	if (!qx) return $done(payload);
	const { status, headers, body } = payload;
	const data = ArrayBuffer.isView(body)
		? { bodyBytes: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) }
		: { body };
	return $done({ status: `HTTP/1.1 ${status} ${StatusTexts[status] ?? ""}`, headers, ...data });
}
