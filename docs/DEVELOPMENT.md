# 开发说明

## 命令和目录

```bash
npm test                         # 全部测试（不会访问外网）
node dev/size.mjs                # 在内存中统计各脚本大小和占用最多的六个模块
node dev/benchmark.mjs           # 使用模拟存储运行离线基准
npm run build                    # 打包脚本并生成四个工具的配置
npm run dev                      # 在电脑上预览设置面板
```

`npm run dev` 之后打开 <http://localhost:5191/>（需要 Node 22.2 以上）。面板从空白配置启动，不提供模拟模型列表、对话、绘图或余额接口。预览沿用测试环境的网络限制，只允许访问 `http://127.0.0.1` 上的服务。查看界面和编辑设置无需接入服务商，数据只保存在内存中，重启即清空。看手机上的效果，把浏览器窗口调成手机宽度即可。改了 `src/web/web-style.mjs` 里的样式，刷新页面就能看到，不用重启（改 `src/web/web-client.mjs` 要重启）。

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
src/entries/               六个独立脚本的入口，文件名由 bundle-options.mjs 指定
src/siri/main.mjs         对话脚本：解析 Siri 请求 → 问模型 → （画图）→ 生成 Siri 响应
src/panel/account.mjs      账号信息脚本：生成账号名
src/features/serve-image.mjs  本地图片脚本：返回存好的图片
src/panel/panel.mjs        Surge 面板脚本
src/core/notify.mjs       发通知（$notification，Quantumult X 用 $notify；发不出去也不影响脚本）
src/web/web.mjs          设置面板脚本：路由、入口跳转、令牌和跨站检查
src/web/web-api.mjs      设置面板的操作分发、维护和请求格式检查
src/web/api-common.mjs   编辑对象、任务和错误响应的共用规则
src/web/view.mjs         面板状态、任务预览和统计
src/web/save.mjs         草稿合并、保存校验和落盘
src/web/catalog.mjs      模型目录和能力查询
src/web/diagnostics.mjs  连接、能力、绘图和余额测试
src/oauth/                 QX 本机管理页面、OAuth 回调、身份验证和凭据轮换
src/security/chatgpt.mjs   QX 账号摘要、请求前身份核对和本机续期
src/security/web-auth.mjs     设置面板的访问令牌
src/web/web-page.mjs     设置面板的页面外壳、响应头（内容安全策略）、提示页
src/web/web-icons.mjs    设置面板内嵌的图标和供应商品牌标志
src/web/web-client.mjs   设置面板的网页端程序（在手机浏览器里运行；页面直接用它的源码）
src/web/web-style.mjs    设置面板的样式（纯色卡片、浅色和深色、手机底部标签栏 / 宽屏侧栏）
src/config/settings.mjs     面板里保存的设置，和模块参数合并
src/config/settings-rules.mjs  面板提交的值的校验规则（每个模块参数一条）
src/models/models.mjs       获取模型列表并校验服务商声明的能力
src/models/model-family.mjs 按系列、型号和发布日期筛选每系最新模型
src/models/image-only.mjs   面板和请求脚本共用的专用绘图型号规则
src/models/model-cache.mjs  分账号存储模型目录与参数验证记录
src/models/modes.mjs        任务继承、模型规格、最终参数和协议限制
src/models/mode-view.mjs    面板的档位选项、参数预览和冲突提示
src/security/digest.mjs       会话、连接测试、配置、模型和余额缓存共用的 SHA-256 摘要
src/security/credentials.mjs  凭据分类和来源校验
src/security/redact.mjs        认证信息过滤和模型回显检测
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
src/llm/index.mjs          对其他模块导出的模型调用接口
src/llm/request.mjs        请求、工具声明、连接和配置指纹
src/llm/client.mjs         请求发送、重试与返回结果检查
src/llm/response.mjs       Chat、Responses、Claude 的 JSON 响应和工具参数
src/llm/stream.mjs         SSE 分片合并与完成状态检查
src/llm/errors.mjs         上游错误分类和提示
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
src/config/argument-defaults.mjs   参数名、顺序和默认值
src/build/arguments.mjs    构建时补充参数说明和选项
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
- 除 QX 可选账号后端，四个工具的差别主要在三处：配置文件的写法（`src/build/module.mjs`）、脚本交出结果的方式（`src/core/log.mjs` 的 `complete`）、存储删除和二进制请求（`src/core/deps.mjs`）。本地回复统一写成 Surge 的 `{response:{…}}`，放行统一写成 `{}`，由 `complete` 转成各工具认的格式。
- 面板和构建脚本共用 `src/config/argument-defaults.mjs`。仅生成订阅时引入 `src/build/arguments.mjs` 中的说明和选项，避免把这些文本打包进面板。面板还可保存 `ComposeProvider`、`ComposeModel`、`VisionProvider`、`VisionModel` 以及自定义服务商字段，由 `src/config/settings-rules.mjs` 校验。
- Stash 的覆写参数（`arguments`）同样由参数表生成：只有 `1` / `0` 的做成 `switch`，有固定选项的做成 `select`，其余是 `input`。Stash 脚本的 `argument` 是字符串，所以每个脚本和磁贴写成 `{"名称":${args.名称|json},…}`，Stash 代入后脚本拿到一段 JSON 文本，`parseArgument` 解开它（开关的 `true` / `false` 变成 `1` / `0`）。万一 Stash 没有代入（模板原样留在 `$argument` 里），`parseArgument` 解析出来是空，设置面板里存的设置照常生效。
- 设置面板的网页端程序（`src/web/web-client.mjs`）是一个自给自足的函数，页面把它的源码原样放进 `<script>`。测试在隔离的沙盒里用假浏览器运行它（也运行打包压缩后的版本），所以它引用了模块里的任何变量都会当场失败；同时检查它不使用 `innerHTML` 之类会把文字当成网页代码的接口。
- 面板只注入一段带 nonce 的网页脚本。页面和样式测试检查静态背景、文字对比度、触控尺寸和减少动态效果的设置。
- 对话请求和测试都把 `configId` 写入本地记录。`src/llm/request.mjs` 用不含用户问题和动态时间的实际请求参数计算 SHA-256 摘要。指纹不发给网页。旧记录仍可查看和计数，缺少指纹时不参与当前配置的状态和测试匹配。
- 设置面板的 `state` 和 `save` 响应用 `saved` 与 `fromArgs` 中的参数名标识来源。单项恢复使用现有 `save` 的 `remove` 数组。`balance` 接受可选布尔值 `force`，默认复用缓存，手动刷新传 `true`。
- 本地图片：Surge 单个存储值最大 4MB，所以按每块 3,000,000 个 base64 字符拆开存（`SiriLLMImage_<id>`、`SiriLLMImage_<id>_<序号>`，第一块带 `parts`）。单张最多 4 块（9 MB），所有图合计最多 6 块；只有一块的图和旧格式相同。
- 追问：Siri 接着问时发往 `/v1/sessions/<会话号>/responses`（抓包确认），请求里只有新的一句话和 `previous_choice_id`；这个地址不拦的话，请求会原样发给千问，千问返回 `session not exist or expired`，Siri 显示「无法从千问获得回答」。`SiriLLMSessions` 只保存消息、照片索引与会话归属，`SiriLLMPhotos` 单独保存追问照片。归属由服务商、实际接口、密钥和请求头计算，未标记归属的记录不会参与续聊。面板的 `clear-conversations` 清空这两项。视觉智能的追问请求里没有照片（抓包确认），不存的话模型只看到一句说明，会答「没收到图片」。各段对话的照片合计不超过 `KEEP_PHOTO_CHARS`（240 万个 base64 字符，给 Surge 单个存储值 4MB 的上限留足余量），超出的从最早的开始换成一句说明；照片写不进去时只存文字；模型不能识图时不存。追问的响应沿用地址里的会话号，开头不发 `session.created`：这一点是照首次回答推的，没抓到千问对追问的真实响应，只有 @Rabbit-Spec 在 iOS 和 Mac 上测试过这种写法。要对照，在设置里关掉「Siri 对话」接管，让千问真的答一次首问和一次追问，抓下来看。
- 断流重发：连接被复用时，如果对方已经把它关掉，会报 `EOF`、`Connection reset by peer` 之类的错，原样重发一次通常就通（`src/llm/client.mjs` 的 `fetchWithRetry`，对话、画图、下载都走它）。只认这类错误：超时、DNS、证书不重发；剩下的时间不到 10 秒也不重发。不加 `Connection: close`，HTTP/2 不允许这个头。
- 上游忙：抓包里 Gemini 回过一次 503（`UNAVAILABLE`，「This model is currently experiencing high demand」）。`fetchWithRetry` 对 503 隔 1 秒（util 的 `wait`，Surge 手册确认脚本支持 `setTimeout`）再发一次，同样只一次、剩不到 10 秒不发，重发的超时是剩下的秒数减去等的 1 秒。只认 503：429（限流或额度问题）、502 / 504（网关）、529（Claude 过载）不重发，要加再说。日志里会有「上游回 503（太忙），1 秒后重发一次」。

## 凭据与设置

- `SiriLLMSettings` 的普通字段仍为字符串。凭据放在同一条记录的 `credentials` 内，每个字段保存 `{ origin, value }`，一次写入完成。旧版平铺的 `Key`、`Headers` 和 `Body` 不参与合并。宿主拒绝写入或删除时，接口返回固定错误，网页保留草稿。
- `settingsSnapshot` 合并模块参数、面板设置和本次修改。草稿请求、保存和运行时都检查协议、主机和有效端口。模块密钥以本次模块参数中的地址为准。面板凭据绑定到保存时的地址。跨源操作必须重新提交相应凭据，不能只改地址。删除自定义配置时同步移除凭据。
- `state` 和 `save` 不在 `values` 中返回密钥、额外请求头或请求体。`secrets` 只标记密钥是否存在。应用层过滤已知凭据、常见认证字段和认证前缀。该保护依赖可信的宿主存储，无法阻止宿主抓包、导出或 HTTP 明文传输。
- `test` 的普通连接测试和 `models` 的对话模型查询可用 `editingProvider` 指定当前配置。传入的 ID 必须属于内置服务商或草稿中的自定义服务商。编辑未分配的配置时不会带入当前对话的任务档位和绘图工具。

## 模型能力与缓存

- `Provider`、`ComposeProvider`、`VisionProvider`、`ImageProvider` 保存任务分配。编辑对象仅在前端记录，获取模型和测试时临时传入相应的配置。保存时发生档位冲突，接口返回 `providerId` 和可选的 `task`，用于定位错误。
- 内置服务使用品牌参数前缀。新增配置使用 `Custom_<编号>_` 前缀，`Builtin` 指向官方预设，留空表示自定义地址。配置的 `Name`、`Model`、`Key`、`Effort`、`Speed` 和支持绘图时的 `ImageModel` 相互独立。新增 GPT 默认用 Responses，原有 GPT 未指定接口时用 Chat Completions。中转和自定义服务商可用 `RelayProfile`、`Custom_<编号>_Profile` 指定模型规格。
- 思考与速度分别优先使用供应商档位。空值兼容旧版任务档位和全局 `ReasoningEffort`、`Speed`，`original` 跳过旧档位。旧版写作和识图模型保留到用户重新分配该任务或主动清除。重新分配绘图前将旧 `ImageModel` 迁移到原配置。
- `state` 和 `model-capabilities` 的 `testedProviders` 列出当前配置中通过连接测试的供应商 ID。后者按草稿核对，可用 `editingProvider` 指定正在编辑的配置。每份配置的连接指纹只保存在本机，不含提示词或配置名称，清除统计时一并删除。
- `models` 仍返回 `models` 和 `hidden`，补充 `cache` 及可选 `warning`。`model-capabilities` 接受草稿 `values` 和任务 `target`（`chat`、`compose`、`vision`），返回档位来源、预览和冲突。两者共享目录，`force: true` 手动刷新。能力接口还可用 `cacheOnly: true` 只读本机，不可与强制刷新同时启用。`state.modes` 给出已保存配置的三项预览。
- 目录查询参考 [Magpie 的实时列表与能力合并](https://github.com/yetone/magpie/blob/6e7acb5ee271f5d041bed06b6a4816221bd6d563/internal/catalog/live.go)。仅列出当前服务商返回的 ID。「每系最新」只标出最新型号，搜索和选择仍覆盖整个目录。GPT 使用 API Key 查询 `/v1/models`，与 [Magpie 的 ChatGPT/Codex 订阅目录](https://github.com/yetone/magpie/blob/6e7acb5ee271f5d041bed06b6a4816221bd6d563/internal/provider/codex_models.go#L34-L45) 可能不同。上游明确返回 `has_more` 和 `last_id` 时通过 `after_id` 翻页，Gemini 官方原生目录使用 `nextPageToken`。最多 20 页或 500 个模型，共享超时预算。翻页失败不会覆盖已有缓存。图标缺失时按型号匹配本地整理的 [models.dev](https://models.dev/) 和厂商文档资料，不向外部目录发送请求，也不改变档位校验。
- 目录按服务商、地址、协议、凭据和请求头的摘要隔离。索引 `SiriLLMModelIndex` 管理独立的 `SiriLLMModels_*` 记录，最多 26 个来源，合计 90 万字符。`SiriLLMModelChecks` 最多保存 100 条实测组合，另区分模型、规格、是否携带工具、思考和速度。缓存不按时间过期。`clear-model-cache` 删除目录和验证记录，保留设置、会话、余额及请求统计。
- 设置页的「一键清除」调用 `clear-all`，合并执行 `clear-conversations`、`clear-stats` 和 `clear-model-cache` 对应的清理操作，返回更新后的面板状态。保留设置、余额和已生成的图片。
- 连接测试、能力检测和请求历史的 `metrics.mode` 中，`selectedEffort/selectedSpeed` 表示面板指定值，`effort/speed` 表示最终请求，`reportedEffort/reportedSpeed` 为上游回报。只记录可识别的档位和非负整数 `reasoningTokens`。缺少回执时不推断档位，`accepted` 只说明参数组合是否被明确拒绝或返回了有效回答。

## 诊断和性能验证

- `test` 不传 `capability` 时执行普通连接测试。传入 `tools`、`context`、`compose` 或 `vision` 时只运行对应样例，结果不覆盖连接测试。「一键测试」按页面顺序执行 `tools`、`context`、`draw`、`compose`、`vision`，跳过关闭的任务。批量测试仅在对话接管开启且已分配绘图模型时调用 `draw`。点击预览直接读取本次返回的图片。
- 纯绘图配置在编辑器中单独调用 `draw`，传入 `editingProvider` 和草稿。成功后按实际绘图请求记录连接指纹，不覆盖最近的对话测试，不自动分配任务。普通配置仍沿用独立的 `ImageModel` 或预设图片模型。所有绘图测试按实际请求指纹记录到 `SiriLLM.imageTests`，最多保留 26 条，概览从 `config.image.testOk` 读取匹配的结果。测试图片和上游错误原文不写入这份记录。
- `history[].metrics` 包括实际 HTTP 次数 `calls` 和按需记录的 `modelMs`、`imageMs`、`downloadMs`、`localMs`。总耗时从进入请求脚本算到组装完响应，含读取和保存前文，不含统计写入和交付给宿主的时间。模型阶段包含构造请求、等待、重发和解析。本地阶段是其余耗时。
- `performance` 按功能、服务商、模型及发送的思考和速度档位分组。绘图仅按图片模型统计。`samples` 是成功计时样本数，`counted` 是有实际调用数的记录数。`balanceInfo` 提供缓存状态、是否刷新失败、毫秒时间戳和展示时间，原有 `balance` 仍为金额文本或 null。
- 部分中转在 `stream:false` 时仍返回 SSE。解析器按工具序号合并 Chat、Responses、Claude 分片，收到完成事件中的完整副本时避免重复执行。仅执行本次调用允许且最终请求中实际声明的工具。Responses 明确未完成或取消时不触发绘图。损坏的工具参数会报错。脚本仍在完整响应到达后一次性交给 Siri。
- 运行 `node dev/benchmark.mjs` 可在模拟存储上复测纯文字、24 条消息、200 万字符照片、有另一段带照片的会话时的文字读写，1 万个 SSE 事件、配置指纹和三种面板状态。每项预热 5 轮，取后续 31 轮单次耗时的中位数。比较两个版本时保留同一份基准脚本，单独运行，避免与测试套件争用 CPU。
- [Quantumult X 真机验收清单](QX-CHECKLIST.md) 单独记录设备结果，模拟测试不能替代手机验证。

### 本地对照结果

在 Linux、Node.js 24.22.3 下对比 `560035c` 和 `9adc861`。两个版本用同一份基准脚本，仅调整导入路径。交替运行三次，取各次中位数的中位数，单位为毫秒。测量使用内存存储，不包含手机磁盘、网络等待或模型生成时间。

| 样本 | 改动前 | 改动后 |
| --- | ---: | ---: |
| 文字读写 | 0.0060 | 0.0061 |
| 24 条消息读写 | 0.0464 | 0.0467 |
| 带 200 万字符照片的会话读写 | 5.2197 | 5.4474 |
| 另一段会话有大图时的文字读写 | 0.0208 | 0.0102 |
| 解析 1 万个 SSE 文字事件 | 4.2937 | 4.5502 |
| 配置指纹 | 0.0077 | 0.0267 |
| 默认面板状态 | 0.0827 | 0.0907 |
| 三个任务共用 500 个模型 | 1.4407 | 0.3935 |
| 20 份已测试的自定义配置 | 0.5173 | 0.9885 |

一次面板请求内复用已校验的模型目录和验证记录，三个任务共用大型目录时耗时下降约 73%。配置和连接指纹改用 SHA-256，加上凭据来源检查，多份独立配置的核对成本增加。大图和 SSE 的测量有波动，不据此推断真机快慢。

### 脚本体积

构建时 `bundle-options.mjs` 将面板中重复的 CSS 声明提取到共享表，脚本生成页面时还原。打包测试会核对完整样式与源码一致。

用 `node dev/size.mjs` 复查内存打包结果。以下为字节数，目标用于本轮优化，仓库测试仍执行每个脚本小于 200,000 字节的限制。

| 脚本 | 560035c | ef1a6df | 本轮目标上限 |
| --- | ---: | ---: | ---: |
| Siri 请求 | 97,171 | 98,917 | 100,000 |
| 账号 | 54,878 | 57,806 | 58,000 |
| 本地图片 | 26,777 | 27,463 | 30,000 |
| Surge 面板 | 73,159 | 74,837 | 76,000 |
| 网页设置面板 | 198,587 | 193,373 | 195,000 |

网页设置面板缩小 5,214 字节，距仓库上限还有 6,627 字节。其余脚本因共用凭据检查等逻辑而增大。后续修改公共模块时需同时复查六个入口，尤其是账号脚本。

## 自己托管脚本

`npm run build` 默认把四份配置和 QX 可选后端片段的脚本地址指向 `https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/dist`。发布时请把四份平台配置、`Siri.LLM.oauth.quanx.conf` 和 `dist/` 下的六个 `.js` 文件一起提交到 `main` 分支。安装时使用 [README 中的订阅链接](../README.md#安装)。

- 如需改用其他仓库，构建时指定 `SCRIPT_BASE`。

  ```bash
  SCRIPT_BASE=https://raw.githubusercontent.com/你的用户名/仓库名/main/dist npm run build
  ```

- 如需在 Surge 本地加载脚本，运行 `SCRIPT_BASE="" npm run build`，再把 `Siri.LLM.sgmodule` 和 `dist` 里除 `SiriLLM.oauth.js` 外的五个 `.js` 文件放到同一个配置目录。其他三个工具需要完整的脚本网址。

Surge、Loon 和 Stash 的图标地址由脚本前缀末尾的 `/dist` 替换为 `/docs/icon.png` 得到。前缀为空或不以 `/dist` 结尾时省略图标。Quantumult X 没有图标字段。

## 没做的想法

- 绘图的额外请求参数：自定义服务商和中转现在不能给画图请求加参数。可以加一个设置框，或对 `gpt-image*` 自动带 `output_format: "jpeg"`，让大图直接变小。
- 超过上限时转成 JPEG：用 WebView 里的画布重新编码。画布在 Surge 的 WebView 里能不能用，还没验证。
