// 2026-12-17 的公开图片输出目录（models.dev/api.json、openrouter.ai/api/v1/models?output_modalities=image）。
// 按专用系列压缩同款的供应商前缀、版本和日期。排除自动路由、纯编辑、识图和仅可调用绘图工具的型号。
const families = [
	/(?:openai-|databricks-)?gpt-image|chatgpt-image-latest|gpt-5\.4-image-2|dall-e|grok-imagine-image/,
	/(?:gemini-)?nano-banana|gemini-[\d.]+-(?:flash(?:-lite)?|pro)-image|imagen-[34](?:\.0)?/,
	/(?:doubao-|dola-)?seedream|qwen-image|wan[\d.]+-image|glm-image|cogview\d*|ernie-image|minimax-h3-image/,
	/(?:hunyuan|hy)-?image|hy-world-2\.1-panorama|mai-image|muse-image|riverflow-v\d[\d.]*|krea-2/,
	/fal-ai\/flux\/schnell|flux(?:[._-][123](?:\.1)?)?[-_](?:dev|schnell|pro|flex|max|klein|kontext|image|1-image|krea)|flux-2/,
	/(?:fast-)?sdxl|stable-diffusion|stablediffusionxl|ideogram|recraft-v[\d.]+|lucid-(?:origin|realism)|wonder-3\.5|arrow-2/,
];
export const IMAGE_ONLY_PATTERN = new RegExp("^(?:[\\w.-]+/)*(?:" + families.map(r => r.source).join("|") + ")(?:-(?!(?:edit|inpaint|upscaler)\\b)[\\w.-]+)?$", "i");
export const isImageOnlyModel = model => typeof model === "string" && IMAGE_ONLY_PATTERN.test(model.trim());
