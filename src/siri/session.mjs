import { validPhoto } from "../core/bytes.mjs";
import { Storage } from "../core/deps.mjs";
import { log } from "../core/log.mjs";
import { IMAGE_GONE, stripImages } from "./siri.mjs";
export { conversationScope } from "./scope.mjs";

/** 追问的请求里只有新的一句话，前文要自己记：回答之后把对话存下来，追问时按会话号取回 */
const KEY = "SiriLLMSessions";
const PHOTOS = "SiriLLMPhotos";
const SEARCH_CARDS = "SiriLLMSearchCards";
const previewKey = preview => "SiriLLMSearchPhoto_" + preview;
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

/** 太长就从最早的开始丢，并保证开头是用户说的话 */
function fit(messages) {
	let start = messages.length;
	let room = KEEP_CHARS;
	const limit = Math.max(0, start - KEEP_MESSAGES);
	for (let i = start - 1; i >= limit; i--) {
		for (const part of messages[i].parts) room -= part.text?.length ?? 0;
		if (room < 0) break;
		if (messages[i].role === "user") start = i;
	}
	return messages.slice(start);
}

const gone = () => ({ type: "text", text: IMAGE_GONE });
const photoKey = (entry, id, index) => `${entry.scope}:${entry.photoTime ?? entry.t}:${id}:${index}`;
// 只跟踪本次读取的照片对象。即使新图片大小相同，也不能据此复用旧内容。
const recalled = new WeakMap();

function live(entry, now) {
	if (typeof entry?.scope !== "string" || !entry.scope || !Number.isFinite(entry.t) || now < entry.t || now - entry.t >= KEEP_MS || !Array.isArray(entry.messages)) return false;
	if (entry.messages[0]?.role !== "user" || entry.messages.length > KEEP_MESSAGES) return false;
	if (entry.photoTime !== undefined && !Number.isFinite(entry.photoTime)) return false;
	let photos = 0, chars = 0;
	const indexes = new Set();
	for (const message of entry.messages) {
		if ((message?.role !== "user" && message?.role !== "assistant") || !Array.isArray(message.parts) || !message.parts.length) return false;
		if (message.drawn !== undefined && (message.role !== "assistant" || message.drawn !== true)) return false;
		for (const part of message.parts) {
			if (part?.type === "text" && typeof part.text === "string" && part.text) {
				chars += part.text.length;
				if (chars > KEEP_CHARS) return false;
				continue;
			}
			if (part?.type !== "image" || typeof part.mime !== "string" || !Number.isInteger(part.index) || part.index < 0 || !Number.isInteger(part.size) || part.size <= 0 || part.size > KEEP_PHOTO_CHARS) return false;
			if (indexes.has(part.index) || part.data !== undefined) return false;
			indexes.add(part.index);
			photos++;
		}
	}
	return entry.photos === photos;
}

function write(key, value) {
	if (Storage.setItem(key, value) === false) throw new Error("写入本地存储失败");
}

/** 从最新一段、最新一条往回留照片。旧照片只需按索引中的大小扣额度。 */
function savePhotos(entries, oldCount, previous) {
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
				if (part.data !== undefined && !added) {
					const source = recalled.get(part);
					added = !source || source.data !== part.data || previous?.scope !== entry.scope || source.key !== photoKey(previous, id, index);
				}
				photos.set(photoKey(entry, id, index), part.data);
				return { type: "image", mime: part.mime, size, index };
			});
			entry.messages[j] = { ...message, parts };
		}
	}
	// 没有新增或淘汰照片时不碰照片存储；只要写入的全是新照片，也省下读取旧值。
	if (!added && photos.size === oldCount) {
		// 文字追问只更新会话的活跃时间，照片仍按原来的时间和序号查找。
		if (previous?.photos) entries.at(-1)[1].photoTime = previous.photoTime ?? previous.t;
		return;
	}
	let storedPhotos;
	for (const [key, data] of photos) {
		if (data !== undefined) continue;
		storedPhotos ??= Storage.getItem(PHOTOS, {});
		photos.set(key, storedPhotos?.[key]);
	}
	write(PHOTOS, Object.fromEntries(photos));
}

/**
 * 取回一段对话的前文。
 * @param {string} id 会话号
 * @param {string|null} scope 当前配置的会话归属；没有归属的旧记录不能续聊
 * @param {number} [now] 现在的时间（毫秒），供测试注入
 * @param {boolean} [vision] 关闭识图时只取回图片位置，供请求和存储分别替换提示文字
 * @returns {{role:string,parts:object[]}[]} 前文；没存过或已过期时是空数组
 */
export function recallConversation(id, scope, now = Date.now(), vision = true, metrics = {}) {
	try {
		const entry = readSessions()[id];
		if (!entry || !scope || entry.scope !== scope || !live(entry, now)) {
			metrics.context = !entry ? "missing" : entry.scope !== scope ? "identity" : now - entry.t >= KEEP_MS ? "expired" : "invalid";
			return [];
		}
		if (!entry.photos || !vision) return entry.messages;
		const photos = Storage.getItem(PHOTOS, {});
		for (const message of entry.messages) {
			message.parts = message.parts.map(part => {
				if (part.type !== "image") return part;
				const key = photoKey(entry, id, part.index);
				const data = photos?.[key];
				if (typeof data !== "string" || data.length !== part.size || !validPhoto(part.mime, data)) {
					metrics.context = "photo";
					return gone();
				}
				const image = { type: "image", mime: part.mime, data };
				recalled.set(image, { key, data });
				return image;
			});
		}
		return entry.messages;
	} catch {
		metrics.context = "storage";
		return [];
	}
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
export function rememberConversation(id, messages, scope, now = Date.now(), metrics = {}) {
	if (!scope) return false;
	try {
		const kept = fit(messages);
		const sessions = readSessions();
		const saved = Object.entries(sessions);
		const oldCount = saved.reduce((sum, [, entry]) => sum + (Number.isInteger(entry?.photos) ? entry.photos : 0), 0);
		const others = saved.filter(([key, entry]) => key !== id && live(entry, now));
		if (kept.length) others.push([id, { scope, t: now, messages: kept }]);
		const entries = others.slice(-KEEP_SESSIONS);
		try {
			savePhotos(entries, oldCount, kept.length ? sessions[id] : undefined);
		} catch {
			// 图片存不进去时仍保留文字，避免把旧图当作这次的问题。
			metrics.storage = "photo";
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

/** 详情只读索引。旧卡片内嵌照片，沿用到正常过期或淘汰。 */
const token = id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
const cardSize = card => typeof card.photo === "string" ? card.photo.length : card.size;
const currentCard = (card, now) => token(card.id) && card.id !== card.preview && Number.isSafeInteger(card.t) &&
	now >= card.t && now - card.t < KEEP_MS && typeof card.text === "string" && card.text &&
	Number.isInteger(cardSize(card)) && cardSize(card) > 0 && cardSize(card) <= KEEP_PHOTO_CHARS;

function searchCards() {
	const cards = Storage.getItem(SEARCH_CARDS, []);
	return Array.isArray(cards) ? cards.slice(0, KEEP_SESSIONS).filter(card => token(card?.preview)) : [];
}

function discardPreview(card) {
	if (typeof card.photo === "string") return true;
	try {
		return Storage.removeItem(previewKey(card.preview)) !== false;
	} catch {
		return false;
	}
}

export function saveSearchCard({ id, preview, t, text, photo }) {
	const card = { id, preview, t, text, size: photo?.length };
	if (!token(preview) || typeof photo !== "string" || !currentCard(card, t)) throw new Error("搜图卡片无效");
	const previous = searchCards();
	const cards = [card, ...previous.filter(item => currentCard(item, t))].slice(0, KEEP_SESSIONS);
	let size = cards.reduce((sum, item) => sum + cardSize(item), 0);
	while (size > KEEP_PHOTO_CHARS) size -= cardSize(cards.pop());
	try {
		write(previewKey(preview), { id, photo });
		write(SEARCH_CARDS, cards);
	} catch {
		discardPreview(card);
		throw new Error("搜图卡片保存失败");
	}
	for (const old of previous) {
		if (!cards.includes(old) && !discardPreview(old)) log.warn("旧搜图预览清理失败");
	}
}

export const searchAnswer = id => searchCards().find(card => card.id === id && currentCard(card, Date.now()))?.text;

export function searchPreview(preview) {
	const card = searchCards().find(item => item.preview === preview && currentCard(item, Date.now()));
	if (!card || typeof card.photo === "string") return card?.photo;
	const saved = Storage.getItem(previewKey(preview));
	if (saved?.id === card.id && typeof saved.photo === "string" && saved.photo.length === card.size) return saved.photo;
}

/** 清除追问的文字、照片和搜图卡片，保留请求统计与生成的图片。 */
export function clearConversations() {
	let ok = true;
	for (const key of [KEY, PHOTOS]) {
		try {
			write(key, {});
		} catch {
			ok = false;
		}
	}
	try {
		const remaining = searchCards().filter(card => !discardPreview(card));
		write(SEARCH_CARDS, remaining.map(({ preview }) => ({ preview })));
		return ok && !remaining.length;
	} catch {
		return false;
	}
}
