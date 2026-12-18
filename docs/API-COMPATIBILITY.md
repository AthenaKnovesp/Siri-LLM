# 模型接口与兼容性

核对日期为 2026 年 12 月 18 日。下表记录 Siri-LLM 的[内置预设](../src/config/providers.mjs)和当日查阅的官方资料。默认型号用于首次配置，已有配置继续使用用户选定的请求 ID。账号权限、可选型号和实际计费以服务商为准。**Fast、Ultrafast 和图片生成可能增加费用。**

## 对话、写作和识图

| 服务商及默认型号 | 实际请求 | 参数和限制 |
| --- | --- | --- |
| OpenAI API Key · [`gpt-6-luna`](https://developers.openai.com/api/docs/models/gpt-6-luna) | 默认 `POST /v1/responses`，使用 `input`、`instructions`、`store=false` 和可选的 `max_output_tokens`。也可选 `/v1/chat/completions`。 | Responses 用 `reasoning.effort`，Chat 用 `reasoning_effort` 和 `max_completion_tokens`。Luna 的 Chat 预设为 `none`。Luna 和 [Sol](https://developers.openai.com/api/docs/models/gpt-6-sol) 在 Chat 携带工具时要求关闭思考。其他已核实的 GPT-6 组合使用 [Responses 工具调用](https://developers.openai.com/api/docs/guides/function-calling)。 |
| [ChatGPT 套餐账号](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) · 按账号选择 | QX 在 `api.openai.com` 查询 `GET /v1/models`。只列出 `visibility=list` 的模型，界面按 `display_name` 的 ASCII 顺序排列，发送 `slug`。推理固定使用 `POST /v1/responses`、`stream=true`、`store=false`。 | 用 OAuth 访问令牌授权。按[预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)省略 `max_output_tokens` 等不支持的字段，绘图函数放在 `siri` 命名空间。每个正式任务最多发送一次推理请求。用量上限、暂时不可用、无权限、明确撤销分别按[错误与恢复](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)处理。 |
| Claude · [`claude-sonnet-5-5`](https://platform.claude.com/docs/en/models/overview) | [Messages](https://platform.claude.com/docs/en/api/messages/create) 使用 `POST /v1/messages`、`x-api-key`、`anthropic-version=2023-06-01` 和独立 `system`。未设上限时项目发送 `max_tokens=16000`。 | [自适应思考](https://platform.claude.com/docs/en/build-with-claude/thinking)使用 `thinking.type=adaptive` 和 [`output_config.effort`](https://platform.claude.com/docs/en/build-with-claude/effort)。Sonnet 5.5 不接受 `disabled`。使用 `input_schema` 声明工具，按[强制工具限制](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)检查 `tool_choice`。 |
| Gemini · [`gemini-3.5-flash-lite`](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) | 用 Bearer 密钥调用 [OpenAI 兼容接口](https://ai.google.dev/gemini-api/docs/openai) `/v1beta/openai/chat/completions`。 | 默认型号接受 `minimal`、`low`、`medium` 和 `high`。Gemini 3、4 不能关闭[思考](https://ai.google.dev/gemini-api/docs/thinking)。避免同时设置 `reasoning_effort` 与 `extra_body.google.thinking_config` 中的强度或预算。[Argon](https://ai.google.dev/gemini-api/docs/models/gemini-4-argon) 已弃用，旧项目的调用由服务端转至 Carbon。 |
| DeepSeek · [`deepseek-flash`](https://api-docs.deepseek.com/quick_start/pricing/) | `POST /v1/chat/completions`。Flash 支持图片，`deepseek-v4-pro` 只使用文字输入。 | [开启思考并使用工具](https://api-docs.deepseek.com/guides/thinking_mode/)需要回传历史思考内容。项目不保存该内容，因此带绘图工具时要求 `thinking.type=disabled`。内置 Flash、V4 Flash、V4 Pro 预设关闭思考。 |
| Grok · [`grok-4.7`](https://docs.grok.com/developers/models/grok-4.7) | 使用 [Chat Completions](https://docs.grok.com/developers/rest-api-reference/inference/chat-completions) `/v1/chat/completions`，按需发送 `max_completion_tokens`。 | 4.3、4.5、4.6、4.7 的项目预设均为 `reasoning_effort=low`。可选[推理强度](https://docs.grok.com/developers/model-capabilities/text/reasoning)按具体型号区分。4.7 支持图片输入，绘图另用图片模型。 |

## 关闭思考

「模型设置」和「添加模型」共用以下规则。None 会显式请求关闭思考。默认沿用原配置或上游行为，Minimal 仍允许思考。

- OpenAI 的 [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)、[GPT-6 Sol 和 GPT-6.1 Terra](https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra) 支持 None。Terra 使用工具时需要 Responses。GPT-6 Astra、GPT-6.1 Sol、[GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) 和 Astra、[GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 不提供 None。只按模型页列出的完整快照匹配，例如 [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) 的 `gpt-5.4-mini-2026-03-17`。
- [Claude 目录](https://platform.claude.com/docs/en/models/overview)单独声明 `thinking.types.disabled.supported`。即使模型没有可调节的思考强度，也可能允许发送 `thinking.type=disabled`。选择 None 时移除 `output_config.effort`，避免与高强度冲突。
- [DeepSeek 目录](https://api-docs.deepseek.com/api/list-models/)的 `effort.supported_levels` 仅列出开启后的强度。关闭时发送 `thinking.type=disabled`。[Grok 4.3 及其别名](https://docs.grok.com/developers/models/grok-4.3)接受 `reasoning_effort=none`，Grok 4.5 至 4.7 不接受。
- [Gemini 思考设置](https://ai.google.dev/gemini-api/docs/thinking)中，2.5 Flash-Lite 可以关闭，3 和 4 系列无法关闭。2.5 Pro 与 Flash 的旧 ID 已由 Google [转到替代型号](https://ai.google.dev/gemini-api/docs/deprecations)，服务端可能调整实际行为。

## 响应速度与档位校验

- [OpenAI Fast](https://developers.openai.com/api/docs/guides/fast-mode) 使用 `service_tier=fast`，按[定价表](https://developers.openai.com/api/docs/pricing)区分支持型号。项目只对 Responses 中明确支持 [Ultrafast](https://developers.openai.com/api/docs/guides/ultrafast-mode) 的 `gpt-6-astra`、`gpt-6.1-sol`、`gpt-6.2-astra` 和 `gpt-6.2-sol` 提供该预设。ChatGPT 套餐只提供默认和 Fast，选择 Fast 时发送 `priority`，单独核对账号目录和试测结果。
- [Claude Fast](https://platform.claude.com/docs/en/build-with-claude/fast-mode) 使用 `speed=fast`，按支持范围匹配 Fable 5.2、Mythos 5.2、Opus 5.5 和 Opus 5。Opus 5 还要发送 `anthropic-beta: fast-mode-2026-02-01`。从 `usage.speed` 读取实际速度。
- [Grok](https://docs.grok.com/developers/advanced-api-usage/priority-processing) 与 [Gemini](https://ai.google.dev/gemini-api/docs/priority-inference#supported-models) 的 Fast 发送 `service_tier=priority`。两者选择 Standard 时分别发送 `default` 和 `standard`。保留默认设置时不额外请求加速。
- [官方档位](../src/models/official.mjs)只用于匹配的内置 API 或 Google 原生入口、协议和完整型号。目录明确拒绝、上游明确拒绝过的参数组合以及工具冲突在本机拦截。中转同名型号不能借用官方资格，未知档位可手动试测。只有手动开启「图片生成」的型号才需要加测工具。分配独立绘图服务时，对话可沿用同档位的普通验证结果，明确的工具限制仍然生效。
- 测试成功即验证实际发送的思考强度和速度组合。上游未回报档位、降档或回报其他值均不影响通过，后续仍按所选档位发送。详情保留可识别的回执，未回报时无法确认实际档位。

## 自定义接口与本地服务

| 配置 | 检查要点 |
| --- | --- |
| [Azure OpenAI](https://learn.microsoft.com/en-us/azure/foundry/openai/reference?view=foundry-classic) | 模型栏填部署名。使用资源根地址和 `/openai/deployments/{deployment}/chat/completions?api-version=2024-10-21`，部署名单独编码，保留用户明确指定的 API 版本。凭据放在 `api-key` 请求头。 |
| 阿里云百炼 | 官方兼容入口为 `https://dashscope.aliyuncs.com/compatible-mode/v1`。按[思考与流式要求](https://help.aliyun.com/zh/model-studio/deep-thinking)对 `qwen3.5-27b`、`qwen3.5-122b-a10b` 默认开启流式，显式关闭时拦截。开启 `enable_thinking` 时按[工具调用限制](https://help.aliyun.com/zh/model-studio/qwen-function-calling)避免强制指定工具。 |
| [Gemini 原生](https://ai.google.dev/api/generate-content) | 用 `x-goog-api-key` 访问 [模型目录](https://ai.google.dev/api/models)和 `/models/{模型}:generateContent`。流式使用 `:streamGenerateContent?alt=sse`。思考使用 `generationConfig.thinkingConfig`，2.5 按[兼容接口映射](https://ai.google.dev/gemini-api/docs/openai#thinking)发送预算，None 为 0。3 和 4 系列使用大写 `thinkingLevel`。响应速度用顶层 `serviceTier` 的 `standard` 或 `priority`。 |
| 自定义中转 | 可切换 Chat、Responses、Messages、Gemini 原生和 Azure OpenAI。已填完整接口路径时避免重复追加，保留查询参数。自定义头按名称忽略大小写覆盖默认值。最终 `stream` 必须是布尔值，流式默认使用 `Accept: text/event-stream`，其余默认接收 JSON，保留用户显式指定的合法头。 |
| [Ollama](https://docs.ollama.com/api/openai-compatibility)、[LM Studio](https://lmstudio.ai/docs/developer/openai-compat/chat-completions) | 继续使用现有 OpenAI 兼容路径 `/v1/chat/completions`，常用端口分别为 11434 和 1234。地址需能从运行脚本的设备访问，模型 ID 按本地服务填写。 |

## 回答完整性与工具

| 协议 | 流式完成条件 | 用量字段 |
| --- | --- | --- |
| [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events) | 必须收到符合内容的 `finish_reason` 和 `[DONE]`。纯文字用 `stop`，工具调用用 `tool_calls`。允许结束原因之后有空 `choices` 的用量帧。 | `prompt_tokens`、`completion_tokens`、`completion_tokens_details.reasoning_tokens`、`prompt_tokens_details.cached_tokens`。[DeepSeek 缓存命中](https://api-docs.deepseek.com/guides/kv_cache)还可读取 `prompt_cache_hit_tokens`。 |
| [Responses](https://developers.openai.com/api/docs/guides/streaming-responses) | 等到 `response.completed`，以最终输出为准，不能单凭 `response.output_item.done` 或参数分片执行绘图。订阅账号还要求最终响应状态为 `completed` 且输出结构有效。 | 从[最终响应](https://developers.openai.com/api/reference/resources/responses/methods/create)读取 `input_tokens`、`output_tokens`、`output_tokens_details.reasoning_tokens` 和 `input_tokens_details.cached_tokens`。 |
| [Gemini 原生](https://ai.google.dev/api/generate-content) | 首个候选以 `finishReason=STOP` 完成。忽略思考内容和签名。 | `usageMetadata` 中的 `promptTokenCount`、`candidatesTokenCount`、`thoughtsTokenCount`、`cachedContentTokenCount`、`serviceTier`。 |
| [Claude Messages](https://platform.claude.com/docs/en/build-with-claude/streaming) | 必须收到 `message_stop`，工具块还要完整结束。检查 [`stop_reason`](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons)，达到长度上限或上下文窗口上限时按截断处理。 | 输入量包含 `input_tokens`、`cache_creation_input_tokens` 和 `cache_read_input_tokens`，命中量只取[缓存读取量](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)。输出量取最终累计的 `output_tokens`。 |

普通非流式 JSON 兼容省略结束原因的中转。明确的错误事件优先，截断和中断只能在允许显示部分正文的任务中保留已有文字，不能执行绘图、写入正常会话或通过测试。只返回思考内容、工具参数无效或缺少绘图描述均不能通过。用量只记录上游可靠的非负整数，零值保留，缺失值视为未知。Siri 和历史记录只使用本地生成的错误说明、状态码和必要的已知字段。面板的模型测试详情还可临时显示脱敏、限长后的上游错误码和原因，不写入本机记录。

只有本次任务允许且实际请求声明的 `generate_image` 可以进入绘图流程，还需核对用户意图和非空描述。普通连接、追问检测、写作和识图请求不携带绘图工具。工具组合试测只检查工具参数。视觉测试使用内置色卡，视觉搜索卡片使用本地样例校验名称、特征和详情，避免为搜索额外请求模型。

## 图片生成

| 默认型号 | 调用和交付 |
| --- | --- |
| [OpenAI `gpt-image-2.6-flare`](https://developers.openai.com/api/reference/resources/images/methods/generate) | `POST /v1/images/generations`。GPT Image 系列请求 JPEG，直接读取 `b64_json`，省略 `response_format`。 |
| [Grok `grok-imagine-image-2.0`](https://docs.grok.com/developers/model-capabilities/images/generation) | 调用 `/v1/images/generations`，使用服务商默认尺寸和比例。若返回 URL，独立下载且不附带模型认证信息。 |
| [Gemini `gemini-nano-banana-3`](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3) | 使用原生 [`generateContent`](https://ai.google.dev/api/generate-content)，指定 `responseModalities=["IMAGE"]`，只接受正式图片，忽略思考草图。 |

实际绘图使用独立配置，每次请求一张，生成失败不自动补发。仅接受通过格式和尺寸校验的 PNG、JPEG、WebP。单张上限为 9 MB，最多分为 4 块保存。实际出图测试可能产生费用。

## 验证范围

[协议与隐私回归](../test/protocol-safety.test.mjs)、[JSON 和流式样例](../test/llm-formats.test.mjs)、[档位规则](../test/modes.test.mjs)、[用量与回执](../test/mode-diagnostics.test.mjs)、[账号推理](../test/chatgpt-llm.test.mjs)、[图片响应](../test/image.test.mjs)和[服务商模板流程](../test/provider-matrix.test.mjs)使用本地样例、宿主模拟或本机 HTTP 服务。它们检查请求构造、事件解析、工具和凭据边界。这里的核对未使用真实付费模型或真实订阅账号，无法证明某个账号有访问权限、费用水平、网络延迟或 iPhone 真机表现。
