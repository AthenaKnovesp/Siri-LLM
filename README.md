<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM 图标">
</p>

<h1 align="center">Siri-LLM · Siri 大模型</h1>

<p align="center">
  <a href="#安装">订阅安装</a> · <a href="#本次更新">本次更新</a> · <a href="docs/USAGE.md">使用说明</a> · <a href="docs/DEVELOPMENT.md">开发与自托管</a>
</p>

Siri-LLM 通过 iOS 的千问扩展，把 Siri 问答、写作工具的「撰写」和相机的「视觉智能」交给你选择的模型。你可以接着上一轮对话追问，也可以让 Siri 调用绘图模型生成图片。

脚本在设备上的代理工具中运行，无需单独部署服务器。支持 Grok、Claude、GPT、Gemini、DeepSeek 和[自定义服务商](docs/USAGE.md#自定义服务商)。你需要准备所选服务商的 API 访问凭据，调用可能计费。

> **升级提示**　更新订阅和远程脚本后，写作与识图默认沿用原来的对话配置。旧版会话没有记录服务商和账号归属，升级后不再自动续用。需要接着问时，请重新提供必要的背景或照片。

## 安装

在代理工具中开启 MITM，安装并信任该工具的证书，确认 Siri 流量经过它。复制下表中对应的订阅链接，添加到指定位置并启用。

| 工具 | 添加位置 | 订阅地址 |
| --- | --- | --- |
| Quantumult X | 重写 → 引用 | [Siri.LLM.quanx.conf](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.quanx.conf) |
| Surge | 模块 | [Siri.LLM.sgmodule](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.sgmodule) |
| Loon | 插件 | [Siri.LLM.lpx](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.lpx) |
| Stash | 覆写 | [Siri.LLM.stoverride](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.stoverride) |

Quantumult X 使用**远程重写**，模型和密钥在网页面板里设置。Stash 的覆写参数需要 5.0 或更高版本。

### 第一次使用

1. 打开 **iOS 设置 → 千问 → 反馈与申诉**，进入设置面板。
2. 在「模型 → 对话模型」中选择服务商，填写模型和密钥。使用中转时还要填写地址和接口格式。
3. 在「测试连接」中点「发送测试」。收到回答后点「保存」，再到「接管」页选择要启用的功能。
4. 对 Siri 说「问千问，为什么天空是蓝色的？」打开「概览 → 最近请求」，核对使用的模型和耗时。

## 本次更新

### 按任务选模型

在「模型 → 按任务选模型」中，可以给写作和识图分别指定服务商与模型。服务商留空时跟随对话，模型留空时使用该服务商的默认配置。同一家服务商的任务共用地址和密钥。

| 想验证的功能 | 在「模型」页选择 | 验证内容 |
| --- | --- | --- |
| 文字问答 | 测试连接 | 用当前草稿发送问题，检查是否收到可显示的回答 |
| 多轮对话 | 能力检测 → 多轮对话 | 检查模型能否从示例对话中找回指定数字 |
| 写作 | 能力检测 → 写作格式 | 检查写作模型能否返回正文和三条修改建议 |
| 识图 | 能力检测 → 图片识别 | 将内置色块发给识图模型，检查颜色识别结果 |
| 绘图 | 能力检测 → 绘图工具调用 | 检查对话模型能否给出绘图指令和描述，不生成图片 |
| 实际出图 | 绘图 → 画一张试试 | 直接请求绘图接口，检查返回图片的格式和大小 |

能力检测按需逐项运行，只使用内置样例，不读取个人对话或照片。**检测也可能计费**。某项未通过时，先核对该任务的服务商、模型和密钥。

### 会话与隐私

- 切换服务商、实际接口地址或账号凭据后，追问不会自动附带原来的文字和照片。同一账号仅更换模型且接口地址不变时，通常可以续聊。
- 「设置 → 维护 → 清除对话记录」可删除所有服务商在本机保存的追问文字和照片。设置、请求统计和已生成的图片会保留。
- DEBUG 日志用长度代替问题正文。脚本会遮蔽上游报错中识别出的密钥、认证信息和网址，并拦截包含已配置凭据的模型回答。分享日志、截图或抓包前仍请检查敏感信息。

### 请求诊断与余额

- **概览 → 数据**按功能、服务商和模型汇总最近 20 条记录。中位耗时只统计成功样本，实际 HTTP 调用次数包含失败、重发和图片下载。
- **概览 → 最近请求**显示最近 8 条记录，可查看模型调用、绘图、下载和本地处理各用了多久。绘图按绘图模型归组，总耗时包含前面的对话调用。
- **余额**支持 DeepSeek 和[自定义服务商](docs/USAGE.md#自定义服务商)。自定义服务商可在「高级选项」同时填写同源余额地址及数字字段路径，例如 `data.balance`。面板显示上次成功查询的时间和缓存状态，手动刷新失败时会标明旧读数。

### 兼容性与性能

- 部分中转会强制返回 SSE 分片。现在能合并 OpenAI Chat Completions、OpenAI Responses 和 Claude 的工具调用，避免丢失绘图指令。参数损坏时会报错。
- 分开提示并发受限、额度不足、内容拒绝和回答截断等情况。保留原有重试次数。
- 保存期间继续编辑，新输入会留在草稿中。更换配置后，旧的连接测试和绘图结果不会覆盖当前设置。
- 追问照片与文字分开存储，纯文字对话无需反复读写其他会话的大图。SSE 解析改为逐行处理，减少中间数组。

| 本地模拟基准（耗时中位数） | 更新前 | 更新后 |
| --- | ---: | ---: |
| 另一段会话有大图时读写文字 | 7.414 ms | 0.008 ms |
| 读写带大图的会话 | 4.395 ms | 3.214 ms |
| 解析 10,000 个 SSE 文字事件 | 4.927 ms | 3.303 ms |

数据来自 Windows 上的 Node.js 模拟环境，不含模型生成和网络等待时间。详见[测试方法与完整数据](docs/DEVELOPMENT.md#本地对照结果)。

## 使用提示与限制

- 启用接管后，**所选服务商会收到问题及相关上下文、图片**。关闭接管的请求仍由千问处理。请在面板或代理工具中填写密钥，不要把真实密钥提交到仓库。
- **「概览」**分别显示服务商和密钥的配置来源，可单独恢复。若 iOS 仍显示旧名称，可对照账号名预览和上次账号响应。账号名支持 `{status}`、`{latency}`、`{count}` 等[模板字段](docs/USAGE.md#账号名与余额)。
- **Siri 收到完整回答后才会显示**，包括中转返回 SSE 分片的情况。
- 对话和绘图共用中转时，地址请填到 `/v1`，避免绘图路径拼接错误。
- Quantumult X 和 Stash 已有模拟测试，**尚未完成真机验证**。参见 [Quantumult X 真机验收清单](docs/QX-CHECKLIST.md)和[已知限制](docs/USAGE.md#已知限制)。

## 开发与发布

运行 `npm ci` 安装依赖，`npm test` 执行自动化测试，`node dev/benchmark.mjs` 运行离线基准。

本仓库的订阅从 `main/dist/` 下载脚本。发布时运行 `npm run build`，将四份 `Siri.LLM.*` 配置和 `dist/` 下的五个脚本一起提交。使用自己的仓库时，请按[自托管说明](docs/DEVELOPMENT.md#自己托管脚本)设置 `SCRIPT_BASE`。

## 致谢与许可

本项目由 **baby（Yu9191）** 原创。[AthenaKnovesp/Siri-LLM](https://github.com/AthenaKnovesp/Siri-LLM) 基于 [githubdulong/Script 保存的 1.6.2 版源码](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm) 继续维护。感谢原作者和源码备份维护者。[Rabbit-Spec](https://github.com/Rabbit-Spec) 在原项目中修复了续聊、Gemini 原生绘图和断流重试问题，并进行了真机测试。

项目沿用 [MIT 许可证](LICENSE)，保留原作者版权声明。脚本包含 [@nsnanocat/util](https://github.com/NSNanoCat/util)，其 Apache-2.0 许可及归属信息见 [NOTICE](NOTICE) 和 [许可证全文](licenses/NSNanoCat-util.txt)。

本项目仅供学习交流，与千问及其关联公司无关。请遵守当地法律法规及所用服务的条款。
