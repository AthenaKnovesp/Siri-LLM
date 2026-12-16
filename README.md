<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM 图标">
</p>

<h1 align="center">Siri-LLM · Siri 大模型</h1>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a>
</p>

<p align="center">
  <a href="#安装">订阅安装</a> · <a href="#页面截图">页面截图</a> · <a href="#本仓库的累计优化">累计优化</a> · <a href="#真机验证与待确认项">验证进展</a> · <a href="docs/USAGE.md">使用说明</a> · <a href="docs/DEVELOPMENT.md">开发与自托管</a>
</p>

Siri-LLM 把 Siri 问答、写作工具的「撰写」和相机的「视觉智能」交给你选择的模型。你可以接着上一轮对话追问，也可以让 Siri 调用绘图模型生成图片。

脚本在设备上的代理工具中运行，无需单独部署服务器。支持 Grok、Claude、GPT、Gemini、DeepSeek 和[自定义服务商](docs/USAGE.md#自定义服务商)。Quantumult X 用户可选用 [ChatGPT 账号登录](docs/USAGE.md#qx-登录-chatgpt)，使用符合条件的套餐额度。其他接入方式按服务商要求填写 API 凭据，调用可能计费。

> **升级提示**　请一起更新所用脚本。旧版面板的密钥、额外请求头和请求体不会自动迁移。升级后请重新填写原来保存在旧版面板里的密钥，并重新测试连接。使用模块参数时请核对地址和密钥。详见[配置与安全说明](docs/USAGE.md#配置来源与安全)。

## 安装

在代理工具中开启 MITM，安装并信任该工具的证书，确认 Siri 流量经过它。复制下表中对应的订阅链接，添加到指定位置并启用。

| 工具 | 添加位置 | 订阅地址 |
| --- | --- | --- |
| Quantumult X | 重写 → 引用 | [Siri.LLM.quanx.conf](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.quanx.conf) |
| Surge | 模块 | [Siri.LLM.sgmodule](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.sgmodule) |
| Loon | 插件 | [Siri.LLM.lpx](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.lpx) |
| Stash | 覆写 | [Siri.LLM.stoverride](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.stoverride) |

Quantumult X 使用**远程重写**，模型和密钥在网页面板里设置。Stash 的覆写参数需要 5.0 或更高版本。

**QX 使用 ChatGPT 订阅（已在 iPhone 上跑通 Siri 对话）**　保留远程重写，将 [HTTP 后端片段](Siri.LLM.oauth.quanx.conf) 加入 QX 主配置。重写脚本与 `SiriLLM.oauth.js` 请使用同一版本。登录前请确认所有 QX 脚本都可信，它们可能读取本机保存的长期凭据。[查看订阅模式安装步骤](docs/USAGE.md#qx-登录-chatgpt)

### 第一次使用

1. 打开 **iOS 设置 → 千问 → 反馈与申诉**，在「概览 → 任务模型」确认要接管的功能已开启。
2. 在「模型 → 模型供应商」点「添加服务商」或编辑已有配置。填写密钥或在 QX 的 GPT 配置中选择 ChatGPT 账号，选择模型，按需设置思考强度和响应速度。中转还需填写地址。配置名称留空可自动生成。点「测试连接」，通过后点右上角的「完成」。
3. 在下方「任务分配」给「对话」选中刚才的配置，点「保存」。写作和识图默认跟随对话。
4. 对 Siri 说「问千问，为什么天空是蓝色的？」打开「概览 → 最近请求」，核对使用的模型和耗时。

## 页面截图

第一张是 iOS「千问扩展」系统截图。其余截图来自浏览器手机模式，使用本地模拟的账号、模型配置、测试结果和请求记录。点击图片可查看原图。

| iOS 千问扩展 | 概览 | 模型与任务分配 | 设置 |
| :---: | :---: | :---: | :---: |
| [![iOS 千问扩展中的账号名与反馈入口](docs/screenshots/ios-qianwen.jpg)](docs/screenshots/ios-qianwen.jpg) | [![各项任务的模型、开关和请求统计](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![六份模型配置及对话、绘图、写作和识图的任务分配](docs/screenshots/models.png)](docs/screenshots/models.png) | [![等待时间、回答长度、账号名和日志等级](docs/screenshots/settings.png)](docs/screenshots/settings.png) |

<details>
<summary>查看添加服务商、配置模型和编辑提示词的界面</summary>

| 添加服务商 | 服务商配置 | 提示词 |
| :---: | :---: | :---: |
| [![选择内置服务商、通用协议或常用服务](docs/screenshots/add-provider.png)](docs/screenshots/add-provider.png) | [![选择 ChatGPT 账号、模型、思考强度和响应速度，查看测试详情](docs/screenshots/configure.png)](docs/screenshots/configure.png) | [![查看 Siri 内置对话提示词或切换到自定义提示词](docs/screenshots/prompts.png)](docs/screenshots/prompts.png) |

</details>

## 本仓库的累计优化

本仓库从 [baby（Yu9191）原作的 1.6.2 版备份](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm) 开始维护。原版已支持 Surge、Loon、Quantumult X 和 Stash，也已具备多轮对话、绘图、写作、识图和自定义服务商功能。以下按使用场景汇总本仓库在此基础上做的改进。

### Quantumult X 与 ChatGPT 订阅

- **在 QX 上可以直接用 ChatGPT 套餐向 Siri 提问。** 在 GPT 配置中选择「ChatGPT 账号」，通过 Safari 授权，再把配置分配给对话。支持绑定多个账号。额度用尽或授权失效时，脚本不会自行切换账号或改用 API Key。[查看安装与授权步骤](docs/USAGE.md#qx-登录-chatgpt)
- 账号模式使用 Responses，响应速度可选「默认」或 Fast，单独保存。API Key 模式默认使用 Responses，也可选择 Chat Completions。
- iOS「千问扩展」可显示对话任务使用的服务商和脱敏邮箱。QX 默认[账号名模板](docs/USAGE.md#账号名与余额)为 `{provider} · {account} · {balance}`，空项自动隐藏。也可加入请求状态、最近成功耗时和累计请求数。
- 面板脚本内容变更时，本仓库的 QX 重写订阅会同步更新脚本地址，减少旧版面板缓存的影响。

### 模型配置与任务分配

- **同一服务商可以保存多份配置。** 每份配置独立选择模型、凭据、思考强度和响应速度。例如，对话用一份低延迟配置，写作用另一份高思考强度配置。写作和识图也可以跟随对话。旧版全局和任务档位设置已停用，任务也不再单独覆盖型号。
- 在「概览」分别开关对话、写作、识图和设置页账号名。关闭对话会同时停用绘图，保留原有分配。点「保存」后生效。保存期间继续输入的内容会留在草稿里。
- 模型目录支持搜索和按系列标出最新型号，旧型号仍可选。目录和验证记录按账号、地址、协议等条件隔离，Siri 提问时无需重新拉取目录。
- [思考与速度](docs/USAGE.md#思考与速度)依据账号目录、匹配的官方 API 文档或实测回执判断。订阅和中转不会沿用同名官方 API 型号的档位。「待验证」组合可保存和试测，验证前不能新分配或用于正式请求。
- 选择 Fast 后，若上游接受请求但明确回报 Standard，速度检测通过。面板保留 Fast，详情显示实际档位，后续仍请求 Fast。思考强度单独校验。**Fast 和 Ultrafast 可能消耗更多额度。**

### 连接测试与任务检测

「模型供应商」的连接测试检查配置能否返回完整正文。空白、只有思考过程、截断或中断的回答都无法通过。通过相应测试且档位可用的配置才会出现在任务候选中。改名保留测试状态，换账号、密钥、地址、模型或档位后需重测。

「概览 → 测试连接」和「任务分配 → 一键测试」按下表顺序检测已启用的任务，也可在「任务分配」单独测试。两处共享同一份任务结果。刷新页面后任务结果清空，供应商测试状态保留。

| 任务 | 检测内容 |
| --- | --- |
| 对话 | 先检查普通回答，再用多轮样例检查模型能否复述指定数字。两次请求都通过才算成功，合计耗时，只计一个任务。 |
| 绘图 | 用指定绘图模型生成一张可预览的图片。**单测和批量测试都会实际出图，可能收费。** |
| 写作 | 检查正文和三条修改建议。 |
| 识图 | 检查模型能否识别内置图片的颜色。 |

检测使用内置样例，不读取个人对话或照片。模型调用可能计费。

绘图默认关闭。使用 ChatGPT 订阅时，对话模型可以判断何时画图，实际出图需[另配 API Key 或中转](docs/USAGE.md#画图)。「识别绘图模型」只查目录，「测试工具组合」只检查工具调用，两者都不会生成图片。

### 面板、会话与接口兼容性

- 设置面板采用纯色卡片，支持浅色、深色和高对比度。「最近请求」显示模型、耗时和字数，展开可看调用次数、分段耗时和档位回执。DeepSeek 和已配置余额查询的自定义服务商可显示余额和缓存时间。
- 追问按会话、服务商、接口地址和凭据隔离。切换账号或中转地址后，脚本不会自动带上原来的文字和照片。可在「设置 → 维护」单独清除对话记录，保留配置、统计和生成的图片。
- 「清除统计」只重置请求次数和记录，保留账号响应及所有测试结果。已通过的供应商仍可分配任务。
- 调试日志用长度代替问题正文，账号日志省略显示名。脚本会遮蔽错误中识别出的凭据，并拦截回显已配置凭据的回答。
- OpenAI Chat Completions、Responses 和 Claude 的流式工具调用支持分片合并。上游明确报错时停止绘图。断流或截断时，Siri 可以显示已收到的正文，未完成的工具调用不会执行。
- [百炼官方兼容接口](docs/USAGE.md#自定义服务商)上的 `qwen3.5-122b-a10b` 和 `qwen3.5-27b` 默认使用流式请求，保留所选思考设置。只有上游明确提示不支持工具调用时，脚本才会去掉工具重试。
- 文字和照片分开存储，文字对话无需读取其他会话的大图。面板在同一次请求中复用模型目录和验证记录。参见[离线性能对照](docs/DEVELOPMENT.md#本地对照结果)，数据不含网络和模型生成时间。

## 真机验证与待确认项

**已在本地 iPhone 上跑通 Quantumult X 的 ChatGPT 订阅模式。** 完成账号授权并分配对话模型后，通过 Siri 提问已能正常收到回答。iOS「千问扩展」也已显示 ChatGPT 和脱敏邮箱。[查看系统截图](docs/screenshots/ios-qianwen.jpg)

此前的真机记录还包括 Surge 和 Loon 下的 Siri 文字回答，以及 iOS 27.3 的首次识图和追问显示。以下场景仍需分别确认。

| 范围 | 待确认项 |
| --- | --- |
| QX 账号管理 | 凭据临近过期时同时发起 Siri 请求和面板测试，核对续期结果。切换账号、退出或撤销授权后，检查旧凭据和会话是否隔离。 |
| QX 任务与绘图 | 关闭接管后请求能否原样交给千问，带图追问是否复用正确照片，独立绘图服务返回的大图能否完整保存并在 Siri 中打开。 |
| 写作与其他服务商 | 在系统「撰写」中核对正文与三条建议的显示。逐家核对服务商模板、可用模型、绘图和余额接口。 |
| Stash | 在真机上核对首页磁贴打开面板、覆写参数表单及参数传入脚本的结果。 |

完整步骤见 [QX 真机验收清单](docs/QX-CHECKLIST.md)和[已知限制](docs/USAGE.md#已知限制)。自动化测试中的模拟响应与真机结果分开记录。

## 使用提示与限制

- 启用接管后，**所选服务商会收到问题及相关上下文、图片**。[视觉智能](docs/USAGE.md#视觉智能)的「询问」和「搜索」共用识图开关，关闭后分别恢复千问和百度搜图。请在面板或代理工具的密钥栏填写凭据，不要放进网址或提交到仓库。
- 百度搜图在 QX 真机上已能预览照片、点开全文。新版卡片分别提供名称和关键特征，点开可看分段详情。两处文字的显示顺序仍待真机确认。
- 密钥保存在代理工具中，脚本不另行加密。面板只显示是否填写。更换中转的协议、主机或端口后，面板要求重新填写凭据。HTTP 会明文传输密钥和对话，建议使用 HTTPS。
- **Siri 一次显示收到的回答**，流式请求也不会逐字显示。
- 中转可填写接口前缀或完整对话地址。对话、列模型和绘图会保留 `?channel=1` 这类路由参数。请勿添加认证参数或 `#` 片段。

## 开发与发布

运行 `npm ci` 安装依赖，`npm test` 执行自动化测试，`node dev/size.mjs` 查看脚本体积，`node dev/benchmark.mjs` 运行离线基准。

本仓库的订阅从 `main/dist/` 下载脚本。发布时运行 `npm run build`，将四份平台配置、QX 本地后端片段和 `dist/` 下的六个脚本一起提交。使用自己的仓库时，请按[自托管说明](docs/DEVELOPMENT.md#自己托管脚本)设置 `SCRIPT_BASE`。

## 致谢与许可

感谢原作者 **baby（Yu9191）** 和保存源码的 [githubdulong](https://github.com/githubdulong/Script)。[Rabbit-Spec](https://github.com/Rabbit-Spec) 在原项目中修复了续聊、Gemini 原生绘图和断流重试问题，并进行了真机测试。

项目沿用 [MIT 许可证](LICENSE)，保留原作者版权声明。脚本包含 [@nsnanocat/util](https://github.com/NSNanoCat/util)，其 Apache-2.0 许可及归属信息见 [NOTICE](NOTICE) 和 [许可证全文](licenses/NSNanoCat-util.txt)。

本项目仅供学习交流，与千问及其关联公司无关。请遵守当地法律法规及所用服务的条款。
