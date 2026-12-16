/**
 * 设置面板使用不透明的纯色背景，跟随系统的浅色 / 深色模式。
 * 手机上底部是标签栏，宽屏左边是侧栏。适配刘海和底部横条，输入框字号不小于 16px，避免 iOS 自动放大。
 * 页面的内容安全策略不允许 style 属性和外部资源，所以样式全在这里。
 */
export const STYLE = `
:root{color-scheme:light dark;--bg:#f2f2f7;--surface:#fff;--thin:#f7f7fa;--field:#f2f2f7;--pick:#fff;--text:#161618;--muted:#505056;--faint:#696970;--accent:#005ec7;--on-accent:#fff;--link:#0054bd;--soft:#e5edff;--ring:#9ac5ff;--good:#055233;--good-bg:#dcf6e6;--bad:#971c12;--bad-bg:#fce6e5;--warn:#783f0a;--warn-bg:#fff0d1;--good-fill:#12b76a;--warn-fill:#f79009;--bad-fill:#f04438;--line:#e1e1e6;--line-strong:#c7c7cc;--switch-off:#cacacf;--overlay:rgba(0,0,0,.36);--toast:#28282c;--tab-h:74px;--side-w:244px}
@media (prefers-color-scheme:dark){:root{--bg:#000000;--surface:#1c1c1e;--thin:#27272a;--field:#303034;--pick:#3a3a3c;--text:#f5f5f7;--muted:#c2c2c9;--faint:#a3a3ab;--link:#96c6ff;--soft:#15385b;--ring:#3175bd;--good:#76eaa6;--good-bg:#193d2b;--bad:#ffb4ab;--bad-bg:#482425;--warn:#fcd34d;--warn-bg:#43351b;--good-fill:#32d583;--warn-fill:#fdb022;--bad-fill:#f97066;--line:#38383a;--line-strong:#545458;--switch-off:#545458;--overlay:rgba(0,0,0,.6);--toast:#404044}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%;background:var(--bg)}
body{margin:0;color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
h1,h2,h3,p{margin:0}
button,input,select,textarea{color:inherit;font:inherit}
button{cursor:pointer}
a{color:inherit}
.ic{display:block;flex:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

.card,.tabs,.appbar,.savebar,.intro,.notice,.sheet,.dialog{background:var(--surface)}
.tabs,.savebar{border:1px solid var(--line-strong)}

.shell{min-height:100vh}
.main{min-width:0;padding-bottom:calc(var(--tab-h) + env(safe-area-inset-bottom) + 110px)}
.appbar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:12px;padding:calc(env(safe-area-inset-top) + 10px) max(18px,env(safe-area-inset-right)) 10px max(18px,env(safe-area-inset-left));border-bottom:1px solid var(--line)}
.brand{display:flex;flex:1;align-items:center;gap:11px;min-width:0}
.brand-text{min-width:0}
.app-name{font-size:16px;font-weight:700;letter-spacing:-.01em;line-height:1.25}
.sub{margin-top:1px;overflow:hidden;font-size:12px;line-height:1.3;color:var(--muted);text-overflow:ellipsis;white-space:nowrap}
.page-title{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.logo{display:grid;flex:none;place-items:center;width:36px;height:36px;border-radius:12px;background:var(--accent);color:var(--on-accent)}
.pill{display:inline-flex;flex:none;align-items:center;gap:7px;height:28px;padding:0 12px;border:1px solid var(--line);border-radius:999px;background:var(--thin);color:var(--muted);font-size:12px;font-weight:600}
.pill::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.pill.good{border-color:transparent;background:var(--good-bg);color:var(--good)}
.pill.bad{border-color:transparent;background:var(--bad-bg);color:var(--bad)}
.pill.warn{border-color:transparent;background:var(--warn-bg);color:var(--warn)}
.page{max-width:760px;margin:0 auto;padding:18px max(16px,env(safe-area-inset-right)) 0 max(16px,env(safe-area-inset-left))}
.slot+.slot{margin-top:16px}

.tabs{position:fixed;right:max(12px,env(safe-area-inset-right));bottom:calc(10px + env(safe-area-inset-bottom));left:max(12px,env(safe-area-inset-left));z-index:6;max-width:560px;margin:0 auto;display:flex;gap:2px;padding:6px;border-radius:32px}
.side-brand{display:none}
.tab{position:relative;display:flex;flex:1;flex-direction:column;align-items:center;gap:1px;min-width:0;padding:6px 0 5px;border:0;border-radius:26px;background:none;color:var(--muted);font-size:11px;font-weight:600;transition:background-color .2s,color .2s}
.tab .ico{display:grid;place-items:center;width:30px;height:26px}
.tab[aria-current=page]{background:var(--soft);color:var(--link)}

.card{overflow:hidden;border-radius:24px}
.card>*+*{border-top:1px solid var(--line)}
.card-head{display:flex;align-items:center;gap:12px;padding:16px 18px}
.card-head h2{font-size:17px;font-weight:650;letter-spacing:-.01em;line-height:1.3}
.card-head.click{cursor:pointer;-webkit-user-select:none;user-select:none}
.hint{margin-top:2px;font-size:13px;line-height:1.4;color:var(--muted);overflow-wrap:anywhere;white-space:pre-line}
.grow{flex:1;min-width:0}
.foot{padding:12px 18px 14px;background:var(--thin);font-size:12.5px;line-height:1.55;color:var(--muted);white-space:pre-line}
.chev{display:grid;flex:none;color:var(--faint);transition:transform .2s}
.card.open .chev{transform:rotate(90deg)}

.list>*+*{border-top:1px solid var(--line)}
.list.boxed{overflow:hidden;border:1px solid var(--line);border-radius:18px;background:var(--thin)}
.row{display:flex;align-items:center;gap:12px;width:100%;min-height:52px;margin:0;padding:11px 18px}
button.row{border:0;background:none;text-align:left}
.row.block{display:block}
.row.wait{gap:10px;font-size:14px;color:var(--muted)}
.row.pick,.row.tpl{min-height:48px;font-size:15px;overflow-wrap:anywhere}
.row.pick:active,.row.tpl:active{background:var(--thin)}
.row.tpl .chev{margin-left:auto}
.row.link-row{justify-content:center;font-size:14px;font-weight:600;color:var(--link)}
.row.disclosure{cursor:pointer;-webkit-user-select:none;user-select:none}
.row.disclosure[aria-expanded=true] .chev{transform:rotate(90deg)}
.sublabel{margin-bottom:6px;font-size:13px;font-weight:600;color:var(--muted)}
.row.block .hint{margin-top:6px}
.group-title{margin:18px 6px 8px;font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--muted)}
.sheet-body>.group-title:first-child{margin-top:0}
.label{flex:none;font-weight:500}
.row>.label{flex:0 0 7.2em}
.value{flex:1;min-width:0;text-align:right;color:var(--muted);overflow-wrap:anywhere;white-space:pre-line}
.value.good{color:var(--good)}
.value.bad{color:var(--bad)}
.row input[type=text],.search{display:block;flex:1;width:100%;min-width:0;height:44px;padding:0 14px;border:1px solid var(--line-strong);border-radius:14px;outline:0;background:var(--field);color:var(--text);font-size:16px;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s}
.search{margin:0 0 12px}
input.secret{-webkit-text-security:disc}
input::placeholder,textarea::placeholder{color:var(--faint)}
input:focus,textarea:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--ring)}
textarea{display:block;width:100%;min-height:48px;padding:11px 14px;border:1px solid var(--line-strong);border-radius:14px;outline:0;resize:vertical;background:var(--field);color:var(--text);font-size:16px;line-height:1.5;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s}
textarea[readonly]{color:var(--muted)}

.row.chevron{position:relative;padding-right:46px}
.row.chevron .value{color:var(--text);font-weight:500}
.row.chevron::after{content:"";position:absolute;top:50%;right:22px;width:8px;height:8px;margin-top:-6px;border-right:2px solid var(--faint);border-bottom:2px solid var(--faint);transform:rotate(45deg)}
.row.chevron select{position:absolute;inset:0;width:100%;height:100%;border:0;opacity:0;font-size:16px;-webkit-appearance:none;appearance:none}

.btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;height:44px;padding:0 20px;border:1px solid var(--line);border-radius:999px;background:var(--pick);color:var(--text);font-size:15px;font-weight:600;text-decoration:none;white-space:nowrap;transition:opacity .12s}
.btn:active{opacity:.7}
.btn.primary{border-color:var(--accent);background:var(--accent);color:var(--on-accent)}
.btn.danger{color:var(--bad)}
.btn.small{height:34px;padding:0 14px;font-size:13px}
.btn.small::after,.link::after{content:"";position:absolute;inset:-6px}
.btn:disabled{opacity:.5;cursor:default}
.row.actions{flex-wrap:wrap;gap:10px}
.row.actions .btn{flex:1 1 130px}
.link{position:relative;flex:none;padding:6px 4px 6px 8px;border:0;background:none;color:var(--link);font-size:14px;font-weight:600}
.link:active{opacity:.6}

.badge{display:inline-flex;flex:none;align-items:center;height:24px;padding:0 10px;border:1px solid var(--line);border-radius:999px;background:var(--thin);color:var(--muted);font-size:12px;font-weight:600;white-space:nowrap}
.badge.good{border-color:transparent;background:var(--good-bg);color:var(--good)}
.badge.bad{border-color:transparent;background:var(--bad-bg);color:var(--bad)}
.badge.accent{border-color:transparent;background:var(--soft);color:var(--link)}
.chip{display:grid;flex:none;place-items:center;width:38px;height:38px;border-radius:13px;background:var(--soft);color:var(--link)}
.chip.muted{background:var(--thin);color:var(--faint)}
.chip.good{background:var(--good-bg);color:var(--good)}
.chip.bad{background:var(--bad-bg);color:var(--bad)}

.hero{display:flex;align-items:center;gap:14px;padding:18px}
.hero .chip{width:48px;height:48px;border-radius:16px}
.eyebrow{font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--muted)}
.big{margin-top:2px;font-size:21px;font-weight:700;letter-spacing:-.015em;line-height:1.25;overflow-wrap:anywhere}
.banner{display:flex;align-items:flex-start;gap:10px;padding:12px 18px;font-size:14px}
.banner.bad{background:var(--bad-bg);color:var(--bad)}
.banner .ic{margin-top:2px}

.stats{display:grid;grid-template-columns:1fr 1fr}
.tile{padding:15px 18px;border-bottom:1px solid var(--line)}
.tile:nth-child(odd){border-right:1px solid var(--line)}
.tile:nth-last-child(-n+2){border-bottom:0}
.tile .k{font-size:12px;font-weight:500;color:var(--muted)}
.tile .v{margin-top:4px;font-size:26px;font-weight:700;letter-spacing:-.02em;line-height:1.2;overflow-wrap:anywhere}
.tile .s{margin-top:4px;font-size:12px;line-height:1.4;color:var(--muted)}
.meter{display:block;margin-top:8px}
.meter .track{fill:var(--line-strong)}
.meter .fill.good{fill:var(--good-fill)}
.meter .fill.warn{fill:var(--warn-fill)}
.meter .fill.bad{fill:var(--bad-fill)}

.row.log{align-items:flex-start}
.l1{font-size:14px;font-weight:600}
.l2{margin-top:1px;font-size:12.5px;color:var(--muted);overflow-wrap:anywhere}
.err{margin-top:4px;font-size:12.5px;color:var(--bad);overflow-wrap:anywhere}
.empty{padding:30px 20px;font-size:14px;text-align:center;color:var(--muted)}
.empty .t{margin-bottom:4px;font-size:15px;font-weight:600;color:var(--text)}

.intro{padding:14px 18px;border:1px solid var(--line);border-radius:22px;font-size:13.5px;line-height:1.6}
.explain{display:grid;gap:8px;padding:12px 18px 18px}
.explain .summary{font-size:14px}
.explain .state{padding:10px 13px;border:1px solid transparent;border-radius:14px;background:var(--thin);font-size:13.5px;line-height:1.5;color:var(--muted)}
.explain .state.active{border-color:var(--ring);background:var(--soft);color:var(--text)}
.switch{position:relative;flex:none;width:52px;height:32px;padding:0;border:0;border-radius:999px;background:var(--switch-off);transition:background-color .22s}
.switch::after{content:"";position:absolute;inset:-6px -4px}
.switch[aria-checked=true]{background:#34c759}
.knob{position:absolute;top:2px;left:2px;width:28px;height:28px;border-radius:50%;background:#fff;transition:transform .18s}
.switch[aria-checked=true] .knob{transform:translateX(20px)}

.segmented{display:flex;flex:1;padding:3px;border:1px solid var(--line);border-radius:999px;background:var(--thin)}
.segmented button{flex:1;height:34px;border:0;border-radius:999px;background:none;color:var(--muted);font-size:13px;font-weight:600;transition:background-color .15s}
.segmented button[aria-pressed=true]{background:var(--soft);color:var(--link)}

.result .meta{margin-bottom:6px;font-size:12.5px;font-weight:600}
.result.good .meta{color:var(--good)}
.result.bad .meta{color:var(--bad)}
.result .reply{white-space:pre-wrap;overflow-wrap:anywhere;-webkit-user-select:text;user-select:text}
.result.bad .reply{color:var(--bad)}
.result img{display:block;max-width:100%;height:auto;margin-top:10px;border-radius:14px}
.spin{flex:none;width:16px;height:16px;border:2px solid var(--line-strong);border-top-color:var(--link);border-radius:50%;animation:spin .8s linear infinite}
.btn.primary .spin{border-color:rgba(255,255,255,.35);border-top-color:#fff}
@keyframes spin{to{transform:rotate(360deg)}}

.savebar{position:fixed;bottom:calc(var(--tab-h) + env(safe-area-inset-bottom) + 12px);left:50%;z-index:8;display:none;align-items:center;gap:10px;width:calc(100% - 24px);max-width:520px;padding:10px 10px 10px 20px;border-radius:26px;transform:translateX(-50%)}
.savebar.show{display:flex}
.savebar .count{flex:1;font-size:14px;font-weight:600}
.toast{position:fixed;top:calc(env(safe-area-inset-top) + 14px);left:50%;z-index:30;width:max-content;max-width:calc(100% - 32px);padding:11px 18px;border-radius:22px;background:var(--toast);color:#fff;font-size:14px;font-weight:500;text-align:center;white-space:pre-line;opacity:0;pointer-events:none;transform:translateX(-50%)}
.toast.show{opacity:1}
.toast.bad{background:#b42318}

.mask{position:fixed;inset:0;z-index:20;display:flex;justify-content:center;background:var(--overlay)}
.mask.bottom{align-items:flex-end}
.mask.center{align-items:center;padding:24px}
.dialog{width:100%;max-width:344px;padding:22px;border-radius:30px}
.dialog h3{font-size:17px;font-weight:700}
.dialog p{margin-top:8px;font-size:14px;color:var(--muted);white-space:pre-line}
.dialog .actions{display:flex;gap:10px;margin-top:20px}
.dialog .actions .btn{flex:1}
.sheet{display:flex;flex-direction:column;width:100%;max-width:560px;max-height:86%;border-radius:32px 32px 0 0}
.sheet-head{position:relative;display:flex;align-items:center;justify-content:space-between;padding:24px 20px 10px}
.sheet-head::before{content:"";position:absolute;top:9px;left:50%;width:38px;height:5px;margin-left:-19px;border-radius:3px;background:var(--faint);opacity:.45}
.sheet-head strong{font-size:17px}
.sheet-body{padding:0 18px calc(18px + env(safe-area-inset-bottom));overflow:auto;-webkit-overflow-scrolling:touch}
.sheet-note{padding:8px 0;font-size:14px;white-space:pre-line}
.sheet-note.bad{color:var(--bad)}

.notice{display:block;width:calc(100% - 32px);max-width:420px;margin:calc(env(safe-area-inset-top) + 14vh) auto 24px;padding:36px 28px 28px;border-radius:32px;text-align:center}
.notice .logo{width:60px;height:60px;margin:0 auto 18px;border-radius:20px}
.notice .logo svg{width:28px;height:28px}
.notice h1{font-size:22px;font-weight:700;letter-spacing:-.01em}
.notice p{margin-top:10px;color:var(--muted);white-space:pre-line}
.notice .btn{margin-top:22px}
.notice .foot{padding:0;background:none;margin-top:18px;font-size:13px}

@media (min-width:600px){
.mask.bottom{align-items:center;padding:24px}
.sheet{border-radius:32px}
.sheet-head{padding-top:20px}
.sheet-head::before{display:none}
.row.actions .btn{flex:0 1 auto;min-width:140px}
.stats{grid-template-columns:repeat(4,1fr)}
.tile,.tile:nth-child(odd),.tile:nth-last-child(-n+2){border-top:0;border-right:1px solid var(--line);border-bottom:0}
.tile:last-child{border-right:0}
}
@media (min-width:900px){
.shell{display:flex}
.tabs{position:sticky;top:14px;right:auto;bottom:auto;left:auto;flex:none;flex-direction:column;align-self:flex-start;gap:4px;width:var(--side-w);height:calc(100vh - 28px);margin:14px 0 14px max(14px,env(safe-area-inset-left));padding:18px 12px;border-radius:30px}
.side-brand{display:flex;align-items:center;gap:10px;padding:2px 10px 18px;font-size:16px;font-weight:700}
.tab{flex:none;flex-direction:row;gap:12px;padding:10px 14px;border-radius:18px;font-size:14px}
.tab .ico{width:auto;height:auto}
.main{flex:1;padding-bottom:48px}
.appbar{padding:18px 32px 14px}
.brand{display:none}
.page-title{position:static;flex:1;width:auto;height:auto;margin:0;overflow:visible;clip:auto;font-size:22px;font-weight:700;letter-spacing:-.015em}
.page{max-width:880px;padding:10px 32px 0}
.savebar{bottom:24px;left:calc(50% + (var(--side-w) + 14px) / 2)}
}
@media (hover:hover) and (pointer:fine){
input,textarea,.row input[type=text],.search{font-size:14px}
.btn:hover{border-color:var(--link)}
.tab:not([aria-current=page]):hover{background:var(--thin)}
.link:hover{text-decoration:underline}
.card-head.click:hover{background:var(--thin)}
.row.pick:hover,.row.tpl:hover,.row.disclosure:hover{background:var(--thin)}
}
@media (prefers-contrast:more){:root{--line:#98989e;--line-strong:#717177}}
@media (prefers-contrast:more) and (prefers-color-scheme:dark){:root{--line:#79797d;--line-strong:#9c9ca2}}
@media (forced-colors:active){.card,.tabs,.savebar,.sheet,.dialog,.notice,.btn,.pill,.badge{border:1px solid CanvasText}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;
