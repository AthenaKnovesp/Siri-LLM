<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM 图标">
</p>

<h1 align="center">Siri-LLM · Siri 大模型</h1>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a>
</p>

<p align="center">
  <a href="#安装">订阅安装</a> · <a href="#页面截图">页面截图</a> · <a href="#任务与测试">任务与测试</a> · <a href="#升级与验证">升级与验证</a> · <a href="docs/USAGE.md">使用说明</a> · <a href="docs/DEVELOPMENT.md">开发与自托管</a>
</p>

Siri-LLM 让你为 Siri 对话、绘图、写作和识图分别选择模型。脚本在手机的代理工具里运行，无需自建服务器。适用于已启用[千问扩展](https://support.apple.com/zh-cn/127035)的 Apple 智能设备。

支持 Grok、Claude、GPT、Gemini、DeepSeek 和[自定义服务商](docs/USAGE.md#自定义服务商)。Quantumult X（QX）还可绑定符合条件的 ChatGPT 账号。**模型调用和测试可能消耗套餐额度或产生费用。**

> **升级到 2.2.0** 请先备份代理工具的完整本机数据，再同步更新订阅规则和脚本。QX 登录 ChatGPT 还需更新主配置中的 [OAuth 后端片段](Siri.LLM.oauth.quanx.conf)。从千问的「反馈与申诉」打开面板，在「设置 → 诊断」确认「凭证加密」显示「已启用」。迁移旧凭据期间，即使已关闭接管，脚本也会在本机拦截相关请求。迁移完成后恢复原开关设置。[升级步骤](docs/USAGE.md#升级到-22)

## 安装

在代理工具中开启 MITM，安装并信任该工具的证书，确认 Siri 流量经过它。复制下表中对应的订阅链接，添加到指定位置并启用。

| 工具 | 添加位置 | 订阅地址 |
| --- | --- | --- |
| Quantumult X | 重写 → 引用 | [Siri.LLM.quanx.conf](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.quanx.conf) |
| Surge | 模块 | [Siri.LLM.sgmodule](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.sgmodule) |
| Loon | 插件 | [Siri.LLM.lpx](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.lpx) |
| Stash | 覆写 | [Siri.LLM.stoverride](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.stoverride) |

Surge 可用模块参数或本地脚本，Loon 支持插件参数，Stash 5.0 起支持覆写参数。QX 用远程重写，模型和凭据在网页面板中设置。请先确认代理配置、证书和脚本来源可信。

### 第一次使用

1. 打开 **iOS 设置 → 千问 → 反馈与申诉**，在「概览 → 任务模型」开启所需功能。
2. 到「模型 → 模型供应商」添加或编辑配置。填入 API Key 或选择已授权的 ChatGPT 账号，选择模型。中转还需填写服务地址。
3. 点「测试连接」，通过后点「完成」。在「任务分配」给「对话」选中该配置，再点底部的「保存」。写作和识图默认跟随对话，绘图默认关闭。
4. 对 Siri 说「问千问，为什么天空是蓝色的？」再追问一句。在「概览 → 最近请求」核对实际使用的模型和耗时。

### QX 登录 ChatGPT

1. 保留远程重写，将匹配版本的 [HTTP Backend 片段](Siri.LLM.oauth.quanx.conf)加入 QX **主配置**，启用本机后端 `127.0.0.1:9999`。已有 `[http_backend]` 时只添加脚本行。无需对 OpenAI 域名开启 MITM。
2. 在 GPT 配置里选「ChatGPT 账号」，从面板进入 Safari 账号管理页，点「Continue with ChatGPT」。只在 OpenAI 官方页面输入登录信息。返回面板刷新账号，选择账号和模型，再测试、分配和保存。
3. 本机后端用于登录、回调和账号管理。请求与面板脚本会按需[直接续期](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)。普通续期保留会话和测试资格，重新授权后需重新测试。
4. 收到明确的套餐或应用用量上限时，该账号暂停新推理。到「管理账号」[查看用量](https://chatgpt.com/settings/usage)，确认可用后点「恢复使用」。脚本不会自动切换账号或改用 API Key。

QX 将登录凭据加密后保存在 `$prefs`，能读取整个存储的脚本也能取得解密密钥。使用前请确认所有 QX 脚本可信。仅使用 API Key 时无需配置后端。[详细安装、权限与退出步骤](docs/USAGE.md#qx-登录-chatgpt)

## 页面截图

第一张来自 iOS「千问扩展」，其余截图来自 WebKit 手机模式下的 Quantumult X 示例面板。点击图片可查看原图。

示例中，对话使用 `gemini-3.5-flash-lite`，写作和识图使用 `gpt-6.1-terra`（思考 Low、响应 Fast），绘图未启用。模型页列出 B.Ai、ChatGPT、Claude、DeepSeek、Gemini、Grok 和 SCNet 共七家供应商。

| iOS 千问扩展 | 概览 | 模型与任务分配 | 设置 |
| :---: | :---: | :---: | :---: |
| [![iOS 千问扩展中的账号名与反馈入口](docs/screenshots/ios-qianwen.jpg)](docs/screenshots/ios-qianwen.jpg) | [![任务模型与最近六次请求，成功率 100%，平均耗时 1.4 秒](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![七家供应商的八个模型及各项任务分配](docs/screenshots/models.png)](docs/screenshots/models.png) | [![通用设置、维护、脚本版本与模型目录诊断](docs/screenshots/settings.png)](docs/screenshots/settings.png) |

<details>
<summary>查看添加供应商、配置模型和编辑提示词的界面</summary>

| 添加供应商 | 模型设置 | 提示词 |
| :---: | :---: | :---: |
| [![选择内置服务商、通用协议或常用服务](docs/screenshots/add-provider.png)](docs/screenshots/add-provider.png) | [![ChatGPT 模型的思考强度、响应速度和连接测试详情](docs/screenshots/configure.png)](docs/screenshots/configure.png) | [![查看 Siri 内置对话提示词或切换到自定义提示词](docs/screenshots/prompts.png)](docs/screenshots/prompts.png) |

</details>

## 任务与测试

「模型供应商」里的测试用于确认这份配置可用。「概览 → 测试连接」和「任务分配 → 一键测试」则按下表顺序检查已开启的任务，跳过未启用项。每批只确认一次，确认框列出当前使用的已保存设置或草稿、服务商和实际型号。取消不会调用模型。

| 任务 | 正式使用 | 任务测试 |
| --- | --- | --- |
| 对话 | 支持文字、图文混合及追问。保留同一身份下的本机前文。 | 普通回答和多轮复述指定数字均通过才算成功，合计一项。 |
| 绘图 | 明确要求绘图且工具调用完整有效时才生成。追问修改会根据描述重新出图。 | **单项和批量测试都会实际出图，可能收费。** |
| 写作 | 写作工具的「撰写」使用独立提示词，支持改写、续写和修改要求。 | 检查正文及三条不同的修改建议。 |
| 识图 | 「询问」支持照片追问。「搜索」提供名称、特征、缩略图和本机详情。 | 识别内置色卡，并在本机检查搜索样例，无额外搜图调用。 |

测试只用内置样例。修改配置会停止剩余检测。**任务测试通过后，对应供应商的同一型号和档位也算通过**，刷新页面后仍可分配。清缓存后可直接在「任务分配」单测或一键测试。任务行只显示主动测试的结果。配置问题请点进「模型供应商」的具体型号，在测试按钮下查看。

### 绘图费用

ChatGPT 账号可判断绘图意图，出图需[另配支持绘图的 API Key 或中转](docs/USAGE.md#画图)。在供应商的模型列表中选择支持图片输出的型号，通过相应测试后即可在「任务分配 → 绘图」中选用。

只有手动打开该型号的「图片生成」，才会加测绘图工具调用。供应商的「测试连接」此时会请求两次对话和一次实际出图。任务分配中，启用绘图且当前对话型号也打开了该开关时，对话测试会多检查一次工具调用。工具检查本身不会出图。每个绘图任务最多发起一次生成请求。超时也可能已经产生费用，手动重试前请先核对。

### 模型与草稿

- 「模型供应商」分开列出不同账号、密钥和中转地址，名称下方显示脱敏信息。点开供应商可查看型号、档位和测试结果。「添加模型」直接沿用当前供应商，可多选。点型号编辑，取消后返回模型列表。点击右上角「删除」并确认后，面板会移除这一行供应商及其全部模型，保存前可点「放弃」恢复。
- 添加供应商时，点模型旁的「选择 → 多选」，可用本次填写的地址和密钥为每个模型建立独立配置。分别设置档位、测试和分配任务。再次添加中转会保留原配置。
- 取消已测试的草稿不会替换原配置的测试资格。更换账号、密钥、地址、模型或实际请求参数需重新核对。保存期间新增的编辑保留为草稿。
- 任务分配只提供兼容且通过相应测试的配置。各任务下拉框按显示名称的 ASCII 升序排列，「跟随对话」和「不画图」置顶。写作和识图可以跟随对话。关闭对话会暂停绘图并保留分配。只想停用绘图时选「不画图」。
- 目录按显示名称的 ASCII 顺序排列，可按名称或请求 ID 搜索，「每系最新」用虚线标记同一规格的最新型号，旧型号仍可选。目录按账号、地址、协议与凭据隔离。刷新失败保留原列表和时间，Siri 正式请求无需另查目录。
- [思考与速度](docs/USAGE.md#思考与速度)以测试请求实际发送的组合为准。测试成功即显示「实测通过」，即使上游未回报档位、降档或回报其他值。展开详情可查看实际回执。**Fast 和 Ultrafast 可能增加费用。**

## 首问排查与隐私

- 保存后首次请求超时，先展开「概览 → 最近请求」，核对模型、首问或追问、是否续期、调用次数、失败阶段及各段耗时。对比同一设备、网络和模型下的再次执行，注意再次调用可能收费。QX ChatGPT 正式推理不会自动补发。真机超时原因仍待验证。[排查步骤](docs/USAGE.md#首次请求超时)
- 打开「设置」中的诊断区，查看平台、脚本版本、网络超时、模型缓存和存储异常。点「刷新诊断」可在 QX 检查本机 OAuth 后端，不调用模型。iOS 再次查询时才会取得新账号名。[账号名与余额](docs/USAGE.md#账号名与余额)
- **所选服务商会收到任务内容、相关前文和所需照片。** 关闭并保存后，可识别的正常请求恢复原服务，视觉「询问」交给千问，「搜索」交给百度。已进入脚本的请求若无法解析、配置错误或模型失败，会在本机结束。MITM 未命中、重写关闭或[宿主因请求过大跳过脚本](https://stash.wiki/en/script/rewrite-requests)时，原请求可能直接到达原站。
- 每份本机代理存储独立生成一把随机密钥，单独保存，用于加密面板保存的 API Key、额外请求头和请求体、登录凭据及面板和管理令牌。单条设置或账号记录泄露时，凭据仍受保护。完整备份包含解密密钥，模块参数也不在加密范围内。请使用 HTTPS，避免抓包。
- 请求诊断不保存正文或照片，本机追问与搜图缓存单独保存。可在「设置 → 维护」清除对话记录。「清除统计」只重置请求计数和记录，保留账号响应、测试结果及任务分配。

## 升级与验证

官方 QX 远程重写会按内容更新请求、账号、图片、面板四个脚本地址，使用 ChatGPT 的用户还要单独核对主配置里的后端片段。保留有效配置、凭据、任务分配、登录及图片。归属或参数无法确认的旧记录需要重新测试。[升级与配置安全](docs/USAGE.md#配置来源与安全)

本轮检查使用本机模拟和离线样例。真实设备的等待上限、账号轮换、搜索卡片、写作显示、图片加载和各家模型权限仍待核实。参见[2.0 验证记录](docs/VERIFICATION-2.0.md)、[QX 真机验收清单](docs/QX-CHECKLIST.md)、[接口兼容性](docs/API-COMPATIBILITY.md)和[使用限制](docs/USAGE.md#已知限制)。

## 开发与发布

运行 `npm ci` 安装依赖，`npm test` 执行自动化测试，`node dev/size.mjs` 查看脚本体积，`node dev/benchmark.mjs` 运行离线基准。订阅从 `main/dist/` 下载脚本。发布与 `SCRIPT_BASE` 自托管选项见[开发说明](docs/DEVELOPMENT.md)。

## 致谢与许可

本仓库从 [baby（Yu9191）原作的 1.6.2 版备份](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm)开始维护。感谢 [githubdulong](https://github.com/githubdulong/Script) 保存源码，以及 [Rabbit-Spec](https://github.com/Rabbit-Spec) 对续聊、Gemini 原生绘图和断流重试的修复及真机测试。

项目沿用 [MIT 许可证](LICENSE)，保留原作者版权声明。第三方归属和许可见 [NOTICE](NOTICE)、[util](licenses/NSNanoCat-util.txt)、[LobeHub 图标](licenses/LobeHub-icons.txt)、[node-forge](licenses/node-forge.txt)、[StableLib](licenses/StableLib.txt) 和 [tiny-inflate](licenses/tiny-inflate.txt)。

本项目仅供学习交流，与千问及其关联公司无关。请遵守当地法律法规及所用服务的条款。
