<p align="center">
  <img src="docs/icon.png" width="112" alt="Siri-LLM logo">
</p>

<h1 align="center">Siri-LLM · Use your own models with Siri</h1>

<p align="center">
  <a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#installation">Installation</a> · <a href="#screenshots">Screenshots</a> · <a href="#tasks-and-tests">Tasks and tests</a> · <a href="#upgrading-and-verification">Upgrading and verification</a> · <a href="docs/USAGE.md">User guide (中文)</a> · <a href="docs/DEVELOPMENT.md">Development and self-hosting (中文)</a>
</p>

Siri-LLM lets you choose separate models for Siri chat, image generation, writing, and vision. Scripts run in a proxy app on your phone. You don’t need to host a server. The project works with [Apple Intelligence devices that have the Qianwen extension enabled](https://support.apple.com/zh-cn/127035).

Supported providers include Grok, Claude, GPT, Gemini, DeepSeek, and [custom providers](docs/USAGE.md#自定义服务商). Quantumult X (QX) also supports eligible ChatGPT accounts. **Model calls and tests may use plan allowances or incur charges.**

> **Upgrading to 2.2.0** Back up the proxy app’s complete local data and update the subscription rules and scripts together. If you sign in to ChatGPT on QX, also update the [OAuth backend snippet](Siri.LLM.oauth.quanx.conf) in your main configuration. Open the panel once from **反馈与申诉** (Feedback) in Qianwen settings. Under **设置 → 诊断** (Settings → Diagnostics), check that **凭证加密** (Credential encryption) shows **已启用** (Enabled). While saved credentials are being migrated, the scripts stop incoming tasks locally even if interception is off. Your existing switches take effect again once migration is complete.

## Installation

Enable MITM in your proxy app, install and trust its certificate, and make sure Siri traffic passes through the app. Copy the subscription URL for your app, add it in the location shown below, and enable it.

| App | Where to add it | Subscription URL |
| --- | --- | --- |
| Quantumult X | Rewrite → References (重写 → 引用) | [Siri.LLM.quanx.conf](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.quanx.conf) |
| Surge | Modules (模块) | [Siri.LLM.sgmodule](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.sgmodule) |
| Loon | Plugins (插件) | [Siri.LLM.lpx](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.lpx) |
| Stash | Overrides (覆写) | [Siri.LLM.stoverride](https://raw.githubusercontent.com/AthenaKnovesp/Siri-LLM/main/Siri.LLM.stoverride) |

Surge supports module arguments and local scripts. Loon uses plugin arguments. Stash supports override arguments from version 5.0. On QX, install the remote rewrite and enter models and credentials in the web panel. Check that you trust the proxy configuration, certificate, and script sources first.

### First-time setup

The panel is in Chinese. The steps below include the labels you’ll see on screen.

1. Open **iOS Settings → 千问 → 反馈与申诉** (Feedback and Appeals). Under **概览 → 任务模型** (Overview → Task models), turn on the features you want.
2. Go to **模型 → 模型供应商** (Models → Providers). Add or edit a profile, enter an API key or select an authorized ChatGPT account, and choose a model. For a relay, enter its endpoint.
3. Tap **测试连接** (Test connection), then **完成** (Done) once the test passes. Under **任务分配** (Task assignments), select that profile for **对话** (Chat) and tap **保存** (Save). By default, writing and vision follow chat, and image generation is off.
4. Ask Siri “问千问，为什么天空是蓝色的？” (“Ask Qianwen why the sky is blue.”) Then ask a follow-up question. Check the actual model and duration under **概览 → 最近请求** (Overview → Recent requests).

### ChatGPT sign-in on Quantumult X

1. Keep the remote rewrite. Add the matching [HTTP Backend snippet](Siri.LLM.oauth.quanx.conf) to your **main QX configuration** and enable the local backend at `127.0.0.1:9999`. If `[http_backend]` already exists, add only the script line. OpenAI domains need no MITM.
2. In a GPT profile, select **ChatGPT 账号**. Open account management in Safari from the panel and tap **Continue with ChatGPT**. Enter credentials only on OpenAI’s official site. Return to the panel, refresh the accounts, select an account and model, then test, assign, and save.
3. The backend handles sign-in, callbacks, and account management. Request and panel scripts [refresh tokens directly](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) when needed. Routine renewal preserves conversations and test status. Re-test after granting access again.
4. An explicit plan or app usage limit pauses new inference for that account. Open **管理账号** (Manage accounts), [check your usage](https://chatgpt.com/settings/usage), and tap **恢复使用** (Resume) when ready. The script never switches accounts or starts using an API key automatically.

QX encrypts credentials in `$prefs`. Scripts with full access to that store can also read the encryption key. Check that you trust all QX scripts first. An API-key-only setup needs no local backend. [Detailed setup, permissions, and sign-out instructions (中文)](docs/USAGE.md#qx-登录-chatgpt)

## Screenshots

The first image shows the Qianwen extension in iOS Settings. The others show the Quantumult X panel with sample data in WebKit’s mobile view. Select an image to view it at full size.

In this example, chat uses `gemini-3.5-flash-lite`. Writing and vision use `gpt-6.1-terra` with Low reasoning effort and Fast response speed. Image generation is off. The Models tab lists seven providers, including B.Ai, ChatGPT, Claude, DeepSeek, Gemini, Grok, and SCNet.

| Qianwen on iOS | Overview | Models and tasks | Settings |
| :---: | :---: | :---: | :---: |
| [![Qianwen account name and feedback link in iOS Settings](docs/screenshots/ios-qianwen.jpg)](docs/screenshots/ios-qianwen.jpg) | [![Task models and six successful requests averaging 1.4 seconds](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Eight models across seven providers and their task assignments](docs/screenshots/models.png)](docs/screenshots/models.png) | [![General settings, maintenance, script versions, and model catalog diagnostics](docs/screenshots/settings.png)](docs/screenshots/settings.png) |

<details>
<summary>View provider selection, model configuration, and prompts</summary>

| Add a provider | Model settings | Prompts |
| :---: | :---: | :---: |
| [![Built-in providers, API protocols, and popular services](docs/screenshots/add-provider.png)](docs/screenshots/add-provider.png) | [![Reasoning effort, response speed, and connection test details for a ChatGPT model](docs/screenshots/configure.png)](docs/screenshots/configure.png) | [![Built-in Siri chat prompt and the option to write a custom prompt](docs/screenshots/prompts.png)](docs/screenshots/prompts.png) |

</details>

## Tasks and tests

The test in the provider editor checks that profile. **概览 → 测试连接** (Overview → Test connection) and **任务分配 → 一键测试** (Task assignments → Run all tests) check enabled tasks in the order below. Each batch asks for confirmation once. The dialog shows whether it will use saved settings or your draft, plus the actual providers and model IDs. Canceling makes no model calls.

| Task | In use | Task test |
| --- | --- | --- |
| Chat | Text, images with text, and follow-ups using local history for the same identity. | Both a regular answer and a multi-turn number recall check must pass. Together they count as one task. |
| Image generation | An explicit drawing request and a valid, complete tool call are required. Follow-up changes generate a new image from a description. | **Both individual and batch tests generate a real image and may incur charges.** |
| Writing | Compose in Writing Tools uses a dedicated prompt for drafting, rewriting, continuing, and revising. | Checks the main text and three distinct revision suggestions. |
| Vision | Ask supports follow-up questions about a photo. Search returns a name, feature, thumbnail, and local detail page. | Identifies a built-in color sample and checks a search card locally, with no extra search call. |

Tests use built-in samples. Editing settings stops the remaining checks. A successful task test qualifies the matching provider profile and settings, even after you reload the page. After clearing the cache, run individual or batch tests from Task assignments. That page shows only the results you requested. Open a specific model under Providers to see configuration errors below its test button.

### Image generation costs

ChatGPT can recognize drawing requests. Generating an image requires [a separate image-capable API key or relay profile](docs/USAGE.md#画图). Choose a model that supports image output from the provider’s catalog. Once the profile passes its test, select it under **任务分配 → 绘图** (Task assignments → Image generation).

The provider editor adds a drawing tool check only when you manually enable **图片生成** (Image generation) for that model. Its connection test then sends two chat requests and one image generation request. A chat task test adds a tool check only when drawing is assigned and the chat model has that switch on. The tool check itself generates no image. The script sends at most one image generation request per drawing task. A timed-out request may still incur charges, so check before trying again.

### Models and drafts

- **模型供应商** (Providers) lists different accounts, API keys and relay endpoints separately, with masked details under each name. Tap a provider to see models, tiers and test results. **添加模型** (Add model) uses that provider for one or more models. Canceling an edit returns to the list. Tap **删除** (Delete) in the header and confirm to remove this provider and all its models. Use **放弃** (Discard) before saving to undo the change.
- When adding a provider, tap **选择 → 多选** (Select → Select multiple) next to the model field. Each selected model gets a separate profile with the endpoint and key you entered. Set tiers, test, and assign tasks separately for each profile. Adding another relay preserves the existing one.
- Canceling a tested draft preserves the saved profile’s test status. Changing the account, key, endpoint, model, or request parameters requires rechecking. Edits made during a save remain in your draft.
- New assignments require compatible profiles that passed the relevant test. Each dropdown lists profiles in ASCII order by display name, with **跟随对话** (Follow chat) or **不画图** (Off) first where applicable. Writing and vision can follow chat. Turning off chat also pauses image generation and keeps the assignments. To disable only drawing, select **不画图**.
- Models appear in ASCII order by display name. Search by name or request ID. **每系最新** marks the newest model in each family and specification with a dashed line. Older models stay selectable. Catalogs are isolated by account, endpoint, protocol, and credentials. A failed refresh preserves the previous catalog and timestamp. Regular Siri requests skip catalog lookups over the network.
- A successful test verifies the [reasoning effort and speed](docs/USAGE.md#思考与速度) sent in that request, even if the provider reports a lower tier, another value, or no tier at all. Expand the test details to see what the provider reported. **Fast and Ultrafast may cost more.**

## First-request troubleshooting and privacy

- If the first request after saving times out, expand **概览 → 最近请求**. Check the model, whether this was a follow-up, token renewal, call counts, failure stage, and timings. Compare a second attempt on the same device, network, and model if you accept the possible charges. Regular QX ChatGPT inference is never automatically retried. The cause on an iPhone remains unverified. [Troubleshooting steps (中文)](docs/USAGE.md#首次请求超时)
- Expand diagnostics under **设置** (Settings) for platform and script versions, network timeouts, catalog cache, and storage issues. **刷新诊断** checks the local OAuth backend on QX without calling a model. iOS receives a new account name on its next request. [Account name and balance (中文)](docs/USAGE.md#账号名与余额)
- **The selected provider receives task content, relevant context, and necessary photos.** Saving a disabled feature restores the original service for recognized requests. Ask goes to Qianwen and Search to Baidu. Once the script receives a request, parsing, configuration, and model failures are handled locally. If MITM misses the request, rewriting is disabled, or [the host skips an oversized request](https://stash.wiki/en/script/rewrite-requests), the original service may still receive it.
- Each local proxy store gets its own random key. It encrypts API keys, custom headers and bodies saved in the panel, OAuth credentials, and panel and management tokens. The key is stored separately in the same app. A single settings or account record can leak without exposing these credentials. A full backup includes the key. Proxy configuration parameters remain outside this protection. Use HTTPS and avoid capturing requests.
- Request diagnostics exclude messages and photos. Local history and search cards are stored separately. Clear conversations under **设置 → 维护**. **清除统计** resets request counters and records only, keeping account responses, test results, and assignments.

## Upgrading and verification

The official QX rewrite uses content hashes in the script URLs for requests, accounts, images, and the web panel. ChatGPT users must also check the backend snippet in the main configuration. Valid profiles, credentials, assignments, sign-ins, and images are preserved. Re-test any profile whose previous test can no longer be matched to its identity or parameters. [Upgrade and configuration security (中文)](docs/USAGE.md#配置来源与安全)

This round used local simulations and offline samples. Device time limits, token rotation, search cards, writing output, image loading, and provider permissions still require verification. See the [2.0 verification report](docs/VERIFICATION-2.0.md), [QX device checklist](docs/QX-CHECKLIST.md), [API compatibility notes](docs/API-COMPATIBILITY.md), and [known limitations](docs/USAGE.md#已知限制).

## Development and releases

Run `npm ci` to install dependencies, `npm test` to run the tests, `node dev/size.mjs` to check script sizes, and `node dev/benchmark.mjs` to run offline benchmarks. Subscriptions download scripts from `main/dist/`. See the [development guide](docs/DEVELOPMENT.md) for releases and the `SCRIPT_BASE` self-hosting option.

## Credits and license

This repository started from a [backup of version 1.6.2 by baby (Yu9191)](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm). Thanks to [githubdulong](https://github.com/githubdulong/Script) for preserving the source and to [Rabbit-Spec](https://github.com/Rabbit-Spec) for fixes and device testing of follow-ups, native Gemini image generation, and retries after dropped connections.

The project retains the original copyright notice and [MIT license](LICENSE). See [NOTICE](NOTICE) and the licenses for [util](licenses/NSNanoCat-util.txt), [LobeHub icons](licenses/LobeHub-icons.txt), [node-forge](licenses/node-forge.txt), [StableLib](licenses/StableLib.txt), and [tiny-inflate](licenses/tiny-inflate.txt).

This project is for educational purposes and is independent of Qianwen and its affiliates. Follow applicable laws and the terms of the services you use.
