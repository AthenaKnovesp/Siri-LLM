// 只用于整理选择列表。保留供应商前缀、规格和用途，例如 qwen3-8b 和 qwen3-32b 分属两系。
function family(id, created) {
	const lower = id.toLowerCase();
	const start = lower.lastIndexOf("/") + 1;
	const parts = lower.slice(start).split(/([-_:@\[\]]+)/);
	const version = [];
	let name = "", snapshot = "", preview = false;
	let lastDate = -1;
	for (let i = 0; i < parts.length; i += 2) {
		let word = parts[i];
		if (!word || word === "latest") continue;
		const pre = /^(?:preview|exp|experimental|alpha|beta|rc)(\d*)$/.exec(word);
		if (pre) {
			preview = true;
			if (pre[1]) snapshot += pre[1].padStart(3, "0");
			continue;
		}
		// Gemini 同时使用 preview-MM-YYYY 与 preview-MM-DD。年月先转成可按时间比较的顺序。
		const pair = /^\d\d$/.test(word);
		if (pair && /^(19|20)\d\d$/.test(parts[i + 2])) {
			snapshot += parts[i + 2] + word;
			i += 2;
			continue;
		}
		if (/^(\d{4,}|0\d+)$/.test(word) || pair && (i === lastDate + 2 || preview && /^\d\d$/.test(parts[i + 2]))) {
			snapshot += word;
			lastDate = i;
			continue;
		}
		// 参数规模、上下文长度、精度与量化后缀（含 q4_0 的下标）属于规格。
		const size = /^(?:(?:[a-z]?\d+|\d+x\d+)(?:\.\d+)?[bmkte]|\d+bit)$/.test(word);
		const precision = i > 0 && /^(?:bf|fp|int|i?q)\d+$/.test(word) || parts[i - 1] === "_" && /^i?q\d+$/.test(parts[i - 2]);
		if (!size && !precision) {
			const match = /^([a-z.]*)(\d+(?:\.\d+)*)([a-z]*)$/.exec(word);
			if (match && !(match[1] && match[3])) {
				version.push(...match[2].split(".").map(Number));
				word = match[1] === "v" ? "" : match[1] || match[3];
			}
		}
		if (word) name += (name ? parts[i - 1] : "") + word;
	}
	while (version.length > 1 && version.at(-1) === 0) version.pop();
	return { id, key: name ? lower.slice(0, start) + name : lower, version, preview, snapshot, created };
}

function newer(a, b) {
	for (let i = 0; i < Math.min(a.version.length, b.version.length); i++) {
		if (a.version[i] !== b.version[i]) return a.version[i] > b.version[i];
	}
	if (a.version.length !== b.version.length) return a.version.length > b.version.length;
	if (a.preview !== b.preview) return !a.preview;
	if (Boolean(a.snapshot) !== Boolean(b.snapshot)) return !a.snapshot;
	if (a.created !== b.created) return a.created > b.created;
	return a.snapshot > b.snapshot;
}

/** 返回每系最新的标记列表，不改动完整目录。完全同分时保留先出现的模型。 */
export function latestModels(ids, capabilities = {}) {
	const best = new Map();
	for (const id of ids) {
		const item = family(id, capabilities[id]?.created ?? 0);
		const current = best.get(item.key);
		if (!current || newer(item, current)) best.set(item.key, item);
	}
	return [...best.values()].map(item => item.id);
}
