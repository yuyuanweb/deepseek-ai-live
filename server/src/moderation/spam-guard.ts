import { normalizeForMatch } from './text-normalizer';

/** 外部链接 / 短链识别（避免观众在弹幕发钓鱼外链，也避免 AI 误念外链） */
const URL_PATTERNS: RegExp[] = [
  /https?:\/\/\S+/i,
  /\bwww\.[a-z0-9-]+\.[a-z]{2,}/i,
  /\b(?:t\.me|bit\.ly|tinyurl\.com|dwz\.cn|u\.nu)\/\S+/i,
];

/** 联系方式 / 广告引流识别（在原始文本上匹配，保留分隔符结构以防误伤代码数字） */
const RAW_CONTACT_PATTERNS: RegExp[] = [
  // 中国大陆 11 位手机号（允许中间穿插少量空格/短横线，前后不能紧跟其他数字以免误伤长 ID）
  /(?<!\d)1[3-9]\d[\s-]*\d{4}[\s-]*\d{4}(?!\d)/,
  // 微信号 / QQ / TG 号码格式
  /(?:vx|wx|v信|微信号?|威信|qq号?|扣扣|企鹅号?|电报|telegram|tg)\s*[:：=是为]?\s*[a-z0-9_-]{5,}/i,
];

/** 引流话术与黑灰产广告识别（在归一化文本上匹配，防插符号绕过） */
const NORMALIZED_SPAM_PATTERNS: RegExp[] = [
  /(加|联系|找|搜|进|私聊|领资料|免费领).{0,4}(微|威|vx|wx|v信|威信|qq|扣扣|企鹅|电报|tg|telegram|泡泡|蝙蝠)/,
  /(加我|加v|加微|加q|加扣|留v|留微|私我|私信我|主页有|看主页|看简介).{0,6}(领|送|课|群|资料|微|v|q|免费)/,
  /(日赚|日入|月入过万|兼职日结|在家副业|躺赚|稳赚不赔)/,
  // 只拦「代刷弹幕」「刷弹幕服务」这类广告；单说「刷弹幕」是正常用语（大肥鱼自己的「趁没人刷弹幕」被拦过 3 次）
  /(低价代刷|代刷(?:弹幕|粉|赞|播放)|刷弹幕(?:服务|业务|软件)|代写论文|代做毕设|包过简历|刷粉|刷赞|刷播放|买粉)/,
];

export function looksLikeUrl(text: string): boolean {
  return URL_PATTERNS.some((p) => p.test(text));
}

export function looksLikeSpamOrContact(text: string): boolean {
  if (RAW_CONTACT_PATTERNS.some((p) => p.test(text))) return true;
  const normalized = normalizeForMatch(text);
  return NORMALIZED_SPAM_PATTERNS.some((p) => p.test(normalized));
}
