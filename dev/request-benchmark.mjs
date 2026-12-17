import assert from "node:assert/strict";
import { cases, device, generate, responses, token } from "../test/qx-device.mjs";

// 每轮先在新的 QX 模拟环境中测试、分配和保存。只计正式任务，绝不读取设备数据或访问真实网络。
// 宿主时间用于驱动模拟续期，实际 CPU 开销在 VM 外层独立计时。
const median = values => values.sort((a, b) => a - b)[15];
const summary = samples => ["ms", "reads", "writes"].map(key => {
	const value = median(samples.map(row => row[key]));
	return key === "ms" ? value.toFixed(4) : value;
}).join("/");

console.log("QX 模拟，毫秒/存储读/写。各任务预热 5 轮，取 31 对中位数。");
for (const task of cases) {
	const first = [], again = [], switched = [], renewed = [];
	for (let i = 0; i < 36; i++) {
		const { qx, dispatch, url, assign, idle } = await device(task);
		const prefs = qx.globals.$prefs;
		let reads, writes;
		for (const key of Object.keys(prefs)) {
			const original = prefs[key];
			prefs[key] = (...args) => {
				if (key === "valueForKey") reads++;
				else writes++;
				return original(...args);
			};
		}
		async function measure(samples, refresh = false) {
			reads = writes = 0;
			const start = performance.now();
			const { last } = await dispatch({ url });
			const ms = performance.now() - start;
			assert.equal(last.ok, true, last.error);
			assert.equal(last.metrics.refreshed, refresh);
			assert.equal(last.metrics.calls, 1);
			const expected = refresh ? [token, responses] : [responses];
			if (task.draw) expected.push(generate);
			assert.deepEqual(qx.calls.map(call => call.url), expected);
			assert.equal(qx.done.length, 1);
			if (i >= 5) samples.push({ ms, reads, writes });
		}
		await measure(first);
		await measure(again);
		if (task === cases[0]) {
			await assign("a", "gpt-second");
			await measure(switched);
			idle(56);
			await measure(renewed, true);
		}
	}
	console.log(task.label, summary(first), "→", summary(again), "推理 1，生成", task.draw ? 1 : 0);
	if (switched.length) console.log("切换模型", summary(switched), "临期续期", summary(renewed));
}
