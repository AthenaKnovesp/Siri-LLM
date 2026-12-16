import assert from "node:assert/strict";
import { test } from "node:test";
import { STYLE } from "../src/web-style.mjs";

/** 取样式里 from 之后的第一个 :root 块的内容（这些块里没有嵌套的花括号） */
const rootBlock = (from = 0) => {
	const open = STYLE.indexOf(":root{", from) + ":root".length;
	return STYLE.slice(open + 1, STYLE.indexOf("}", open));
};

/** "--a:1;--b:rgba(1,2,3,.5)" 转成 { "--a": "1", "--b": "rgba(1,2,3,.5)" } */
const variables = text =>
	Object.fromEntries(
		text
			.split(";")
			.filter(Boolean)
			.map(item => {
				const at = item.indexOf(":");
				return [item.slice(0, at).trim(), item.slice(at + 1).trim()];
			}),
	);

const LIGHT = variables(rootBlock());
const DARK = { ...LIGHT, ...variables(rootBlock(STYLE.indexOf("@media (prefers-color-scheme:dark)"))) };

/** 面板底色和文字色都是不透明的纯色 */
function color(text) {
	assert.match(text, /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i);
	const full = text.length === 4 ? [...text.slice(1)].map(digit => digit + digit).join("") : text.slice(1);
	const n = Number.parseInt(full, 16);
	return { r: n >> 16, g: (n >> 8) & 255, b: n & 255 };
}

const channel = value => {
	const s = value / 255;
	return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (high + 0.05) / (low + 0.05);
};

for (const [mode, vars] of [
	["浅色", LIGHT],
	["深色", DARK],
]) {
	const check = (text, bg, min = 4.5) => {
		const ratio = contrast(color(vars[text]), color(vars[bg]));
		assert.ok(ratio >= min, `${text} 在 ${bg} 上只有 ${ratio.toFixed(2)}:1`);
	};

	test(`${mode}：正文、说明文字、链接和主按钮的对比度不低于 4.5:1`, () => {
		for (const token of ["--text", "--muted", "--link"]) {
			for (const bg of ["--bg", "--surface", "--thin", "--field", "--pick", "--soft"]) check(token, bg);
		}
		check("--on-accent", "--accent");
		check("--on-accent", "--toast");
	});

	test(`${mode}：占位文字、箭头的对比度不低于 3:1`, () => {
		for (const bg of ["--field", "--surface", "--thin"]) check("--faint", bg, 3);
	});

	test(`${mode}：成功、失败、警告文字的对比度不低于 4.5:1`, () => {
		for (const tone of ["good", "bad", "warn"]) {
			for (const bg of ["--surface", "--pick", `--${tone}-bg`]) check(`--${tone}`, bg);
		}
	});
}

test("静态面板：卡片和弹层使用纯色，不做背景模糊或装饰性动画", () => {
	assert.match(STYLE, /\.card,\.tabs,\.appbar,\.savebar,\.intro,\.notice,\.sheet,\.dialog\{background:var\(--surface\)\}/);
	assert.doesNotMatch(STYLE, /backdrop-filter|gradient\(|mask-composite|\.lens|glass-bg|type=range/);
	assert.deepEqual(STYLE.match(/@keyframes [\w-]+/g), ["@keyframes spin"], "只保留加载指示器动画");
});

test("提供高对比度、强制颜色和减少动态效果的样式", () => {
	assert.ok(STYLE.includes("@media (prefers-contrast:more)"));
	assert.ok(STYLE.includes("@media (forced-colors:active)"));
	assert.match(STYLE, /@media \(prefers-reduced-motion:reduce\)\{\*\{transition:none!important;animation:none!important\}\}/);
});

test("手指够得着：按钮和输入框 44px 高，小按钮、文字按钮、开关都向外多留了点可点的范围", () => {
	assert.match(STYLE, /\n\.btn\{[^}]*height:44px/);
	assert.match(STYLE, /\n\.row input\[type=text\],\.search\{[^}]*height:44px/);
	assert.match(STYLE, /\.btn\.small::after,\.link::after\{[^}]*inset:-6px/);
	assert.match(STYLE, /\n\.switch::after\{[^}]*inset:-6px/);
});
