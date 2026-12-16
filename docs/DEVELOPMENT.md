# 开发说明

## 命令和目录

```bash
npm test                         # 全部测试（不会访问外网）
npm run build                    # 打包脚本并生成四个工具的配置
npm run dev                      # 在电脑上预览设置面板
```

`npm run dev` 之后打开 <http://localhost:5191/>（需要 Node 22.2 以上）。它把浏览器的请求交给真正的 `src/web/web.mjs`，模型、画图、模型列表、余额由一个本地的假服务代答，所以「测试连接」「选择」「一键测试」都有结果；数据只存在内存里。看手机上的效果，把浏览器窗口调成手机宽度即可。改了 `src/web/web-style.mjs` 里的样式，刷新页面就能看到，不用重启（改 `src/web/web-client.mjs` 要重启）。

对照真实抓包样本（前三个指向抓到的 SSE 响应文件，视觉智能的是整段 HAR；没设置时对应的测试会跳过）：

```bash
SIRI_SAMPLE=/路径/文字回答样本 SIRI_IMAGE_SAMPLE=/路径/画图回答样本 SIRI_COMPOSE_SAMPLE=/路径/创作回答样本 SIRI_VISION_HAR=/路径/视觉智能的抓包.har npm test
```

在电脑上用打包好的脚本真实调用一次，不用等手机上的 Siri（会依次演示对话、账号名、面板，生成了图片的话还会把图取回来存到临时目录）：

```bash
E2E_PROVIDER=deepseek E2E_KEY=你的密钥 node e2e.mjs
E2E_PROVIDER=deepseek E2E_KEY=对话密钥 E2E_IMAGE_PROVIDER=openai E2E_IMAGE_KEY=画图密钥 node e2e.mjs "画一只小企鹅"
```

目录：

```
src/siri/main.mjs         对话脚本：解析 Siri 请求 → 问模型 → （画图）→ 生成 Siri 响应
src/panel/account.mjs      账号信息脚本：生成账号名
src/features/serve-image.mjs  本地图片脚本：返回存好的图片
src/panel/panel.mjs        Surge 面板脚本
src/core/notify.mjs       发通知（$notification，Quantumult X 用 $notify；发不出去也不影响脚本）
src/web/web.mjs          设置面板脚本：路由、入口跳转、令牌和跨站检查
src/web/web-api.mjs      设置面板的后端接口（状态、保存、测试、模型列表、画图测试、余额……）
src/security/web-auth.mjs     设置面板的访问令牌
src/web/web-page.mjs     设置面板的页面外壳、响应头（内容安全策略）、提示页
src/web/web-icons.mjs    设置面板内嵌的图标和供应商品牌标志
src/web/web-client.mjs   设置面板的网页端程序（在手机浏览器里运行；页面直接用它的源码）
src/web/web-style.mjs    设置面板的样式（纯色卡片、浅色和深色、手机底部标签栏 / 宽屏侧栏）
src/config/settings.mjs     面板里保存的设置，和模块参数合并
src/config/settings-rules.mjs  面板提交的值的校验规则（每个模块参数一条）
src/models/models.mjs       获取模型列表并校验服务商声明的能力
src/models/model-family.mjs 按系列、型号和发布日期筛选每系最新模型
src/models/model-cache.mjs  分账号存储模型目录与参数验证记录
src/models/modes.mjs        任务继承、模型规格、最终参数和协议限制
src/models/mode-view.mjs    面板的档位选项、参数预览和冲突提示
src/security/digest.mjs       会话与模型缓存共用的本地 SHA-256 摘要
src/models/test-model.mjs   测试模型（Surge 面板和设置面板共用）
src/core/now.mjs          「当前时间」说明
src/features/compose.mjs      创作（写作工具里的「撰写」）：内置提示词、输出格式、把回答拆成正文和三条建议
src/features/vision.mjs       视觉智能（相机识图）：内置提示词、不能识图时的说明、标题
src/features/features.mjs     接管项：按 User-Agent 认出是哪个功能发的请求、各自的开关和说明
src/core/headers.mjs      读请求头（名字不分大小写）
src/config/config.mjs       参数解析与校验
src/config/providers.mjs    服务商表（想再兼容一家，在这里加一行；`textOnly` 标出不能识图的型号，`body` 是对话请求里固定带的参数）
src/config/custom.mjs       自定义服务商：设置项的名字、接口格式和模板、请求头 / 请求体参数的校验、整理成配置
src/config/urls.mjs         服务商地址的整理（自动补 /v1、Azure 的资源地址和 api-version、认 Google 的地址）
src/llm/index.mjs          构造请求、解析 OpenAI / Claude 两种格式的返回（含工具调用）、请求被对方断开、上游回 503 时重发一次（fetchWithRetry）
src/features/image.mjs        画图工具、画图接口（Google 地址走 Gemini 原生 :generateContent，其余是 /images/generations）、把图片存到本地；生成加下载共用一份时间额度
src/features/balance.mjs      余额查询（带缓存）
src/siri/siri.mjs         Siri（千问协议）的请求解析与响应事件生成（文字、画图）
src/core/state.mjs        请求结果和请求记录、余额缓存、本地图片的持久化
src/siri/session.mjs      追问的前文：回答后存下对话，追问时按会话号取回
src/core/bytes.mjs        base64（解码不复制长字符串，省手机内存）与图片格式 / 尺寸识别
src/core/budget.mjs       一次问话里共用的时间额度
src/core/log.mjs          不带 emoji 的日志；脚本结束时交出结果（Quantumult X、Stash 的格式不同）
src/core/platform.mjs     当前是哪个代理工具，及报错里对应的说法
src/core/forward.mjs      Quantumult X 的「原样放行」：脚本重发原请求
src/core/constants.mjs    要拦截的主机名与 pattern
src/build/arguments.mjs    模块参数表（各工具的配置文件由它生成）
src/build/module.mjs       生成四个配置：.sgmodule（Surge）、.lpx（Loon）、.quanx.conf（Quantumult X）、.stoverride（Stash）
src/core/deps.mjs         统一从 util 取用工具；补上 Loon / Stash 删存储、Quantumult X 取二进制
dev/panel-server.mjs 在电脑上预览设置面板（npm run dev）
test/fake-dom.mjs、test/panel-harness.mjs  在 Node 里运行设置面板网页端程序的假浏览器和测试台
test/platform-env.mjs  Loon / Quantumult X / Stash 的假运行环境（Surge 的是 surge-env.mjs）
test/platforms.test.mjs  检查四个配置文件的写法和一致性。platform-runtime.test.mjs 在四个平台的模拟环境里跑打包后的脚本
test/stash-arguments.test.mjs  按官方文档核对 Stash 覆写参数的声明和代入；yaml-subset.mjs 是配套的严格 YAML 解析器
```

- 为什么不用 util 的包入口：它在加载时会解析整个 `$argument`，日志开到 `DEBUG` 会把密钥打出来，它的 `qs.parse` 还会截断含 `=` 的值、遇到单独的 `%` 直接抛错。所以参数由 `src/config/config.mjs` 自己解析，只按需引入 util 的具体模块，见 `src/core/deps.mjs`。
- 测试跑的是最终打包出来的脚本：放进一个只有 Surge（或 Loon / Quantumult X / Stash）全局变量的沙盒里，没有 Node 的 `require` / `process`。打包结果必须是纯 ASCII，所以源码里正则里的中文要写成 Unicode 转义。
- 四个工具的差别只在三处：配置文件的写法（`src/build/module.mjs`）、脚本交出结果的方式（`src/core/log.mjs` 的 `complete`）、存储删除和二进制请求（`src/core/deps.mjs`）。本地回复统一写成 Surge 的 `{response:{…}}`，放行统一写成 `{}`，由 `complete` 转成各工具认的格式。
- 模块参数、`argument=`、代码三处都由 `src/build/arguments.mjs` 保持一致，测试会检查。面板还可保存 `ComposeProvider`、`ComposeModel`、`VisionProvider`、`VisionModel` 以及自定义服务商字段，由 `src/config/settings-rules.mjs` 校验。
- Stash 的覆写参数（`arguments`）同样由参数表生成：只有 `1` / `0` 的做成 `switch`，有固定选项的做成 `select`，其余是 `input`。Stash 脚本的 `argument` 是字符串，所以每个脚本和磁贴写成 `{"名称":${args.名称|json},…}`，Stash 代入后脚本拿到一段 JSON 文本，`parseArgument` 解开它（开关的 `true` / `false` 变成 `1` / `0`）。万一 Stash 没有代入（模板原样留在 `$argument` 里），`parseArgument` 解析出来是空，设置面板里存的设置照常生效。
- 设置面板的网页端程序（`src/web/web-client.mjs`）是一个自给自足的函数，页面把它的源码原样放进 `<script>`。测试在隔离的沙盒里用假浏览器运行它（也运行打包压缩后的版本），所以它引用了模块里的任何变量都会当场失败；同时检查它不使用 `innerHTML` 之类会把文字当成网页代码的接口。
- 面板只注入一段带 nonce 的网页脚本。页面和样式测试检查静态背景、文字对比度、触控尺寸和减少动态效果的设置。
- 对话请求和测试都把 `configId` 写入本地记录。`src/llm/index.mjs` 用不含用户问题和动态时间的实际请求参数计算指纹，沿用余额缓存的本地算法。指纹不发给网页。旧记录仍可查看和计数，缺少指纹时不参与当前配置的状态和测试匹配。
- 设置面板的 `state` 和 `save` 响应用 `saved` 与 `fromArgs` 中的参数名标识来源。单项恢复使用现有 `save` 的 `remove` 数组。`balance` 接受可选布尔值 `force`，默认复用缓存，手动刷新传 `true`。
- 本地图片：Surge 单个存储值最大 4MB，所以按每块 3,000,000 个 base64 字符拆开存（`SiriLLMImage_<id>`、`SiriLLMImage_<id>_<序号>`，第一块带 `parts`）。单张最多 4 块（9 MB），所有图合计最多 6 块；只有一块的图和旧格式相同。
- 追问：Siri 接着问时发往 `/v1/sessions/<会话号>/responses`（抓包确认），请求里只有新的一句话和 `previous_choice_id`；这个地址不拦的话，请求会原样发给千问，千问返回 `session not exist or expired`，Siri 显示「无法从千问获得回答」。`SiriLLMSessions` 只保存消息、照片索引与会话归属，`SiriLLMPhotos` 单独保存追问照片。归属由服务商、实际接口、密钥和请求头计算，未标记归属的记录不会参与续聊。面板的 `clear-conversations` 清空这两项。视觉智能的追问请求里没有照片（抓包确认），不存的话模型只看到一句说明，会答「没收到图片」。各段对话的照片合计不超过 `KEEP_PHOTO_CHARS`（240 万个 base64 字符，给 Surge 单个存储值 4MB 的上限留足余量），超出的从最早的开始换成一句说明；照片写不进去时只存文字；模型不能识图时不存。追问的响应沿用地址里的会话号，开头不发 `session.created`：这一点是照首次回答推的，没抓到千问对追问的真实响应，只有 @Rabbit-Spec 在 iOS 和 Mac 上测试过这种写法。要对照，在设置里关掉「Siri 对话」接管，让千问真的答一次首问和一次追问，抓下来看。
- 断流重发：连接被复用时，如果对方已经把它关掉，会报 `EOF`、`Connection reset by peer` 之类的错，原样重发一次通常就通（`src/llm/index.mjs` 的 `fetchWithRetry`，对话、画图、下载都走它）。只认这类错误：超时、DNS、证书不重发；剩下的时间不到 10 秒也不重发。不加 `Connection: close`，HTTP/2 不允许这个头。
- 上游忙：抓包里 Gemini 回过一次 503（`UNAVAILABLE`，「This model is currently experiencing high demand」）。`fetchWithRetry` 对 503 隔 1 秒（util 的 `wait`，Surge 手册确认脚本支持 `setTimeout`）再发一次，同样只一次、剩不到 10 秒不发，重发的超时是剩下的秒数减去等的 1 秒。只认 503：429（限流）、502 / 504（网关）、529（Claude 过载）不重发，要加再说。日志里会有「上游回 503（太忙），1 秒后重发一次」。

## 模型能力与缓存

- `Provider`、`ComposeProvider`、`VisionProvider`、`ImageProvider` 保存任务分配。编辑对象仅在前端记录，获取模型和测试时临时传入相应的配置。保存时发生档位冲突，接口返回 `providerId` 和可选的 `task`，用于定位错误。
- 内置服务使用品牌参数前缀。新增配置使用 `Custom_<编号>_` 前缀，`Builtin` 指向官方预设，留空表示自定义地址。配置的 `Name`、`Model`、`Key`、`Effort`、`Speed` 和支持绘图时的 `ImageModel` 相互独立。新增 GPT 默认用 Responses，原有 GPT 未指定接口时用 Chat Completions。中转和自定义服务商可用 `RelayProfile`、`Custom_<编号>_Profile` 指定模型规格。
- 思考与速度分别优先使用供应商档位。空值兼容旧版任务档位和全局 `ReasoningEffort`、`Speed`，`original` 跳过旧档位。旧版写作和识图模型保留到用户重新分配该任务或主动清除。重新分配绘图前将旧 `ImageModel` 迁移到原配置。
- `state` 和 `model-capabilities` 的 `testedProviders` 列出当前配置中通过连接测试的供应商 ID。后者按草稿核对，可用 `editingProvider` 指定正在编辑的配置。每份配置的连接指纹只保存在本机，不含提示词或配置名称，清除统计时一并删除。
- `models` 仍返回 `models` 和 `hidden`，补充 `cache` 及可选 `warning`。`model-capabilities` 接受草稿 `values` 和任务 `target`（`chat`、`compose`、`vision`），返回档位来源、预览和冲突。两者共享目录，`force: true` 手动刷新。能力接口还可用 `cacheOnly: true` 只读本机，不可与强制刷新同时启用。`state.modes` 给出已保存配置的三项预览。
- 目录按服务商、地址、协议、凭据和请求头的摘要隔离。索引 `SiriLLMModelIndex` 管理独立的 `SiriLLMModels_*` 记录，最多 26 个来源，合计 90 万字符。每份目录最多 500 个模型。`SiriLLMModelChecks` 最多保存 100 条实测组合，另区分模型、规格、是否携带工具、思考和速度。缓存不按时间过期。`clear-model-cache` 删除目录和验证记录，保留设置、会话、余额及请求统计。
- 设置页的「一键清除」调用 `clear-all`，合并执行 `clear-conversations`、`clear-stats` 和 `clear-model-cache` 对应的清理操作，返回更新后的面板状态。保留设置、余额和已生成的图片。
- 连接测试、能力检测和请求历史的 `metrics.mode` 中，`selectedEffort/selectedSpeed` 表示面板指定值，`effort/speed` 表示最终请求，`reportedEffort/reportedSpeed` 为上游回报。只记录可识别的档位和非负整数 `reasoningTokens`。缺少回执时不推断档位，`accepted` 只说明参数组合是否被明确拒绝或返回了有效回答。

## 诊断和性能验证

- `test` 不传 `capability` 时执行普通连接测试。传入 `tools`、`context`、`compose` 或 `vision` 时只运行对应样例，结果不覆盖连接测试。「一键测试」按页面顺序执行 `tools`、`context`、`draw`、`compose`、`vision`，跳过关闭的任务。仅在对话接管开启且已分配绘图模型时调用 `draw`。点击预览直接读取本次返回的图片。
- `history[].metrics` 包括实际 HTTP 次数 `calls` 和按需记录的 `modelMs`、`imageMs`、`downloadMs`、`localMs`。总耗时从进入请求脚本算到组装完响应，含读取和保存前文，不含统计写入和交付给宿主的时间。模型阶段包含构造请求、等待、重发和解析。本地阶段是其余耗时。
- `performance` 按功能、服务商、模型及发送的思考和速度档位分组。绘图仅按图片模型统计。`samples` 是成功计时样本数，`counted` 是有实际调用数的记录数。`balanceInfo` 提供缓存状态、是否刷新失败、毫秒时间戳和展示时间，原有 `balance` 仍为金额文本或 null。
- 部分中转在 `stream:false` 时仍返回 SSE。解析器按工具序号合并 Chat、Responses、Claude 分片，收到完成事件中的完整副本时避免重复执行。损坏的工具参数会报错。脚本仍在完整响应到达后一次性交给 Siri。
- 运行 `node dev/benchmark.mjs` 可在模拟存储上复测纯文字、24 条消息、200 万字符照片、有另一段带照片的会话时的文字读写，以及 1 万个 SSE 事件。每项预热 5 轮，取后续 31 轮单次耗时的中位数。比较两个版本时保留同一份基准脚本，单独运行，避免与测试套件争用 CPU。
- [Quantumult X 真机验收清单](QX-CHECKLIST.md) 单独记录设备结果，模拟测试不能替代手机验证。

### 本地对照结果

在 Windows、Node.js 24.22.3 下用同一份基准脚本对比 `10d542e` 与本轮改动。以下为单次操作耗时中位数，单位为毫秒。模拟存储不包含手机磁盘、真实模型调用或网络耗时。纯文字两项的差异很小，无法据此判断真机快慢。

| 样本 | 改动前 | 改动后 |
| --- | ---: | ---: |
| 文字读写 | 0.0044 | 0.0046 |
| 24 条消息读写 | 0.0317 | 0.0327 |
| 带 200 万字符照片的会话读写 | 4.3948 | 3.2144 |
| 另一段会话有大图时的文字读写 | 7.4139 | 0.0083 |
| 解析 1 万个 SSE 文字事件 | 4.9271 | 3.3034 |

## 自己托管脚本

`npm run build` 默认把四份配置的脚本地址指向 `https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/dist`。发布时请把四份 `Siri.LLM.*` 配置和 `dist/` 下的五个 `.js` 文件一起提交到 `main` 分支。安装时使用 [README 中的订阅链接](../README.md#安装)。

- 如需改用其他仓库，构建时指定 `SCRIPT_BASE`。

  ```bash
  SCRIPT_BASE=https://raw.githubusercontent.com/你的用户名/仓库名/main/dist npm run build
  ```

- 如需在 Surge 本地加载脚本，运行 `SCRIPT_BASE="" npm run build`，再把 `Siri.LLM.sgmodule` 和 `dist` 里的五个 `.js` 文件放到同一个配置目录。其他三个工具需要完整的脚本网址。

Surge、Loon 和 Stash 的图标地址由脚本前缀末尾的 `/dist` 替换为 `/docs/icon.png` 得到。前缀为空或不以 `/dist` 结尾时省略图标。Quantumult X 没有图标字段。

## 没做的想法

- 绘图的额外请求参数：自定义服务商和中转现在不能给画图请求加参数。可以加一个设置框，或对 `gpt-image*` 自动带 `output_format: "jpeg"`，让大图直接变小。
- 超过上限时转成 JPEG：用 WebView 里的画布重新编码。画布在 Surge 的 WebView 里能不能用，还没验证。
