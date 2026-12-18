# 开发说明

## 命令和目录

测试、体积统计和基准使用当前源码，打包时设置 `write: false`。正式发布使用 `npm run build` 同步生成 `dist/` 和订阅文件。见[2.0 验收报告](VERIFICATION-2.0.md)。

项目要求 Node.js 20.3 及以上。使用锁文件安装依赖，把性能测试与全量测试分开运行。

```bash
npm ci
npm test                        # 单元测试、模拟宿主及页面交互
node dev/size.mjs               # 六个脚本大小及主要模块
node dev/benchmark.mjs          # 会话、大图、长响应、指纹、面板
node dev/request-benchmark.mjs  # QX 八类任务成对测量，另测续期与切换模型
git diff --check
```

需要发布时单独执行 `npm run build`，它会改写脚本和订阅。需要桌面预览时执行 `npm run dev`，在 Node 22.2 以上打开 <http://localhost:5191/>。面板以空配置启动，测试网络只允许访问本机 `127.0.0.1`。不提供模拟模型服务，数据只存在内存中。改动网页端逻辑后需重启，样式可刷新查看。

用 `node dev/readme-preview.mjs` 启动 README 截图专用的只读预览，打开 <http://127.0.0.1:5192/>。预览模拟 Quantumult X 环境，包含七家供应商、八份模型配置和六条请求记录。供应商测试和 OAuth 诊断使用本地示例响应，不访问模型服务或真实账号。

对照真实抓包样本（前三个指向抓到的 SSE 响应文件，视觉智能的是整段 HAR；没设置时对应的测试会跳过）：

```bash
SIRI_SAMPLE=/路径/文字回答样本 SIRI_IMAGE_SAMPLE=/路径/画图回答样本 SIRI_COMPOSE_SAMPLE=/路径/创作回答样本 SIRI_VISION_HAR=/路径/视觉智能的抓包.har npm test
```

真实抓包可能含个人照片和凭据，请勿提交。只有在明确需要且接受费用时才使用 `e2e.mjs` 调用真实服务。它会读取已生成的发布文件，依次演示对话、账号名和面板，有图片时会存到临时目录。

```bash
E2E_PROVIDER=deepseek E2E_KEY=你的密钥 node e2e.mjs
E2E_PROVIDER=deepseek E2E_KEY=对话密钥 E2E_IMAGE_PROVIDER=openai E2E_IMAGE_KEY=画图密钥 node e2e.mjs "画一只小企鹅"
```

主要文件分工如下。

```
src/entries/               六个独立脚本的入口，文件名由 bundle-options.mjs 指定
src/siri/main.mjs         请求识别、开关、上下文、结果交付与记录
src/siri/task.mjs         正式任务、绘图意图、调用和回答检查
src/panel/account.mjs      账号信息脚本：生成账号名
src/features/serve-image.mjs  本地图片脚本：返回存好的图片
src/panel/panel.mjs        Surge 面板脚本
src/core/notify.mjs       发通知（$notification，Quantumult X 用 $notify；发不出去也不影响脚本）
src/web/web.mjs          开发预览和测试共用的面板入口
src/web/routes.mjs       面板路由、请求来源与错误提示
src/web/pages.mjs        账号脚本中的面板入口、初始化页、面板和搜图详情
src/web/api-route.mjs    网页脚本中的初始化与面板接口鉴权
src/web/web-api.mjs      设置面板的操作分发、维护和请求格式检查
src/web/api-common.mjs   编辑对象、任务和错误响应的共用规则
src/web/view.mjs         面板状态、任务预览和统计
src/web/save.mjs         草稿合并、保存校验和落盘
src/web/catalog.mjs      模型目录和能力查询
src/web/diagnostics.mjs  连接、能力、绘图和余额测试
src/oauth/backend.mjs      QX 本机管理、登录回调、账号操作和版本状态
src/oauth/session.mjs      登录和续期共用的令牌校验、轮换和失效处理
src/security/chatgpt.mjs   QX 账号摘要、请求前身份核对和本机续期
src/security/web-auth.mjs     设置面板的初始化挑战与访问令牌
src/security/vault.mjs        安装密钥、记录加密和认证
src/security/migrate.mjs      旧凭据检查、迁移与中断恢复
src/web/web-page.mjs     设置面板的页面外壳、响应头（内容安全策略）、提示页
src/web/web-icons.mjs    设置面板内嵌的图标和供应商品牌标志
src/web/web-client.mjs   开发工具把网页端模块组合为可内联的脚本
src/web/client/app.mjs   页面、编辑、保存、草稿与异步更新
src/web/client/providers.mjs   编辑与分配共用的配置列表和名称
src/web/client/tasks.mjs       任务、费用确认及对话与上下文测试
src/web/client/diagnostics.mjs 请求详情、分组统计与设置页诊断
src/web/web-style.mjs    设置面板的样式（纯色卡片、浅色和深色、手机底部标签栏 / 宽屏侧栏）
src/config/settings.mjs     面板里保存的设置，和模块参数合并
src/config/settings-rules.mjs  面板提交的值的校验规则（每个模块参数一条）
src/models/models.mjs       获取模型列表并校验服务商声明的能力
src/models/model-family.mjs 按系列、型号和发布日期筛选每系最新模型
src/models/image-only.mjs   面板和请求脚本共用的专用绘图型号规则
src/models/model-cache.mjs  分账号存储模型目录与参数验证记录
src/models/modes.mjs        模型规格、协议参数和工具限制
src/models/official.mjs     按官方接口、协议和完整型号匹配文档档位
src/models/mode-view.mjs    合并档位依据，校验实际请求并生成面板预览
src/security/digest.mjs       会话、连接测试、配置、模型和余额缓存共用的 SHA-256 摘要
src/security/credentials.mjs  凭据分类和来源校验
src/security/redact.mjs        认证信息过滤和模型回显检测
src/models/test-model.mjs   测试模型（Surge 面板和设置面板共用）
src/core/now.mjs          「当前时间」说明
src/features/compose.mjs      创作（写作工具里的「撰写」）：内置提示词、输出格式、把回答拆成正文和三条建议
src/features/vision.mjs       视觉智能（相机识图）：内置提示词、不能识图时的说明、标题
src/features/baidu.mjs        百度搜图：照片表单、搜图提示词及卡片文字和详情拆分
src/features/features.mjs     接管项：按 User-Agent 认出是哪个功能发的请求、各自的开关和说明
src/core/headers.mjs      读请求头（名字不分大小写）
src/config/config.mjs       参数解析与校验
src/config/providers.mjs    服务商表（想再兼容一家，在这里加一行；`textOnly` 标出不能识图的型号，`body` 是对话请求里固定带的参数）
src/config/custom.mjs       自定义服务商设置、接口格式与请求头和请求体校验
src/config/templates.mjs    仅供设置面板使用的服务商模板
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
src/build/panel-assets.mjs  压缩面板资源和文案，构建时验证解压结果
src/core/deps.mjs         原生存储、网络、响应与平台差异
src/core/qx-fetch.mjs     QX 原生请求、策略、计时器与二进制
src/core/records.mjs      历史、测试与诊断数据的字段校验
dev/panel-server.mjs 在电脑上预览设置面板（npm run dev）
test/fake-dom.mjs、test/panel-harness.mjs  在 Node 里运行设置面板网页端程序的假浏览器和测试台
test/vault.test.mjs   加密向量、密钥隔离、初始化、迁移与损坏保护
test/full-flow.test.mjs  四宿主首次安装、QX 授权和任务闭环、旧数据迁移及恢复
test/qx-device.mjs    供全任务测试和首用基准共用的模拟 QX 设备
test/platform-env.mjs  Loon / Quantumult X / Stash 的假运行环境（Surge 的是 surge-env.mjs）
test/platforms.test.mjs  检查四个配置文件的写法和一致性。platform-runtime.test.mjs 在四个平台的模拟环境里跑打包后的脚本
test/stash-arguments.test.mjs  按官方文档核对 Stash 覆写参数的声明和代入；yaml-subset.mjs 是配套的严格 YAML 解析器
```

## 脚本与平台边界

- 在模拟宿主中执行内存打包后的六份独立脚本，检查严格模式、纯 ASCII、无运行时模块依赖，每份严格小于 200,000 B。入口仅按需引入 util 模块。直接导入包入口会在加载时解析模块参数，并可能在调试输出中带出凭据。
- `bundle-options.mjs` 在构建时用 esbuild 消除未引用的模块。面板构建插件用 Acorn 区分字符串、模板与代码，用 Node 的 DEFLATE 压缩文案、样式、图标和页面脚本，逐字节校验。代理端仅用 `tiny-inflate` 还原内置数据。处理 API 时无需展开页面资源。不执行动态求值，浏览器仍只加载一段带 nonce 的脚本。测试同时运行源页面和打包页面。
- `argument-defaults.mjs` 管理模块参数名和默认值，生成订阅时才引入说明和选项。Stash 将开关、选择或输入值以 `${args.名称|json}` 嵌入 JSON，解析时将布尔值转为 `1` 或 `0`。未替换的模板不会覆盖面板设置。
- `complete` 按宿主转换响应。已识别且明确关闭的任务在放行前检查迁移状态。存在待迁移的旧凭据或安装密钥仍为 `ready: false` 时在本机停止，迁移完成后按原开关放行。没有旧凭据的空库仍遵循模块开关。QX 放行需要原样重发，只有此路径使用转发逻辑。无法识别、配置无效、授权失败及本地错误都在本机结束。当前脚本无法控制宿主跳过的请求，详见[接管边界](USAGE.md#工作原理)。
- 账号脚本处理账号名、面板入口、页面和搜图详情。网页脚本处理 `/siri-llm/api/`，包括初始化。两者共用原域名和面板网址，升级须同步更新订阅规则。OAuth 的签名验证依赖仅进入本机后端。请求与面板脚本直接对经核对的账号续期，首问无需请求后端状态。后端仍处理登录、回调与管理。

## 任务与等待时间

- 脚本入口记录开始时间。解析、配置、授权、模型、输出解析、图片生成和下载共用剩余时间，交付前再次检查。QX 适配层把秒换成毫秒，同时设置脚本等待计时器。结束时在宿主支持的情况下释放计时器。脚本超时不代表远端已停止计费。未指定策略时省略 `opts.policy`。
- QX 的 ChatGPT 推理每项正式任务最多一次，断线、503 或工具拒绝都直接报告。普通接口保留原有断线和 503 至多一次重试，剩余不足 10 秒不重试，503 等待 1 秒并重算剩余时间。普通接口对明确拒绝工具的处理见 `src/siri/task.mjs`。实际生成图片最多一次，下载沿用普通断线和 503 规则且不携带模型认证头。
- ChatGPT 使用固定 Responses 地址。令牌到期前 5 分钟内且已到允许续期时间才申请轮换。等待已有续期的时限、标记有效期和单次轮换时限各自最多 10 秒，同时受任务预算约束。有效令牌直接使用。写回时核对账号与原凭据，授权失效、临时网络故障和用量暂停分开处理。详见[账号说明](USAGE.md#qx-登录-chatgpt)。
- Chat、Responses、Claude 的 JSON 和流式结果共用结束状态和工具校验。一般接口可展示带中断提示的部分正文，不能执行工具、保存正常会话或通过测试。订阅要求完整的 Responses 结束事件。只有显式绘图意图和完整有效的已声明工具调用才能发起生成。

## 凭据与设置

- 首次从「反馈与申诉」进入时，本机保存 60 秒有效的一次性挑战摘要。页面用 [Web Crypto](https://www.w3.org/TR/WebCryptoAPI/#Crypto-method-getRandomValues) 生成 64 字节安装密钥，仅在同源 `POST /siri-llm/api/init` 的 JSON 请求体中提交。该挑战不能调用其他接口。安装密钥单独保存到同一宿主的 `SiriLLMStorageKey`，仅用于这份存储。能读取全库的人也能解密。
- 使用 StableLib 的 [AES-SIV（RFC 5297）](https://www.rfc-editor.org/rfc/rfc5297) 进行认证加密。密钥分成两把 256 位子密钥。记录格式为 `{ v: 1, data }`，`data` 是认证标签及密文的标准 Base64，关联数据绑定版本和存储键名。宿主脚本续期或更新时无需随机源。同一安装中同一记录的内容不变时密文相同。
- `SiriLLMSettings` 的普通字段仍为字符串，`references` 保留单层引用。`credentials` 将各字段的 `{ origin, value }` 合并加密，和设置一起写入。`SiriLLMOAuthAccounts`、`SiriLLMOAuthPending`、`SiriLLMOAuthTicket`、`SiriLLMOAuthManagement` 与 `SiriLLMPanelToken` 各自整条加密。模块参数、图片和搜图链接沿用原格式。
- 迁移先检查所有记录，再保存 `ready: false` 的密钥，逐条写入并读回核对，最后标为可用。中断时沿用原密钥验证密文并迁移剩余项。旧版平铺的 `Key`、`Headers` 和 `Body` 不参与合并，迁移时移除。密钥缺失且已有密文、版本未知或认证失败时保留记录，提示恢复完整备份。有效面板令牌续写失败时返回脱敏的存储错误（HTTP 500），本次操作不执行，网页保留草稿。无效或过期令牌仍返回 HTTP 401。
- `settingsSnapshot` 合并模块参数、面板设置和本次修改。草稿请求、保存和运行时都检查协议、主机和有效端口。模块密钥以本次模块参数中的地址为准。面板凭据绑定到保存时的地址。跨源操作必须重新提交相应凭据，不能只改地址。删除自定义配置时同步移除凭据。
- `state` 和 `save` 不在 `values` 中返回密钥、额外请求头或请求体。`secrets` 只标记密钥是否存在。应用层过滤已知凭据、常见认证字段和认证前缀。该保护依赖可信的宿主存储，无法阻止宿主抓包、导出或 HTTP 明文传输。
- `test` 的普通连接测试和 `models` 的对话模型查询可用 `editingProvider` 指定当前配置。传入的 ID 必须属于内置服务商或草稿中的自定义服务商。普通连接测试不带绘图工具。显式传 `capability: "tools"` 可测试编辑中的配置与绘图工具的组合。

## 模型能力与缓存

- `Provider`、`ComposeProvider`、`VisionProvider`、`ImageProvider` 保存任务分配。编辑对象仅在前端记录，获取模型和测试时临时传入相应的配置。保存时发生档位冲突，接口返回 `providerId` 和可选的 `task`，用于定位错误。
- 内置服务使用品牌参数前缀。新增配置使用 `Custom_<编号>_` 前缀，`Builtin` 指向官方预设，留空表示自定义服务。每份配置保存自己的 `Model`、`Effort`、`Speed` 和适用的 `ImageModel`。面板的 `DrawModel` 记录手动开启图片生成的型号，只在该型号缺少图片输出声明时生效。任务只引用配置，写作和识图留空时跟随对话。旧版全局档位、任务档位和任务模型覆盖不再参与解析。`original` 使用请求体、服务商预设或上游默认值。
- 供应商列表按品牌、账号和中转地址区分连接。本机脚本比较 API 凭据，只返回分组编号和脱敏信息。二级「添加模型」沿用本组配置，单个模型与整组供应商共用删除确认框，确认后按配置 ID 清理草稿和关联任务。每份模型配置仍独立保存、测试和分配。
- 已保存的中转地址只向面板返回脱敏标识。沿用已有连接添加模型时，草稿用 `Custom_<id>_From` 指定来源，脚本核对来源、新配置编号、品牌及地址同源性后在本机沿用凭据。草稿的 `From` 字段不持久化。编辑连接或添加模型时，保存阶段对当前分组的地址和密钥去重，`SiriLLMSettings.references` 保存模型配置前缀到连接来源前缀的单层引用。删除来源后由剩余模型接手。分组、引用和批量测试使用相同的地址比较规则。Gemini 原生和 Azure 分别按协议解析地址，Azure 还比较 `api-version`，避免将裸域名与不同目标的 `/v1` 合并。
- 添加供应商时多选模型，面板按模型生成独立草稿，沿用本次填写的地址和密钥。每份配置单独测试和分配，创建草稿不会自动调用模型。重复添加中转会使用新的自定义配置。品牌副本与自定义配置合计最多 20 份。
- GPT API Key 默认使用 Responses，可选 Chat Completions。仅 QX 的 GPT 配置可使用 ChatGPT 账号，固定 Responses，速度独立读取 `AccountSpeed`，默认不指定，Fast 请求 `service_tier: "priority"`。其他官方服务用 API Key，自建接口可免密。
- `state` 和 `model-capabilities` 返回 `targets` 中的实际目标，另给出连接通过的 `testedProviders`、支持图片输入的 `visionProviders`、按配置 ID 记录可出图型号和纯绘图标记的 `imageProviders`、能带工具的 `toolProviders` 和冲突原因 `toolIssues`。文字配置先核对本机 `connectionId`，再检查目标组合的档位。清除统计保留测试记录。纯绘图配置单独核对绘图指纹。仅当编辑器指定的型号手动开启图片生成时，`draw` 同时检查普通回答、工具调用和实际出图。文字与绘图仍分别核对指纹，`tools` 字段单独返回工具调用结果。
- `models` 返回 `models`、`hidden`、`cache` 及可选 `warning`。`model-capabilities` 接受草稿 `values`、任务 `target`（`chat`、`compose`、`vision`）及可选的 `editingProvider`。两者共享目录，`force: true` 手动刷新。能力接口的 `cacheOnly: true` 只读本机，不能同时强制刷新。`state.modes` 给出已保存配置的三项预览。
- 目录查询参考 [Magpie 的实时列表与能力合并](https://github.com/yetone/magpie/blob/6e7acb5ee271f5d041bed06b6a4816221bd6d563/internal/catalog/live.go)，只列出当前服务商返回的 ID。GPT API Key 查询 `/v1/models`，订阅读取账号目录。上游明确返回 `has_more` 和 `last_id` 时通过 `after_id` 翻页，Gemini 官方原生目录使用 `nextPageToken`。最多 20 页或 500 个模型，共享超时预算。翻页失败保留已有缓存。本地型号提示只帮助显示和筛选，不能单独授予档位。
- 绘图候选需通过相应测试并支持图片输出，优先按目录声明判断，未声明时参考内置的公开型号清单。清单按 [Models.dev](https://models.dev/api.json) 的 `modalities.output` 和 [OpenRouter 图片输出目录](https://openrouter.ai/api/v1/models?output_modalities=image) 整理，更新时排除纯编辑、批处理、自动路由和仅能借助工具绘图的型号。仅支持图片输入的模型不列入绘图候选。模型目录和各任务下拉框按显示名称的 ASCII 升序排列，「跟随对话」和「不画图」置顶。目录按实际 ID 选择，保留旧型号，初次只渲染前 200 项。
- 目录按服务商、地址、协议、凭据、请求头和请求体中的认证字段摘要隔离。失败时保留上次成功数据与时间，晚到的旧结果不能覆盖较新目录。索引 `SiriLLMModelIndex` 管理独立的 `SiriLLMModels_*` 记录，最多 26 个来源，合计 90 万字符。`SiriLLMModelChecks` 最多保存 100 条实测组合，另区分模型、规格、是否携带工具、思考和速度。缓存不按时间过期。`clear-model-cache` 删除目录和验证记录，仅留清理时间以阻止迟到的旧结果写回，不影响设置、会话、余额及请求统计。
- `clear-stats` 只重置成功、失败、放行次数和请求记录（`last`、`history`），保留账号响应、连接与绘图测试记录，以及页面上的临时测试结果。
- 设置页的「一键清除」调用 `clear-all`，清理对话、请求统计和模型缓存，同时删除账号响应和测试结果，返回更新后的面板状态。保留设置、余额和已生成的图片。
- 连接测试、能力检测和请求历史的 `metrics.mode` 中，`selectedEffort/selectedSpeed` 表示面板指定值，`effort/speed` 表示最终请求，`reportedEffort/reportedSpeed` 为上游回报。仅采纳可识别的档位和可靠的用量字段。缺少回执时不推断档位，`accepted` 只说明参数组合是否被明确拒绝或返回了有效回答。

### 档位依据

`modeContext` 收集目录、文档和实测记录。`wireConfig` 处理服务商声明的速度拼写。`applyModes` 和 `describeMode` 生成并读取最终参数，涵盖预设与额外 JSON。`assessMode` 直接检查实际请求，保存、任务分配和面板预览用同一规则。Siri 不会为校验档位额外请求模型目录。

| 选项状态 | 依据 |
| --- | --- |
| `unsupported` | 协议或工具限制、目录或文档明确排除，或同一组合曾被拒绝。禁止试测和正式请求。 |
| `tested` | 同一账号、接口、模型、规格及实际档位组合收到完整有效响应。回执缺失或与请求不符也可通过。 |
| `downgraded` | 测试通过，上游回报的思考强度或速度低于请求值。面板同样显示「实测通过」，详情标出降档，后续仍发送所选值。 |
| `declared` | 当前目录明确列出对应档位。布尔能力标志不能推导具体档位。 |
| `documented` | 内置官方 API 的地址、协议和完整型号均匹配 `official.mjs`。订阅、中转、自定义接口和 Azure 部署不复用这些规则。 |
| `unknown` | 缺少可用依据，允许保存和手动试测。 |

`conflict` 表示当前组合被明确禁止。`pending` 表示尚有待验证项，允许用户主动测试。没有手动开启图片生成时，已分配绘图的对话可使用同档位普通验证结果，工具调用的实测记录仍独立保存，已知限制和明确拒绝始终有效。上游回执只用于展示，耗时和思考 Token 数不能确认档位。

官方表、实际发送字段、完成事件、工具限制和各家兼容路径详见[接口兼容性说明](API-COMPATIBILITY.md)。目录没有声明的型号仍可手动选择。正式请求不为查证能力而获取远程目录。

## 草稿与测试

- 面板提交改变任务绑定的 `save` 时带 `panel: true`。使用最终设置生成预览并核对新目标和连接资格，通过后一次写入。不主动调用模型。既有失效绑定可以保留，原有直接保存接口沿用原校验契约。保存过程中继续修改的字段留在草稿中。
- 草稿只改中转密钥、沿用隐藏地址时，面板在保存、获取目录、预览和测试请求中附上已生效配置的 `testRevision`。后端先核对该值，防止把新输入的密钥交给另一页面刚改过的地址。刷新时按最新配置合并本页新增和删除的模型，连接分组变化时清除原连接的密钥输入。
- `SiriLLM.connections` 按服务商和实际连接指纹匹配，`imageTests` 另按绘图请求匹配。各保留 26 条，容量不足时优先保留已保存的配置。同一服务商测试草稿 B 后取消可恢复 A 的资格。变更地址、密钥、型号或请求参数时重新核对。
- `test` 默认验证完整回答。`capability` 可选 `context`、`compose`、`vision` 和 `tools`。分别检查复述指定数字、正文与三条建议、识别内置图片、返回有效绘图工具。识图另以本地样例核对搜索卡片。工具试测不出图。`draw` 会实际生成并检查格式、尺寸和下载结果。
- 概览和任务分配的批量检测共用一次费用确认。仅对已启用的任务执行，顺序为普通对话与多轮、已分配的实际绘图、写作、识图。将普通对话和多轮合并为一项。确认前通过已保存状态或 `cacheOnly: true` 获取目标。途中修改配置会停止余下测试，已发出的请求仍可能计费。
- 任务测试带 `temporary: true`，单项用 `testRevision` 核对生效配置，批量用 `batch` 核对确认时的草稿。配置在调用前后发生变化时返回 `changed: true`。多轮请求用 `chatPassed` 标记普通回答是否通过。只有当前对话型号手动启用图片生成且已分配绘图时，才在多轮检测时并行检查工具调用。
- 单项和批量共用供应商的连接、绘图及档位验证记录。任务通过才写入对应资格，保留原生面板的最近单独测试。任务详情和图片预览仅在本页展示。手动关闭图片生成后，该开关下取得的绘图资格不再生效。

## 会话、图片与清理

- 追问请求形如 `/v1/sessions/<会话号>/responses`，可能仅携带新问题。脚本按会话号及认证归属补上历史，已携带历史时避免重复。身份包括配置、实际接口和凭据摘要。普通续期和原身份下换模型保留历史，切换账号、实际接口或重新授权后隔离。
- `SiriLLMSessions` 保存消息和照片索引，最多 6 段，每段最多 24 条、24,000 字符，有效期一小时。`SiriLLMPhotos` 单独保存追问照片，总计最多 2,400,000 个 Base64 字符。纯文字不加载无关照片。照片无法保留时仍可保存文字。
- `SiriLLMSearchCards` 保存搜索文字、预览标识及大小。新卡片的预览图单独保存在 `SiriLLMSearchPhoto_<preview>`，读取时核对同一次识别的标识。兼容旧内嵌照片。文字详情不读新卡片的图片。
- 生成结果使用 `SiriLLMImage_<id>` 和编号分块，单块最多 3,000,000 个 Base64 字符。每张最多 4 块、9,000,000 字节，总计最多 5 张及 6 块。分块与索引写入成功后才回收旧块。解码前检查大小，读取时核对分块、新记录的 CRC32、格式与尺寸。CRC32 用于识别存储损坏，不能证明数据来源。损坏或缺图仅在本机返回错误。
- `clear-conversations` 同时清除会话、追问照片和搜索卡片。清理时合并各项写入结果，宿主拒写或抛错会报告失败，已完成的部分仍可能生效。统计写入失败会尝试在 `SiriLLMStorageIssue` 留下时间，无法写入任何键时只能保留本次答复。

## 诊断和性能验证

- `history` 最多 20 条。`metrics.calls` 只统计模型推理，`imageCalls` 和 `downloadCalls` 分别统计生成与下载。续期单列。请求可带 `inputMs`、`configMs`、`authMs`、`networkMs`、`parseMs`、`imageMs`、`downloadMs`、`deliveryMs`。其中授权、网络和解析是 `modelMs` 的组成部分，不能重复相加。总耗时截至本机响应和会话处理结束，不含统计落盘与宿主回调。
- `metrics.mode` 与 `imageUsage` 按上游可靠字段记录 `inputTokens`、`outputTokens`、`reasoningTokens` 和 `cachedTokens`。缺失显示未知，零保留。诊断保留阶段、错误类别及必要状态码，不保留请求正文、原始错误、照片或凭据。
- `performance` 按任务、服务商、模型和实际档位分组，视觉搜索与询问分开，绘图归入图片模型。`samples` 为成功计时样本数，`counted` 为有调用次数的记录数。`balanceInfo` 附带缓存状态、刷新失败与更新时间。账号预览、上次账号脚本返回的名称和时间分开，手动检查不改实际记录。
- 首次加载、保存和刷新诊断时，`buildView` 复用已校验的安装密钥记录生成布尔值 `diagnostics.encryptionReady`。页面只读取该状态和独立的 `accountReadFailed`，无需新接口或存储项。
- 设置页的「刷新诊断」读取状态。仅 QX 会额外调用 `oauth` 的 `diagnostics: true`，访问本机 `/siri-llm/oauth/status`。无后台轮询，刷新不会保存草稿。
- 两个基准脚本每项预热 5 轮，取后续 31 轮中位数。请以相同运行环境和样本独立测量。离线处理时间、调用次数和存储读写见[对照报告](VERIFICATION-2.0.md)。设备结果使用 [QX 真机清单](QX-CHECKLIST.md)单独记录。

## 自己托管脚本

`npm run build` 默认把四份配置和 QX 可选后端片段的脚本地址指向 `https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/dist`。发布时请把四份平台配置、`Siri.LLM.oauth.quanx.conf` 和 `dist/` 下的六个 `.js` 文件一起提交到 `main` 分支。安装时使用 [README 中的订阅链接](../README.md#安装)。

- 如需改用其他仓库，构建时指定 `SCRIPT_BASE`。

  ```bash
  SCRIPT_BASE=https://raw.githubusercontent.com/你的用户名/仓库名/main/dist npm run build
  ```

- 如需在 Surge 本地加载脚本，运行 `SCRIPT_BASE="" npm run build`，再把 `Siri.LLM.sgmodule` 和 `dist` 里除 `SiriLLM.oauth.js` 外的五个 `.js` 文件放到同一个配置目录。其他三个工具需要完整的脚本网址。

Surge、Loon 和 Stash 的图标地址由脚本前缀末尾的 `/dist` 替换为 `/docs/icon.png` 得到。前缀为空或不以 `/dist` 结尾时省略图标。Quantumult X 没有图标字段。

官方 QX 重写中，请求、账号、图片和网页脚本的地址附带对应文件 SHA-256 的前 12 位。可选后端片段在标签和官方脚本地址中标明版本。主配置里的后端片段需另行更新。自托管地址不自动附加查询参数。升级前后可按[升级说明](USAGE.md#升级到-22)核对版本和配置。
