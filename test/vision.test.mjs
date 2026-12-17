import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { bytesToBase64 } from "../src/core/bytes.mjs";
import { searchAnswer, searchPreview } from "../src/siri/session.mjs";
import { SIRI_MODEL_ID, SIRI_VISION_MODEL_ID, buildSiriBody } from "../src/siri/siri.mjs";
import { DEFAULT_VISION_PROMPT, noVisionText, visionSummary } from "../src/features/vision.mjs";
import { isVisualSearch, parseSearchAnswer, readSearchPhoto, searchBody, searchLabels } from "../src/features/baidu.mjs";
import { fakeJpeg, fakePng, joinDeltas, parseFrames } from "./helpers.mjs";

test("内置视觉智能提示词：先说图里是什么、读出文字并翻译、简洁不套话不用 emoji、看不清如实说", () => {
	assert.match(DEFAULT_VISION_PROMPT, /先说明图里主要是什么/);
	assert.match(DEFAULT_VISION_PROMPT, /图里有文字就读出来/);
	assert.match(DEFAULT_VISION_PROMPT, /中文翻译/);
	assert.match(DEFAULT_VISION_PROMPT, /接着提问/);
	assert.match(DEFAULT_VISION_PROMPT, /不要寒暄/);
	assert.match(DEFAULT_VISION_PROMPT, /不要使用 emoji/);
	assert.match(DEFAULT_VISION_PROMPT, /不要编造/);
	assert.ok(DEFAULT_VISION_PROMPT.split("\n").every(line => line === line.trim() && line !== ""));
});

test("noVisionText：说明当前模型不能识图、给出两条出路（换模型 / 关掉视觉智能）", () => {
	const text = noVisionText({ label: "DeepSeek", model: "deepseek-v4-pro" });
	assert.deepEqual(text.split("\n"), [
		"当前的模型不能识图",
		"服务商：DeepSeek · deepseek-v4-pro",
		"请在「任务分配」中为识图选择支持图片输入的模型。",
		"也可以在设置面板的「概览」里关闭「识图」并保存，让千问处理「询问」，百度处理「搜索」。",
	]);
});

test("visionSummary：取回答的第一句话，去掉 Markdown 符号，最多 20 个字", () => {
	assert.equal(visionSummary("这是一包**利群（新版）**香烟，属于中国烟草行业的老字号。"), "这是一包利群（新版）香烟，属于中国烟草行");
	assert.equal(visionSummary("这是一只猫。它在晒太阳。"), "这是一只猫");
	assert.equal(visionSummary("看起来是一张路牌！上面写着：前方施工"), "看起来是一张路牌");
	assert.equal(visionSummary("What is this? A cat."), "What is this");
	assert.equal(visionSummary("# 标题行\n\n正文第一句。"), "标题行");
	assert.equal(visionSummary("\n\n  \n> 引用的一句话；后面的不要"), "引用的一句话");
	assert.equal(visionSummary("- 一只猫"), "一只猫", "列表的短横");
	assert.equal(visionSummary("---\n这是一只猫。"), "这是一只猫", "分割线整行去掉，取下一行");
	assert.equal(visionSummary("_斜体_的一句话"), "斜体的一句话");
	assert.equal(visionSummary("~~删除线~~的一句话"), "删除线的一句话");
	assert.equal(visionSummary("`代码`的一句话"), "代码的一句话");
	assert.equal(visionSummary("- **X-3.5** 12.5 mm。详细说明"), "X-3.5 12.5 mm");
	assert.equal(visionSummary("USB-C 3.2 Gen_2. More"), "USB-C 3.2 Gen_2");
	assert.equal(visionSummary("**"), "视觉智能", "去掉符号后什么都不剩，用默认标题");
	assert.equal(visionSummary(""), "视觉智能");
	assert.equal(visionSummary("字".repeat(50)), "字".repeat(20));
	assert.equal(Array.from(visionSummary("😀".repeat(30))).length, 20, "按字符数，不会把 emoji 切成两半");
});

test("百度搜图：识别名称和特征，详情保留分段，过长信息不截断放到卡片上", () => {
	const body = "## 外观\n银色机身。\n\n无法确认具体型号。";
	const answer = "**名称：** 联想 YOGA 笔记本电脑\r\n特征: 带独立数字键盘\r\n\r\n" + body;
	const labels = { title: "联想 YOGA 笔记本电脑", feature: "带独立数字键盘" };
	assert.deepEqual(parseSearchAnswer(answer), { ...labels, body });
	assert.deepEqual(searchLabels(answer), labels);
	const long = "很长的型号".repeat(6);
	const verbose = `名称：${long}\n特征：${long}的外观\n\n详情`;
	assert.deepEqual(searchLabels(verbose), { title: "识图结果", feature: "查看完整识别结果" });
	assert.equal(parseSearchAnswer(verbose).title, long);
	assert.equal(searchLabels("名称：橘猫\n特征：橘猫\n\n详情").feature, "查看完整识别结果");
	assert.equal(searchLabels("名称：USB-C\n特征：usb-c 。\n\n详情").feature, "查看完整识别结果");
	assert.deepEqual(searchLabels("**名称：X-3.5**\n特征：X-3.5，厚 12.5 mm\n\n详情"), { title: "X-3.5", feature: "厚 12.5 mm" });
});

test("视觉搜索表单只接收单个有效的 JPEG，拒绝非法编码、截断、超限和其他 MIME", () => {
	const headers = { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8", "User-Agent": "SearchPartnerInferenceProvider/1.0" };
	assert.ok(isVisualSearch({ method: "POST", headers }));
	assert.equal(isVisualSearch({ method: "GET", headers }), false);
	assert.equal(isVisualSearch({ method: "POST", headers: { "User-Agent": "SearchPartnerInferenceProvider/" } }), false);
	const jpeg = fakeJpeg(39, 51);
	const data = bytesToBase64(jpeg);
	const form = "image=" + encodeURIComponent(data);
	assert.deepEqual(readSearchPhoto({ headers, body: form }), { width: 39, height: 51, part: { type: "image", mime: "image/jpeg", data } });
	assert.equal(readSearchPhoto({ headers: { "Content-Type": "image/jpeg" }, body: form }), null);
	for (const body of [
		null, 1, "", "image=", "image=%", "image=%00", "image=AA==", "image=" + bytesToBase64(fakePng(39, 51)),
		"image=" + bytesToBase64(jpeg.subarray(0, -2)), form + "&x=1", form + "&" + form,
		"image=" + "A".repeat(2_400_004), "image=" + "%41".repeat(1_400_000),
	]) assert.equal(readSearchPhoto({ headers, body }), null);
});

test("视觉搜索名称、特征、详情和缩略图都来自当次结果，相同尺寸与时间也不串图", t => {
	surge.reset();
	t.mock.method(Date, "now", () => 1_800_000_000_000);
	const ids = new Set();
	const rows = ["A-1.2", "B-3.4"].map((name, index) => {
		const bytes = fakeJpeg(39, 51);
		bytes[7] += index;
		const data = bytesToBase64(bytes);
		const text = `名称：${name}\n特征：厚 12.5 mm\n\n${name} 详情`;
		const { result } = JSON.parse(searchBody({ width: 39, height: 51, part: { data } }, text));
		const [guess] = result.guessword_res;
		const [item] = result.res_data.res_items;
		assert.deepEqual([item.title, guess.word, item.width, item.height], [name, "厚 12.5 mm", 39, 51]);
		assert.equal(guess.img_url, item.thumburl);
		assert.equal(guess.word_search_url, item.detail_page);
		const preview = item.thumburl.split("/").pop().slice(0, -4);
		const id = item.detail_page.split("/").pop();
		ids.add(id);
		ids.add(preview);
		return { id, preview, text, data };
	});
	assert.equal(ids.size, 4);
	for (const { id, preview, text, data } of rows) {
		assert.equal(searchAnswer(id), text);
		assert.equal(searchPreview(preview), data);
		assert.equal(searchAnswer(preview), undefined);
		assert.equal(searchPreview(id), undefined);
	}
});

test("百度搜图：普通回答保留全文，选择完整短语，不拆型号，不重复标题", () => {
	for (const [answer, title, feature] of [
		["一台银色联想 YOGA 笔记本电脑，带数字小键盘和较大的触控板，正放在支架上使用。", "一台银色联想 YOGA 笔记本电脑", "带数字小键盘和较大的触控板"],
		["桌面上有一台联想 YOGA 笔记本电脑、一瓶水和一个鼠标。", "桌面上有一台联想 YOGA 笔记本电脑", "一瓶水和一个鼠标"],
		["这是一个黑色落地式晾衣架，上面挂着几个衣架。", "这是一个黑色落地式晾衣架", "上面挂着几个衣架"],
		["一只黑白配色的低帮休闲鞋，侧面有三条白色纹饰。", "一只黑白配色的低帮休闲鞋", "侧面有三条白色纹饰"],
		["**X-3.5**，配备 USB-C 接口。", "X-3.5", "配备 USB-C 接口"],
		["名称：橘猫\n特征：短毛", "橘猫", "查看完整识别结果"],
		["请求失败\n请检查配置", "请求失败", "查看完整识别结果"],
	]) {
		assert.deepEqual(parseSearchAnswer(answer), { title: "", feature: "", body: answer });
		assert.deepEqual(searchLabels(answer), { title, feature });
	}
});

test("响应结束时的 model：视觉智能是 qwenapp-apple-vqa-siri，开头那条仍是 qwenapp-apple-tqa（和真实响应一样）；默认不变", () => {
	const frames = parseFrames(buildSiriBody({ text: "这是一只猫", continueUrl: "https://x.test", summary: "猫", model: SIRI_VISION_MODEL_ID }));
	assert.equal(SIRI_VISION_MODEL_ID, "qwenapp-apple-vqa-siri");
	assert.equal(frames.find(f => f.event === "session.response.created").data["session.response.created"].model, SIRI_MODEL_ID);
	assert.equal(frames.at(-1).data["session.response.done"].model, SIRI_VISION_MODEL_ID);
	assert.deepEqual(joinDeltas(frames).json, { content: "这是一只猫", suggestions: ["", "", ""], summary: "猫" }, "JSON 的格式和 Siri 对话一样");

	const plain = parseFrames(buildSiriBody({ text: "你好", continueUrl: "https://x.test", summary: "标题" }));
	assert.equal(plain.at(-1).data["session.response.done"].model, SIRI_MODEL_ID);
});
