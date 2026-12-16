<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM logo">
</p>

<h1 align="center">Siri-LLM · Use your own models with Siri</h1>

<p align="center">
  <a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#installation">Installation</a> · <a href="#screenshots">Screenshots</a> · <a href="#improvements-in-this-repository">Improvements</a> · <a href="#device-testing-and-open-items">Device testing</a> · <a href="docs/USAGE.md">User guide (中文)</a> · <a href="docs/DEVELOPMENT.md">Development and self-hosting (中文)</a>
</p>

Siri-LLM routes Siri questions, Compose in Writing Tools, and Visual Intelligence in the camera to models you choose. You can ask follow-up questions or have Siri generate images.

The scripts run in a proxy app on your device. You don’t need to host a separate server. Supported providers include Grok, Claude, GPT, Gemini, DeepSeek, and [custom providers](docs/USAGE.md#自定义服务商). Quantumult X also supports [ChatGPT sign-in](#chatgpt-sign-in-on-quantumult-x) for eligible plans. Other providers may require API credentials and charge for requests.

> **Upgrade notice**
> Update the scripts you use together. Keys, extra request headers, and request bodies saved by the old panel won’t migrate automatically. Re-enter any API keys you saved in the old panel and test your connections again. If you use module arguments, check that each key matches its endpoint. See [Configuration and security](docs/USAGE.md#配置来源与安全).

## Installation

Enable MITM in your proxy app, install and trust its certificate, and make sure Siri traffic passes through the app. Copy the subscription URL for your app, add it in the location shown below, and enable it.

| App | Where to add it | Subscription URL |
| --- | --- | --- |
| Quantumult X | Rewrite → References (重写 → 引用) | [Siri.LLM.quanx.conf](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.quanx.conf) |
| Surge | Modules (模块) | [Siri.LLM.sgmodule](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.sgmodule) |
| Loon | Plugins (插件) | [Siri.LLM.lpx](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.lpx) |
| Stash | Overrides (覆写) | [Siri.LLM.stoverride](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.stoverride) |

Quantumult X uses a **remote rewrite**. Set your models and keys in the web panel. Override arguments require Stash 5.0 or later.

### ChatGPT sign-in on Quantumult X

Siri chat using a ChatGPT subscription through QX has been verified on an iPhone. Use a release that includes the matching QX scripts and `SiriLLM.oauth.js`. Only proceed if you trust **all** your QX scripts. Tokens, including the renewable session, are stored in QX `$prefs`, where other scripts may be able to read them.

1. Keep the remote rewrite. Enable HTTP Backend at `127.0.0.1:9999`. Copy the [HTTP backend snippet](Siri.LLM.oauth.quanx.conf) into the main QX configuration. If `[http_backend]` already exists, add only the script line. No OpenAI domains need MITM.
2. In 模型 → 添加服务商 → GPT, choose **ChatGPT 账号**. Open account management in Safari and select **Continue with ChatGPT**. Enter credentials only on the official OpenAI site. The callback runs on the phone at `127.0.0.1:9999`.
3. Return to the original panel, refresh the account list if needed, select your account and model, run 测试连接, then tap 完成. Assign tasks and save. Re-test after signing in again or changing accounts.
4. To disconnect, open 管理账号 and choose 退出登录. This affects all profiles using that login. If revocation cannot be confirmed, disconnect the app in ChatGPT settings.

[Plan usage](https://developers.openai.com/siwc/token-sharing-open-source) depends on your account and workspace. Supported models can handle chat, writing, and images as input. The output token limit does not apply. You can request Fast separately for an account profile. Check the connection test details for the speed the service reports. [Image generation requires a separate profile](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) and may incur charges. An expired or blocked session will never switch to API billing automatically. See the [detailed subscription-mode setup guide (Chinese)](docs/USAGE.md#qx-登录-chatgpt) for backend checks, authorization, model selection, task assignments, and account management.

### First-time setup

The panel and detailed guides are in Chinese. The steps below include the labels you’ll see on screen.

1. In **iOS Settings → 千问 → 反馈与申诉** (Feedback and Appeals), open the panel. Under **概览 → 任务模型** (Overview → Task models), enable the features you want Siri-LLM to handle.
2. Go to **模型 → 模型供应商** (Models → Providers). Tap **添加服务商** (Add provider) or edit an existing profile. Enter an API key or select a ChatGPT account in a QX GPT profile. Choose a model. If you use a relay, enter its URL. You can adjust reasoning effort and response speed, or leave the profile name blank to generate one automatically. Tap **测试连接** (Test connection). Once it passes, tap **完成** (Done) in the upper right.
3. Under **任务分配** (Task assignments), select that profile for **对话** (Chat) and tap **保存** (Save). Writing and vision use the chat profile by default.
4. Try asking Siri “问千问，为什么天空是蓝色的？” (“Ask Qianwen why the sky is blue.”) Open **概览 → 最近请求** (Overview → Recent requests) to check which model answered and how long it took.

## Screenshots

The first screenshot shows the Qianwen extension in iOS Settings. The others show the panel in a mobile browser emulator with sample accounts, model profiles, test results, and request history. Select any image to view it at full size.

| Qianwen on iOS | Overview | Models and tasks | Settings |
| :---: | :---: | :---: | :---: |
| [![Qianwen account name and feedback link in iOS Settings](docs/screenshots/ios-qianwen.jpg)](docs/screenshots/ios-qianwen.jpg) | [![Task models, feature switches, and request statistics](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Six profiles and task assignments for chat, image generation, writing, and vision](docs/screenshots/models.png)](docs/screenshots/models.png) | [![Timeout, response length, account name, and log level](docs/screenshots/settings.png)](docs/screenshots/settings.png) |

<details>
<summary>View provider selection, model configuration, and prompts</summary>

| Add a provider | Provider configuration | Prompts |
| :---: | :---: | :---: |
| [![Built-in providers, API protocols, and popular services](docs/screenshots/add-provider.png)](docs/screenshots/add-provider.png) | [![ChatGPT account, model, reasoning effort, response speed, and test details](docs/screenshots/configure.png)](docs/screenshots/configure.png) | [![Built-in Siri chat prompt and the option to write a custom prompt](docs/screenshots/prompts.png)](docs/screenshots/prompts.png) |

</details>

## Improvements in this repository

This repository started from a [backup of version 1.6.2 by baby (Yu9191)](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm). The original already supported Surge, Loon, Quantumult X, Stash, multi-turn conversations, image generation, writing, vision, and custom providers. The sections below describe changes made in this repository.

### ChatGPT subscriptions on Quantumult X

- **Use your ChatGPT plan for Siri questions on QX.** Select **ChatGPT 账号** in a GPT profile, authorize it in Safari, and assign the profile to chat. You can link multiple accounts. If you hit a usage limit or lose authorization, the script won’t switch accounts or start using an API key automatically. [Setup instructions](#chatgpt-sign-in-on-quantumult-x)
- Account profiles use Responses and save their own speed setting, either Default or Fast. API key profiles default to Responses and also support Chat Completions.
- The Qianwen extension in iOS Settings can show the chat provider and masked email. The default QX [account name template](docs/USAGE.md#账号名与余额) is `{provider} · {account} · {balance}`. Empty fields disappear automatically. You can also show request status, the duration of the last successful request, and the request count.
- The project's QX rewrite subscription updates the panel script URL when its contents change, helping devices pick up the new version.

### Model profiles and task assignments

- **Save multiple profiles for the same provider.** Each has its own model, credentials, reasoning effort, and speed. For example, use a low-latency profile for chat and a higher reasoning effort for writing. Writing and vision can also follow chat. The panel ignores legacy global and per-task settings for effort and speed, along with per-task model overrides.
- Overview has separate switches for chat, writing, vision, and the account name in iOS Settings. Turning off chat also disables image generation and preserves both assignments. Changes take effect when saved. Edits made during a save stay in your draft.
- Search the model catalog or highlight the latest model in each family. Older models remain available. Catalogs and test records are isolated by account, endpoint, and protocol. Siri requests reuse the local catalog.
- [Reasoning effort and speed](docs/USAGE.md#思考与速度) depend on the account catalog, matching official API documentation, or a test response. Subscriptions and relays don’t inherit settings from official API models with the same name. You can save and test pending combinations. New assignments and regular requests require verification.
- If the provider accepts a Fast request and explicitly reports Standard, the speed check passes. The selector and future requests keep Fast. Test details show the reported tier. Reasoning effort is checked separately. **Fast and Ultrafast may cost extra.**

### Connection and task tests

The provider connection test requires a complete, visible answer. Empty replies, reasoning alone, truncated answers, and interrupted streams fail. Only profiles that pass the relevant test and have usable settings appear as assignment options. Renaming preserves the result. Changing the account, key, endpoint, model, or model settings requires another test.

**Overview → Test connection** and **Task assignments → Run all tests** check enabled tasks in the order below. You can also test a single task under Task assignments. Both panels share the results. Refreshing the page clears task results and preserves provider test status.

| Task | What the test checks |
| --- | --- |
| Chat | A regular request must return a complete answer, then a multi-turn request must recall a sample number. Both must pass. The panel counts one task and adds the two durations. |
| Image generation | The assigned model must produce an image you can preview. **Both individual and batch tests generate a real image and may incur charges.** |
| Writing | The reply must include the main text and three revision suggestions. |
| Vision | The model must identify the color of a built-in image. |

Tests use built-in samples and don’t read personal messages or photos. Model calls may incur charges.

Image generation is off by default. ChatGPT can decide when to draw, but generating the image requires a [separate API key or relay profile](docs/USAGE.md#画图). **识别绘图模型** checks the catalog and **测试工具组合** checks the tool call. Neither generates an image.

### Panel, conversation history, and API compatibility

- The panel uses opaque cards and supports light, dark, and high-contrast modes. The Recent requests list shows the model, duration, and character count. Expand a request to see call counts, timing by stage, and reported settings. DeepSeek and custom providers with balance queries can show the balance and when it was cached.
- Follow-ups are isolated by session, provider, endpoint, and credentials. Switching accounts or relay endpoints stops the script from attaching previous text and photos. Clearing conversation history under Settings → Maintenance keeps profiles, statistics, and generated images.
- Clear Statistics resets request counters and history only. It preserves the last account response and all test results, so verified profiles remain available for task assignment.
- Debug logs record question length and omit account display names. The script redacts recognized credentials in errors and blocks replies that echo configured credentials.
- The parser combines streamed tool calls from OpenAI Chat Completions, Responses, and Claude. An explicit provider error stops image generation. If a stream breaks or the answer is truncated, Siri can show text already received. Incomplete tool calls never run.
- On the [official DashScope endpoint](docs/USAGE.md#自定义服务商), `qwen3.5-122b-a10b` and `qwen3.5-27b` stream by default and keep your reasoning settings. The script retries without tools only when the provider explicitly reports that tools are unsupported.
- Text and photos are stored separately, so text chats skip large images from other sessions. Each panel request reuses catalog and verification data. The [offline benchmarks](docs/DEVELOPMENT.md#本地对照结果) exclude network and model generation time.

## Device testing and open items

**The ChatGPT subscription flow on Quantumult X has been verified on an iPhone.** After account authorization and chat assignment, Siri returned answers through the subscription. The Qianwen extension in iOS Settings also displayed ChatGPT and the masked email. [View the iOS screenshot](docs/screenshots/ios-qianwen.jpg)

Earlier device tests confirmed Siri text answers on Surge and Loon, and the display of initial vision answers and follow-ups on iOS 27.3. The following scenarios still need separate checks.

| Area | What remains to verify |
| --- | --- |
| QX account management | Start a Siri request and a panel test together near token expiry. Check renewal and confirm that switching accounts, signing out, or revoking access isolates prior credentials and conversations. |
| QX tasks and images | Check forwarding to Qianwen when routing is off, reuse of the correct photo in follow-ups, and storage and display of large images from a separate provider. |
| Writing and other providers | Check how Compose displays the main text and three suggestions. Verify provider templates, available models, image generation, and balance queries against live services. |
| Stash | Check that the home screen tile opens the panel and that the override form passes the selected values to the scripts on a device. |

See the [QX device checklist](docs/QX-CHECKLIST.md) and [known limitations](docs/USAGE.md#已知限制). Simulated test results are tracked separately from device checks.

## Usage notes and limitations

- **Your selected provider receives questions, relevant context, and images** for enabled features. Ask and Search in [Visual Intelligence](docs/USAGE.md#视觉智能) share the Vision switch. Turning it off restores Qianwen for Ask and Baidu for Search. Enter credentials in the key field in the panel or proxy app. Keep them out of URLs and the repository.
- On an iPhone with QX, Baidu image search cards showed the photo and opened the full answer. The updated cards supply a name and a distinctive feature with a link to formatted details. The order of the two labels still needs device testing.
- The proxy app stores your keys. The scripts add no separate encryption, and the panel shows only whether a key is set. If you change a relay’s scheme, host, or port in the panel, you must re-enter the credentials. **HTTP sends keys and conversations in plain text.** Use HTTPS whenever possible.
- **Siri displays the answer all at once**, even when the provider streams it.
- For a relay, enter the base URL or the full chat endpoint. Chat, model listing, and image generation preserve routing parameters such as `?channel=1`. Leave credentials and URL fragments (`#`) out of the address.

## Development and releases

Run `npm ci` to install dependencies, `npm test` to run the automated tests, `node dev/size.mjs` to inspect script sizes, and `node dev/benchmark.mjs` to run offline benchmarks.

Subscriptions download scripts from `main/dist/`. To release an update, run `npm run build` and commit the four platform configurations and the optional QX backend snippet together with the six scripts in `dist/`. To host them in your own repository, set `SCRIPT_BASE` as described in the [self-hosting guide](docs/DEVELOPMENT.md#自己托管脚本).

## Credits and license

Thanks to the original author **baby (Yu9191)** and to [githubdulong](https://github.com/githubdulong/Script) for preserving the source. [Rabbit-Spec](https://github.com/Rabbit-Spec) fixed follow-up conversations, native Gemini image generation, and retries after dropped connections in the original project and tested those changes on devices.

The project retains the original copyright notice and [MIT license](LICENSE). The scripts include [@nsnanocat/util](https://github.com/NSNanoCat/util). See [NOTICE](NOTICE) and the [full Apache-2.0 license](licenses/NSNanoCat-util.txt) for attribution and licensing details.

This project is for educational purposes and is independent of Qianwen and its affiliates. Follow applicable laws and the terms of the services you use.
