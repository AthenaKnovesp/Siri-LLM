import { fieldName, idsOf, formatInfo, protocolForURL, canLogin, keyName, modelName, speedField, providerList, labelConfigs } from "./providers.mjs";
import { CHECKS, TASKS, checkTask, confirmation, taskId } from "./tasks.mjs";
import { diagnosticRows, groupSummary, modeDiagnostics, modeLabel } from "./diagnostics.mjs";

/**
 * 设置面板的网页端程序。它在手机的浏览器里运行，不在 Surge 里运行。
 *
 * 页面内联本目录的打包结果，启动参数 boot 由页面提供。
 * 界面一律用 textContent / 文本节点生成（见 h），不用 innerHTML：
 * 供应商返回的模型名、错误说明、模型的回答都是外面来的文字，不能当成网页代码。
 *
 * 手机上底部是标签栏，宽屏上左边是侧栏。四个页面为概览、模型、提示词、设置。
 * 只画当前这个页面的卡片；换页面不会丢失已经填的内容（它们都在 draft 里）。
 * 数据流：打开页面 → api("state") 取回当前设置 → 用户的修改先存进 draft（草稿）→
 * 「测试」「选择模型」把草稿一起交给 Surge 试用 → 点「保存」才真正写入。
 *
 * @param {{token:string,app?:string}} boot 页面启动时由服务端传入的信息（访问令牌；运行在哪个代理工具里，没传就当 Surge）
 */
function mount(boot) {
	"use strict";

	const SEP = " · ";
	const SVG_NS = "http://www.w3.org/2000/svg";
	const app = document.getElementById("app");
	const layer = document.getElementById("layer");
	const tool = boot.app || "Surge";
	const source = {
		Surge: { name: "模块参数", reset: "改用 Surge 模块参数里填的值" },
		Loon: { name: "插件参数", reset: "改用 Loon 插件参数里填的值" },
		Stash: { name: "覆写参数", reset: "改用 Stash 覆写参数里填的值" },
	}[tool] || { name: "默认值", reset: "恢复成默认值" };

	let view = null;
	/** 改过但还没保存的项：名称 → 文字。密钥项为空字符串表示「要清除」 */
	let draft = {};
	let saving = false;
	let revision = 0;
	let editingId = "";
	let tested = [];
	let toolProviders = [];
	let visionProviders = [], imageProviders = {}, declaredImages = {}, addresses = {}, providerGroups = {}, toolIssues = {}, targets;
	let imageOnlyPattern;
	let modeInfo = null;
	let modeRequest = null;
	let catalogBusy = false;
	let statusRevision = 0;
	let diagnosticRequest, backend;
	let toastTimer = 0;
	const ui = { page: "overview", open: { tasks: true }, promptMode: {}, testResult: null, testBusy: false, checks: {}, checking: "", balanceBusy: false, sheet: null };

	const LIVE = new Set(["value", "disabled", "selected"]);

	/** 字符串只作为文本节点插入。LIVE 中的属性直接写到 DOM 对象。 */
	const h = (tag, props, ...kids) => {
		const node = document.createElement(tag);
		if (tag === "button") node.setAttribute("type", "button");
		for (const [name, value] of Object.entries(props || {})) {
			if (value === undefined || value === null || value === false) continue;
			if (name === "class") node.className = value;
			else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
			else if (LIVE.has(name)) node[name] = value;
			else node.setAttribute(name, value === true ? "" : String(value));
		}
		node.append(...kids.flat(Infinity).filter(kid => kid !== undefined && kid !== null && kid !== false));
		return node;
	};

	/** CSP 不允许内联样式。 */
	const svg = (tag, attrs, ...kids) => {
		const node = document.createElementNS(SVG_NS, tag);
		for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
		node.append(...kids);
		return node;
	};

	const icon = (name, size = 20) =>
		svg("svg", { width: size, height: size, "aria-hidden": "true", class: "ic" }, svg("use", { href: "#ic-" + name }));

	const meter = (percent, tone) =>
		svg("svg", { width: "100%", height: 6, class: "meter", role: "img", "aria-label": "成功率 " + percent + "%" }, svg("rect", { class: "track", width: "100%", height: 6, rx: 3 }), svg("rect", { class: "fill " + tone, width: percent + "%", height: 6, rx: 3 }));

	/** 调用本地接口，失败时返回 { ok: false, error }。 */
	const api = async (action, body) => {
		try {
			// 保存过的地址不会回传页面。只改密钥时，不能把它提交给其他页面刚换过的地址。
			if (boundKeys(body?.set || body?.values).length) body = { ...body, testRevision: view.testRevision };
			const response = await fetch("api/" + action, {
				method: "POST",
				mode: "same-origin",
				referrerPolicy: "origin",
				redirect: "error",
				credentials: "omit",
				cache: "no-store",
				headers: { "Content-Type": "application/json", "X-Siri-Token": boot.token },
				body: JSON.stringify(body || {}),
			});
			const data = await response.json().catch(() => ({ ok: false, error: "返回的内容看不懂。" }));
			if (response.status === 401) {
				expire();
				return { ok: false, error: data.error || "链接已过期。" };
			}
			return data;
		} catch {
			return { ok: false, error: "连不上 " + tool + "。请确认 " + tool + " 正在运行。" };
		}
	};

	// ---------- 数据 ----------

	const saved = name => view.values[name] ?? "";
	const changes = () => Object.keys(draft).length;
	const val = name => (Object.hasOwn(draft, name) ? draft[name] : saved(name));
	const isSecret = name => Object.hasOwn(view.secrets, name) || (name.startsWith("Custom_") && name.endsWith("_Key"));
	const providers = read => providerList(view, read);
	const missingItem = raw => ({ id: raw, label: "已删除的供应商", arg: "Missing_", model: "", missing: true, image: null });
	const pickProvider = (read, name) => providers(read).find(item => item.id === read(name)) || (read(name).startsWith("custom:") ? missingItem(read(name)) : null);
	const provider = () => pickProvider(val, "Provider") || view.providers[0];
	const editor = () => providers(val).find(item => item.id === editingId) || provider();
	const manualImage = p => {
		const model = val(modelName(p)).trim();
		return p.image && !imageOnlyPattern.test(model) && declaredImages[p.id] !== model ? model : "";
	};
	const drawEnabled = p => !!val(p.arg + "DrawModel") && val(p.arg + "DrawModel") === manualImage(p);
	const imageOnly = p => {
		const model = val(modelName(p)).trim();
		return !!(p.image || p.oauth) && (imageOnlyPattern.test(model) || imageProviders[p.id]?.only && imageProviders[p.id].model === model);
	};
	const drawOnlyTest = p => imageOnly(p) && !manualImage(p) && !imageProviders[p.id]?.dual;
	const keyOptional = item => item.relay || (item.custom && !item.builtin);
	function boundKeys(fields) {
		if (!fields || !Object.keys(fields).some(name => name.endsWith("Key") && fields[name])) return [];
		return providers(name => fields[name] ?? saved(name)).filter(p => keyOptional(p) && fields[keyName(p)] && !fields[p.arg + "URL"]);
	}
	const seconds = ms => (ms / 1000).toFixed(1) + " 秒";
	const featureOn = id => val(featureById(id).arg) !== "0";
	const featureById = id => view.features.find(item => item.id === id);

	// 输入时清掉旧预览，结束后再读取本地缓存。
	const shared = ["Timeout", "MaxTokens", "Policy"];
	const affectsModes = name => name === "EnableChat" || shared.includes(name) || /(?:Provider|Model|Format|Profile|URL|Headers|UserAgent|Key|Body|TokensField|Effort|Speed|AuthType|AccountId|Vision)$/.test(name);
	const previewOnChange = name => affectsModes(name) ? () => loadModes() : null;

	/** 改回原值就取消修改。密钥留空表示不动，null 表示清除。 */
	const edit = (name, value) => {
		if (isSecret(name) ? value === "" && ui.before?.[name] !== "" : value === saved(name)) delete draft[name];
		else draft[name] = value ?? "";
		revision++;
		const modelChanged = !!ui.before && /Model$|Effort$|Speed$/.test(name);
		let updateTasks = modelChanged || Object.keys(ui.checks).length > 0;
		const updateTest = ui.testResult || ui.modelIssue || (ui.before && affectsModes(name));
		if (affectsModes(name)) {
			targets = null;
			toolIssues = {};
			modeRequest = null;
			if (shared.includes(name)) tested = [];
			else if (tested.includes(editingId) && name.startsWith(editor().arg) && !name.endsWith("ImageModel")) {
				tested = tested.filter(id => id !== editingId);
				updateTasks = true;
			}
			modeInfo = null;
			renderOne("modes");
		}
		if (updateTasks) {
			ui.checks = {};
			renderOne("tasks");
		}
		if (updateTest) {
			ui.modelIssue = ui.testResult = null;
			renderOne("test");
		}
		syncBar();
	};

	// ---------- 通用小部件 ----------

	const div = (cls, ...kids) => h("div", { class: cls }, ...kids);
	const paragraph = (cls, text) => h("p", { class: cls }, text);
	const label = text => h("span", { class: "label" }, text);
	const grow = (...kids) => div("grow", ...kids);
	const foot = text => paragraph("foot", text);
	const row = (...kids) => div("row", ...kids);
	const list = rows => div("list", rows.filter(Boolean));
	const staticRow = (title, value, tone) => row(label(title), h("span", { class: "value " + (tone || "") }, value));
	const wait = text => div("row wait", h("span", { class: "spin" }), text);
	const badge = (text, tone) => h("span", { class: "badge " + (tone || "") }, text);
	const linkButton = (text, onclick) => h("button", { class: "link", onclick }, text);
	const sheetHead = (title, actions) => h("div", {
		class: "sheet-head",
		onclick: () => {
			if (document.activeElement?.tagName === "INPUT") document.activeElement.blur();
		},
	}, h("strong", {}, title), actions);

	const button = ({ text, onclick, primary, danger, disabled, busy, glyph }) =>
		h("button", {
			class: "btn" + (primary ? " primary" : "") + (danger ? " danger" : ""),
			disabled: Boolean(disabled || busy), onclick,
		}, busy ? h("span", { class: "spin" }) : glyph ? icon(glyph, 16) : null, text);

	const actionRow = (...buttons) => div("row actions", ...buttons);

	const card = ({ title, hint, action }, ...body) => h("section", { class: "card" }, title ? div("card-head", grow(h("h2", {}, title), hint ? paragraph("hint", hint) : null), action || null) : null, ...body);

	const textRow = ({ title, name, value = val(name), placeholder, numeric, after, onedit, disabled }) => {
		const input = h("input", {
			"aria-label": title,
			type: isSecret(name) ? "password" : "text",
			disabled,
			value,
			placeholder,
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			inputmode: numeric ? "numeric" : null,
			enterkeyhint: "done",
			onchange: previewOnChange(name),
			oninput: () => {
				if (disabled) return;
				edit(name, input.value);
				onedit?.(input.value);
			},
		});
		return row(h("span", { class: "label", onclick: () => input.focus() }, title), input, after);
	};

	const choicesOf = labels => Object.entries(labels).map(([value, label]) => ({ value, label }));

	const selectRow = ({ title, name, options, fallback, intercept, current, display, inline }) => {
		const original = current ?? (val(name) || fallback || "");
		// 旧任务可保留原绑定的显示名，但下拉选项只提供已验证配置。
		const choices = display || options.some(option => option.value === original) ? options : [...options, { value: original, label: original }];
		const caption = (label, supplier) => supplier
			? [h("span", { class: "option-model" }, label), h("span", { class: "option-provider" }, SEP + supplier)]
			: label;
		const choice = value => choices.find(option => option.value === value);
		const selected = choice(original);
		const shown = h("span", { class: "value" }, caption(display || selected.label, selected?.supplier));
		const select = h(
			"select",
			{
				"aria-label": title, disabled: !choices.length,
				onchange: () => {
					// 操作项不改变当前选择。
					if (intercept?.(select.value)) {
						select.value = original;
						return;
					}
					shown.textContent = choice(select.value).label;
					edit(name, select.value);
					if (affectsModes(name)) loadModes();
				},
			},
			choices.map(option => h("option", { value: option.value, selected: option.value === original, disabled: option.disabled }, caption(option.label, option.supplier))),
		);
		if (display) select.value = original;
		return h("label", { class: "row chevron" }, !inline && label(title), shown, select);
	};

	const segmented = (options, current, onpick) =>
		h(
			"div",
			{ class: "segmented", role: "group" },
			options.map(option => h("button", { value: option.value, "aria-pressed": String(option.value === current), onclick: () => onpick(option.value) }, option.label)),
		);

	const viewImage = result => h("button", {
		class: "link view-image", "aria-label": "查看图片", title: "查看图片", "aria-haspopup": "dialog",
		onclick: event => {
			const body = openSheet("绘图预览", event.currentTarget);
			body.append(h("img", { class: "preview-image", src: "data:" + result.mime + ";base64," + result.b64, alt: "测试画出的图片" }));
		},
	}, icon("eye", 20));

	const resultRow = ({ ok, meta, body, action, details }) => {
		const title = h("span", { class: "meta" }, meta);
		const heading = action ? div("result-head", title, action) : title;
		return div("row block result " + (ok ? "good" : "bad"),
			details ? h("details", {}, h("summary", {}, heading, h("span", {}, "详情"), icon("chevron", 16)), details) : heading,
			body && div("reply", body));
	};

	// 弹层可能叠在编辑器或另一张弹层上。即使列表重绘导致失焦，也只操作最上层。
	document.addEventListener?.("keydown", event => {
		if (event.isComposing || event.key !== "Tab" && event.key !== "Escape") return;
		const mask = Array.from(document.querySelectorAll(".mask")).at(-1);
		if (!mask) return;
		event.preventDefault();
		if (event.key === "Escape") return mask.querySelector("button").click();
		const controls = Array.from(mask.querySelectorAll("button:enabled,input:enabled,select:enabled,summary,a[href]"));
		const index = controls.indexOf(document.activeElement);
		const next = index === -1 ? 0 : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
		controls[next].focus();
	}, true);

	const ask = (title, message, options) =>
		new Promise(resolve => {
			const trigger = document.activeElement;
			const { confirm, danger } = { confirm: "确定", danger: false, ...options };
			const finish = answer => {
				mask.remove();
				trigger?.focus({ preventScroll: true });
				resolve(answer);
			};
			const mask = h(
				"div",
				{
					class: "mask center",
					onclick: event => {
						if (event.target === mask) finish(false);
					},
				},
				h("div", { class: "dialog", role: "alertdialog", "aria-modal": "true", "aria-label": title }, h("h3", {}, title), h("p", {}, message), div("actions", button({ text: "取消", onclick: () => finish(false) }), button({ text: confirm, primary: !danger, danger, onclick: () => finish(true) }))),
			);
			layer.append(mask);
			mask.querySelector("button").focus();
		});

	// ---------- 概览页 ----------

	const FEATURE_ICON = { chat: "message", compose: "pen", vision: "eye", account: "user" };

	const testResultRow = (result, tools = false) => {
		const title = tools ? "绘图工具调用" + (result.ok ? "通过" : "未通过") :
			result.metrics?.storage === "test" && result.ok ? "连接正常，测试资格未保存" : result.pending ? "连接正常，档位未确认" : result.ok ? (result.draft ? "测试通过，保存后生效" : "测试通过") : (result.draft ? "草稿测试失败" : "失败");
		const meta = result.ms === undefined ? title : title + SEP + seconds(result.ms);
		const model = [result.label, result.model].filter(Boolean).join(SEP);
		const details = (model || result.metrics || result.reply) && [
			model && paragraph("hint", model),
			result.ok && result.reply && div("reply", result.reply),
			result.metrics && paragraph("hint", modeDiagnostics(result.metrics)),
		];
		return resultRow({ ok: result.ok, meta, body: result.error || result.pending, details });
	};

	const brandChip = (p, name) => h("span", { class: "chip", role: name && "img", "aria-label": name }, icon(p.builtin || (p.custom ? "relay" : p.id)));
	// 绘图单独选模型，接管开关与对话共用。
	const taskEnabled = prefix => featureOn(prefix === "Image" ? "chat" : taskId(prefix));
	const testTasks = () => Object.keys(TASKS).filter(t => taskEnabled(t) && (t !== "Image" || val("ImageProvider"))).map(taskId);
	const switchButton = (id, name, on, onclick) => h("button", {
		role: "switch", class: "feature feature-" + id, "aria-label": name, "aria-checked": String(on), onclick,
	}, h("span", { class: "switch", "aria-hidden": "true" }, h("span", { class: "knob" })));
	const featureSwitch = id => {
		const item = featureById(id);
		return switchButton(id, item.name, featureOn(id), () => {
			edit(item.arg, featureOn(id) ? "0" : "1");
			if (id === "chat") loadModes();
			renderOne("hero");
			chrome.page.querySelector(".feature-" + id).focus({ preventScroll: true });
		});
	};
	const modeSummary = (effort, speed) => h("p", { class: "eyebrow provider-modes" },
		h("span", {}, "思考 " + modeLabel(effort)), SEP, h("span", {}, "响应 " + modeLabel(speed)));
	const taskRow = ([prefix, title]) => {
		const image = prefix === "Image";
		const id = taskId(prefix);
		const control = !image && featureSwitch(id);
		const inactive = (text, tone = "") => row(label(title), h("span", { class: "value " + tone }, text), control);
		if (!taskEnabled(prefix)) return inactive(image ? "跟随对话" : id === "vision" ? "由千问和百度处理" : "由千问处理");
		const task = prefix || "Chat";
		const info = image ? view.config.image : view.modes[task.toLowerCase()];
		if (!info) return inactive("未启用");
		const key = prefix + "Provider";
		const p = pickProvider(saved, saved(key) ? key : "Provider");
		if (!info.ok || !p) return inactive("未配置", "bad");
		const mode = info.preview;
		const note = mode && modeSummary(mode.effort, mode.speed);
		const result = !changes() && ui.checks[id];
		let status;
		if (ui.checking === id && !changes()) status = badge("检测中");
		else if (result?.ok === false) status = badge("未通过", "bad");
		else if (result?.ok) status = badge("测试通过", "good");
		return row(label(title), brandChip(p, p.brand), grow(paragraph("big", info.model),
			(note || status) && div("provider-meta", note, status)), image && result?.ok && viewImage(result), control);
	};

	const heroCard = () => {
		const { status } = view;
		const rows = [];
		if (status.balanceSupported) {
			rows.push(row(label("余额"), h("span", { class: "value" }, ui.balanceBusy ? "查询中……" : status.balance || "查不到"), linkButton("刷新", () => refreshBalance(true))));
			const info = status.balanceInfo;
			if (info && !ui.balanceBusy) {
				const state = { fresh: "刚刚更新", cached: "使用缓存", stale: "上次余额", error: "查询失败", empty: "尚未查询" };
				const note = info.failed && status.balance ? "刷新失败，显示上次余额" : state[info.status];
				rows.push(staticRow("余额状态", [note, info.when].filter(Boolean).join(SEP), info.failed ? "bad" : "muted"));
			}
		}
		const tasks = testTasks();
		const latest = ui.checks.summary;
		const lastTest = div("last-test",
			latest && [label("最近测试"), h("span", { class: "value " + (latest.testOk ? "good" : "bad") }, latest.test)],
			tasks.includes("draw") && paragraph("hint", "含实际绘图，可能收费"));
		const test = button({ text: "测试连接", primary: true, glyph: "play", busy: !!ui.checking, disabled: ui.testBusy || !tasks.length,
			onclick: () => runCheck(tasks, true) });
		return card(
			{ title: "任务模型", action: linkButton("模型设置", () => go("models")) },
			div("list hero", Object.entries(TASKS).map(taskRow)),
			row(label("设置页账号名"), h("span", { class: "value" }, featureOn("account") ? "自定义格式" : "显示千问原账号"), featureSwitch("account")),
			rows.length > 0 && list(rows),
			row(test, lastTest),
		);
	};

	const tile = (name, value, note, extra) => div("tile", paragraph("k", name), paragraph("v", value), extra || null, paragraph("s", note));

	const statsCard = () => {
		const { stats, status } = view;
		const rate = stats.rate;
		return card(
			{ title: "统计数据" },
			h(
				"div",
				{ class: "stats" },
				tile("成功率", rate === null ? "—" : rate + "%", stats.total ? "成功 " + stats.ok + " 次" + SEP + "失败 " + stats.fail + " 次" : "还没有请求", rate === null ? null : meter(rate, rate >= 90 ? "good" : rate >= 60 ? "warn" : "bad")),
				tile("请求", String(stats.total), "已放行 " + stats.passed + " 次"),
				tile("余额", status.balance || "—", status.balanceSupported ? "在上面可以刷新" : "这家供应商查不了"),
				tile("平均耗时", stats.average || "—", "最近成功的请求"),
			),
		);
	};

	const logRow = ({ pass, ok, feature, baidu, kind, when, seconds, chars, label, model, metrics }) => {
		const image = kind === "image";
		const name = baidu ? "百度搜图" : (featureById(feature)?.name || feature) + (image ? SEP + "绘图" : "");
		const title = div("log-title", h("span", { class: "l1" }, name), model && SEP + model);
		const meta = pass ? [when, baidu ? "原样交给百度" : "原样交给千问"] : [when, seconds, chars && chars + " 字"];
		const heading = [
			grow(title, paragraph("l2", meta.filter(Boolean).join(SEP))),
			pass ? badge("放行", "muted") : ok ? badge("成功", "good") : badge("失败", "bad"),
		];
		return div("row block log",
			!pass && metrics ? h("details", {},
				h("summary", { class: "check-head" }, heading, icon("chevron", 16)),
				paragraph("hint check-body", [label, modeDiagnostics(metrics, image)].filter(Boolean).join("\n")),
			) : div("check-head", heading),
		);
	};

	const historyCard = () => {
		const items = view.history.slice(0, 8);
		return card(
			{ title: "最近请求", action: items.length ? linkButton("清除", () => clearData("stats")) : null },
			items.length ? list(items.map(logRow)) : div("empty", paragraph("t", "还没有请求"), h("p", {}, "用 Siri、写作工具或视觉智能问一次，这里就会有记录。")),
		);
	};

	// ---------- 模型页 ----------

	const disclosure = (cls, open, toggle, ...kids) =>
		h("div", {
			class: cls, role: "button", tabindex: "0", "aria-expanded": String(open), onclick: toggle,
			onkeydown: event => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				const slot = event.currentTarget.closest?.(".slot");
				toggle();
				slot?.querySelector(".card-head")?.focus({ preventScroll: true });
			},
		}, kids, h("span", { class: "chev" }, icon("chevron", 18)));

	const option = item => ({ value: item.id, label: item.label });
	const configured = p => p.custom || p.oauth || addresses[p.id] && draft[p.arg + "URL"] !== "" || val(p.arg + "URL") || val(keyName(p)) ||
		(!Object.hasOwn(draft, keyName(p)) && view.secrets[keyName(p)]) || val(modelName(p)) && val(modelName(p)) !== p.model || val(p.arg + "Effort") || val(p.arg + "Speed");
	const modelTitle = p => val(modelName(p)).trim() || !p.oauth && p.model || p.brand;
	const autoName = p => {
		const modes = imageOnly(p) ? [] : ["Effort", speedField(p)].map(k => val(p.arg + k)).filter(v => v && v !== "original").map(modeLabel);
		return [modelTitle(p), ...modes].join(SEP);
	};
	const configs = () => labelConfigs(providers(val).filter(configured), autoName);

	function finishEditor(cancel) {
		ui.template = null;
		if (ui.connection && !cancel) {
			const source = editor();
			for (const field of ["URL", "Key"]) {
				const name = source.arg + field;
				if (draft[name] === ui.before[name]) continue;
				for (const p of ui.group.models) {
					if (draft[name] === undefined) delete draft[p.arg + field];
					else draft[p.arg + field] = draft[name];
					if (draft[p.arg + "URL"] && draft[keyName(p)]) delete draft[p.arg + "From"];
				}
				tested = tested.filter(id => !ui.group.models.some(p => p.id === id));
			}
			syncBar();
		}
		ui.connection = false;
		if (cancel) {
			draft = ui.before;
			editingId = editor().id;
			revision++;
			targets = !changes() && view.targets;
			ui.testResult = null;
			syncBar();
		}
		ui.before = null;
		renderPage();
		if (cancel && ui.group) showModels(ui.group);
		if (cancel || changes()) loadModes();
	}

	function switchEditor(id, adding = false, group, connection = false) {
		ui.manualProtocol = false;
		ui.connection = connection;
		ui.group = group;
		ui.adding = adding;
		ui.before ??= { ...draft };
		if (id === editingId) renderOne("model");
		else {
			editingId = id;
			revision++;
			modeInfo = ui.testResult = null;
			renderPage();
			loadModes();
		}
		slots.get("model").querySelector(".editor-mask").querySelector("button").focus({ preventScroll: true });
	}

	const compareNames = (a, b) => a < b ? -1 : a > b ? 1 : 0;
	const byLabel = (a, b) => compareNames(a.label, b.label);
	const selectedMode = (item, suffix) => val(item.arg + suffix) || "original";
	// 本次任务详情按型号汇总。独立绘图型号不能算作同一连接下的对话型号。
	const modelChecks = item => Object.keys(TASKS).filter(prefix => {
		const result = ui.checks[taskId(prefix)];
		return result && !result.providerRetested && (val(prefix + "Provider") || val("Provider")) === item.id &&
			(prefix !== "Image" || result.model === modelTitle(item));
	});
	const modelBadge = item => {
		const tasks = modelChecks(item);
		if (ui.testResult?.id === item.id && !ui.testResult.ok) return badge("未通过", "bad");
		if (!tasks.length) return tested.includes(item.id) && badge(imageOnly(item) ? "绘图通过" : "对话通过", "good");
		const passed = tasks.filter(t => ui.checks[taskId(t)].ok).length;
		const text = tasks.length === 1 ? TASKS[tasks[0]] + (passed ? "通过" : "未通过") : " " + passed + "/" + tasks.length + " 通过";
		return badge("本次" + text, passed === tasks.length ? "good" : "bad");
	};
	const providerInfo = p => {
		const title = modelTitle(p) + (p.suffix || "");
		const modes = imageOnly(p) ? "仅绘图" : modeSummary(selectedMode(p, "Effort"), selectedMode(p, speedField(p)));
		return grow(paragraph("l1", title),
			div("l2 provider-meta", modes, modelBadge(p) || badge("未测试")));
	};
	function showModels(group) {
		ui.sheet = group;
		const open = (p, connection = false) => {
			closeSheet();
			if (connection && p.oauth) return manageAccounts();
			switchEditor(p.id, false, group, connection);
		};
		const rows = group.models.map(p => div("provider-item",
			h("button", { class: "row provider", "data-id": p.id, "aria-current": p.id === editingId ? "true" : null, onclick: () => open(p) },
				providerInfo(p), icon("chevron", 16)),
			h("button", { class: "delete-provider", "aria-label": "删除" + p.label, title: "删除", onclick: () => removeModels([p]) }, icon("trash", 18))));
		openSheet(group.label, null, [
			linkButton("编辑", () => open(group.models.find(p => !val(p.arg + "From")) || group.models[0], true)),
			h("button", { class: "link cleanup", "aria-label": "删除供应商", onclick: () => removeModels(group.models, group) }, "删除"),
			linkButton("添加模型", () => addModel(group)),
		], "关闭").append(list(rows));
	}

	const modelCard = () => {
		const groups = new Map();
		let editingGroup;
		for (const p of configs().sort(byLabel)) {
			const label = p.brand;
			const source = providerGroups[p.id] ? p.id : val(p.arg + "From") || p.id;
			const connection = providerGroups[source];
			const key = JSON.stringify([!!p.relay, label, p.oauth ? val(p.arg + "AccountId") : connection || [val(p.arg + "URL"), val(keyName(p))]]);
			const account = p.oauth ? p.account?.label || "未登录" : addresses[source] || connection && "API Key" + SEP + connection.slice(0, 6);
			if (!groups.has(key)) groups.set(key, { label, account, models: [] });
			groups.get(key).models.push(p);
			if (p.id === editingId) editingGroup = groups.get(key);
		}
		const rows = [...groups.values()].sort(byLabel).map(group => h("button", {
			class: "row provider-group", "aria-current": group.models.some(p => p.id === editingId) ? "true" : null,
			onclick: () => showModels(group),
		}, brandChip(group.models[0]), grow(paragraph("l1", group.label), group.account && paragraph("l2 provider-account", group.account)),
		badge(group.models.length + " 个模型"), icon("chevron", 16)));
		return card({ title: "模型供应商", action: linkButton("添加供应商", openTemplates) },
			rows.length ? list(rows) : paragraph("empty", "暂无供应商配置"), ui.before && editorDialog(editingGroup));
	};

	const picker = () => selectRow({
		title: "供应商", current: editingId, display: editor().label,
		options: [...providers(val).map((item, i, items) => {
			const entry = option(item);
			if (ui.adding && items.some(p => p !== item && p.brand === item.brand)) {
				entry.label += SEP + (item.id === editingId ? "新增" : modelTitle(item));
			}
			return entry;
		}), { value: "__add__", label: "+ 添加供应商……" }],
		intercept: value => {
			if (value === "__add__") openTemplates();
			else {
				dropEmptyTemplate();
				switchEditor(value);
			}
			return true;
		},
	});

	// 地址正在输入时可能还不完整。已存凭据的来源由后端再次核对。
	const origin = url => {
		try {
			return new URL(url).origin;
		} catch {
			return "";
		}
	};

	function protocolRow() {
		const item = editor();
		const models = ui.connection ? ui.group.models : [item];
		const mixed = models.some(p => (val(p.arg + "Format") || "openai") !== item.format);
		const options = view.formats.map(format => format.id === "anthropic" ? { value: format.id, label: "Anthropic 兼容" } : option(format));
		if (mixed) options.unshift({ value: "", label: "多种协议，选择后统一", disabled: true });
		return selectRow({
			title: "调用协议", current: mixed ? "" : item.format, options,
			intercept: format => {
				if (!format) return true;
				ui.manualProtocol = true;
				for (const p of models) edit(p.arg + "Format", format);
				renderOne("model");
				loadModes();
				return true;
			},
		});
	}

	function credentialRows(item, group) {
		const key = keyName(item);
		const url = item.arg + "URL";
		const source = val(item.arg + "From");
		const owner = source && providers(saved).find(p => p.id === source);
		const savedKey = owner ? keyName(owner) : key;
		const hint = view.secrets[savedKey] ? "已填写" : keyOptional(item) ? "没有可以留空" : "必填";
		const currentOrigin = () => origin(val(url)) || addresses[item.id];
		let bound = currentOrigin();
		const secret = textRow({
			title: "密钥", name: key, value: draft[key] || "",
			placeholder: draft[key] === "" ? "保存后会清除" : hint,
			onedit: () => { bound = currentOrigin(); },
		});
		if (!keyOptional(item)) return [secret];

		const input = secret.querySelector("input");
		const warning = h("p", { class: "err row", role: "status" });
		const update = value => {
			const masked = addresses[item.id];
			const next = origin(value) || masked;
			if (bound && bound !== next && draft[key]) {
				input.value = "";
				edit(key, "");
			}
			if (view.secrets[savedKey] && draft[key] !== "") input.setAttribute("placeholder", next === masked ? "已填写" : "地址已变更，请重新填写");
			warning.textContent = /^http:\/\//i.test((value || masked || "").trim()) ? "HTTP 明文传输可能泄露密钥和对话，建议使用 HTTPS。" : "";
		};
		const auto = ui.adding && !ui.group && (item.relay || val(item.arg + "Template") === "blank-openai");
		const address = textRow({
			title: "地址", name: url, placeholder: addresses[item.id] || formatInfo(view, item.format).urlPlaceholder,
			onedit: value => {
				update(value);
				if (!auto || ui.manualProtocol) return;
				const format = protocolForURL(value);
				if (!format || format === val(item.arg + "Format")) return;
				edit(item.arg + "Format", format);
				// 保留正在输入的地址框及密钥绑定，结束输入后再获取档位。
				renderOne("protocol");
				renderOne("modelInput");
				renderOne("test");
			},
		});
		// 新配置可能先填密钥，首次完整填写地址后再绑定来源。
		address.querySelector("input").addEventListener("change", () => { bound = currentOrigin(); });
		update(val(url));
		const name = item.relay && textRow({
			title: "中转名称", name: item.arg + "DisplayName", placeholder: "中转",
			onedit: value => {
				if (!ui.adding && group) {
					for (const p of group.models) if (p.id !== item.id) edit(p.arg + "DisplayName", value);
				}
			},
		});
		return [name, slot("protocol"), address, secret, warning];
	}

	// 只用 URL 片段传短期票据。
	async function manageAccounts() {
		if (!globalThis.crypto?.getRandomValues) return toast("浏览器缺少安全随机数，请使用 Safari。", "bad");
		const body = openSheet("ChatGPT 账号");
		const ticket = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
		const result = await api("oauth", { ticket });
		if (!result.ok) return body.append(foot(result.error));
		body.append(foot("请先在 QX 配置 [http_backend]。请在一分钟内打开，登录后返回此页选择账号。"),
			actionRow(h("a", {
				class: "btn primary", target: "_blank", rel: "noopener noreferrer",
				href: "http://127.0.0.1:9999/siri-llm/oauth/#" + ticket,
				onclick: () => {
					closeSheet();
					window.addEventListener("focus", refreshAccounts, { once: true });
				},
			}, "打开账号管理")));
	}

	async function refreshAccounts() {
		const result = await api("oauth");
		if (!view) return;
		if (!result.ok) return toast(result.error, "bad");
		view.accounts = result.accounts;
		view.testedProviders = result.testedProviders;
		applyCapabilities(result);
		revision++;
		ui.testResult = null;
		ui.checks = {};
		tested = changes() ? [] : view.testedProviders;
		renderPage();
		loadModes();
		reloadStatus();
	}

	function authRows(item) {
		const name = item.arg + "AuthType";
		const change = (key, value) => {
			// 丢弃密钥草稿，保留显式清空操作。
			if (value === "chatgpt" && draft[keyName(item)]) delete draft[keyName(item)];
			edit(key, value);
			renderOne("model");
			loadModes();
			return true;
		};
		const mode = row(label("认证方式"), segmented(choicesOf({ apikey: "API Key", chatgpt: "ChatGPT 账号" }),
			item.oauth ? "chatgpt" : "apikey", value => change(name, value)));
		if (!item.oauth) return [mode, ...credentialRows(item)];
		const account = item.arg + "AccountId";
		return [
			mode,
			selectRow({
				title: "账号", name: account, display: item.account?.active ? item.account.label : item.account ? "需重新授权" : "请选择",
				options: [{ value: "", label: "请选择", disabled: true }, ...view.accounts.map(a => ({ ...option(a), disabled: !a.active }))],
				intercept: id => change(account, id),
			}),
			actionRow(linkButton(view.accounts.length ? "管理账号" : "Continue with ChatGPT", manageAccounts), linkButton("刷新账号", refreshAccounts)),
			item.account?.paused && foot("账号用量已达上限，已暂停推理。请在「管理账号」查看用量并手动恢复。"),
			item.account?.needsConsent && foot("账号未授予套餐权限，请在「管理账号」重新授权。"),
			foot("回答长度上限不生效。Fast 可能消耗更多额度，实际档位见测试详情。"),
		];
	}

	const modelInput = () => {
		const item = editor();
		const info = formatInfo(view, item.format);
		return item.oauth && !item.account?.active ? staticRow("模型", ui.group ? "请先登录账号" : "请先登录并选择账号") :
			textRow({ title: info.modelTitle, name: modelName(item), placeholder: !item.oauth && item.model || "必填", after: item.format !== "azure" && linkButton("选择", () => pickModel()) });
	};

	const editorDialog = editingGroup => {
		const item = editor();
		const main = ui.group ? [] : [
			picker(),
			...(canLogin(view, item) ? authRows(item) : credentialRows(item, editingGroup)),
			!item.oauth && (item.builtin || item.id) === "openai" && selectRow({
				title: "接口格式", name: item.arg + "Format", fallback: "responses",
				options: choicesOf({ responses: "Responses", openai: "Chat Completions" }),
			}),
		];
		if (ui.connection) main.push(...credentialRows(item, ui.group));
		else main.push(slot("modelInput"));
		const title = ui.connection ? "编辑供应商" : ui.group ? ui.adding ? "添加模型" : "模型设置" : "配置供应商";
		return div("mask bottom editor-mask", h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": title },
			sheetHead(title,
				div("editor-buttons", linkButton("取消", () => finishEditor(true)), linkButton("完成", () => finishEditor(false)))),
			div("sheet-body", list(main), !ui.connection && [slot("modes"), slot("test")])));
	};

	const imageModel = p => {
		const current = p.id === val("ImageProvider");
		return current && !imageOnlyPattern.test(val(modelName(p)).trim())
			? val(p.arg + "ImageModel") || val("ImageModel") || p.image.model || "未指定绘图模型"
			: val(modelName(p)).trim() || p.model;
	};
	function assign(prefix, id) {
		if (prefix === "Image") {
			if (val("ImageModel")) edit("ImageModel", "");
			const p = providers(val).find(item => item.id === id);
			if (p && !imageOnlyPattern.test(val(modelName(p)).trim())) edit(p.arg + "ImageModel", imageProviders[id].model);
		}
		edit(prefix + "Provider", id);
	}

	const taskCard = () => {
		const open = ui.open.tasks;
		const head = disclosure("card-head click", open, () => {
			ui.open.tasks = !open;
			renderOne("tasks");
		}, grow(h("h2", {}, "任务分配")));
		if (!open) return h("section", { class: "card" }, head);
		const rows = [];
		const checks = testTasks();
		const draw = checks.includes("draw");
		const items = configs();
		const available = items.filter(p => tested.includes(p.id));
		const images = items.filter(p => p.image && (imageProviders[p.id] || p.id === val("ImageProvider")));
		for (const p of images) p.imageLabel = imageModel(p) + (p.suffix || "");
		const drawName = p => p.label !== p.imageLabel && images.some(other => other !== p && other.brand === p.brand && other.imageLabel === p.imageLabel)
			? p.imageLabel + "（配置 " + p.label + "）" : p.imageLabel;
		for (const [prefix, title] of Object.entries(TASKS)) {
			const id = taskId(prefix);
			const image = id === "draw";
			const assignment = (...content) => h("div", { class: "row assignment", role: "group", "aria-label": title },
				h("span", { class: "task-name" }, icon(image ? "image" : FEATURE_ICON[id], 18), label(title)),
				...content,
			);
			const name = prefix + "Provider";
			const current = val(name);
			const selected = items.find(p => p.id === current);
			if (!taskEnabled(prefix) && !(image && selected?.oauth)) {
				rows.push(assignment(h("span", { class: "task-off" }, "接管已关闭")));
				continue;
			}
			const blocked = id === "vision" && tested.includes(val("Provider")) && !visionProviders.includes(val("Provider"));
			const first = prefix ? [{ value: "", label: image ? "不画图" : "跟随对话", disabled: blocked }] : [];
			const taskLabel = p => image && p.oauth ? "请选择" : image && p.image ? drawName(p) : p.label;
			const choices = available.filter(p => image ? p.image && imageProviders[p.id] : !imageOnly(p) && (id !== "vision" || visionProviders.includes(p.id)) && (prefix || !draw || toolProviders.includes(p.id)));
			// 仅比较当前任务可选的型号，档位不同也可能来自不同供应商。
			const modelOf = image ? imageModel : modelTitle;
			const options = [...first, ...choices.map(p => {
				const model = modelOf(p);
				const duplicate = choices.some(other => other !== p && modelOf(other) === model);
				return { value: p.id, label: taskLabel(p), supplier: duplicate ? p.brand : undefined };
			}).sort((a, b) => byLabel(a, b) || compareNames(a.supplier, b.supplier))];
			const display = selected ? taskLabel(selected) : pickProvider(val, name)?.missing ? "已删除的供应商" : first[0]?.label || "请选择";
			const change = id => {
				assign(prefix, id);
				renderPage();
				loadModes();
				return true;
			};
			const select = selectRow({ title, name, options, display, inline: true, intercept: id => !options.some(entry => !entry.disabled && entry.value === id) || change(id) });
			const result = ui.checks[id];
			rows.push(assignment(
				select,
				taskTestButton(title, id, checks.includes(id)),
				result && checkFeedback(id, result),
			));
		}
		return h("section", { class: "card open" }, head,
			div("list assignments", rows),
			checks.length > 0 && !available.length && foot("可直接测试当前任务，或在「模型供应商」中测试新模型。"),
			row(button({ text: "一键测试", primary: true, glyph: "play", disabled: !checks.length || !!ui.checking || ui.testBusy, onclick: () => runCheck(checks, true) }),
				grow(paragraph("hint", !checks.length ? "请先在概览开启接管。" : draw ? "含实际绘图，可能收费。图片要小于 9 MB。" : "检测可能产生费用。"))),
		);
	};

	const cacheSummary = cache => cache?.t ? [
		cache.status === "stale" ? "使用上次数据" : "",
		"已缓存 " + cache.count + " 个模型",
		new Date(cache.t).toLocaleString("zh-CN", { hour12: false }),
	].filter(Boolean).join(SEP) : "尚未缓存";
	const MODE_STATUS = { unknown: "待验证", documented: "官方文档", declared: "上游声明", tested: "实测通过", downgraded: "实测通过",
		unsupported: "不支持", rejected: "该组合已被拒绝", toolConflict: "与绘图工具冲突" };
	const modeCard = () => {
		const p = editor();
		const model = manualImage(p);
		if (drawOnlyTest(p)) return list([]);
		const rows = [];
		for (const [field, title, suffix] of [["effort", "思考强度", "Effort"], ["speed", "响应速度", speedField(p)]]) {
			const preset = modeInfo?.defaults?.[field];
			const options = [{ value: "original", label: preset ? "默认（" + modeLabel(preset) + "）" : "默认" }];
			for (const { value, status } of modeInfo?.[field] || view.modeOptions[field].map(value => ({ value }))) {
				if (suffix === "AccountSpeed" && value !== "fast") continue;
				const note = field === "effort" && status === "documented" ? "官方支持" : MODE_STATUS[status];
				options.push({ value, label: [modeLabel(value), note].filter(Boolean).join(SEP),
					disabled: !status || ["unsupported", "rejected", "toolConflict"].includes(status) });
			}
			rows.push(selectRow({ title, name: p.arg + suffix, options, fallback: selectedMode(p, suffix) }));
		}
		if (ui.group && model) {
			const enabled = drawEnabled(p);
			rows.push(row(label("图片生成"), grow(), switchButton("image", "图片生成", enabled, () => {
				edit(p.arg + "DrawModel", enabled ? "" : model);
				if (!enabled && p.id === val("ImageProvider")) edit(p.arg + "ImageModel", model);
				loadModes();
			})));
		}
		return list(rows);
	};

	// 配置检查只在对应型号的测试区展示。未选中的配置不能给当前任务报错。
	const modelIssue = item => {
		const problem = ui.modelIssue;
		if (problem?.providerId === item.id && problem.revision === revision) return problem.error;
		const issue = !drawOnlyTest(item) && (modeInfo?.conflict || modeInfo?.warning || modeInfo?.error);
		if (issue) return issue;
		for (const prefix of Object.keys(TASKS)) {
			const target = targets?.[taskId(prefix)];
			if (target?.issue && taskEnabled(prefix) && (target.provider || val(prefix + "Provider") || val("Provider")) === item.id) return target.issue;
		}
		return taskEnabled("Image") && val("ImageProvider") && toolIssues[item.id] || modeInfo?.pending;
	};
	const testReply = (item, draw) => {
		if (ui.testBusy) return wait(ui.testBusy !== item.id ? "其他模型正在测试。" : draw ? "正在生成测试图片，最多 55 秒。" : "正在等待模型回答，最多 50 秒。");
		const result = ui.testResult?.id === item.id && ui.testResult;
		if (!result || result.ok && !result.draw && !result.metrics?.storage) {
			const issue = modelIssue(item);
			if (issue) return resultRow({ ok: false, meta: "配置检查", body: issue });
		}
		if (!result) return null;
		if (!result.draw) return testResultRow(result);
		return [checkFeedback("draw", result), result.tools && testResultRow(result.tools, true)];
	};
	const testCard = () => {
		const item = editor();
		const draw = drawOnlyTest(item);
		if (draw && item.oauth) return list([resultRow({ ok: false, meta: "配置检查", body: "请选择对话模型。绘图需另配 API Key 或中转。" })]);
		const manual = drawEnabled(item);
		const test = button({ text: draw ? "测试绘图" : "测试连接", primary: true, busy: ui.testBusy === item.id, disabled: !!ui.testBusy || !!ui.checking || item.oauth && !item.account?.active, glyph: draw ? "image" : "play", onclick: runTest });
		return list([
			actionRow(test, !ui.testBusy && ui.testResult?.id !== editingId && modelBadge(item)),
			manual && foot("含普通回答、工具调用和一次实际绘图，可能收费。"),
			testReply(item, draw || manual),
		]);
	};

	const taskTestButton = (title, id, enabled) => {
		const busy = id === ui.checking;
		return h("button", {
			class: "link check-action", "aria-label": "测试" + title,
			"aria-busy": String(busy), disabled: !enabled || !!ui.checking || ui.testBusy, onclick: () => runCheck([id]),
		}, busy ? h("span", { class: "spin" }) : "测试");
	};
	const checkFeedback = (id, result) => {
		const status = badge((result.draw ? "绘图" : "") + (result.ok ? "通过" : "未通过"), result.ok ? "good" : "bad");
		const model = [result.label, result.model].filter(Boolean).join(SEP);
		const elapsed = result.ms === undefined ? "" : seconds(result.ms);
		if (id === "draw") {
			const size = result.ok ? result.width + "×" + result.height + SEP + Math.round(result.size / 1024) + " KB" : "";
			const meta = [status, ...[elapsed, model, size].filter(Boolean).map(text => SEP + text)];
			return resultRow({ ok: result.ok, meta, body: result.error, action: result.ok && viewImage(result), details: result.metrics && paragraph("hint", modeDiagnostics(result.metrics, true)) });
		}
		const heading = [status, h("span", {}, CHECKS[id]), elapsed && h("span", { class: "check-time" }, elapsed)];
		const diagnostics = result.diagnostics || modeDiagnostics(result.metrics) + (result.searchChecked ? "\n搜索卡片本地解析通过" : "");
		return div("check-feedback",
			diagnostics ? h("details", {},
				h("summary", { class: "check-head" }, heading, h("span", { class: "check-more" }, "详情", icon("chevron", 14))),
				div("hint check-body", model && h("p", {}, model), diagnostics),
			) : div("check-head", heading, model && h("span", { class: "hint" }, model)),
			result.error && paragraph("check-error", result.error),
		);
	};

	// ---------- 提示词页 ----------

	/** 三份提示词：每一类请求一份 */
	const PROMPTS = {
		SystemPrompt: { feature: "chat", title: "Siri 对话提示词", builtin: () => (val("ImageProvider") ? view.builtin.draw : view.builtin.plain), notes: "每次提问，手机上的当前时间会自动附在最后。" },
		ComposePrompt: { feature: "compose", title: "写作工具提示词", builtin: () => view.builtin.compose, notes: "给写作工具里的「撰写」用。\n输出格式的要求（正文加三条修改建议）会自动附在后面，不用写。\n每次请求，手机上的当前时间会自动附在最后。" },
		VisionPrompt: { feature: "vision", title: "视觉智能提示词", builtin: () => view.builtin.vision, notes: "「询问」和「搜索」都会把照片和提示词发给识图模型。\n内置时这里显示「询问」提示词，「搜索」单独生成名称、特征和详情。自定义后两者共用。末尾自动附上当前时间。" },
	};

	/** 一份提示词：折叠着只显示是「内置」还是「自定义」，点开才能看和改。选自定义时先带出内置内容，方便在它的基础上改 */
	const promptCard = name => {
		const def = PROMPTS[name];
		if (!featureOn(def.feature)) return card({ title: def.title, action: badge("接管已关闭") });
		const builtin = def.builtin();
		const state = ui.promptMode[name] ??= { custom: !!val(name), text: val(name) || null };
		const { custom } = state;
		const text = state.text ?? builtin;
		const summary = value => "自定义" + SEP + Array.from(value).length + " 字";
		const hint = paragraph("hint", custom ? summary(text) : "使用内置");
		const open = Boolean(ui.open[name]);
		const head = disclosure("card-head click", open, () => {
			ui.open[name] = !open;
			renderOne("prompt:" + name);
		}, grow(h("h2", {}, def.title), hint), badge(custom ? "自定义" : "内置", custom ? "accent" : ""));
		const body = open ? [
			list([
				row(segmented(choicesOf({ builtin: "内置", custom: "自定义" }), custom ? "custom" : "builtin", pick => {
					state.custom = pick === "custom";
					edit(name, state.custom && state.text || "");
					renderOne("prompt:" + name);
				})),
				div("row block", h("textarea", {
					"aria-label": def.title, value: custom ? text : builtin, rows: custom ? 12 : 9, readonly: !custom,
					spellcheck: "false", autocapitalize: "off", autocorrect: "off",
					oninput: custom && (event => {
						state.text = event.target.value;
						hint.textContent = summary(state.text);
						edit(name, state.text);
					}),
				})),
			]),
			foot((custom ? "全部删掉就等于用内置的。\n" : "这是内置提示词。想自己写，点上面的「自定义」。\n") + def.notes),
		] : [];
		return h("section", { class: "card" + (open ? " open" : "") }, head, ...body);
	};

	// ---------- 设置页 ----------

	const generalCard = () => {
		const levels = [
			["OFF", "关闭"],
			["ERROR", "只记错误"],
			["WARN", "警告（默认）"],
			["INFO", "信息"],
			["DEBUG", "调试"],
			["ALL", "全部"],
		].map(([value, text]) => ({ value, label: text }));
		const rows = [
			textRow({ title: "等待秒数", name: "Timeout", placeholder: view.limits.timeout.min + "–" + view.limits.timeout.max + "，默认" + view.limits.timeout.default, numeric: true }),
			textRow({ title: "回答上限", name: "MaxTokens", placeholder: "不限制", numeric: true }),
			textRow({ title: "请求策略", name: "Policy", placeholder: "代理组，留空自动" }),
			textRow({ title: "账号名", name: "AccountText", disabled: !featureOn("account"), placeholder: featureOn("account") ? view.defaults.accountText : "账号名接管已关闭" }),
			selectRow({ title: "日志等级", name: "LogLevel", options: levels, fallback: "WARN" }),
		];
		const variables = [
			["{provider}", "供应商"],
			view.accounts && ["{account}", "ChatGPT 脱敏邮箱"],
			["{model}", "模型"], ["{balance}", "余额"], ["{status}", "状态"],
			["{latency}", "最近成功耗时"], ["{count}", "累计请求数"],
		].filter(Boolean);
		return card({ title: "通用" }, list(rows),
			div("row block", h("details", {},
				h("summary", { class: "check-head" }, grow("账号名变量"), icon("chevron", 16)),
				div("check-body account-variables",
					variables.map(([key, text]) => h("div", {}, key + " " + text)),
					h("div", { class: "variable-usage" }, "用 · 分隔，空项隐藏；在概览开启接管。")))));
	};

	const maintenanceCard = () => {
		const canReset = view.saved.some(name => !name.startsWith("Custom"));
		const cleanupRow = (name, onclick) => h("button", {
			class: "row cleanup-item", "aria-label": "清除" + name, onclick,
		}, label(name), icon("trash", 18));
		return card(
			{
				title: "维护",
				action: h("button", { class: "link cleanup", onclick: () => clearData("all") }, "一键清除"),
			},
			list([
				cleanupRow("对话记录", clearConversations),
				cleanupRow("请求统计", () => clearData("stats")),
				cleanupRow("模型缓存", () => clearData("cache")),
			]),
			canReset && h("button", { class: "row reset", onclick: resetAll }, "恢复为" + source.name),
		);
	};

	const diagnosticsCard = () => {
		const open = ui.open.diagnostics;
		const head = disclosure("card-head click", !!open, () => {
			ui.open.diagnostics = !open;
			renderOne("diagnostics");
		}, grow(h("h2", {}, "诊断")));
		if (!open) return h("section", { class: "card" }, head);
		return h("section", { class: "card open" }, head,
			div("list diagnostic-fields", diagnosticRows(view, backend).map(([name, value, detail]) =>
				staticRow(name, [value, detail && h("span", { class: "l2" }, detail)]))),
			view.performance.length > 0 && div("row block", h("details", {},
				h("summary", { class: "check-head" }, grow("近期模型表现"), icon("chevron", 16)),
				div("performance-list", view.performance.map(group => paragraph("hint check-body", groupSummary(group)))))),
			actionRow(button({ text: "刷新诊断", busy: !!diagnosticRequest, onclick: refreshDiagnostics })),
		);
	};

	const aboutCard = () => card(
		{ title: "关于" },
		list([
			staticRow("版本", view.version || "开发版"), staticRow("运行位置", tool + " · 本机"),
		]),
		div("list legal-fields",
			staticRow("版权", "Copyright (c) 2026 baby (Yu9191)"), staticRow("许可", "MIT License"),
			staticRow("声明", "免费分享，仅供学习交流。严禁冒名倒卖或虚假授权，第三方销售由卖方负责。"),
		),
	);

	// ---------- 应用壳：页面、头部、导航 ----------

	const PAGES = [
		{ id: "overview", label: "概览", glyph: "home", cards: ["hero", "stats", "history"] },
		{ id: "models", label: "模型", glyph: "cpu", cards: ["model", "tasks"] },
		{ id: "prompts", label: "提示词", glyph: "text", cards: ["prompt:SystemPrompt", "prompt:ComposePrompt", "prompt:VisionPrompt"] },
		{ id: "settings", label: "设置", glyph: "sliders", cards: ["general", "maintenance", "diagnostics", "about"] },
	];

	const BUILDERS = { hero: heroCard, stats: statsCard, history: historyCard, model: modelCard, protocol: protocolRow, modelInput, tasks: taskCard, modes: modeCard, test: testCard, general: generalCard, diagnostics: diagnosticsCard, maintenance: maintenanceCard, about: aboutCard };

	const build = id => {
		if (id.startsWith("prompt:")) return promptCard(id.slice(7));
		return BUILDERS[id]();
	};

	const logo = () => h("span", { class: "logo" }, icon("bolt", 20));

	const statusPill = () => {
		const off = view.features.filter(item => !item.enabled).length;
		if (!view.config.ok) return { text: "未配置", tone: "bad" };
		if (!off) return { text: "已接管", tone: "good" };
		return { text: off === view.features.length ? "已全部关闭" : "部分已关闭", tone: "warn" };
	};

	const headerKids = () => {
		const pill = statusPill();
		const page = PAGES.find(item => item.id === ui.page);
		return [
			div("brand", logo(), div("brand-text", paragraph("app-name", "Siri 大模型"), paragraph("sub", page.label))),
			h("h1", { class: "page-title" }, page.label),
			h("span", { class: "pill " + pill.tone }, pill.text),
		];
	};

	const navKids = () => [
		div("side-brand", logo(), h("span", {}, "Siri 大模型")),
		...PAGES.map(item => h("button", { class: "tab", "aria-current": item.id === ui.page ? "page" : null, onclick: () => go(item.id) }, h("span", { class: "ico" }, icon(item.glyph, 22)), h("span", { class: "tab-label" }, item.label))),
	];

	const chrome = {};
	const slots = new Map();

	function renderAll() {
		chrome.header = h("header", { class: "appbar" });
		chrome.nav = h("nav", { class: "tabs", "aria-label": "页面" });
		chrome.page = div("page");
		app.replaceChildren(div("shell", chrome.nav, h("main", { class: "main" }, chrome.header, chrome.page)));
		renderChrome();
		renderPage();
	}

	function renderChrome() {
		chrome.header.replaceChildren(...headerKids());
		chrome.nav.replaceChildren(...navKids());
	}

	function renderPage() {
		slots.clear();
		chrome.page.setAttribute("data-page", ui.page);
		chrome.page.replaceChildren(...PAGES.find(item => item.id === ui.page).cards.map(slot));
	}

	function slot(id) {
		const node = div("slot", build(id));
		slots.set(id, node);
		return node;
	}

	// 只重画当前卡片，保留其他输入框焦点。
	function renderOne(id) {
		if (!view) return;
		slots.get(id)?.replaceChildren(build(id));
	}

	function go(id) {
		ui.before = null;
		ui.page = id;
		renderChrome();
		renderPage();
		if (typeof window !== "undefined") window.scrollTo(0, 0);
	}

	// 模型列表和弹窗各自滚动。键盘收起可能留下窗口偏移，切换输入框时要等新焦点确定。
	const viewport = globalThis.window?.visualViewport;
	if (viewport) {
		const restore = event => {
			if (ui.page !== "models" || !window.scrollY || viewport.scale !== 1) return;
			// 键盘也可能在输入框仍有焦点时收起。
			if (document.activeElement?.tagName === "INPUT" && !(event?.type === "resize" && Math.round(viewport.height) >= document.documentElement.clientHeight)) return;
			if (window.getComputedStyle(document.body).position === "fixed") window.scrollTo(0, 0);
		};
		window.addEventListener("focusout", () => setTimeout(restore, 0));
		window.addEventListener("scroll", restore);
		viewport.addEventListener("resize", restore);
	}

	// ---------- 保存栏、提示、过期 ----------

	const countEl = h("span", { class: "count" });
	const saveButton = h("button", { class: "btn primary small", onclick: () => save() }, "保存");
	const discardButton = h("button", { class: "btn small", onclick: discard }, "放弃");
	const bar = h("div", { class: "savebar", role: "region", "aria-label": "未保存的修改" }, countEl, discardButton, saveButton);
	const toastEl = h("div", { class: "toast", role: "status" });
	const checkStatus = h("span", { class: "check-status", role: "status", "aria-atomic": "true" });
	layer.append(bar, toastEl, checkStatus);

	function syncBar() {
		const count = changes();
		bar.classList.toggle("show", count > 0 && view !== null);
		countEl.textContent = count + " 项未保存";
		saveButton.disabled = saving;
		discardButton.disabled = saving;
	}

	function toast(message, tone) {
		toastEl.textContent = message;
		toastEl.className = "toast show " + (tone || "");
		clearTimeout(toastTimer);
		toastTimer = setTimeout(
			() => {
				toastEl.className = "toast";
			},
			tone === "bad" ? 6000 : 2200,
		);
	}

	/** 没有设置数据可以显示时（载入中、过期、连不上）整个页面换成一张说明 */
	function notice(title, message) {
		app.replaceChildren(h("main", { class: "notice" }, logo(), h("h1", {}, title), h("p", {}, message)));
	}

	function expire() {
		view = null;
		boot.token = "";
		draft = {};
		ui.before = ui.sheet = ui.testResult = modeRequest = null;
		ui.checks = {};
		slots.clear();
		chrome.page?.replaceChildren();
		layer.replaceChildren(bar);
		syncBar();
		notice("链接已过期", "回到 iOS 设置，点千问的「反馈与申诉」。\n会重新打开设置面板。");
	}

	/** 初次加载、保存和恢复设置都使用接口返回的完整视图。 */
	function applyCapabilities(result) {
		toolProviders = result.toolProviders || [];
		visionProviders = result.visionProviders || [];
		imageProviders = result.imageProviders || {};
		declaredImages = result.declaredImages || {};
		addresses = result.addresses || {};
		providerGroups = result.providerGroups || {};
		toolIssues = result.toolIssues || {};
	}

	function showSettings(result, remaining = {}, editing = false) {
		if (!editing) ui.before = ui.template = null;
		view = result;
		imageOnlyPattern = new RegExp(view.imageOnlyPattern, "i");
		if (!editing) revision++;
		draft = remaining;
		targets = !changes() && view.targets;
		tested = changes() ? [] : result.testedProviders;
		applyCapabilities(result);
		modeRequest = null;
		editingId = editor().id;
		modeInfo = savedModes();
		if (!editing && !changes()) ui.promptMode = {};
		ui.checks = {};
		ui.testResult = null;
		ui.balanceBusy = false;
		if (editing) {
			renderChrome();
			renderOne("diagnostics");
		} else renderAll();
		syncBar();
		if (!modeInfo || ui.before) loadModes();
		refreshBalance();
	}

	async function save() {
		if (!view || saving) return;
		const current = view;
		const previousEditor = ui.before;
		const submitted = { ...draft };
		const start = revision;
		saving = true;
		syncBar();
		const assigning = ["Provider", "ImageProvider", "ComposeProvider", "VisionProvider"].some(name => Object.hasOwn(submitted, name));
		const result = await api("save", { set: submitted, ...(assigning && { panel: true }) });
		saving = false;
		if (current !== view) return;
		const editing = !!(ui.before && ui.before !== previousEditor || ui.sheet || document.activeElement?.matches?.("input,textarea"));
		if (!result.ok) {
			syncBar();
			if (!result.providerId) return toast(result.error, "bad");
			if (start !== revision) return;
			if (!editing) {
				go("models");
				switchEditor(result.providerId);
			}
			ui.modelIssue = { ...result, revision };
			ui.testResult = null;
			return renderOne("test");
		}
		// 保存过程中可能改回旧值（此时该字段已经从 draft 消失），需比较两边的键。
		const rebase = fields => {
			const remaining = {};
			const read = name => fields[name] ?? saved(name);
			for (const name of new Set([...Object.keys(submitted), ...Object.keys(fields)])) {
				if (fields[name] === submitted[name]) continue;
				if (name.startsWith("Custom_") && !idsOf(read).includes(name.split("_")[1])) continue;
				if (isSecret(name)) {
					if (Object.hasOwn(fields, name)) remaining[name] = fields[name];
				} else if (read(name) !== (result.values[name] ?? "")) remaining[name] = read(name);
			}
			return remaining;
		};
		// 已打开下一份配置时，取消也必须回到这次保存后的值。
		if (ui.before) ui.before = rebase(ui.before);
		const remaining = rebase(draft);
		showSettings(result, remaining, editing);
		if (editing && ui.before && (!ui.group || ui.connection)) {
			// 只收起已经保存的凭据，等待期间重新输入的值及光标保留。
			const item = editor();
			for (const [name, title, hint] of [[keyName(item), "密钥", "已填写"], [item.arg + "URL", "地址", addresses[item.id]]]) {
				if (!submitted[name] || Object.hasOwn(remaining, name)) continue;
				const input = chrome.page.querySelector(`input[aria-label="${title}"]`);
				if (input) {
					input.value = "";
					input.placeholder = hint;
				}
			}
		}
		toast(Object.keys(remaining).length ? "已保存，后续修改尚未保存" : "已保存");
	}

	function discard() {
		ui.before = null;
		revision++;
		modeRequest = null;
		draft = {};
		tested = view.testedProviders;
		applyCapabilities(view);
		targets = view.targets;
		editingId = editor().id;
		modeInfo = savedModes();
		ui.checks = {};
		ui.promptMode = {};
		ui.testResult = null;
		renderPage();
		syncBar();
		if (ui.page === "models" || !modeInfo) loadModes();
	}

	// ---------- 模型目录和档位 ----------

	// 目录由多个任务共用。切换任务时仍可读取本地预览。
	function waitCatalog() {
		if (catalogBusy) toast("模型缓存更新中，请稍后再试。");
		return catalogBusy;
	}

	async function updateCatalog(request) {
		catalogBusy = true;
		const result = await request;
		catalogBusy = false;
		if (view && result.cache?.status === "fresh") reloadStatus();
		if (view && result.cache) loadModes();
		return result;
	}

	const savedModes = () => !changes() && editingId === provider().id ? view.modes.chat : null;

	async function loadModes() {
		const request = api("model-capabilities", { editingProvider: editingId, values: draft, cacheOnly: true });
		modeRequest = request;
		const result = await request;
		if (!view || modeRequest !== request) return;
		modeRequest = null;
		modeInfo = result;
		if (result.testedProviders) {
			applyCapabilities(result);
			targets = result.targets;
			const changed = result.testedProviders.join() !== tested.join();
			tested = result.testedProviders;
			if (!ui.before) renderOne("model");
			if (changed && ui.sheet?.models) showModels(ui.sheet);
			renderOne("tasks");
		}
		if (ui.before) renderOne("test");
		if (result.ok && !changes() && result.testRevision === view.testRevision && editingId === provider().id) {
			view.modes.chat = result;
			renderOne("hero");
		}
		renderOne("modes");
	}

	// ---------- 运行状态与余额 ----------

	// 供应商清单整项提交。只把本页的增删应用到新清单，取消编辑时也不能恢复旧清单。
	function mergeCustomIds(fields, values) {
		if (fields?.CustomIds === undefined) return;
		const previous = idsOf(saved);
		const latest = idsOf(name => values[name]);
		const edited = idsOf(name => fields[name]);
		const ids = latest.filter(id => !previous.includes(id) || edited.includes(id));
		ids.push(...edited.filter(id => !previous.includes(id) && !latest.includes(id)));
		fields.CustomIds = ids.join(",");
		if (fields.CustomIds === values.CustomIds) delete fields.CustomIds;
	}

	/** 已生效的设置、任务预览和测试依据来自同一次读取。未保存的修改仍覆盖在新设置上。 */
	function applyRuntime(result, refreshModes = false) {
		const changed = view.testRevision !== result.testRevision;
		if (changed) {
			for (const fields of [draft, ui.before]) {
				for (const p of boundKeys(fields)) {
					const id = fields[p.arg + "From"] || p.id;
					if (view.providerGroups[id] === result.providerGroups[id]) continue;
					delete fields[keyName(p)];
					toast("中转地址已变更，请核对地址并重新填写密钥。", "bad");
				}
				mergeCustomIds(fields, result.values);
			}
			for (const name of Object.keys(ui.promptMode)) {
				if (!Object.hasOwn(draft, name) && saved(name) !== result.values[name]) delete ui.promptMode[name];
			}
			revision++;
			modeRequest = ui.testResult = null;
			ui.checks = {};
			ui.balanceBusy = false;
			if (ui.sheet?.models) closeSheet();
		}
		Object.assign(view, result);
		if (changed || !changes()) {
			targets = !changes() && view.targets;
			tested = changes() ? [] : view.testedProviders;
			applyCapabilities(view);
		}
		if (changed) editingId = ui.before ? editor().id : provider().id;
		if (changed || refreshModes) {
			modeInfo = savedModes();
			if (!modeInfo || modeRequest) loadModes();
			else if (!changed) {
				renderOne("modes");
				renderOne("test");
			}
		}
		if (changed) {
			renderPage();
			syncBar();
		} else {
			for (const id of ["hero", "stats", "history", "diagnostics"]) renderOne(id);
		}
		chrome.header.replaceChildren(...headerKids());
	}

	// 只在用户主动检查时访问 QX 本机后端。状态刷新不覆盖正在编辑的表单。
	async function refreshDiagnostics() {
		if (diagnosticRequest) return;
		const current = view;
		const start = ++statusRevision;
		diagnosticRequest = Promise.all([api("state"), view.accounts && api("oauth", { diagnostics: true })]);
		renderOne("diagnostics");
		const [state, oauth] = await diagnosticRequest;
		diagnosticRequest = null;
		if (current !== view || start !== statusRevision) return renderOne("diagnostics");
		backend = oauth?.backend;
		if (!state.ok || oauth && !oauth.ok) {
			toast(state.error || oauth.error, "bad");
			return renderOne("diagnostics");
		}
		if (oauth?.accountReadFailed) state.diagnostics.accountReadFailed = true;
		applyRuntime(state);
	}

	async function reloadStatus() {
		const current = view;
		const start = ++statusRevision;
		const result = await api("state");
		if (!result.ok || !view || view !== current || start !== statusRevision) return;
		applyRuntime(result);
	}

	async function refreshBalance(force = false) {
		if (!view || !view.status.balanceSupported) return;
		const current = view;
		const connection = view.testRevision;
		ui.balanceBusy = force || !view.status.balance;
		if (ui.balanceBusy) renderOne("hero");
		const result = await api("balance", { force });
		if (view !== current || view.testRevision !== connection) return;
		ui.balanceBusy = false;
		if (result.ok) {
			view.status.balance = result.balance;
			view.status.balanceInfo = result.balanceInfo;
		} else {
			view.status.balanceInfo = { ...view.status.balanceInfo, failed: true, status: "error" };
			if (force) toast(result.error, "bad");
		}
		renderOne("hero");
		renderOne("stats");
	}

	// ---------- 连接与任务检测 ----------

	function renderTests() {
		for (const id of ["hero", "test", "tasks"]) renderOne(id);
		if (ui.sheet?.models) showModels(ui.sheet);
	}

	async function runTest() {
		if (ui.testBusy || ui.checking) return;
		const current = view;
		const item = editor();
		const id = item.id;
		const draw = drawEnabled(item) || drawOnlyTest(item);
		ui.modelIssue = null;
		ui.testBusy = id;
		ui.testResult = null;
		renderTests();
		const start = revision;
		const result = await api(draw ? "draw" : "test", { values: draft, editingProvider: id });
		ui.testBusy = false;
		if (!view) return;
		// 等回复时用户可能已经修改、保存或放弃了草稿。
		if (start === revision) {
			// 供应商列表改用本次复测结果，保留任务页的各项详情与批量汇总。
			for (const prefix of modelChecks(item)) ui.checks[taskId(prefix)].providerRetested = true;
			ui.testResult = { ...result, id, draw, draft: !!changes() };
		}
		renderTests();
		if (draw || result.metrics) await loadModes();
		if (view === current) reloadStatus();
	}

	async function runCheck(ids, batch = false) {
		if (ui.checking || ui.testBusy || !ids.length) return;
		const start = revision;
		const current = () => view && start === revision;
		const options = { values: { ...draft }, temporary: true };
		if (batch) {
			ui.checking = "confirm";
			renderTests();
			const preview = changes() ? await api("model-capabilities", { values: options.values, cacheOnly: true }) : view;
			options.batch = preview.testRevision;
			const confirmed = current() && options.batch && preview.targets && await ask("确认执行任务测试", confirmation(ids, preview.targets, changes(), configs()), { confirm: "开始测试" });
			if (!confirmed || !current()) {
				ui.checking = "";
				if (view && !preview.targets && preview.error) toast(preview.error, "bad");
				if (view) renderTests();
				return;
			}
		} else options.testRevision = view.testRevision;
		const began = Date.now();
		ui.modelIssue = ui.testResult = null;
		delete ui.checks.summary;
		for (const id of ids) delete ui.checks[id];
		for (const id of ids) {
			ui.checking = id;
			checkStatus.textContent = "正在检测" + CHECKS[id];
			renderTests();
			const result = await checkTask(id, api, options, current);
			if (!current()) break;
			if (result.changed) {
				ui.checks = {};
				revision++;
				toast(result.error, "bad");
				break;
			}
			ui.checks[id] = result;
		}
		ui.checking = "";
		if (!view) return;
		checkStatus.textContent = start === revision
			? ids.map(id => CHECKS[id] + (ui.checks[id].ok ? "通过" : "未通过")).join("，")
			: "配置已更改，检测已停止";
		if (batch && start === revision) {
			const count = ids.filter(id => ui.checks[id].ok).length;
			const now = new Date();
			const pad = n => String(n).padStart(2, "0");
			const when = pad(now.getMonth() + 1) + "-" + pad(now.getDate()) + " " + pad(now.getHours()) + ":" + pad(now.getMinutes());
			const text = (changes() ? "草稿 " : "") + count + "/" + ids.length + " 通过";
			ui.checks.summary = { test: text + "\n" + when + SEP + seconds(now - began).replace(" ", "\u00a0"), testOk: count === ids.length };
		}
		renderTests();
		if (current()) {
			loadModes();
			reloadStatus();
		}
	}

	// ---------- 维护 ----------

	async function clearConversations() {
		if (!(await ask("清除对话记录", "清除本地追问用的文字、照片和百度搜图卡片？保留设置、统计和生成的图片。", { confirm: "清除", danger: true }))) return;
		const result = await api("clear-conversations");
		toast(result.ok ? "已清除对话记录" : result.error, result.ok ? "" : "bad");
	}

	async function clearData(scope) {
		const all = scope === "all";
		const cache = scope === "cache";
		if (scope !== "stats" && waitCatalog()) return;
		const title = all ? "一键清除" : cache ? "清除模型缓存" : "清除统计";
		const message = all
			? "清除所有对话记录（含追问照片和百度搜图卡片）、请求统计、上次账号响应、测试结果和模型缓存？设置和已生成的图片会保留。"
			: cache ? "清除本机所有供应商的模型列表、能力和验证结果？已保存的设置和对话记录会保留。"
			: "清除累计请求次数、成功率、耗时统计和最近请求记录？\n所有测试结果及其他数据均会保留。";
		if (!(await ask(title, message, { confirm: "清除", danger: true }))) return;
		const current = view;
		const result = scope === "stats" ? await api("clear-stats") : await updateCatalog(all ? api("clear-all") : api("clear-model-cache"));
		if (!view || !result.ok) return toast(result.error, "bad");
		// 防止迟到的响应恢复已清除的记录。
		statusRevision++;
		if (cache || all) ui.modelIssue = null;
		if (all) {
			revision++;
			ui.testResult = null;
			ui.checks = {};
			tested = view.testedProviders = [];
		}
		if (view !== current) {
			reloadStatus();
			return loadModes();
		}
		applyRuntime(result, true);
		toast(all ? "已清除三项数据" : cache ? "已清除模型缓存" : "已清除");
	}

	async function resetAll() {
		if (saving) return toast("请等待当前保存完成。");
		const warning = changes() ? "\n未保存的修改将被放弃。" : "";
		if (!(await ask("恢复为" + source.name, "清掉面板里保存的设置，" + source.reset + "？\n自定义供应商会保留。" + warning, { confirm: "恢复", danger: true }))) return;
		const current = view;
		const result = await api("reset");
		if (current !== view) return;
		if (!result.ok) return toast(result.error, "bad");
		showSettings(result);
		toast("已恢复");
	}

	// ---------- 弹层：选择模型、添加供应商、绘图预览 ----------

	function closeSheet() {
		ui.sheet = null;
		layer.querySelector(".sheet-mask")?.remove();
	}

	function openSheet(title, previewTrigger, action, closeLabel = "取消") {
		const body = div("sheet-body");
		const trigger = previewTrigger || document.activeElement;
		const dismiss = () => {
			closeSheet();
			trigger?.focus({ preventScroll: true });
		};
		const close = linkButton(previewTrigger ? "关闭" : closeLabel, dismiss);
		const mask = h(
			"div",
			{
				class: "mask sheet-mask " + (previewTrigger ? "center preview" : "bottom"),
				onclick: event => {
					if (event.target === mask) dismiss();
				},
				onkeydown: event => {
					if (!event.isComposing && !event.defaultPrevented && event.key === "Escape") dismiss();
				},
			},
			h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": title },
				sheetHead(title, action ? div("editor-buttons", close, action) : close), body),
		);
		layer.querySelector(".sheet-mask")?.remove();
		layer.append(mask);
		close.focus({ preventScroll: true });
		return body;
	}

	async function pickModel(force, query = "", filterMode) {
		if (waitCatalog()) return;
		const start = revision;
		const name = modelName(editor());
		const actions = ui.adding && div("editor-buttons");
		const body = openSheet("选择模型", null, actions);
		ui.sheet = body;
		body.append(wait("正在向供应商获取模型列表……"));
		const result = await updateCatalog(api("models", { values: draft, editingProvider: editor().id, target: "chat", force }));
		if (ui.sheet !== body) return;
		if (revision !== start) return closeSheet();
		const issue = result.error || result.warning;
		ui.modelIssue = issue && { providerId: editingId, revision, error: issue };
		if (issue) ui.testResult = null;
		renderOne("test");
		if (!result.ok) return body.replaceChildren(paragraph("sheet-note", "请返回型号设置查看测试区。"));

		const { models, hidden = [], features = {}, latest, labels } = result;
		const keys = { vision: ["eye", "视觉"], thinking: ["thinking", "思考"], tools: ["tools", "工具"], fast: ["bolt", "加速"], image: ["image", "绘图"] };
		const mark = (key, legend) => {
			const [glyph, title] = keys[key];
			return h("span", { class: "cap " + key, title, role: "img", "aria-label": title }, icon(glyph, 16), legend && title);
		};
		const used = new Set(Object.values(features).flat());
		const columns = Object.keys(keys).filter(key => used.has(key));
		const oauth = editor().oauth;
		const display = id => labels && Object.hasOwn(labels, id) ? labels[id] : id;
		const byName = (a, b) => compareNames(display(a), display(b)) || compareNames(a, b);
		const all = [...models, ...hidden].sort(byName);
		const newest = new Set(latest ?? all);
		const items = div("list boxed");
		let mode = filterMode || (oauth && !latest ? "all" : "latest");
		const legend = paragraph("hint", "虚线标出每个系列的最新型号");
		const search = h("input", { type: "search", value: query, class: "search", placeholder: "搜索模型", "aria-label": "搜索模型", autocapitalize: "off", autocomplete: "off", spellcheck: "false", oninput: () => fill() });
		const filter = segmented(choicesOf({ all: "全部", latest: "每系最新" }), mode, value => {
			mode = value;
			for (const tab of filter.children) tab.setAttribute("aria-pressed", String(tab.value === mode));
			fill();
		});
		const choose = id => {
			edit(name, id);
			if (editingId === val("ImageProvider") && features[id]?.includes("image") && !imageOnlyPattern.test(id)) edit(editor().arg + "ImageModel", id);
			closeSheet();
			renderOne("model");
			loadModes();
		};
		const refresh = linkButton("刷新模型", () => pickModel(true, search.value, mode));
		const maxSelected = 1 + view.limits.custom - idsOf(val).length;
		let selected;
		const done = linkButton("完成", () => {
			const [first, ...others] = selected;
			if (!others.length) return choose(first);
			appendModels(editor(), others);
			edit(name, first);
			closeSheet();
			finishEditor(false);
			toast("已添加 " + selected.size + " 份配置");
		});
		const count = h("span", { class: "hint", role: "status" });
		const updateCount = () => {
			done.disabled = !selected.size;
			count.textContent = "已选 " + selected.size + "/" + maxSelected;
		};
		if (actions) actions.append(linkButton("多选", () => {
			selected = new Set();
			actions.replaceChildren(count, done);
			updateCount();
			refresh.remove();
			fill();
		}));
		const pick = (id, button) => {
			if (!selected) return choose(id);
			if (selected.has(id)) selected.delete(id);
			else {
				if (selected.size >= maxSelected) return toast("最多可选 " + maxSelected + " 个模型。", "bad");
				selected.add(id);
			}
			button.setAttribute("aria-pressed", String(selected.has(id)));
			updateCount();
		};
		const index = new Map(all.map(id => [id, (id + "\n" + display(id)).toLowerCase()]));
		function fill() {
			const query = search.value.trim().toLowerCase();
			const shown = query ? all.filter(id => index.get(id).includes(query)) : all;
			legend.hidden = mode !== "latest" || !shown.length;
			items.replaceChildren();
			if (!shown.length) items.append(div("row wait", all.length ? "没有匹配的模型" : "供应商没有返回任何模型"));
			else appendRows(shown, 0);
		}
		function appendRows(shown, start) {
			const limit = start + 200;
			const rows = shown.slice(start, limit).map(id => {
				const highlight = mode === "latest" && newest.has(id);
				return h("button", { class: highlight ? "row pick latest" : "row pick", "aria-description": highlight && "每系最新",
					"aria-pressed": selected && String(selected.has(id)), onclick: event => pick(id, event.currentTarget) },
					h("span", { class: "grow", title: id }, display(id)), Object.hasOwn(features, id) && h("span", { class: "caps" },
						columns.filter(key => features[id].includes(key)).map(key => mark(key))));
			});
			if (shown.length > limit) {
				const more = h("button", { class: "row link-row", onclick: () => {
					more.remove();
					appendRows(shown, limit);
				} }, "显示更多");
				rows.push(more);
			}
			items.append(...rows);
		}
		const tools = row(grow(paragraph("hint", cacheSummary(result.cache)), legend), refresh);
		body.replaceChildren(div("model-filter", search, (!oauth || latest) && filter), tools);
		if (columns.length) body.append(div("caps legend", columns.map(key => mark(key, true))));
		body.append(items);
		fill();
	}

	function openTemplates() {
		ui.sheet = { target: "templates" };
		const body = openSheet("添加供应商");
		const choose = id => {
			dropEmptyTemplate();
			if (configs().some(p => p.id === id)) addCustom(id === "relay" ? { id, format: "openai" } : { builtin: id });
			else {
				closeSheet();
				switchEditor(id, true);
			}
		};
		body.append(div("brands", [...view.providers].sort(byLabel).map(({ id, label }) =>
			h("button", { class: "brand-pick", "data-id": id, onclick: () => choose(id) }, icon(id, 21), label))));
		for (const group of ["通用", "常用服务", "本机"]) {
			const rows = view.templates.filter(t => t.group === group).sort((a, b) => compareNames(a.name, b.name)).map(t => {
				const format = formatInfo(view, t.format).label;
				const hint = [t.name !== format && format, t.note || t.url.replace(/^https?:\/\//, "")].filter(Boolean).join(SEP);
				return h("button", { class: "row tpl", onclick: () => addCustom(t) },
					grow(paragraph("l1", t.name), paragraph("l2", hint)), icon("chevron", 16));
			});
			body.append(paragraph("group-title", group), div("list boxed", rows));
		}
	}
	function newId(ids) {
		let id = "";
		while (!id || ids.includes(id) || idsOf(saved).includes(id)) id = (Math.random().toString(36).slice(2) + "000000").slice(0, 6);
		ids.push(id);
		return id;
	}

	function addModel(group) {
		if (idsOf(val).length >= view.limits.custom) return toast("已达配置数量上限。", "bad");
		closeSheet();
		ui.before = { ...draft };
		const id = appendModels(group.models[0], [""]);
		switchEditor("custom:" + id, true, group);
	}

	// 已保存的凭据只传来源编号，由本地接口核对后复制。
	function appendModels(item, models) {
		const ids = idsOf(val);
		const builtin = item.custom || item.relay ? item.builtin : item.id;
		const fields = item.oauth ? ["AuthType", "AccountId"] : ["DisplayName", "URL", "Key", "Format", "Profile", "UserAgent", "TokensField", "Vision"];
		const stored = idsOf(saved).includes(item.cid) || view.addresses[item.id] && !draft[item.arg + "URL"] || view.secrets[keyName(item)];
		const replaced = draft[keyName(item)] === "" || draft[keyName(item)] && (builtin || draft[item.arg + "URL"]);
		const source = !item.oauth && !replaced && (stored ? item.id : val(item.arg + "From"));
		for (const model of models) {
			const prefix = fieldName(newId(ids), "");
			if (builtin) draft[prefix + "Builtin"] = builtin;
			else draft[prefix + "Template"] = item.relay ? "relay" : val(item.arg + "Template");
			for (const field of fields) {
				const value = val(item.arg + field);
				if (value) draft[prefix + field] = value;
			}
			if (source) draft[prefix + "From"] = source;
			draft[prefix + "Model"] = model;
		}
		edit("CustomIds", ids.join(","));
		return ids.at(-1);
	}

	// 仅撤销尚未编辑的模板，避免下拉切换时把占位配置一起保存。
	function dropEmptyTemplate() {
		if (!ui.template) return;
		const { id, fields } = ui.template;
		ui.template = null;
		const prefix = fieldName(id, "");
		if (view.customFields.some((field, i) => draft[prefix + field] !== fields[i])) return;
		for (const field of view.customFields) delete draft[prefix + field];
		edit("CustomIds", idsOf(val).filter(item => item !== id).join(","));
	}

	/** 先保留打开弹窗前的草稿，取消时一并撤销本次新增。 */
	function addCustom(template) {
		dropEmptyTemplate();
		const ids = idsOf(val);
		closeSheet();
		if (ids.length >= view.limits.custom) return toast("最多添加 " + view.limits.custom + " 个自定义供应商。", "bad");
		const id = newId(ids);
		ui.before ??= { ...draft };
		edit("CustomIds", ids.join(","));
		if (template.id) edit(fieldName(id, "Template"), template.id);
		if (template.builtin) edit(fieldName(id, "Builtin"), template.builtin);
		else edit(fieldName(id, "Format"), template.format);
		if (template.url) edit(fieldName(id, "URL"), template.url);
		switchEditor("custom:" + id, true);
		ui.template = { id, fields: view.customFields.map(field => draft[fieldName(id, field)]) };
	}

	async function removeModels(models, group) {
		if (saving) return toast("请等待当前保存完成。");
		const base = view.providers[0];
		const ids = new Set(models.map(p => p.id));
		const tasks = Object.keys(TASKS).filter(t => ids.has(val(t + "Provider")));
		const impact = tasks.map(t => {
			if (t === "Image") return "绘图关闭";
			if (t) return TASKS[t] + "跟随对话";
			return !ids.has(base.id) && configured(base) ? "对话改用 " + base.label : "对话需重新配置";
		});
		const title = group ? "删除供应商" : "删除模型配置";
		const name = group ? [group.label, group.account].filter(Boolean).join(SEP) : models[0].label;
		const scope = group ? "下的全部 " + models.length + " 个模型" : "";
		const question = "删除「" + name + "」" + scope + (models[0].oauth ? "？账号会保留。" : "及其密钥？");
		const message = [question, impact.join("，"), "保存后生效，放弃可恢复。"].filter(Boolean).join("\n");
		if (!(await ask(title, message, { confirm: "删除", danger: true }))) return;
		if (saving) return toast("请等待当前保存完成。");
		closeSheet();
		for (const task of tasks) assign(task, task ? "" : base.id);
		for (const p of models) {
			if (p.custom) {
				for (const field of [...view.customFields, "From"]) delete draft[fieldName(p.cid, field)];
				continue;
			}
			// 面板值覆盖模块参数，直接移除设置会使旧密钥重新生效。
			const key = keyName(p);
			edit(key, view.secrets[key] ? null : "");
			for (const name of Object.keys(view.values)) {
				if (name.startsWith(p.arg)) edit(name, name === modelName(p) ? p.model : name.endsWith("Format") ? p.id === "openai" ? "responses" : "openai" : "");
			}
			if (p.relay && view.addresses[p.id]) draft.RelayURL = "";
		}
		edit("CustomIds", idsOf(val).filter(id => !ids.has("custom:" + id)).join(","));
		tested = tested.filter(id => !ids.has(id));
		editingId = provider().id;
		finishEditor(false);
	}

	// ---------- 启动 ----------

	notice("正在载入", "稍等一下……");
	(async () => {
		const result = await api("state");
		if (!result.ok) {
			// 过期的提示已经由 api 画好了，只有还停在「载入中」才换成失败的原因
			if (view === null && app.querySelector("h1")?.textContent === "正在载入") notice("打不开", result.error || "加载失败。");
			return;
		}
		showSettings(result);
	})();
}

mount(boot);
