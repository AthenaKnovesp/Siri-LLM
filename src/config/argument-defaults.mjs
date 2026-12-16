import { DEFAULT_ACCOUNT_TEXT } from "../config.mjs";
import { DEFAULT_PROVIDER, PROVIDERS } from "../providers.mjs";

// 顺序同时决定四个平台的参数排列。面板只需默认值，参数说明由构建脚本补齐。
export const ARGUMENT_DEFAULTS = {
	Provider: DEFAULT_PROVIDER,
	...Object.fromEntries(Object.values(PROVIDERS).flatMap(({ arg, model }) => arg === "Relay" ? [] : [[arg + "Key", ""], [arg + "Model", model]])),
	RelayURL: "", RelayKey: "", RelayModel: "", RelayFormat: "openai",
	ImageProvider: "", ImageModel: "",
	SystemPrompt: "", ComposePrompt: "", VisionPrompt: "",
	MaxTokens: "", Timeout: "60", Policy: "", AccountText: DEFAULT_ACCOUNT_TEXT,
	EnableChat: "1", EnableCompose: "1", EnableVision: "1", EnableAccount: "1",
	LogLevel: "WARN",
};
