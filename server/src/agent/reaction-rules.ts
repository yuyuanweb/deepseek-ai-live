import type { AvatarAction } from '@bcdh/shared';
import type { ViewerEvent } from '../danmaku/types';
import { isTechQuestion, topicBoost } from './topic-ranker';

export interface ReactionPlan {
  action: AvatarAction;
  caption?: string;
  /** 付费反应不受频率限制 */
  priority: boolean;
}

interface Rule {
  match: (event: ViewerEvent, ctx: RuleContext) => boolean;
  plan: (ctx: RuleContext) => ReactionPlan;
}

interface RuleContext {
  userName: string;
  firstMessage: boolean;
}

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)]!;

/** 按顺序匹配，命中第一条即止。文案写死，不经过大模型 */
const RULES: Rule[] = [
  {
    match: (e) => e.kind === 'superchat',
    plan: ({ userName }) => ({ action: 'surprised', caption: `哇！谢谢 ${userName}！`, priority: true }),
  },
  {
    match: (e) => e.kind === 'gift',
    plan: ({ userName }) => ({ action: 'heart', caption: `谢谢 ${userName} 的礼物～`, priority: true }),
  },
  {
    match: (e) => /(大|胖|肥)\s*鱼|吃白饭/.test(e.text),
    plan: () => ({ action: 'shy', caption: pick(['我不是大肥鱼……', '呜，又说我胖', '人家只是骨架大']), priority: false }),
  },
  {
    match: (e) => /白饭|米饭|干饭|吃饭|饿/.test(e.text),
    plan: () => ({ action: 'eat', caption: pick(['干饭时间到！', '白米饭最香了', '先吃一口再说']), priority: false }),
  },
  {
    match: (e) => /^(6{2,}|牛|太强|厉害|学到了|nb|yyds)/i.test(e.text.trim()),
    plan: () => ({ action: 'cheer', caption: pick(['嘿嘿～', '那当然！', '夸我夸我']), priority: false }),
  },
  {
    match: (e) => /晚安|拜拜|下播|溜了|再见/.test(e.text),
    plan: ({ userName }) => ({ action: 'wave', caption: `拜拜 ${userName}～`, priority: false }),
  },
  {
    match: (_e, ctx) => ctx.firstMessage,
    plan: ({ userName }) => ({ action: 'wave', caption: `欢迎 ${userName}！`, priority: false }),
  },
  {
    match: (e) => isTechQuestion(e.text),
    plan: () => ({ action: 'think', caption: pick(['好问题！', '让我想想', '这个我会！']), priority: false }),
  },
];

export function pickReaction(event: ViewerEvent, ctx: RuleContext): ReactionPlan | null {
  const rule = RULES.find((r) => r.match(event, ctx));
  return rule ? rule.plan(ctx) : null;
}

const REQUEST_PATTERN = /[?？]|吗|呢|怎么|什么|为啥|为什么|帮我|给我|我要|我想|能不能|可以|写|讲|教|换|擦|切|加群|进群|推荐|看看/;

/**
 * 纯水弹幕：整条都由这些字和词组成。
 * 注意不能写成 `(?:[0-9a-z]+|6+|哈+|…)+` 这种「量词套量词」：一条不匹配的弹幕会让正则指数级回溯。
 * 12-08 19:11 直播间整个卡死 11 分钟就是它：「666…6」后面跟一个别的字，20 个 6 要算 36 秒，再长就算不完，
 * 整个服务（画面、语音、回复、健康检查）全停。现在每个单字只匹配一次，外层一个 +，回溯是线性的。
 */
const PURE_FILLER_PATTERN =
  /^(?:[0-9a-zA-Z.!！~～…？?哈呵嘿嘻呜嗯哦好赞冲牛绝蹲]|来了|打卡|前排|冒泡|签到|围观|摸鱼|你好|哈喽|主播好|晚上好|下午好|早上好|早安|晚安|拜拜|再见|溜了|路过|支持|加油|学到了|太强了?|厉害|好玩|可爱)+$/i;

/**
 * 判断一条普通弹幕是否属于「纯水/短情绪」弹幕：
 * - 礼物、醒目留言、带技术词或问句的弹幕永远为 false（立即正常响应）
 * - 纯水弹幕仍会上屏并触发 0 成本立绘气泡反应，但不急于单独消耗一次 LLM+TTS，而是合并或降频处理
 */
/** 只有标点、符号和空白；字符类加量词，线性匹配 */
const SYMBOLS_ONLY_PATTERN = /^[\p{P}\p{S}\s]+$/u;

export function isPassiveDanmaku(event: ViewerEvent, reaction: ReactionPlan | null): boolean {
  if (event.kind !== 'danmaku') return false;
  const trimmed = event.text.trim();
  if (!trimmed) return true;
  if (topicBoost(trimmed) > 0) return false;
  // 带请求意味的短弹幕（「我要加群」「写个贪吃蛇」「换背景」）不能降频，要马上回
  if (REQUEST_PATTERN.test(trimmed)) return false;
  const len = Array.from(trimmed).length;
  if (len <= 3 || PURE_FILLER_PATTERN.test(trimmed)) return true;
  // 只有符号（「~~~~~~」「。。。。」）：不急着回。带问号的（「？？？」）是真没看懂，照常回
  if (SYMBOLS_ONLY_PATTERN.test(trimmed) && !/[?？]/.test(trimmed)) return true;
  void reaction;
  return false;
}
