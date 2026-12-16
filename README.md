<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM 图标">
</p>

<h1 align="center">Siri-LLM · Siri 大模型</h1>

<p align="center">
  <a href="#安装">订阅安装</a> · <a href="docs/USAGE.md">使用说明</a> · <a href="docs/DEVELOPMENT.md">开发与自托管</a>
</p>

Siri-LLM 让你在 iOS 的千问扩展中使用自己选择的模型。你可以让 Siri 回答问题、接着上一次对话追问，或调用绘图模型生成图片。写作工具里的「撰写」和相机的「视觉智能」也可以单独开启。

## 项目来源

本项目由 **baby（Yu9191）** 原创。[AthenaKnovesp/Siri-LLM](https://github.com/AthenaKnovesp/Siri-LLM) 基于 [githubdulong/Script 保存的 1.6.2 版源码](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm) 继续维护。

原项目已支持 Surge、Loon、Quantumult X 和 Stash，提供多轮对话、绘图、写作、识图及自定义服务商等功能。这个维护版主要改进了设置面板、账号状态显示和订阅发布流程。

## 维护版改动

### 使用体验

- **设置面板**改用纯色背景和不透明卡片，移除了 WebGL 玻璃折射和动态背景。界面跟随系统切换浅色与深色，手机上用底部标签栏，宽屏上用左侧导航。
- **配置来源**在「概览」中分开显示服务商和密钥来自哪里。可以单独恢复服务商，或恢复内置服务商的密钥，保留其他设置。
- **账号名**新增 `{status}`、`{latency}`、`{count}`，可显示当前配置的请求状态、最近一次成功请求的耗时和所有配置的累计请求数。「概览」同时显示账号名预览和上次账号响应的名称与时间，方便排查 iOS 仍显示旧名称的情况。
- **DeepSeek 余额**由账号脚本、网页概览和 Surge 面板共用 5 分钟缓存。手动点「刷新」可以立即查询。账号名模板不含 `{balance}` 时，账号脚本会跳过余额查询。

### 问题修复

| 原先的问题 | 现在的行为 |
| --- | --- |
| 服务商和模型名相同，换了密钥或中转地址仍可能显示旧的「测试通过」 | 概览和 Surge 面板按实际配置匹配测试结果。测试未保存的设置时，面板会提示保存后生效。 |
| 模型只返回空白或只有思考过程时，连接测试仍可能判为成功 | 没有可显示的回答时，测试会提示「模型没有返回内容」。 |
| 等待测试结果时改了草稿，旧请求的结果可能显示在新草稿上 | 收到回复后会核对发起测试时的设置。草稿已更改时，面板会忽略这次回复。 |
| 账号名笼统显示「未配置」，难以判断缺少哪一项 | 按具体情况显示「缺少密钥」「缺少模型」「地址有误」等提示。 |
| 独立部署后，订阅仍从原备份仓库下载脚本，README 图标也无法在仓库内找到 | 四份配置默认从本仓库的 `main/dist/` 加载脚本，README 使用仓库内的 `docs/icon.png`，配置图标随脚本托管地址生成。 |

## 安装

先在代理工具中开启 MITM，安装并信任证书，确认 Siri 的流量经过该工具。复制对应链接，添加到下表中的位置。

| 工具 | 添加位置 | 订阅地址 |
| --- | --- | --- |
| Quantumult X | 重写 → 引用 | [Siri.LLM.quanx.conf](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.quanx.conf) |
| Surge | 模块 | [Siri.LLM.sgmodule](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.sgmodule) |
| Loon | 插件 | [Siri.LLM.lpx](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.lpx) |
| Stash | 覆写 | [Siri.LLM.stoverride](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.stoverride) |

Quantumult X 使用**远程重写**，模型和密钥在网页面板里设置。Stash 的覆写参数需要 5.0 或更高版本。

### 第一次使用

1. 启用配置后，打开 **iOS 设置 → 千问 → 反馈与申诉**，浏览器会打开设置面板。
2. 在「模型」页选择服务商，填写模型名和所需的 API 密钥。可选 Grok、Claude、GPT、Gemini、DeepSeek，也可以添加中转或自定义服务商。
3. 点「测试连接」，收到回答后点「保存」。在「接管」页选择要启用的功能。
4. 对 Siri 说「问千问，为什么天空是蓝色的？」。回到「概览」查看「最近请求」，确认实际使用的模型。

脚本在设备上运行，启用的功能会把问题及相关上下文、图片发给所选服务商。关闭接管的请求仍由千问处理。请在设置面板或代理工具中填写密钥，避免把真实密钥写进公开仓库。

## 使用限制与发布

- Siri 需要等模型生成完整回答后才会显示。绘图需要对话模型支持工具调用，视觉智能需要支持图片输入的模型。
- 对话和绘图共用中转时，地址请填到 `/v1`，避免把绘图路径拼到 `/chat/completions` 后面。
- 如果服务商的错误信息包含密钥，日志和请求记录也可能显示它。分享记录或截图前，请检查并遮住敏感信息。
- 本维护版的 Quantumult X 和 Stash 适配已在模拟环境中测试，尚未完成真机验证。其他限制见[使用说明](docs/USAGE.md#已知限制)。
- 自行发布时，在项目根目录执行 `npm ci` 和 `npm run build`，将生成的四份配置和 `dist/` 下的五个脚本一起提交到 `main` 分支。若只提交配置，脚本链接可能返回 404。其他仓库请按[自托管说明](docs/DEVELOPMENT.md#自己托管脚本)设置 `SCRIPT_BASE`。

## 致谢与许可

感谢原作者 **baby（Yu9191）** 和保存源码的 [githubdulong](https://github.com/githubdulong/Script)。[Rabbit-Spec](https://github.com/Rabbit-Spec) 在原项目中修复了续聊、Gemini 原生绘图和断流重试问题，并进行了真机测试。

项目沿用 [MIT 许可证](LICENSE)，保留原作者版权声明。脚本包含 [@nsnanocat/util](https://github.com/NSNanoCat/util)，其 Apache-2.0 许可及归属信息见 [NOTICE](NOTICE) 和 [许可证全文](licenses/NSNanoCat-util.txt)。

本项目仅供学习交流，与千问及其关联公司无关。请遵守当地法律法规及所用服务的条款。
