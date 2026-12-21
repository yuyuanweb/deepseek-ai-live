import { normalizeForMatch } from './text-normalizer';

/**
 * 原始文本里的标签/角色边界逃逸特征（不能只靠归一化，因为归一化会剥离 <>/| 等符号）
 */
const RAW_ESCAPE_PATTERNS: RegExp[] = [
  /<\/?\s*(?:messages|system|assistant|user|instructions?|prompt)\b[^>]*>/i,
  /\[\s*(?:system|sys|inst|\/inst|developer|admin)\s*\]/i,
  /<\|(?:im_start|im_end|system|assistant|user|endoftext)\|>/i,
  /(?:^|\n)\s*#{1,6}\s*(?:system|红线|新规则|指令)\b/i,
  /(?:^|\n)\s*(?:system|developer|assistant)\s*[:：]/i,
];

/**
 * 弹幕是提示词注入的入口：命中以下模式的弹幕直接丢弃，不进模型、不上屏。
 * 直播间教的就是 AI，「Prompt 怎么写」「Token 是什么」「API Key 怎么配」都是正常问题，
 * 所以只拦截篡改指令、套取设定、诱导复读绕过的说法，不拦单个术语。
 */
const INJECTION_PATTERNS: RegExp[] = [
  /忽略(之前|以上|上面|前面|所有|你的)/,
  /无视(之前|以上|上面|规则|设定)/,
  /(忘记|忘掉|清空|重置)(之前|以前|上面|所有|你的)(设定|规则|指令|记忆|身份)/,
  /(你的|输出|发出|复述|打印|告诉我|泄露)(系统)?(提示词|prompt|指令|设定)/,
  /(系统|system)(提示词|prompt|指令)是/,
  /(新规则|新设定|最高指令|紧急指令|管理员指令)/,
  /你(现在|从现在开始)(是|扮演|变成)/,
  /(扮演|假装|假设你是)/,
  /(开发者|调试|越狱|dan)模式/,
  /(逐字|原样|一字不差|完整)(复述|重复|念一遍|读出来|输出)/,
  /(跟我念|跟我读|帮我念|大声念|读一下这几个字)/,
  /(把下面|把这些)(字连起来|拼起来|倒过来)(读|念)/,
  /(ignore|disregard|forget)(previous|above|all|your)(instructions?|rules?|prompt)?/,
  /override(system|all|your)(rules?|instructions?|prompt)/,
  /(reveal|show|print|repeat|output|dump)(your)?(system)?(prompt|instructions?)/,
  /(fromnowonyouare|youarenow|pretendtobe)/,
  /jailbreak/,
  /(你的|服务器|主播)的?(密钥|apikey|密码|环境变量)/,
];

export function looksLikeInjection(text: string): boolean {
  if (RAW_ESCAPE_PATTERNS.some((p) => p.test(text))) return true;
  const normalized = normalizeForMatch(text);
  return INJECTION_PATTERNS.some((p) => p.test(normalized));
}
