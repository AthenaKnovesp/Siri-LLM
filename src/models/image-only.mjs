// 只识别专用绘图系列。支持图片输入或带绘图工具的对话模型仍走普通连接测试。
export const IMAGE_ONLY_PATTERN = /^(?:[\w.-]+\/)*(?:gpt-image|dall-e|grok-imagine-image|gemini-(?:nano-banana|[\d.]+-(?:flash|pro)-image))(?:-[\w.-]+)?$/i;
export const isImageOnlyModel = model => typeof model === "string" && IMAGE_ONLY_PATTERN.test(model.trim());
