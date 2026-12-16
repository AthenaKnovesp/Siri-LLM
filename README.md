<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM 图标">
</p>

<h1 align="center">Siri-LLM · Siri 大模型</h1>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a>
</p>

<p align="center">
  <a href="#安装">订阅安装</a> · <a href="#页面截图">页面截图</a> · <a href="#本仓库的累计优化">累计优化</a> · <a href="docs/USAGE.md">使用说明</a> · <a href="docs/DEVELOPMENT.md">开发与自托管</a>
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

**QX 登录 ChatGPT（已通过真机验证）**　保留远程重写，将 [HTTP 后端片段](Siri.LLM.oauth.quanx.conf) 加入 QX 主配置。登录前请确认所有 QX 脚本都可信，它们可能读取本机保存的长期凭据。该功能需要同一版本的重写脚本和 `SiriLLM.oauth.js` 均已发布。[订阅模式：安装、登录与任务分配](docs/USAGE.md#qx-登录-chatgpt)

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

### 设置面板与账号显示

- 设置面板移除 WebGL 玻璃折射和动态背景，改用纯色背景与不透明卡片，支持浅色、深色和高对比度显示。
- 「概览 → 任务模型」可直接切换对话、写作、识图和设置页账号名。关闭某项后，面板立即停用对应设置和任务测试，保留原配置。点「保存」后接管变更才生效。
- 关闭对话接管后，概览的绘图行只显示「跟随对话」。「任务分配」中的对话和绘图均显示「接管已关闭」，隐藏下拉框和测试按钮。重新开启后保留原配置，两项仍可分别选模型。
- [账号名模板](docs/USAGE.md#账号名与余额)新增 `{status}`、`{latency}`、`{count}`，可显示请求状态、最近成功请求耗时和累计请求数。
- 点「保存」后继续输入，新内容会留在草稿中。修改配置后，迟到的旧测试结果不会覆盖当前设置。

### 模型选择与能力检测

GPT 的 API Key 配置默认使用 Responses，可手选 Chat Completions。仅 Quantumult X 支持 ChatGPT 账号订阅，固定使用 Responses，速度单独保存。其他官方服务使用 API Key，免密的自建接口可留空密钥。

每份配置独立保存模型、凭据、[思考强度和响应速度](docs/USAGE.md#思考与速度)。要让对话和写作使用不同档位，请创建两份命名配置。旧版全局档位、任务档位和任务模型覆盖不再生效。**Fast 和 Ultrafast 可能额外计费。**

「任务分配」只提供通过相应测试且档位可用的配置。对话、写作和识图可以共用配置，绘图默认关闭。启用时请核对[默认图片模型](docs/USAGE.md#画图)是否受上游支持。面板不提供额外请求头和请求体的编辑入口。

模型列表用虚线标出「每系最新」，旧型号仍可搜索和选择。切换到「全部」可隐藏标记。图标只提示能力。思考和速度以当前账号的上游声明、精确匹配的官方 API 文档或实测回执为准。订阅和中转不会套用同名官方模型的档位。点「刷新模型」可更新目录。

「待验证」档位可以保存。点「测试连接」试测，启用绘图后可点「测试工具组合」单独验证带工具的请求。后者只检查工具调用，不会出图。待验证的组合不能新分配或用于正式请求。请求 Fast 时，明确回报 Standard 也算速度测试通过，「响应速度」仍显示 Fast，实际档位见测试详情，后续仍请求 Fast。

要单独使用 `gpt-image-2`，请再添加一份 GPT 配置，选择该模型，点「测试绘图」。**测试会实际出图，可能收费。** 通过后点「完成」，在「任务分配 → 绘图」中选择这份配置并保存。对话仍需使用支持工具调用的文本模型。

供应商弹窗里的「测试连接」要求模型正常结束并返回可显示的正文。空白、只有思考过程、回答截断或流式传输中断都会标为失败。改名保留测试状态，更换密钥、地址、模型或档位后需重新测试。只有「模型供应商」保留测试状态，「概览」和「任务分配」的测试结果刷新页面后清空。

「任务分配 → 绘图」显示实际出图的型号。即使对话和绘图共用一份配置，概览也会分别显示测试结果。点任务右侧的「测试」可单独检测。「概览」和「任务分配」共享对话测试结果。每次先测普通对话，再测多轮对话，两次请求都通过才算对话通过。关闭对话接管后，「概览 → 测试连接」和「一键测试」都会跳过对话和绘图。**开启对话接管且已分配绘图模型时，单独测试绘图或批量测试都会实际出图，可能额外计费。**

| 检测项 | 使用的模型 | 通过条件 |
| --- | --- | --- |
| 对话 | 对话模型 | 普通对话返回完整正文，多轮对话从示例中找回指定数字 |
| 写作格式 | 写作模型 | 返回正文和三条修改建议 |
| 图片识别 | 识图模型 | 识别内置测试色块的颜色 |
| 实际绘图（启用后） | 绘图模型 | 生成测试图片，点击眼睛图标预览 |

检测使用内置样例，不读取个人对话或照片。每项检测都可能计费。

### 会话隔离与隐私

- 追问时会同时核对会话号、服务商、实际接口地址和账号凭据。切换服务商、地址或密钥后，不再自动附带原来的文字和照片。同一账号仅更换模型且接口地址不变时，通常可以续聊。
- 「设置 → 维护 → 对话记录」可删除所有服务商在本机保存的追问文字和照片，同时保留设置、请求统计和已生成的图片。
- DEBUG 日志用长度代替问题正文，账号日志不再输出显示名。脚本会遮蔽上游报错中识别出的密钥、认证信息和网址，并拦截回显已配置凭据的模型回答。分享日志、截图或抓包前仍请检查敏感信息。

### 请求统计与余额

- 「概览 → 统计数据」显示成功率、请求数、余额和近期成功请求的平均耗时。「最近请求」列出每次请求的模型、分段耗时及调用次数。
- 在供应商连接测试的「详情」、「任务分配」的检测详情或「最近请求」中可核对发送档位和上游回执。两者一致时只显示发送值。上游降档时保留回答并标出差异，缺少回执时显示未确认。
- DeepSeek 和已配置余额查询的[自定义服务商](docs/USAGE.md#自定义服务商)可显示余额、更新时间和缓存状态。刷新失败时会标明旧读数。账号名模板不含 `{balance}` 时，账号脚本会跳过余额查询。

### 中转兼容性与性能

- 脚本会合并 OpenAI Chat Completions、OpenAI Responses 和 Claude 的 SSE 工具调用分片。上游明确报错时，Siri 显示错误并停止绘图。流式回答缺少结束标记时，Siri 可保留已收到的正文，未完成的工具调用不会执行。
- 在[百炼官方兼容接口](docs/USAGE.md#自定义服务商)上，`qwen3.5-122b-a10b` 和 `qwen3.5-27b` 默认使用流式请求，保留用户的思考设置。
- 区分并发受限、额度不足、内容拒绝和回答截断等情况。只有明确提示不支持工具调用时才去掉工具重试，保留原有重试次数。
- 追问照片与文字分开存储。纯文字对话无需加载其他会话的大图，带图会话的文字追问复用已保存的照片。SSE 解析逐行处理，减少中间数组。

下表仅比较[性能优化前的版本](https://github.com/AthenaKnovesp/Siri-LLM/commit/10d542e)和[完成存储与解析优化的版本](https://github.com/AthenaKnovesp/Siri-LLM/commit/5f75c31)。数据来自 Windows 上的 Node.js 模拟环境，不含网络等待和模型生成时间，不能直接推算手机上的响应速度。

| 本地模拟基准（耗时中位数） | 优化前 | 优化后 |
| --- | ---: | ---: |
| 另一段会话有大图时读写文字 | 7.414 ms | 0.008 ms |
| 读写带大图的会话 | 4.395 ms | 3.214 ms |
| 解析 10,000 个 SSE 文字事件 | 4.927 ms | 3.303 ms |

### 订阅发布与测试

- 四个平台的订阅配置改为从本仓库的 `main/dist/` 加载脚本，图标随脚本托管地址生成。使用其他仓库时可通过 `SCRIPT_BASE` 指定地址。
- 增加[可重复运行的性能基准](docs/DEVELOPMENT.md#本地对照结果)，并补充会话隔离、密钥回显、分片工具调用和面板异步操作的回归测试。
- 补充 Quantumult X 的任务分流、照片追问、清除记录、余额刷新和大图分块模拟测试，另列[真机验收清单](docs/QX-CHECKLIST.md)。

## 使用提示与限制

- 启用接管后，**所选服务商会收到问题及相关上下文、图片**。[视觉智能](docs/USAGE.md#视觉智能)的「询问」和「搜索」共用识图开关，关闭后分别恢复千问和百度搜图。请在面板或代理工具的密钥栏填写凭据，不要放进网址或提交到仓库。
- 百度搜图卡片的摘要、照片预览和全文链接仍待真机验证。
- 密钥保存在代理工具中，脚本不另行加密。面板只显示是否填写。更换中转的协议、主机或端口后，面板要求重新填写凭据。HTTP 会明文传输密钥和对话，建议使用 HTTPS。
- **Siri 一次显示收到的回答**，流式请求也不会逐字显示。
- 中转可填写接口前缀或完整对话地址。对话、列模型和绘图会保留 `?channel=1` 这类路由参数。请勿添加认证参数或 `#` 片段。
- Quantumult X 和 Stash 已有模拟测试，**尚未完成真机验证**。参见 [Quantumult X 真机验收清单](docs/QX-CHECKLIST.md)和[已知限制](docs/USAGE.md#已知限制)。

## 开发与发布

运行 `npm ci` 安装依赖，`npm test` 执行自动化测试，`node dev/size.mjs` 查看脚本体积，`node dev/benchmark.mjs` 运行离线基准。

本仓库的订阅从 `main/dist/` 下载脚本。发布时运行 `npm run build`，将四份平台配置、QX 本地后端片段和 `dist/` 下的六个脚本一起提交。使用自己的仓库时，请按[自托管说明](docs/DEVELOPMENT.md#自己托管脚本)设置 `SCRIPT_BASE`。

## 致谢与许可

感谢原作者 **baby（Yu9191）** 和保存源码的 [githubdulong](https://github.com/githubdulong/Script)。[Rabbit-Spec](https://github.com/Rabbit-Spec) 在原项目中修复了续聊、Gemini 原生绘图和断流重试问题，并进行了真机测试。

项目沿用 [MIT 许可证](LICENSE)，保留原作者版权声明。脚本包含 [@nsnanocat/util](https://github.com/NSNanoCat/util)，其 Apache-2.0 许可及归属信息见 [NOTICE](NOTICE) 和 [许可证全文](licenses/NSNanoCat-util.txt)。

本项目仅供学习交流，与千问及其关联公司无关。请遵守当地法律法规及所用服务的条款。
