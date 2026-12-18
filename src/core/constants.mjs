/**
 * 脚本和模块共用的常量：要拦截的地址。改这里，模块里的 pattern / MITM 主机名会一起变。
 */

/** Siri 对话接口所在的主机 */
export const SIRI_HOST = "prod-yabuli.qianwen.com";
/** 视觉智能的百度图片搜索接口 */
export const BAIDU_HOST = "qianfan.baidubce.com";
const BAIDU_SEARCH_PATH = "/v1/images/search";
export const BAIDU_SEARCH_URL = `https://${BAIDU_HOST}${BAIDU_SEARCH_PATH}`;
/** 账号信息接口所在的主机（设置页里显示的账号名从这里来） */
export const OAUTH_HOST = "oauth2-open.qianwen.com";
/** 千问生成图片后存放的主机。生成的图片也放在它名下，客户端对这个主机最放心 */
export const IMAGE_HOST = "yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com";
/** 本地图片的路径前缀。真实的千问图片在 .../final/日期/ 下，不会和这里冲突 */
export const IMAGE_PATH = "/yabuli/image-generation/prod/final/siri-llm/";

/** iOS 设置里「千问 > 反馈与申诉」打开的页面。打开它会直接跳到设置面板 */
export const ENTRY_PATH = "/gateway/oauth/banned";
/** 设置面板的地址前缀。放在账号接口所在的主机下，那个主机本来就在 MITM 名单里 */
export const PANEL_PATH = "/siri-llm/";

/** 请求模型服务时带的 User-Agent（有些中转会拦截默认的 Surge UA） */
export const USER_AGENT = "SiriLLM/1.0 (Surge)";

const escapeHost = host => host.replaceAll(".", String.raw`\.`);
const escapePath = path => path.replaceAll("/", String.raw`\/`);

/** http-request 脚本的 pattern（Surge 用逗号分隔参数，所以里面不能出现逗号） */
export const PATTERNS = {
	/** 千问首次提问和带会话号的追问，以及视觉智能的百度搜图 */
	request: String.raw`^https:\/\/(?:${escapeHost(SIRI_HOST)}\/v1\/sessions\/(?:[\w-]+\/)?responses|${escapeHost(BAIDU_HOST)}${escapePath(BAIDU_SEARCH_PATH)})(?:\?.*)?$`,
	account: String.raw`^https:\/\/${escapeHost(OAUTH_HOST)}(?:\/gateway\/oauth2\/me|${escapePath(ENTRY_PATH)}|${escapePath(PANEL_PATH)}(?:vision\/.*)?)(?:\?.*)?$`,
	web: String.raw`^https:\/\/${escapeHost(OAUTH_HOST)}${escapePath(PANEL_PATH)}api\/.*$`,
	image: String.raw`^https:\/\/${escapeHost(IMAGE_HOST)}${escapePath(IMAGE_PATH)}(?:[0-9a-f]+\.(?:png|jpg|webp)|vision\/[0-9a-f]{32}\.jpg)(?:\?.*)?$`,
};
