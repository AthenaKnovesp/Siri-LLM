// QX 的 $task、setTimeout 由宿主直接注入，HTTP Backend 也可以使用。
// 业务层统一传秒，脚本计时器使用毫秒。计时器只控制脚本等待，不能延长宿主的连接时限。
export async function qxFetch({ url, method = "GET", headers, body, policy, timeout = 5, "binary-mode": binary }, forward = false) {
	const ms = timeout * 1000;
	const opts = {};
	if (!forward && !binary) opts.redirection = false;
	if (policy) opts.policy = policy;
	const request = { url, method, headers, timeout: ms, opts };
	if (body !== undefined) request.body = body;
	let timer;
	try {
		const response = await Promise.race([
			$task.fetch(request),
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(Object.assign(new Error("脚本等待超时"), { kind: "script_timeout" })), ms);
			}),
		]);
		const { statusCode: status, headers: received } = response;
		return { status, headers: received, ...(binary ? { bodyBytes: new Uint8Array(response.bodyBytes ?? 0) } : { body: response.body }) };
	} catch (reason) {
		const error = reason?.error ?? reason;
		if (/time(?:d\s*)?out|deadline exceeded/i.test(error?.message ?? error)) {
			throw Object.assign(new Error("宿主网络超时"), { kind: "network_timeout" });
		}
		throw error;
	} finally {
		if (timer !== undefined && typeof clearTimeout === "function") clearTimeout(timer);
	}
}
