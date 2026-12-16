<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM logo">
</p>

<h1 align="center">Siri-LLM · Use your own models with Siri</h1>

<p align="center">
  <a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#installation">Installation</a> · <a href="#screenshots">Screenshots</a> · <a href="#improvements-in-this-repository">Improvements</a> · <a href="docs/USAGE.md">User guide (中文)</a> · <a href="docs/DEVELOPMENT.md">Development and self-hosting (中文)</a>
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

The QX ChatGPT sign-in flow has been verified on an iPhone. Use a release that includes the matching QX scripts and `SiriLLM.oauth.js`. Only proceed if you trust **all** your QX scripts. Tokens, including the renewable session, are stored in QX `$prefs`, where other scripts may be able to read them.

1. Keep the remote rewrite. Enable HTTP Backend at `127.0.0.1:9999`. Copy the [HTTP backend snippet](Siri.LLM.oauth.quanx.conf) into the main QX configuration. If `[http_backend]` already exists, add only the script line. No OpenAI domains need MITM.
2. In 模型 → 添加服务商 → GPT, choose **ChatGPT 账号**. Open account management in Safari and select **Continue with ChatGPT**. Enter credentials only on the official OpenAI site. The callback runs on the phone at `127.0.0.1:9999`.
3. Return to the original panel, refresh the account list if needed, select your account and model, run 测试连接, then tap 完成. Assign tasks and save. Re-test after signing in again or changing accounts.
4. To disconnect, open 管理账号 and choose 退出登录. This affects all profiles using that login. If revocation cannot be confirmed, disconnect the app in ChatGPT settings.

[Plan usage](https://developers.openai.com/siwc/token-sharing-open-source) depends on your account and workspace. Supported models can handle chat, writing, and images as input. The output token limit does not apply. You can request Fast separately for an account profile. Check the connection test details for the speed the service reports. [Image generation requires a separate profile](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) and may incur charges. An expired or blocked session will never switch to API billing automatically. See the [detailed subscription-mode setup guide (Chinese)](docs/USAGE.md#qx-登录-chatgpt) for backend checks, authorization, model selection, task assignments, and account management.

### First-time setup

The panel and detailed guides are in Chinese. The steps below include the labels you’ll see on screen.

1. In **iOS Settings → 千问 → 反馈与申诉** (Feedback and Appeals), open the panel. Under **概览 → 任务模型** (Overview → Task models), enable the features you want Siri-LLM to handle.
2. Go to **模型 → 模型供应商** (Models → Providers). Tap **添加服务商** (Add provider) or edit an existing profile. Enter your API key and choose a model. If you use a relay, enter its URL. You can adjust reasoning effort and response speed, or leave the profile name blank to generate one automatically. Tap **测试连接** (Test connection). Once it passes, tap **完成** (Done) in the upper right.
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

### Settings panel and account display

- Solid backgrounds and opaque cards replace WebGL glass effects and animated backgrounds. The panel supports light, dark, and high-contrast modes.
- In **Overview → Task models**, you can toggle chat, writing, vision, and the account name shown in iOS Settings. Switching a feature off immediately disables its controls and tests while keeping its configuration. Routing changes take effect when you save.
- With chat disabled, the image generation row in Overview shows that it follows chat. The Task assignments section hides the selectors and test buttons for both features. Re-enabling chat restores both profiles, and you can still choose separate models.
- The [account name template](docs/USAGE.md#账号名与余额) supports `{status}`, `{latency}`, and `{count}` for request status, the duration of the last successful request, and the total request count.
- Edits you make while a save is in progress stay in your draft. Late test results can’t overwrite newer settings.

### Model selection and capability tests

GPT profiles with an API key default to Responses. You can switch to Chat Completions. ChatGPT subscriptions are available only on Quantumult X, use Responses, and have a separate speed setting. Other official providers use API keys. Self-hosted endpoints without authentication can leave the key blank.

Each profile has its own model, credentials, [reasoning effort, and response speed](docs/USAGE.md#思考与速度). Create separate profiles for chat and writing if you want different settings. The panel ignores old global and per-task settings for effort and speed, along with per-task model overrides. **Fast and Ultrafast may cost extra.**

You can assign a profile once it passes the relevant test and its settings are confirmed. Chat, writing, and vision can share a profile. Image generation is off by default. Before enabling it, check that the provider supports the [default image model](docs/USAGE.md#画图). The panel has no editor for extra request headers or bodies.

**每系最新** (Latest in each family) uses dashed outlines to mark the latest models. Older versions remain searchable and selectable. Choose **全部** (All) to hide the outlines. Icons are hints. Effort and speed require a provider declaration, an exact match in official API documentation, or a matching response from a test. API documentation does not apply to subscriptions or relays with the same model name. Tap **刷新模型** (Refresh models) to update the catalog.

You can save settings marked **待验证** (Pending). Tap **测试连接** (Test connection) to try them. With image generation enabled, use **测试工具组合** (Test with tools) to verify the same settings with tools. This checks the tool call without generating an image. Pending combinations stay blocked for new assignments and regular requests. If the provider accepts a Fast request and explicitly reports Standard, the speed check passes. The speed selector still shows **Fast**. Test details show the actual tier, and future requests still ask for Fast.

To find image models for an existing API key or relay, select its profile under **任务分配 → 绘图** and tap **识别绘图模型**. Use the recommendation or pick a model manually. Checking the catalog does not generate an image. ChatGPT can decide when to draw while the selected profile handles image generation.

To use `gpt-image-2`, add a separate GPT profile, select the model, and tap **测试绘图** (Test image generation). **This generates a real image and may incur charges.** After it passes, tap **完成** (Done), select the profile under **任务分配 → 绘图** (Task assignments → Image generation), and save. Keep a text model with tool support assigned to chat.

**Test connection** requires a visible answer that finishes normally. Empty replies, reasoning alone, truncated replies, and interrupted streams fail the test. Renaming a profile preserves its test result. Changing the key, endpoint, model, reasoning effort, or speed requires a new test. Only provider profiles retain their test status. Refreshing the page clears test results in Overview and Task assignments.

The image generation selector shows the model that will generate the image. Overview tracks chat and image tests separately, even when they share a profile. In Task assignments, tap **测试** (Test) beside a task to check it individually. Overview and Task assignments share one chat result. Each chat test makes two requests, one for a regular reply and one for conversation history. Both must pass. When chat is off, both **Overview → Test connection** and **一键测试** (Run all tests) skip chat and image generation. **When chat is on and an image model is assigned, testing image generation individually or as part of a batch generates a real image and may incur extra charges.**

| Test | Model | Passing result |
| --- | --- | --- |
| Chat | Chat | Returns a complete answer and recalls a specific number from a sample conversation |
| Writing format | Writing | Returns the main text and three revision suggestions |
| Image recognition | Vision | Identifies the color of a built-in test swatch |
| Image generation, when enabled | Image generation | Creates a test image you can preview with the eye icon |

Tests use built-in samples and don’t read your personal conversations or photos. Your provider may charge for each test.

### Conversation isolation and privacy

- Follow-up requests check the session ID, provider, actual endpoint, and account credentials. Changing providers, endpoints, or keys stops Siri-LLM from attaching earlier text and photos. You can usually continue a conversation after switching models on the same account and endpoint.
- **设置 → 维护 → 对话记录** (Settings → Maintenance → Conversation history) deletes locally stored follow-up text and photos for all providers. Settings, request statistics, and generated images are kept.
- DEBUG logs record question length in place of the text. Account logs omit the display name. The scripts redact recognized keys, authentication details, and URLs in provider errors and block replies that echo configured credentials. Check logs, screenshots, and traffic captures for sensitive information before sharing them.

### Request statistics and balances

- **概览 → 统计数据** (Overview → Statistics) shows the success rate, request count, balance, and average duration of recent successful requests. The Recent requests section lists the model, time spent at each stage, and number of calls for each request.
- Check the requested effort and speed in connection test details, task test details, or Recent requests. The panel shows the provider’s reported value only when it differs from the requested value. If the provider uses a lower tier, the panel keeps the answer and flags the difference. Missing confirmation is marked as unconfirmed.
- DeepSeek and [custom providers](docs/USAGE.md#自定义服务商) with balance queries enabled can show the balance, last update time, and cache status. A failed refresh marks the previous reading as stale. The account script skips balance queries when the account name template omits `{balance}`.

### Relay compatibility and performance

- The parser combines tool call fragments from OpenAI Chat Completions, OpenAI Responses, and Claude server-sent events (SSE). If a provider reports an error, Siri shows the error and skips image generation. If the stream ends without a completion marker, Siri can show the text received so far. Unfinished tool calls never run.
- On the [official DashScope endpoint](docs/USAGE.md#自定义服务商), `qwen3.5-122b-a10b` and `qwen3.5-27b` use streaming by default and keep your reasoning settings.
- Errors distinguish concurrency limits, insufficient credit, refusals, and truncated replies. The script retries without tools only when the provider explicitly reports that tools are unsupported. The retry limit is unchanged.
- Text-only conversations skip photos from other sessions. Text follow-ups in a conversation with photos reuse the stored images. The SSE parser reads one line at a time to reduce temporary arrays.

These measurements compare the [earlier version](https://github.com/AthenaKnovesp/Siri-LLM/commit/10d542e) with the [storage and parsing update](https://github.com/AthenaKnovesp/Siri-LLM/commit/5f75c31). They come from a simulated Node.js environment on Windows. They exclude network and model generation time and can’t predict response times on a phone.

| Local benchmark (median time) | Before | After |
| --- | ---: | ---: |
| Read and write text while another session contains a large photo | 7.414 ms | 0.008 ms |
| Read and write a conversation with a large photo | 4.395 ms | 3.214 ms |
| Parse 10,000 SSE text events | 4.927 ms | 3.303 ms |

### Subscriptions and testing

- Subscriptions for all four apps load scripts from `main/dist/` in this repository. The icon URL is derived from the script hosting URL. Set `SCRIPT_BASE` to use a different repository.
- [Repeatable benchmarks](docs/DEVELOPMENT.md#本地对照结果) and regression tests cover conversation isolation, credential echoes, fragmented tool calls, and asynchronous panel operations.
- Quantumult X simulations cover task routing, follow-ups with photos, history cleanup, balance refreshes, and splitting large images into chunks. See the [device testing checklist](docs/QX-CHECKLIST.md).

## Usage notes and limitations

- **Your selected provider receives questions, relevant context, and images** for enabled features. Ask and Search in [Visual Intelligence](docs/USAGE.md#视觉智能) share the Vision switch. Turning it off restores Qianwen for Ask and Baidu for Search. Enter credentials in the key field in the panel or proxy app. Keep them out of URLs and the repository.
- The summary, photo preview, and full answer link on Baidu image search cards still need device testing.
- The proxy app stores your keys. The scripts add no separate encryption, and the panel shows only whether a key is set. If you change a relay’s scheme, host, or port in the panel, you must re-enter the credentials. **HTTP sends keys and conversations in plain text.** Use HTTPS whenever possible.
- **Siri displays the answer all at once**, even when the provider streams it.
- For a relay, enter the base URL or the full chat endpoint. Chat, model listing, and image generation preserve routing parameters such as `?channel=1`. Leave credentials and URL fragments (`#`) out of the address.
- Quantumult X and Stash have passed simulated tests. **Device verification is still pending.** See the [Quantumult X device checklist](docs/QX-CHECKLIST.md) and [known limitations](docs/USAGE.md#已知限制).

## Development and releases

Run `npm ci` to install dependencies, `npm test` to run the automated tests, `node dev/size.mjs` to inspect script sizes, and `node dev/benchmark.mjs` to run offline benchmarks.

Subscriptions download scripts from `main/dist/`. To release an update, run `npm run build` and commit the four platform configurations and the optional QX backend snippet together with the six scripts in `dist/`. To host them in your own repository, set `SCRIPT_BASE` as described in the [self-hosting guide](docs/DEVELOPMENT.md#自己托管脚本).

## Credits and license

Thanks to the original author **baby (Yu9191)** and to [githubdulong](https://github.com/githubdulong/Script) for preserving the source. [Rabbit-Spec](https://github.com/Rabbit-Spec) fixed follow-up conversations, native Gemini image generation, and retries after dropped connections in the original project and tested those changes on devices.

The project retains the original copyright notice and [MIT license](LICENSE). The scripts include [@nsnanocat/util](https://github.com/NSNanoCat/util). See [NOTICE](NOTICE) and the [full Apache-2.0 license](licenses/NSNanoCat-util.txt) for attribution and licensing details.

This project is for educational purposes and is independent of Qianwen and its affiliates. Follow applicable laws and the terms of the services you use.
