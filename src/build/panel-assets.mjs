import { deflateRawSync } from "node:zlib";
import { parse } from "acorn";
import { build, transformSync } from "esbuild";
import inflate from "tiny-inflate";
import { client } from "../web/web-client.mjs";
import { ICONS } from "../web/web-icons.mjs";
import { STYLE } from "../web/web-style.mjs";

// 宿主不一定提供 TextDecoder 或 atob。只解压本地构建时校验过的常量，不执行动态代码。
function unpack(data, size) {
	const bytes = inflate(base64ToBytes(data), new Uint8Array(size));
	let text = "";
	for (let i = 0; i < size; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
	return decodeURIComponent(text.replace(/[%\x80-\xff]/g, c => "%" + c.charCodeAt(0).toString(16)));
}

function packed(text) {
	const bytes = Buffer.from(text);
	const data = deflateRawSync(bytes, { level: 9 });
	if (Buffer.compare(inflate(data, new Uint8Array(bytes.length)), bytes)) throw new Error("面板资源压缩校验失败");
	return `unpack("${data.toString("base64")}",${bytes.length})`;
}

// 面板 API 无需解压页面资源。保留原有字符串插值和 client.toString() 接口。
const script = transformSync(pool(client.toString(), true), { minify: true, charset: "ascii", target: "es2022" }).code.trim();
if (/<\/script|<!--/i.test(script)) throw new Error("面板脚本包含不安全的 HTML 结束标记");
const assets = { client: script, icons: ICONS, style: STYLE };
const page = {
	name: "page",
	setup(builder) {
		builder.onLoad({ filter: /\/web-(client|icons|style)\.mjs$/ }, ({ path }) => {
			const key = /web-(\w+)\.mjs$/.exec(path)[1];
			const name = key === "client" ? key : key.toUpperCase();
			return { contents: `export const ${name} = { toString: () => ${packed(assets[key])} };` };
		});
	},
};

// ASCII 产物中的每个汉字占 6 字节。抽取已消除死代码的长文案和重复字段名，
// 用语法树区分字符串、对象属性、正则和模板，保留插值及原来的运行顺序。
function pool(source, browser = false) {
	const counts = new Map(), edits = [];
	function visit(node, parent) {
		if (!node?.type || node.type === "TaggedTemplateExpression") return;
		const template = node.type === "TemplateElement";
		const member = node.type === "Identifier" && parent.type === "MemberExpression" && !parent.computed && parent.property === node;
		const text = member ? node.name : template ? node.value.cooked : node.type === "Literal" && parent.key !== node && !parent.directive ? node.value : null;
		if (typeof text === "string") {
			const nonAscii = /[^\x00-\x7f]/.test(text);
			const repeated = !template && text.length >= 6;
			if (repeated || (browser ? !template && nonAscii : nonAscii && JSON.stringify(text).length >= (template ? 7 : 4))) {
				counts.set(text, (counts.get(text) || 0) + 1);
				// obj.field → obj[key]，可选链保留 ?.。只复用字段名，不改变对象结构和取值时机。
				const start = member && !parent.optional ? node.start - 1 : node.start;
				edits.push({ start, end: node.end, text, template, member });
			}
		}
		for (const child of Object.values(node)) {
			if (Array.isArray(child)) for (const item of child) visit(item, node);
			else visit(child, node);
		}
	}
	visit(parse(source, { ecmaVersion: "latest", sourceType: "module" }));
	// 网页脚本直接复用重复字符串。长中文文案合并编码，每个汉字用 4 位十六进制代替 6 位转义。
	const longLabel = text => text.length >= 3 && text.replace(/[\x00-\x7f]/g, "").length >= text.length * 0.8;
	const texts = new Map();
	let code = "", offset = 0;
	for (const { start, end, text, template, member } of edits.sort((a, b) => a.start - b.start)) {
		if (member && (text.length - 3) * counts.get(text) <= text.length + 5) continue;
		if (counts.get(text) < 2 && (browser ? !longLabel(text) : !/[^\x00-\x7f]/.test(text))) continue;
		if (!texts.has(text)) texts.set(text, texts.size);
		const lookup = `panelLabel${texts.get(text)}`;
		code += source.slice(offset, start) + (member ? "[" + lookup + "]" : template ? "${" + lookup + "}" : " " + lookup + " ");
		offset = end;
	}
	code += source.slice(offset);
	if (browser) {
		const labels = [], names = [], values = [];
		for (const [text, i] of texts) {
			if (longLabel(text)) {
				names.push("panelLabel" + i);
				values.push(Buffer.from(text, "utf16le").swap16().toString("hex"));
			} else labels.push(`panelLabel${i}=${JSON.stringify(text)}`);
		}
		labels.push(`[${names.join(",")}]="${values.join("-")}".split("-").map(s=>s.replace(/..../g,v=>String.fromCharCode(parseInt(v,16))))`);
		return `function client(boot){"use strict";const ${labels.join(",")};(${code})(boot)}`;
	}
	const names = [...texts.values()].map(i => "panelLabel" + i);
	return `const [${names.join(",")}] = JSON.parse(${packed(JSON.stringify([...texts.keys()]))});\n${code}`;
}

export const panelAssets = {
	name: "panel-assets",
	setup(builder) {
		builder.onLoad({ filter: /\/(?:web|account)\.entry\.mjs$/ }, async ({ path }) => {
			const { outputFiles } = await build({
				...builder.initialOptions, entryPoints: [path], plugins: [page], write: false,
				format: "esm", charset: "utf8", lineLimit: 0, logLevel: "silent", metafile: false,
			});
			const imports = 'import inflate from "tiny-inflate"; import { base64ToBytes } from "../core/bytes.mjs";';
			return { contents: `${imports}\n${unpack}\n${pool(outputFiles[0].text)}` };
		});
	},
};
