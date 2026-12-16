import { respond } from "../oauth/qx.mjs";

// 让 esbuild 把后端及其依赖的初始化留在 try 内。产物自包含，不调用宿主的 require。
function run() {
	let stage = "QX-INIT";
	let result;
	try {
		const { handleOAuth } = require("../oauth/backend.mjs");
		stage = "QX-REQUEST";
		result = handleOAuth(typeof $request === "undefined" ? undefined : $request);
	} catch {
		// QX 自带的 500 页面不包含出错阶段。不要输出异常内容或授权回调地址。
		return respond({
			status: 500,
			headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
			body: "Siri-LLM " + stage,
		});
	}
	if (result.then) result.then(respond);
	else respond(result);
}

run();
