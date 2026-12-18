import assert from "node:assert/strict";
import { test } from "node:test";
import { STYLE } from "../src/web/web-style.mjs";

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
			for (const bg of ["--bg", "--surface", "--thin", "--field", "--pick", "--soft", "--bar"]) check(token, bg);
		}
		check("--on-accent", "--accent");
		check("--on-accent", "--toast");
		assert.notEqual(vars["--bar"], vars["--surface"]);
		assert.notEqual(vars["--bar"], vars["--bg"]);
	});

	test(`${mode}：接管开关与行背景、白色滑块的对比度不低于 3:1`, () => {
		for (const track of ["--switch-on", "--switch-off"]) {
			for (const bg of ["--surface", "--thin", "--soft", "--on-accent"]) check(track, bg, 3);
		}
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
	assert.match(STYLE, /\.card,\.appbar,\.notice,\.sheet,\.dialog\{background:var\(--surface\)\}/);
	assert.match(STYLE, /\.tabs,\.savebar\{background:var\(--bar\)/);
	assert.match(STYLE, /\.tab\[aria-current=page\]\{background:var\(--accent\);color:var\(--on-accent\)/);
	assert.doesNotMatch(STYLE, /backdrop-filter|gradient\(|mask-composite|\.lens|glass-bg|type=range/);
	assert.deepEqual(STYLE.match(/@keyframes [\w-]+/g), ["@keyframes spin"], "只保留加载指示器动画");
});

test("宽屏导航按内容收起，短窗口可滚动，保存栏偏移随导航宽度与边距变化", () => {
	const wide = STYLE.slice(STYLE.indexOf("@media (min-width:900px)"));
	const nav = wide.match(/\.tabs\{([^}]+)\}/)[1];
	assert.match(nav, /position:sticky/);
	assert.match(nav, /max-height:/);
	assert.doesNotMatch(nav, /;height:/);
	assert.match(nav, /overflow-y:auto/);
	assert.match(wide, /\.savebar\{[^}]*var\(--side-w\)[^}]*var\(--side-inset\)/);
	assert.match(STYLE.slice(0, STYLE.indexOf("@media (min-width:900px)")), /\.tabs\{position:fixed;[^}]*bottom:/);
});

test("提供高对比度、强制颜色和减少动态效果的样式", () => {
	assert.ok(STYLE.includes("@media (prefers-contrast:more)"));
	assert.ok(STYLE.includes("@media (forced-colors:active)"));
	assert.match(STYLE, /@media \(prefers-reduced-motion:reduce\)\{\*\{transition:none!important;animation:none!important\}\}/);
});

test("下拉列表：保留原生选择，增强菜单限制尺寸，区分选中、禁用和键盘焦点", () => {
	assert.match(STYLE, /\.row\.chevron:focus-within \.value\{[^}]*outline:2px/);
	const picker = STYLE.match(/\.row\.chevron select::picker\(select\)\{([^}]*position-area:[^}]*)\}/)[1];
	assert.match(picker, /max-inline-size:/);
	assert.match(picker, /max-block-size:/);
	assert.match(picker, /overflow:auto/);
	assert.match(STYLE, /\.row\.chevron option\{[^}]*min-height:44px[^}]*overflow-wrap:anywhere/);
	assert.match(STYLE, /option:checked\{[^}]*var\(--soft\)/);
	assert.match(STYLE, /\.option-provider\{margin-left:auto/);
	assert.match(STYLE, /option:has\(\.option-provider\)::checkmark\{margin-left:0/);
	assert.match(STYLE, /option::checkmark\{/);
	assert.match(STYLE, /option:disabled\{[^}]*var\(--faint\)/);
	assert.match(STYLE, /option:focus-visible\{[^}]*outline:2px/);
});

test("任务选择区统一单行省略，保留操作列和触控空间，检测结果跨整行", () => {
	assert.match(STYLE, /\.assignments \.row\.chevron\{min-width:0;min-height:44px/);
	assert.match(STYLE, /\.assignments \.row\.chevron \.value\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis/);
	assert.doesNotMatch(STYLE, /\.image-task \.row\.chevron \.value\{[^}]*white-space:normal/);
	assert.match(STYLE, /\.assignments \.row\.chevron select\{inset:0;max-width:100%/);
	assert.match(STYLE, /\.check-action\{[^}]*min-height:44px;min-width:44px[^}]*white-space:nowrap/);
	assert.match(STYLE, /\.row\.assignment\{display:grid;grid-template-columns:max-content minmax\(0,1fr\) 44px/);
	assert.match(STYLE, /\.assignment>\.row:not\(\.chevron\),\.check-feedback\{grid-column:1\/-1/);
});

test("任务检测摘要整行可点，详情链接靠右，展开时不改变摘要排版", () => {
	assert.match(STYLE, /summary\.check-head\{flex-wrap:nowrap;min-height:44px/);
	assert.match(STYLE, /\.check-more\{[^}]*margin-left:auto/);
	assert.doesNotMatch(STYLE, /\.check-feedback details\[open\]\{[^}]*flex-basis/);
});

test("模型搜索和筛选并排，能力图标靠右排列", () => {
	assert.match(STYLE, /\.row\.pick\.latest::after\{[^}]*border:1px dashed var\(--link\)[^}]*pointer-events:none/);
	assert.match(STYLE, /\.model-filter\{display:flex/);
	assert.match(STYLE, /\.model-filter \.segmented button\{[^}]*white-space:nowrap/);
	assert.match(STYLE, /\.pick \.caps\{margin-left:auto;justify-content:flex-end/);
	assert.doesNotMatch(STYLE, /\.pick \.caps\{[^}]*(max-width|flex-wrap)/);
});

test("设置页各卡片表头统一高度，维护按钮保留 44px 触控区", () => {
	assert.match(STYLE, /\.page\[data-page=settings\] :is\(\.card-head,\.row\)\{min-height:56px;padding-block:6px\}/);
	assert.match(STYLE, /\.link\.cleanup\{min-height:44px/);
});

test("概览任务模型名单行省略，跟随系统字号，档位和错误仍可换行", () => {
	assert.match(STYLE, /\.hero \.big\{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/);
	assert.match(STYLE, /@supports \(font:-apple-system-body\)[\s\S]*\.hero \.big\{font-size:\.88rem\}/);
	assert.match(STYLE, /\.hero \.eyebrow\{overflow-wrap:anywhere;white-space:normal/);
	assert.match(STYLE, /\.err\{[^}]*overflow-wrap:anywhere/);
});

test("设置列表截断长名称，选择器支持换行，保留动态字体及安全区", () => {
	assert.match(STYLE, /\.provider-group \.provider-account\{font-size:12px;font-weight:400;color:var\(--muted\)/);
	assert.match(STYLE, /\.provider \.l1\{white-space:nowrap;overflow:hidden;text-overflow:ellipsis/);
	assert.match(STYLE, /\.pick>\.grow[^{]*\{overflow-wrap:anywhere;white-space:normal/);
	assert.match(STYLE, /@supports \(font:-apple-system-body\)[\s\S]*font-size:max\(16px,1rem\)/);
	assert.match(STYLE, /\.mask\.center\{[^}]+safe-area-inset-top[^}]+safe-area-inset-bottom/);
	assert.match(STYLE, /\.provider-meta\{display:flex;align-items:center;flex-wrap:wrap/);
	assert.match(STYLE, /\.provider-meta \.badge\{margin-left:auto/);
	assert.match(STYLE, /\.provider-modes span\{white-space:nowrap/);
	assert.match(STYLE, /:is\(\.row\.provider-group,\.row\.provider,\.hero\) \.chip\{[^}]*var\(--thin\)/);
	assert.match(STYLE, /\.hero \.row\{[^}]*overflow-wrap:anywhere/);
	assert.match(STYLE, /\.hero \.badge\{[^}]*margin-left:0/);
	assert.doesNotMatch(STYLE, /\.connection\b/);
});

test("弹窗外层裁剪圆角，桌面列表滚动区与右边和底部保持间距", () => {
	assert.match(STYLE, /\.sheet\{display:flex;[^}]*overflow:hidden/);
	assert.match(STYLE, /\.sheet-body\{min-height:0;[^}]*overflow-x:hidden;overflow-y:auto/);
	assert.match(STYLE, /\.sheet-mask \.sheet-body\{margin:0 8px 16px 0;[^}]*scrollbar-width:thin/);
});

test("移动端模型页和弹窗共用固定外层，内容独立滚动", () => {
	assert.match(STYLE, /body:has\(\.page\[data-page=models\]\)\{position:fixed;inset:0\}/);
	assert.match(STYLE, /\.shell:has\(\.page\[data-page=models\]\)\{[^}]*height:100dvh;overflow-y:auto/);
	assert.match(STYLE, /body:has\(\.mask\.bottom\) \.shell\{overflow-y:hidden/);
	assert.match(STYLE, /\.mask\{position:fixed;inset:0;/);
	assert.match(STYLE, /\.mask\.bottom\{position:absolute\}/);
});

test("供应商弹窗保留触控高度及底部安全区", () => {
	assert.match(STYLE, /\.editor-mask \.row\{min-height:46px;padding-block:5px/);
	assert.match(STYLE, /\.editor-mask \.sheet-head \.link\{min-height:44px/);
	assert.match(STYLE, /\.editor-mask \.sheet\{[^}]*env\(safe-area-inset-top\)/);
	assert.match(STYLE, /\.editor-mask \.sheet-body\{[^}]*env\(safe-area-inset-bottom\)/);
});

test("按钮、输入框和接管开关提供足够的触控区域", () => {
	assert.match(STYLE, /\n\.btn\{[^}]*height:44px/);
	assert.match(STYLE, /\n\.row input,\.search\{[^}]*height:44px/);
	assert.match(STYLE, /\.btn\.small::after,\.link::after\{[^}]*inset:-6px/);
	assert.match(STYLE, /\.feature\{[^}]*width:50px;min-height:44px/);
	assert.match(STYLE, /\.feature:focus-visible\{[^}]*outline-offset:2px/);
});
