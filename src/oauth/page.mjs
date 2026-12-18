import { hash64 } from "./identity.mjs";

// 在 Safari 的本机页面生成安全随机数。管理会话仅存于当前页面闭包，授权成功后返回原面板。
function manager() {
	const target = document.querySelector("main");
	const status = document.querySelector("[role=status]");
	const ticket = location.hash.slice(1);
	history.replaceState(null, "", location.pathname);
	if (!ticket) {
		status.textContent = "本机后端已就绪。请从 Siri-LLM 设置面板打开账号管理。";
		return;
	}
	const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
	let session;
	const api = async (action, body) => {
		const result = await fetch(action, {
			method: "POST", mode: "same-origin", referrerPolicy: "same-origin", credentials: "omit", redirect: "error", cache: "no-store",
			headers: { "Content-Type": "application/json", "X-Siri-Management": session },
			body: JSON.stringify(body),
		});
		const data = await result.json();
		if (!data.ok) throw new Error(data.error);
		return data;
	};
	const action = (text, submit, primary = false) => {
		const button = document.createElement("button");
		button.type = "button";
		if (primary) button.className = "primary";
		button.textContent = text;
		button.onclick = async () => {
			button.disabled = true;
			status.textContent = "";
			try {
				await submit();
			} catch (error) {
				status.textContent = error.message;
			} finally {
				button.disabled = false;
			}
		};
		return button;
	};
	async function login(id) {
		const { url } = await api("authorize", { id, state: random(), nonce: random(), verifier: random(), host: crypto.randomUUID() });
		location.replace(url);
	}
	function show({ accounts, warning }) {
		target.replaceChildren();
		status.textContent = warning || "";
		for (const account of accounts) {
			const row = document.createElement("section");
			const title = document.createElement("strong");
			title.textContent = account.label;
			const note = document.createElement("p");
			note.textContent = (account.needsConsent ? "未授权使用套餐" : account.paused ? "套餐或应用已达使用上限，推理已暂停" : account.signedIn ? "已登录" : "需要重新授权") + " · 关联 " + account.count + " 个配置";
			row.append(title, note);
			if (account.paused) {
				const usage = document.createElement("a");
				usage.href = "https://chatgpt.com/settings/usage";
				usage.target = "_blank";
				usage.rel = "noopener noreferrer";
				usage.textContent = "查看用量";
				row.append(usage, action("恢复使用", async () => show(await api("resume", { id: account.id }))));
			}
			row.append(action("重新授权", () => login(account.id)));
			for (const type of account.signedIn || account.needsConsent ? ["logout", "remove"] : ["remove"]) {
				const label = type === "logout" ? "退出登录" : "移除账号";
				row.append(action(label, async () => {
					if (confirm(label + "？关联的 " + account.count + " 个配置将无法调用此账号。")) show(await api(type, { id: account.id }));
				}));
			}
			target.append(row);
		}
		target.append(action("Continue with ChatGPT", () => login(), true));
	}
	async function open() {
		if (!globalThis.crypto?.randomUUID || !crypto.getRandomValues) throw new Error("请使用支持 Web Crypto 的 Safari 打开本机页面。");
		session = random();
		show(await api("open", { ticket }));
	}
	open().catch(error => { status.textContent = error.message; });
}

const style = `
:root{color-scheme:light dark;font:16px -apple-system,system-ui,sans-serif;background:#f2f2f7;color:#161618}
body{max-width:480px;margin:auto;padding:26px 18px}
h1{font-size:24px}p{line-height:1.55;font-size:14px;color:#57575f}
section{padding:18px;background:white;border-radius:16px;margin:12px 0;overflow-wrap:anywhere}
section p{margin:5px 0 10px}
button,a{color:#0061c8;font:inherit}section a{margin-right:14px}
button{border:0;background:none;padding:10px 14px 10px 0;cursor:pointer}
button:disabled{opacity:.5}
.primary{width:100%;background:#111;color:white;padding:14px;border-radius:24px;margin:8px 0;font-weight:600}
[role=status]{color:#a33b08}
@media(prefers-color-scheme:dark){:root{background:#101012;color:white}section{background:#212126}p{color:#c2c2ca}button,a{color:#7ebaff}.primary{background:white;color:#111}[role=status]{color:#ffb07c}}
`;

export const headers = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"X-Frame-Options": "DENY",
	"X-Content-Type-Options": "nosniff",
};

export function page(message) {
	const script = message ? 'history.replaceState(null,"",location.pathname)' : "(" + manager.toString() + ")()";
	const content = message ? "<p>" + message + "</p>" : `
<p>登录后将使用你的 ChatGPT 套餐额度。QX 在本机 $prefs 中加密保存登录及续期凭据。能读取完整存储的脚本也能取得解密密钥。仅在信任全部脚本时继续。</p>
<main></main><p role="status">正在读取账号…</p>
<p>登录完成后，请返回 Siri-LLM 设置面板选择账号和模型。</p>
<a href="https://chatgpt.com/settings/usage" rel="noreferrer">查看 ChatGPT 用量</a>`;
	return {
		status: 200,
		headers: {
			...headers, "Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": `default-src 'none'; connect-src 'self'; script-src 'sha256-${hash64(script)}'; style-src 'sha256-${hash64(style)}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
		},
		body: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ChatGPT 账号管理</title><style>${style}</style></head><body><h1>ChatGPT 账号管理</h1>${content}<script>${script}</script></body></html>`,
	};
}
