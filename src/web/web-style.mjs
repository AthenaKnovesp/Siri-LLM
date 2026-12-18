/**
 * 设置面板使用不透明的纯色背景，跟随系统的浅色 / 深色模式。
 * 手机上底部是标签栏，宽屏左边是侧栏。适配刘海和底部横条，输入框字号不小于 16px，避免 iOS 自动放大。
 * 页面的内容安全策略不允许 style 属性和外部资源，所以样式全在这里。
 */
export const STYLE = `
:root{color-scheme:light dark;--bg:#f2f2f7;--surface:#fff;--bar:#e1e8f3;--thin:#f7f7fa;--field:#f2f2f7;--pick:#fff;--text:#161618;--muted:#505056;--faint:#696970;--accent:#005ec7;--on-accent:#fff;--link:#0054bd;--soft:#e5edff;--ring:#9ac5ff;--good:#055233;--good-bg:#dcf6e6;--bad:#971c12;--bad-bg:#fce6e5;--warn:#783f0a;--warn-bg:#fff0d1;--good-fill:#12b76a;--warn-fill:#f79009;--bad-fill:#f04438;--line:#e1e1e6;--line-strong:#c7c7cc;--switch-off:#797981;--switch-on:#148348;--overlay:rgba(0,0,0,.36);--toast:#28282c;--tab-h:74px;--side-w:200px}
@media (prefers-color-scheme:dark){:root{--bg:#000000;--surface:#1c1c1e;--bar:#262e3d;--thin:#27272a;--field:#303034;--pick:#3a3a3c;--text:#f5f5f7;--muted:#c2c2c9;--faint:#a3a3ab;--link:#96c6ff;--soft:#15385b;--ring:#3175bd;--good:#76eaa6;--good-bg:#193d2b;--bad:#ffb4ab;--bad-bg:#482425;--warn:#fcd34d;--warn-bg:#43351b;--good-fill:#32d583;--warn-fill:#fdb022;--bad-fill:#f97066;--line:#38383a;--line-strong:#545458;--switch-off:#898990;--switch-on:#169955;--overlay:rgba(0,0,0,.6);--toast:#404044}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%;background:var(--bg)}
body{margin:0;color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
h1,h2,h3,p{margin:0}
button,input,select,textarea{color:inherit;font:inherit}
button{cursor:pointer}
a{color:inherit}
.ic{display:block;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

.card,.appbar,.notice,.sheet,.dialog{background:var(--surface)}
.tabs,.savebar{background:var(--bar);border:1px solid var(--line-strong)}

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
.pill.warn{border-color:transparent;background:var(--warn-bg);color:var(--warn)}
.page{max-width:760px;margin:0 auto;padding:18px max(16px,env(safe-area-inset-right)) 0 max(16px,env(safe-area-inset-left))}
.page>.slot+.slot{margin-top:16px}

.tabs{position:fixed;right:max(12px,env(safe-area-inset-right));bottom:calc(10px + env(safe-area-inset-bottom));left:max(12px,env(safe-area-inset-left));z-index:6;max-width:560px;margin:0 auto;display:flex;gap:2px;padding:6px;border-radius:32px}
.side-brand{display:none}
.tab{position:relative;display:flex;flex:1;flex-direction:column;align-items:center;gap:1px;min-width:0;padding:6px 0 5px;border:0;border-radius:26px;background:none;color:var(--muted);font-size:11px;font-weight:600;transition:background-color .2s,color .2s}
.tab .ico{display:grid;place-items:center;width:30px;height:26px}
.tab[aria-current=page]{background:var(--accent);color:var(--on-accent)}

.card{overflow:hidden;border-radius:24px}
.card-head{display:flex;align-items:center;gap:12px;padding:16px 18px}
.card-head h2{font-size:17px;font-weight:650;letter-spacing:-.01em;line-height:1.3}
.card-head.click{cursor:pointer;-webkit-user-select:none;user-select:none}
@media (max-width:559px){
.page[data-page=models]{padding-top:12px}
.page[data-page=models]>.slot+.slot{margin-top:12px}
.page[data-page=models] .card-head{min-height:48px;padding-block:9px}
}
.hint{margin-top:2px;font-size:13px;line-height:1.4;color:var(--muted);overflow-wrap:anywhere;white-space:pre-line}
.grow{flex:1;min-width:0}
.foot{padding:12px 18px 14px;background:var(--thin);font-size:12.5px;line-height:1.55;color:var(--muted);white-space:pre-line}
.chev{display:grid;flex:none;color:var(--faint);transition:transform .2s}
.card.open .chev{transform:rotate(90deg)}

.card>*+*,.list>*+*{border-top:1px solid var(--line)}
.list.boxed{overflow:hidden;border:1px solid var(--line);border-radius:18px;background:var(--thin)}
.row{display:flex;align-items:center;gap:12px;width:100%;min-height:52px;margin:0;padding:11px 18px}
button.row{border:0;background:none;text-align:left}
.row.block{display:block}
.row.wait{gap:10px;font-size:14px;color:var(--muted)}
.row.pick,.row.tpl,.row:is(.provider,.provider-group){min-height:48px;font-size:15px;overflow-wrap:anywhere}
.row.pick:active,.row.tpl:active,.row:is(.provider,.provider-group):active{background:var(--soft)}
.provider-item{display:flex;align-items:center}
.row:is(.provider,.provider-group){min-width:0;gap:10px;padding:12px 8px 12px 18px}
.delete-provider{display:grid;place-items:center;flex:none;width:44px;height:44px;margin-right:6px;border:0;border-radius:12px;background:none;color:var(--bad)}
.delete-provider:is(:hover,:active){background:var(--thin)}
.row:is(.provider,.provider-group) .l1{font-size:15px}
.provider-group .provider-account{font-size:12px;font-weight:400;color:var(--muted)}
.provider-group .l1,.provider-group .l2,.provider .l1{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pick>.grow,.hero .big,.hero .eyebrow{overflow-wrap:anywhere;white-space:normal}
.provider-meta{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;margin-top:4px}
.provider-meta .badge{margin-left:auto;padding-inline:8px}
.provider-modes span{white-space:nowrap}
@media (max-width:380px){
.row:is(.provider,.provider-group){gap:6px;padding-inline:12px 4px}
}
:is(.row.provider-group,.row.provider,.hero) .chip{color:var(--text);background:var(--thin)}
:is(.row.provider-group,.row.provider,.hero) .chip .ic{width:23px;height:23px}
:is(.row.provider-group,.row.provider,.hero) .chip:has(use[href="#ic-relay"]){color:var(--link);background:var(--soft)}
.sprites{position:absolute}
.row:is(.provider,.provider-group)>.ic{color:var(--faint)}
.row:is(.provider,.provider-group):focus-visible,.row.pick:focus-visible{outline-offset:-3px}
.caps,.cap{display:inline-flex;align-items:center;gap:5px}
.caps{flex:none}
.pick .caps{margin-left:auto;justify-content:flex-end}
.cap{padding:3px;color:var(--link);border-radius:6px;background:var(--soft)}
.cap.thinking{color:#6b44ac;background:#f0eafa}
.cap.tools{color:var(--muted);background:var(--line)}
.cap.fast{color:var(--warn);background:var(--warn-bg)}
.cap.image{color:var(--good);background:var(--good-bg)}
@media (prefers-color-scheme:dark){.cap.thinking{color:#d5b9ff;background:#3d2a55}}
.caps.legend{display:flex;flex-wrap:wrap;gap:6px 12px;margin:0 0 12px;font-size:12px;font-weight:500}
.legend .cap{padding:0;background:none}
.row.pick{gap:8px;padding-inline:12px;background:var(--surface)}
.row.pick[aria-pressed]::before{content:"";display:grid;place-items:center;flex:none;width:20px;height:20px;border:1px solid var(--faint);border-radius:50%}
.row.pick[aria-pressed=true]::before{content:"✓";color:var(--surface);background:var(--link);border-color:var(--link);font-size:14px;font-weight:700}
.row.pick.latest{position:relative}
.row.pick.latest::after{content:"";position:absolute;inset:4px;border:1px dashed var(--link);border-radius:14px;pointer-events:none}
.model-filter{display:flex;align-items:center;gap:8px}
.model-filter .segmented{flex:none}
.model-filter .segmented button{height:40px;flex:auto;padding:0 12px;white-space:nowrap}
.model-filter+.row{padding-inline:0}
@media (max-width:380px){.pick .caps{gap:2px}.caps.legend{gap:6px}}
.brands{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.brand-pick{display:flex;align-items:center;justify-content:center;gap:7px;min-height:48px;padding:6px;border:1px solid var(--line);border-radius:14px;background:var(--thin);font-size:14px;font-weight:600}
.brand-pick:active{background:var(--soft)}
.brand-pick[data-id=relay] .ic{color:var(--link)}
@media (max-width:410px){.brand-pick{flex-direction:column;gap:4px;font-size:13px}}
.row.link-row{justify-content:center;font-size:14px;font-weight:600;color:var(--link)}
.row.block .hint{margin-top:6px}
.group-title{margin:18px 6px 8px;font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--muted)}
.sheet-body>.group-title:first-child{margin-top:0}
.label{flex:none;font-weight:500}
.row>.label{flex:0 0 7.2em}
.value{flex:1;min-width:0;text-align:right;color:var(--muted);overflow-wrap:anywhere;white-space:pre-line}
.page[data-page=settings] :is(.card-head,.row){min-height:56px;padding-block:6px}
.page[data-page=settings] .row{display:grid;grid-template-columns:minmax(0,min(6em,40%)) minmax(0,1fr)}
.page[data-page=settings] .row>:is(.label,.value){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.page[data-page=settings] .row.chevron .value{width:100%;margin:0;text-align:right}
.page[data-page=settings] .row input{text-align:right;text-overflow:ellipsis}
.page[data-page=settings] :is(h2,.hint,.check-head .grow){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.page[data-page=settings] .row:is(.actions,.reset){display:flex}
.page[data-page=settings] .row.block{display:block}
.page[data-page=settings] .cleanup-item>.ic{justify-self:end}
.page[data-page=settings] .legal-fields .row{align-items:start;padding-block:12px}
.page[data-page=settings] .diagnostic-fields .row{grid-template-columns:max-content minmax(0,1fr)}
.page[data-page=settings] :is(.legal-fields,.diagnostic-fields) .value{white-space:normal;overflow:visible;text-overflow:clip}
.diagnostic-fields .l2{display:block}
.performance-list{display:grid;gap:10px}
.page[data-page=settings] .performance-list .check-body{margin:0;white-space:pre-line;overflow:visible;text-overflow:clip}
.account-variables{display:grid;gap:4px;margin-top:6px;font-size:.8rem;font-weight:400;line-height:1.5;color:var(--muted);white-space:normal;overflow-wrap:anywhere}
.account-variables .variable-usage{margin-top:8px}
.value.good{color:var(--good)}
.value.bad{color:var(--bad)}
.row input,.search{display:block;flex:1;width:100%;min-width:0;height:44px;padding:0 14px;border:1px solid var(--line-strong);border-radius:14px;outline:0;background:var(--field);color:var(--text);font-size:16px;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s}
.model-filter .search{height:48px}
input::placeholder,textarea::placeholder{color:var(--faint)}
input:focus,textarea:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--ring)}
textarea{display:block;width:100%;min-height:48px;padding:11px 14px;border:1px solid var(--line-strong);border-radius:14px;outline:0;resize:vertical;background:var(--field);color:var(--text);font-size:16px;line-height:1.5;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s}
textarea[readonly]{color:var(--muted)}

.row.chevron{--select-w:224px;position:relative;padding-block:6px;cursor:pointer}
.row.chevron>.label{flex-basis:auto}
.row.assignment{display:grid;grid-template-columns:max-content minmax(0,1fr) 44px;gap:8px;padding:8px 16px}
.task-name{display:flex;align-items:center;gap:8px;white-space:nowrap}
.task-name .ic{color:var(--link)}
.task-name .label{font-weight:600}
.assignments .row.chevron{min-width:0;min-height:44px;padding:0}
.assignments .row.chevron .value{flex:1;min-width:0;min-height:44px;padding-inline:10px 32px;line-height:26px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.image-task .row.chevron .value{white-space:normal;line-height:1.4;align-content:center}
.assignments .value:has(.option-provider){display:flex;align-items:center}
.value .option-model{min-width:0;overflow:hidden;text-overflow:ellipsis}
.option-provider{margin-left:auto;color:var(--muted);font-size:.88em;white-space:nowrap}
.value .option-provider{flex:none;max-width:50%;overflow:hidden;text-overflow:ellipsis}
.task-off{grid-column:2/-1;justify-self:end;color:var(--muted);font-size:13px;white-space:nowrap}
.check-action{display:inline-grid;place-items:center;min-height:44px;min-width:44px;white-space:nowrap;touch-action:manipulation}
.link.check-action:disabled{cursor:default;color:var(--muted);text-decoration:none}
.task-target,.assignment>.row:not(.chevron),.check-feedback{grid-column:1/-1;min-width:0;padding:0;overflow-wrap:anywhere}
.check-feedback{font-size:13px;color:var(--muted)}
.check-head{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px}
summary.check-head{flex-wrap:nowrap;min-height:44px;cursor:pointer;list-style:none}
.check-time{white-space:nowrap}
.check-more{display:inline-flex;flex:none;align-items:center;gap:2px;margin-left:auto;color:var(--link)}
.check-body{margin:0;padding:10px 12px;border-radius:12px;background:var(--thin);line-height:1.55}
.check-body p{margin-bottom:4px;color:var(--text);font-weight:600}
.check-error{color:var(--bad)}
.check-status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (max-width:380px){
.row.assignment{padding-inline:12px}
.task-name{gap:4px}
}
@media (min-width:560px){
.row.assignment{padding:14px 18px;column-gap:12px}
}
.row.chevron .value{position:relative;flex:0 1 var(--select-w);margin-left:auto;padding:8px 36px 8px 13px;border:1px solid var(--line);border-radius:12px;background:var(--thin);color:var(--text);font-weight:500;text-align:left;transition:background-color .15s,border-color .15s}
.row.chevron .value::after{content:"";position:absolute;top:50%;right:15px;width:8px;height:8px;border-right:2px solid var(--faint);border-bottom:2px solid var(--faint);transform:translateY(-70%) rotate(45deg)}
.row.chevron select{position:absolute;inset:0;width:100%;height:100%;margin:0;border:0;opacity:0;font-size:16px;cursor:pointer;-webkit-appearance:none;appearance:none}
.row.chevron:has(select:disabled),.row.chevron select:disabled{cursor:default}
.row.chevron:has(select:disabled) .value{background:var(--surface);color:var(--muted);border-style:dashed}
.row.chevron:has(select:disabled) .value::after{display:none}
.row.chevron:focus-within .value{border-color:var(--link);outline:2px solid var(--ring);outline-offset:1px}
.assignments .row.chevron select{inset:0;max-width:100%}

@supports (appearance:base-select) and selector(select::picker(select)){
.row.chevron select,.row.chevron select::picker(select){appearance:base-select}
.row.chevron select{opacity:1;padding:0;outline:none;background:transparent;color:transparent}
.row.chevron select::picker-icon{display:none}
.assignments .row.chevron select::picker(select){margin-inline-end:0}
.row.chevron:has(select:open) .value::after{border-color:var(--link);transform:translateY(-25%) rotate(225deg)}
.row.chevron select::picker(select){
box-sizing:border-box;position-area:block-end span-inline-start;justify-self:end;position-try-fallbacks:flip-block;margin:0 18px 0 0;
inline-size:max-content;min-inline-size:min(var(--select-w),100% - 36px);max-inline-size:min(360px,100% - 36px);max-block-size:min(400px,46dvh);
overflow:auto;overscroll-behavior:contain;padding:6px;border:1px solid var(--line);border-radius:18px;background:var(--surface);color:var(--text);box-shadow:0 8px 28px rgba(0,0,0,.14),0 2px 6px rgba(0,0,0,.06)
}
.row.chevron option{display:flex;align-items:center;gap:12px;min-height:44px;padding:9px 12px;border-radius:12px;background:transparent;color:var(--text);font-size:15px;white-space:normal;overflow-wrap:anywhere;cursor:pointer}
.row.chevron option:enabled:not(:checked):is(:hover,:active){background:var(--field)}
.row.chevron option:checked{background:var(--soft);color:var(--link);font-weight:600}
.row.chevron option::checkmark{order:1;margin-left:auto;color:currentColor}
.row.chevron option:has(.option-provider)::checkmark{margin-left:0}
.row.chevron option .option-provider{white-space:normal;text-align:right}
.row.chevron option:focus-visible{outline:2px solid var(--link);outline-offset:-2px}
.row.chevron option:disabled{color:var(--faint);cursor:default}
.row.chevron option[value="__add__"]{position:relative;margin-top:9px;color:var(--link);font-weight:600}
.row.chevron option[value="__add__"]::before{content:"";position:absolute;inset:-5px 10px auto;border-top:1px solid var(--line)}
@media (forced-colors:active){.row.chevron select{forced-color-adjust:none}.row.chevron select::picker(select),.row.chevron option{forced-color-adjust:auto}}
}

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
.link.cleanup{min-height:44px;color:var(--bad)}
.row.cleanup-item{justify-content:space-between}
.row.pick+.row.pick,.row.tpl+.row.tpl,.cleanup-item+.cleanup-item{border-top:1px solid var(--line)}
.cleanup-item .ic{color:var(--faint)}
.cleanup-item:active{background:var(--thin)}
.card>.row.reset{border-top:1px solid var(--line);color:var(--bad);justify-content:center;font-weight:500}
.row.reset:active{background:var(--bad-bg)}
.row.reset:focus-visible,.cleanup-item:focus-visible{outline-offset:-3px}

.badge{display:inline-flex;flex:none;align-items:center;height:24px;padding:0 10px;border:1px solid var(--line);border-radius:999px;background:var(--thin);color:var(--muted);font-size:12px;font-weight:600;white-space:nowrap}
.pill.good,.badge.good{border-color:transparent;background:var(--good-bg);color:var(--good)}
.pill.bad,.badge.bad{border-color:transparent;background:var(--bad-bg);color:var(--bad)}
.badge.accent{border-color:transparent;background:var(--soft);color:var(--link)}
.chip{display:grid;flex:none;place-items:center;width:38px;height:38px;border-radius:13px;background:var(--soft);color:var(--link)}

.hero .row{gap:8px;padding-block:9px;overflow-wrap:anywhere}
.hero .row>.label{flex-basis:2em}
.hero .chip{width:34px;height:34px}
.hero .big{font-weight:600}
.hero .provider-meta{margin-top:2px;font-size:12.5px;color:var(--muted)}
.hero .badge{height:20px;padding-inline:6px;margin-left:0}
.last-test{flex:1;min-width:0;text-align:right;font-size:13px}
.last-test .label{margin-right:6px;font-size:12px;color:var(--muted)}
@media (max-width:380px){.row:has(>.last-test)>.btn{padding-inline:12px}.last-test{font-size:12px}}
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

.row.log{padding-block:8px}
.log-title{font-size:14px;overflow-wrap:anywhere}
.log details:not([open]) .log-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.log .ic{color:var(--faint)}
.l1{font-size:14px;font-weight:600}
.l2{margin-top:1px;font-size:12.5px;color:var(--muted);overflow-wrap:anywhere}
.err{margin-top:4px;font-size:12.5px;color:var(--bad);overflow-wrap:anywhere}
.empty{padding:30px 20px;font-size:14px;text-align:center;color:var(--muted)}
.empty .t{margin-bottom:4px;font-size:15px;font-weight:600;color:var(--text)}

.feature{display:grid;place-items:center;flex:none;width:50px;min-height:44px;padding:0;border:0;border-radius:16px;background:none;touch-action:manipulation}
.feature:focus-visible{outline-color:var(--link);outline-offset:2px}
.feature:active .switch{opacity:.8}
.row input:disabled{color:var(--muted);background:var(--thin);cursor:default}
.switch{position:relative;flex:none;width:50px;height:30px;border-radius:999px;background:var(--switch-off);transition:background-color .18s}
.feature[aria-checked=true] .switch{background:var(--switch-on)}
.knob{position:absolute;top:2px;left:2px;width:26px;height:26px;border-radius:50%;background:var(--on-accent);transition:transform .18s}
.feature[aria-checked=true] .knob{transform:translateX(20px)}
@media (forced-colors:active){.switch{outline:1px solid ButtonText}.knob{background:ButtonText}}

.segmented{display:flex;flex:1;padding:3px;border:1px solid var(--line);border-radius:999px;background:var(--thin)}
.segmented button{flex:1;height:34px;border:0;border-radius:999px;background:none;color:var(--muted);font-size:13px;font-weight:600;transition:background-color .15s}
.segmented button[aria-pressed=true]{background:var(--soft);color:var(--link)}

.result .meta{display:block;font-size:13px;font-weight:600}
.result summary{display:flex;align-items:center;gap:4px;min-height:44px;margin-block:-6px;color:var(--link);font-size:13px;cursor:pointer}
summary::-webkit-details-marker{display:none}
.result summary .meta{margin-right:auto}
details[open]>summary .ic{transform:rotate(90deg)}
.result.good .meta{color:var(--good)}
.result .reply{margin-top:6px;white-space:pre-wrap;overflow-wrap:anywhere;-webkit-user-select:text;user-select:text}
.result.bad .meta,.result.bad .reply{color:var(--bad)}
.result-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.result-head .meta{min-width:0;overflow-wrap:anywhere}
.view-image{display:grid;place-items:center;min-width:44px;min-height:44px;padding:0}
.preview .sheet{max-width:760px;max-height:100%;border-radius:24px}
.preview .sheet-head{padding-block:6px}
.preview .sheet-head::before{display:none}
.preview .link{min-width:44px;min-height:44px}
.preview-image{display:block;margin:auto;max-width:100%;max-height:72vh;max-height:72dvh;object-fit:contain;border-radius:14px}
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
.card>.editor-mask{z-index:15;border:0}
.editor-mask .sheet{max-height:min(94%,100% - env(safe-area-inset-top))}
.editor-mask .sheet-body{padding:0 0 env(safe-area-inset-bottom)}
.editor-mask .sheet-body>*+*{border-top:1px solid var(--line)}
.editor-mask .sheet-head{border-bottom:1px solid var(--line);padding:15px 14px 5px 18px}
.editor-buttons{display:flex;align-items:center;gap:12px}
.sheet-head>.editor-buttons{flex:none}
.editor-buttons .link:disabled{color:var(--muted)}
.editor-mask .sheet-head .link{min-height:44px;min-width:44px}
.editor-mask .sheet-head .link:first-child{color:var(--muted)}
.editor-mask .row{min-height:46px;padding-block:5px;gap:8px}
.editor-mask .err.row:empty{display:none}
.editor-mask .row>.label{flex-basis:5em}
.editor-mask .row.chevron{--select-w:100%}
.editor-mask .row.actions{padding-block:10px}
.editor-mask .actions .btn{flex:0 1 auto;min-width:max-content;padding-inline:14px}
body:has(.mask){overflow:hidden}
/* 模型页和弹窗共用固定的外层。键盘引起的文档滚动不会把弹窗和背景一起推离屏幕。 */
@media (max-width:899px),(pointer:coarse){
body:has(.page[data-page=models]){position:fixed;inset:0}
.shell:has(.page[data-page=models]){min-height:0;height:100dvh;overflow-y:auto}
body:has(.mask.bottom) .shell{overflow-y:hidden}
.mask.bottom{position:absolute}
}
.mask.center{align-items:center;padding:max(24px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left))}
.dialog{width:100%;max-width:380px;max-height:100%;overflow:auto;overflow-wrap:anywhere;padding:22px;border-radius:30px}
.dialog h3{font-size:17px;font-weight:700}
.dialog p{margin-top:8px;font-size:14px;color:var(--muted);white-space:pre-line}
.dialog .actions{display:flex;gap:10px;margin-top:20px}
.dialog .actions .btn{flex:1}
.sheet{display:flex;flex-direction:column;min-width:0;width:100%;max-width:560px;max-height:86%;overflow:hidden;border-radius:32px 32px 0 0}
.sheet-head{position:relative;display:flex;flex:none;align-items:center;justify-content:space-between;padding:24px 20px 10px}
.sheet-head::before{content:"";position:absolute;top:9px;left:50%;width:38px;height:5px;margin-left:-19px;border-radius:3px;background:var(--faint);opacity:.45}
.sheet-head strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:17px}
.sheet-body{min-height:0;padding:0 18px calc(18px + env(safe-area-inset-bottom));overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
.sheet-note{padding:8px 0;font-size:14px;white-space:pre-line}
.sheet-note.bad{color:var(--bad)}
.sheet-body .big{overflow-wrap:anywhere}

.notice{display:block;width:calc(100% - 32px);max-width:420px;margin:calc(env(safe-area-inset-top) + 14vh) auto 24px;padding:36px 28px 28px;border-radius:32px;text-align:center}
.notice .logo{width:60px;height:60px;margin:0 auto 18px;border-radius:20px}
.notice .logo svg{width:28px;height:28px}
.notice h1{font-size:22px;font-weight:700;letter-spacing:-.01em}
.notice p{margin-top:10px;color:var(--muted);white-space:pre-line}
.notice.answer{width:calc(100% - 2 * max(16px,env(safe-area-inset-left),env(safe-area-inset-right)));max-width:680px;margin:calc(env(safe-area-inset-top) + 16px) auto calc(env(safe-area-inset-bottom) + 16px);padding:20px;border-radius:24px;text-align:left;overflow-wrap:anywhere}
.answer header{padding-bottom:16px;border-bottom:1px solid var(--line)}
.answer h1{line-height:1.3;text-wrap:balance}
.answer h1.label{font-size:16px;color:var(--muted)}
.answer header p{margin-top:6px;font-size:16px}
.answer article{display:flex;flex-direction:column;gap:12px;margin-top:16px;font-size:17px;line-height:1.6}
.answer article p{margin:0;color:var(--text);white-space:pre-wrap}
.answer article h2{font-size:18px;line-height:1.4}
.answer article ul,.answer article ol{margin:0;padding-left:1.4em}
.answer li+li{margin-top:4px}

@media (min-width:600px){
.mask.bottom{align-items:center;padding:24px}
.sheet{border-radius:32px}
.sheet-mask .sheet-body{margin:0 8px 16px 0;padding:0 10px 2px 18px;scrollbar-width:thin;scrollbar-color:var(--faint) transparent}
.sheet-head{padding-top:20px}
.sheet-head::before{display:none}
.editor-mask .sheet-head{padding-block:5px}
.row.actions .btn{flex:0 1 auto;min-width:140px}
.stats{grid-template-columns:repeat(4,1fr)}
.tile,.tile:nth-child(odd),.tile:nth-last-child(-n+2){border-top:0;border-right:1px solid var(--line);border-bottom:0}
.tile:last-child{border-right:0}
}
@media (min-width:900px){
:root{--side-inset:max(20px,env(safe-area-inset-left))}
.shell{display:flex;max-width:calc(var(--side-w) + 900px);margin:0 auto}
.tabs{position:sticky;background:var(--surface);top:20px;right:auto;bottom:auto;left:auto;flex:none;flex-direction:column;align-self:flex-start;gap:4px;width:var(--side-w);max-height:calc(100vh - 40px);overflow-y:auto;margin:20px 0 20px var(--side-inset);padding:10px;border-color:var(--line);border-radius:22px}
.side-brand{display:flex;flex:none;align-items:center;gap:10px;margin:0 6px 6px;padding:6px 2px 16px;border-bottom:1px solid var(--line);font-size:16px;font-weight:700}
.side-brand .logo{width:32px;height:32px;border-radius:10px}
.tab{flex:none;flex-direction:row;gap:12px;min-height:44px;padding:10px 14px;border-radius:12px;font-size:14px}
.tab .ico{width:auto;height:auto}
.tab[aria-current=page]{background:var(--soft);color:var(--link);font-weight:700}
.tab[aria-current=page]::after{content:"";width:6px;height:6px;margin-left:auto;background:currentColor;border-radius:50%}
.main{flex:1;padding-bottom:100px}
.appbar{padding:34px 24px 18px;background:var(--bg);border-bottom:0}
.brand{display:none}
.page-title{position:static;flex:1;width:auto;height:auto;margin:0;overflow:visible;clip:auto;font-size:22px;font-weight:700;letter-spacing:-.015em}
.page{max-width:880px;padding:0 24px}
.savebar{bottom:24px;left:calc(50% + (var(--side-w) + var(--side-inset)) / 2)}
}
@media (hover:hover) and (pointer:fine){
input,textarea,.row input,.search{font-size:14px}
.btn:hover{border-color:var(--link)}
.link:hover{text-decoration:underline}
.cleanup-item:hover .ic{color:var(--bad)}
.tab:not([aria-current=page]):hover,.cleanup-item:hover,.card-head.click:hover,.row.pick:hover,.row.tpl:hover,.row:is(.provider,.provider-group):hover{background:var(--thin)}
.row.chevron:has(select:enabled:hover):not(:focus-within) .value{background:var(--field);border-color:var(--line-strong)}
@supports not (appearance:base-select){.row.chevron select{left:auto;right:18px;max-width:min(var(--select-w),100% - 36px)}}
}
@supports (font:-apple-system-body){
html{font:-apple-system-body}
body,.row.pick,.row:is(.provider,.provider-group),.btn,.value,.link,.hero .big{font-size:1rem}
.card-head h2,.dialog h3,.sheet-head strong{font-size:1.08rem}
.hint,.foot,.dialog p,.l2,.eyebrow,.log-title{font-size:.88rem}
input,textarea,select,.row input,.search{font-size:max(16px,1rem)}
.dialog .actions{flex-wrap:wrap}
.dialog .actions .btn{min-width:max-content}
}
@media (prefers-contrast:more){:root{--line:#98989e;--line-strong:#717177}}
@media (prefers-contrast:more) and (prefers-color-scheme:dark){:root{--line:#79797d;--line-strong:#9c9ca2}}
@media (forced-colors:active){.card,.tabs,.savebar,.sheet,.dialog,.notice,.btn,.pill,.badge{border:1px solid CanvasText}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;
