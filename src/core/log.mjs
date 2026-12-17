import { $app, done } from "./deps.mjs";
import { forward } from "./forward.mjs";
import { safeError } from "../security/redact.mjs";

const RANK = { OFF: 0, ERROR: 1, WARN: 2, INFO: 3, DEBUG: 4, ALL: 5 };

let level = RANK.WARN;

function write(name, parts) {
	if (level >= RANK[name]) console.log(`[${name}]\n${parts.map(part => safeError(part)).join(" ")}`);
}

/** 不带 emoji 的日志函数，等级由模块参数 LogLevel 决定 */
export const log = {
	get infoEnabled() { return level >= RANK.INFO; },
	get debugEnabled() { return level >= RANK.DEBUG; },
	error: (...parts) => write("ERROR", parts),
	warn: (...parts) => write("WARN", parts),
	info: (...parts) => write("INFO", parts),
	debug: (...parts) => write("DEBUG", parts),
};

/**
 * 应用模块参数里的日志等级；没填就保持默认。
 * @param {string|undefined} level OFF / ERROR / WARN / INFO / DEBUG / ALL
 */
export function setLogLevel(value) {
	level = RANK[String(value).toUpperCase()] ?? RANK.WARN;
}

/** Surge 面板的 style 在 Stash 磁贴上对应的底色和图标 */
const TILES = { good: ["#34C759", "checkmark.circle"], alert: ["#FF9F0A", "exclamationmark.triangle"], error: ["#FF453A", "xmark.circle"], info: ["#636366", "waveform"] };

/**
 * 本地响应统一写成 { response }（Surge 的形状）；Quantumult X 要把它拆开，放行要自己转发；Stash 磁贴要底色和图标。
 * @param {object} payload 交给 `$done` 的内容
 * @returns {Promise<void>|void} Quantumult X 放行时要等原服务器的响应
 */
export function complete(payload) {
	if ($app === "Quantumult X") return payload.response ? done(payload.response) : forward().then(done);
	if ($app === "Stash" && payload.style) {
		const { style, ...tile } = payload;
		const [backgroundColor, icon] = TILES[style] ?? TILES.info;
		return done({ ...tile, backgroundColor, icon });
	}
	done(payload);
}
