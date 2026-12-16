// HTTP Backend 直接使用 QX 注入的参数，不能假定 globalThis 可写。
// 与面板共享的记录使用 JSON，本机注册的 host ID 为普通字符串。
export const Storage = {
	getItem(key, initial) {
		const raw = $prefs.valueForKey(key);
		if (raw == null || raw === "") return initial;
		return key === "SiriLLMOAuthHost" ? raw : JSON.parse(raw);
	},
	setItem(key, value) {
		return $prefs.setValueForKey(typeof value === "string" ? value : JSON.stringify(value), key);
	},
	removeItem: key => $prefs.removeValueForKey(key),
};

export async function fetch({ timeout, ...request }) {
	const task = $task.fetch({ ...request, opts: { redirection: false } });
	let timer;
	try {
		const result = await Promise.race([
			task,
			new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("请求超时")), timeout * 1000); }),
		]);
		return { status: result.statusCode, body: result.body };
	} finally {
		if (typeof clearTimeout === "function") clearTimeout(timer);
	}
}

const statusLines = {
	200: "HTTP/1.1 200 OK",
	400: "HTTP/1.1 400 Bad Request",
	403: "HTTP/1.1 403 Forbidden",
	404: "HTTP/1.1 404 Not Found",
	500: "HTTP/1.1 500 Internal Server Error",
};

// Backend 只有文本响应。按 QX 原生协议交付，避免带入重写脚本的 bodyBytes 等字段。
export function respond({ status, headers, body }) {
	$done({ status: statusLines[status], headers: { ...headers, Connection: "Close" }, body });
}
