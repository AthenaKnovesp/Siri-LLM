// 请求校验和面板详情使用同一档位顺序。缺少回执时不能推断降档。
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export const SPEEDS = ["standard", "fast", "ultrafast"];

export function downgraded(field, sent, actual) {
	const levels = field === "effort" ? EFFORTS : SPEEDS;
	const index = levels.indexOf(actual);
	return index >= 0 && index < levels.indexOf(sent);
}
