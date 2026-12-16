// 必须先于 core/deps 加载。util 初始化时从 globalThis 识别 QX，
// 而 HTTP Backend 可以把 $task 和 $request 作为脚本参数传入。
if (typeof $task !== "undefined" && !("$task" in globalThis)) globalThis.$task = $task;

const statusLines = {
	200: "HTTP/1.1 200 OK",
	400: "HTTP/1.1 400 Bad Request",
	403: "HTTP/1.1 403 Forbidden",
	404: "HTTP/1.1 404 Not Found",
};

// Backend 只有文本响应。按 QX 原生协议交付，避免带入重写脚本的 bodyBytes 等字段。
export function respond({ status, headers, body }) {
	$done({ status: statusLines[status], headers: { ...headers, Connection: "Close" }, body });
}
