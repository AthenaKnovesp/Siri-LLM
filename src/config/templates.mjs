import { DASHSCOPE_ROOT, GEMINI_ROOT } from "./urls.mjs";

// 请求和账号脚本仅需要缺省名称。地址示例、说明和分组只在面板里使用。
export const TEMPLATE_NAMES = {
	relay: "中转",
	"blank-openai": "OpenAI 兼容",
	"blank-claude": "Claude 格式",
	"openai-responses": "OpenAI Responses",
	"azure": "Azure OpenAI",
	"openrouter": "OpenRouter",
	"siliconflow": "硅基流动",
	"dashscope": "通义千问（百炼）",
	"moonshot": "Kimi（月之暗面）",
	"zhipu": "智谱 GLM",
	"volcengine": "火山方舟（豆包）",
	"minimax": "MiniMax（Claude 格式）",
	"mistral": "Mistral",
	"groq": "Groq",
	"together": "Together AI",
	"fireworks": "Fireworks AI",
	"cerebras": "Cerebras",
	"nvidia": "NVIDIA NIM",
	"huggingface": "Hugging Face",
	"modelscope": "魔搭 ModelScope",
	"ollama": "Ollama",
	"lmstudio": "LM Studio",
};

/**
 * 接口格式。label 是面板里显示的名字；其余是面板里的填写提示：地址框的示例、模型一栏叫什么、底部的说明。
 * 说明一句一行（面板里按换行显示）。
 */
export const FORMATS = [
	{
		id: "openai",
		label: "OpenAI 兼容",
		urlPlaceholder: "https://example.com/v1",
		modelTitle: "模型",
		note: "请求发到 /chat/completions。",
	},
	{
		id: "responses",
		label: "OpenAI Responses",
		urlPlaceholder: "https://api.openai.com/v1",
		modelTitle: "模型",
		note: "请求发到 /responses。",
	},
	{
		id: "anthropic",
		label: "Claude 格式",
		urlPlaceholder: "https://example.com/v1",
		modelTitle: "模型",
		note: "请求发到 /messages。",
	},
	{
		id: "gemini",
		label: "Gemini 原生",
		urlPlaceholder: GEMINI_ROOT,
		modelTitle: "模型",
		note: "请求发到 /models/{模型}:generateContent。",
	},
	{
		id: "azure",
		label: "Azure OpenAI",
		urlPlaceholder: "https://资源名.openai.azure.com",
		modelTitle: "部署名",
		note: "使用 Azure 部署名称。",
	},
];

/** 添加服务商时可以套用的模板。地址是各家官方文档里的接口前缀；本机服务的地址要自己换成电脑的局域网地址 */
export const TEMPLATES = /* @__PURE__ */ [
	{ id: "blank-openai", group: "通用", format: "openai", url: "", note: "自己填地址，大多数服务都能用" },
	{ id: "blank-claude", group: "通用", format: "anthropic", url: "", note: "提供 /messages 接口的服务" },
	{ id: "openai-responses", group: "通用", format: "responses", url: "https://api.openai.com/v1", note: "走 /responses 接口" },
	{ id: "azure", group: "通用", format: "azure", url: "", note: "地址是 https://资源名.openai.azure.com，模型处填部署名" },
	{ id: "openrouter", group: "常用服务", format: "openai", url: "https://openrouter.ai/api/v1", note: "一个密钥用很多家的模型" },
	{ id: "siliconflow", group: "常用服务", format: "openai", url: "https://api.siliconflow.cn/v1", note: "国内，开源模型多" },
	{ id: "dashscope", group: "常用服务", format: "openai", url: DASHSCOPE_ROOT, note: "阿里云百炼的兼容模式" },
	{ id: "moonshot", group: "常用服务", format: "openai", url: "https://api.moonshot.cn/v1", note: "国内" },
	{ id: "zhipu", group: "常用服务", format: "openai", url: "https://open.bigmodel.cn/api/paas/v4", note: "国内" },
	{ id: "volcengine", group: "常用服务", format: "openai", url: "https://ark.cn-beijing.volces.com/api/v3", note: "模型处填模型名或接入点 ID" },
	{ id: "minimax", group: "常用服务", format: "anthropic", url: "https://api.minimax.cn/anthropic/v1", note: "国内，用 Claude 格式" },
	{ id: "mistral", group: "常用服务", format: "openai", url: "https://api.mistral.ai/v1", note: "" },
	{ id: "groq", group: "常用服务", format: "openai", url: "https://api.groq.com/openai/v1", note: "速度很快" },
	{ id: "together", group: "常用服务", format: "openai", url: "https://api.together.xyz/v1", note: "" },
	{ id: "fireworks", group: "常用服务", format: "openai", url: "https://api.fireworks.ai/inference/v1", note: "" },
	{ id: "cerebras", group: "常用服务", format: "openai", url: "https://api.cerebras.ai/v1", note: "速度很快" },
	{ id: "nvidia", group: "常用服务", format: "openai", url: "https://integrate.api.nvidia.com/v1", note: "" },
	{ id: "huggingface", group: "常用服务", format: "openai", url: "https://router.huggingface.co/v1", note: "" },
	{ id: "modelscope", group: "常用服务", format: "openai", url: "https://api-inference.modelscope.cn/v1", note: "国内" },
	{ id: "ollama", group: "本机", format: "openai", url: "", note: "地址填 http://电脑的局域网地址:11434/v1，不需要密钥" },
	{ id: "lmstudio", group: "本机", format: "openai", url: "", note: "地址填 http://电脑的局域网地址:1234/v1，不需要密钥" },
].map(item => ({ ...item, name: TEMPLATE_NAMES[item.id] }));
