import { Storage } from "../core/deps.mjs";
import { log } from "../core/log.mjs";
import { IMAGE_GONE, stripImages } from "./siri.mjs";
export { conversationScope } from "./scope.mjs";

/** 追问的请求里只有新的一句话，前文要自己记：回答之后把对话存下来，追问时按会话号取回 */
const KEY = "SiriLLMSessions";
const PHOTOS = "SiriLLMPhotos";
/** 一段对话隔多久没有后续就忘掉（千问自己的会话十分钟过期，这里放宽一些） */
export const KEEP_MS = 60 * 60 * 1000;
/** 最多记几段对话；每段最多几条消息、几个字（存储是整块读写，不能让它一直长） */
export const KEEP_SESSIONS = 6;
export const KEEP_MESSAGES = 24;
export const KEEP_CHARS = 24_000;
/** 照片（base64）合计最多留几个字符，沿用原有上限 */
export const KEEP_PHOTO_CHARS = 2_400_000;

/** 文字和照片索引存在一起，照片内容另存；纯文字追问无需解析或重写照片。 */
function readSessions() {
	const sessions = Storage.getItem(KEY, {});
	return sessions && typeof sessions === "object" && !Array.isArray(sessions) ? sessions : {};
}

const charsOf = messages => messages.reduce((sum, message) => sum + message.parts.reduce((count, part) => count + (part.text?.length ?? 0), 0), 0);

/** 太长就从最早的开始丢，并保证开头是用户说的话 */
function fit(messages) {
	let kept = messages.slice(-KEEP_MESSAGES);
	while (kept.length && (kept[0].role !== "user" || charsOf(kept) > KEEP_CHARS)) kept = kept.slice(1);
	return kept;
}

const gone = () => ({ type: "text", text: IMAGE_GONE });
const photoKey = (entry, id, index) => `${entry.scope}:${entry.t}:${id}:${index}`;

function live(entry, now) {
	if (typeof entry?.scope !== "string" || !entry.scope || !Number.isFinite(entry.t) || now < entry.t || now - entry.t >= KEEP_MS || !Array.isArray(entry.messages)) return false;
	let photos = 0;
	for (const message of entry.messages) {
		if ((message?.role !== "user" && message?.role !== "assistant") || !Array.isArray(message.parts)) return false;
		for (const part of message.parts) {
			if (part?.type === "text" && typeof part.text === "string") continue;
			if (part?.type !== "image" || typeof part.mime !== "string" || !Number.isInteger(part.index) || part.index < 0 || !Number.isInteger(part.size) || part.size <= 0 || part.size > KEEP_PHOTO_CHARS) return false;
			photos++;
		}
	}
	return entry.photos === photos;
}

function write(key, value) {
	if (Storage.setItem(key, value) === false) throw new Error("写入本地存储失败");
}

/** 从最新一段、最新一条往回留照片。旧照片只需按索引中的大小扣额度。 */
function savePhotos(entries, oldCount) {
	let room = KEEP_PHOTO_CHARS;
	const photos = new Map();
	let added = false;
	for (let i = entries.length - 1; i >= 0; i--) {
		const [id, entry] = entries[i];
		entry.photos = 0;
		for (let j = entry.messages.length - 1; j >= 0; j--) {
			const message = entry.messages[j];
			if (!message.parts.some(part => part.type === "image")) continue;
			const parts = message.parts.map(part => {
				if (part.type !== "image") return part;
				const size = part.data?.length ?? part.size;
				if (!size || size > room) return gone();
				room -= size;
				const index = part.index ?? entry.photos;
				entry.photos++;
				if (part.data !== undefined) added = true;
				photos.set(photoKey(entry, id, index), part.data);
				return { type: "image", mime: part.mime, size, index };
			});
			entry.messages[j] = { ...message, parts };
		}
	}
	// 没有新增或淘汰照片时不碰照片存储；只要写入的全是新照片，也省下读取旧值。
	if (!added && photos.size === oldCount) return;
	let previous;
	for (const [key, data] of photos) {
		if (data !== undefined) continue;
		previous ??= Storage.getItem(PHOTOS, {});
		photos.set(key, previous?.[key]);
	}
	write(PHOTOS, Object.fromEntries(photos));
}

/**
 * 取回一段对话的前文。
 * @param {string} id 会话号
 * @param {string|null} scope 当前配置的会话归属；没有归属的旧记录不能续聊
 * @param {number} [now] 现在的时间（毫秒），供测试注入
 * @returns {{role:string,parts:object[]}[]} 前文；没存过或已过期时是空数组
 */
export function recallConversation(id, scope, now = Date.now()) {
	const entry = readSessions()[id];
	if (!scope || entry?.scope !== scope || !live(entry, now)) return [];
	if (!entry.photos) return entry.messages;
	const photos = Storage.getItem(PHOTOS, {});
	for (const message of entry.messages) {
		message.parts = message.parts.map(part => {
			if (part.type !== "image") return part;
			const data = photos?.[photoKey(entry, id, part.index)];
			return typeof data === "string" && data.length === part.size ? { type: "image", mime: part.mime, data } : gone();
		});
	}
	return entry.messages;
}

/**
 * 存下一段对话（到这次回答为止）。照片跟着存，追问时模型还要看；合计放不下的从最早的开始换成一句说明。
 * 太长的前文从最早的开始丢；只留最近的几段。
 * 这是尽力而为：存不下不影响本次回答，只是追问时模型看不到前文。
 * @param {string} id 会话号
 * @param {{role:string,parts:object[]}[]} messages 到这次回答为止的全部消息
 * @param {string} scope 当前配置的会话归属
 * @param {number} [now] 现在的时间（毫秒），供测试注入
 * @returns {boolean} 是否存成功
 */
export function rememberConversation(id, messages, scope, now = Date.now()) {
	if (!scope) return false;
	try {
		const kept = fit(messages);
		const saved = Object.entries(readSessions());
		const oldCount = saved.reduce((sum, [, entry]) => sum + (Number.isInteger(entry?.photos) ? entry.photos : 0), 0);
		const others = saved.filter(([key, entry]) => key !== id && live(entry, now));
		if (kept.length) others.push([id, { scope, t: now, messages: kept }]);
		const entries = others.slice(-KEEP_SESSIONS);
		try {
			savePhotos(entries, oldCount);
		} catch {
			// 图片存不进去时仍保留文字，避免把旧图当作这次的问题。
			if (oldCount) write(PHOTOS, {});
			for (const [, entry] of entries) {
				entry.photos = 0;
				entry.messages = stripImages(entry.messages, IMAGE_GONE);
			}
		}
		write(KEY, Object.fromEntries(entries));
		return true;
	} catch {
		log.warn("没能存下这段对话，追问时模型会看不到前文");
		return false;
	}
}

/** 只清除追问的文字和照片，保留请求统计与生成的图片。 */
export function clearConversations() {
	write(KEY, {});
	write(PHOTOS, {});
}
