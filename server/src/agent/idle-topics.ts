/**
 * 冷场时的话题池。按类别轮换，同类里随机抽且近期不重复，避免直播变成复读机。
 */
export const TOPIC_GROUPS: string[][] = [
  // AI 小课堂：写黑板
  [
    '用一个生活比喻讲清楚什么是 Token，写在黑板上',
    '讲讲 RAG 是什么、适合解决什么问题，写在黑板上',
    '讲讲 MCP 是什么，为什么大家都在做 MCP 服务，写在黑板上',
    '讲讲 Agent 和普通聊天机器人的区别，写在黑板上',
    '分享 3 个写好 Prompt 的小技巧，写在黑板上',
    '讲讲 Agent Skills 是什么，写在黑板上',
    '讲讲上下文工程（Context Engineering）为什么重要，写在黑板上',
    '讲讲调用大模型 API 时流式输出怎么做，写在黑板上',
    '讲讲向量数据库是干什么的，写在黑板上',
    '讲讲用 AI 写代码时怎么减少幻觉和 Bug，写在黑板上',
  ],
  // 学习和求职建议
  [
    '给想转 AI 应用开发的程序员一条学习建议，可以提一下鱼皮最新的 AI 大模型应用开发学习路线',
    '给零基础想用 AI 做出第一个产品的人一条建议，可以提一下 Vibe Coding 零基础教程',
    '聊聊现在面试 AI 岗位常问什么，可以提一下面试鸭的 AI 题库',
    '聊聊 Java 程序员怎么转 AI 应用开发',
    '聊聊简历上的 AI 项目怎么写才经得起追问',
  ],
  // 互动号召
  [
    '邀请观众把自己学编程、学 AI 时遇到的问题发在弹幕里',
    '问问观众平时用哪个 AI 编程工具，让大家在弹幕里投票',
  ],
  // 卖萌和梗
  [
    '吐槽一下自己总被叫「蓝色大肥鱼」，再把话题拉回 AI',
    '说自己有点饿，想吃白米饭，但还是要坚持给大家讲 AI',
    '分享一个程序员冷知识或者 AI 圈的趣事',
  ],
];

const RECENT_LIMIT = 6;

/**
 * 连续无人弹幕时的冷场间隔指数退避：
 * 25s → 50s → 100s → 200s → 300s（上限），避免空房 24 小时高频烧钱。
 */
export function computeIdleDelayMs(baseMs: number, maxMs: number, consecutiveIdleCount: number): number {
  const factor = 2 ** Math.min(consecutiveIdleCount, 5);
  return Math.min(maxMs, baseMs * factor);
}

export class IdleTopics {
  private groupIndex = 0;
  private readonly recent: string[] = [];

  get recentTopics(): readonly string[] {
    return this.recent;
  }

  markUsed(topic: string): void {
    this.recent.push(topic);
    if (this.recent.length > RECENT_LIMIT) this.recent.shift();
  }

  next(): string {
    const group = TOPIC_GROUPS[this.groupIndex % TOPIC_GROUPS.length]!;
    this.groupIndex++;
    const fresh = group.filter((t) => !this.recent.includes(t));
    const pool = fresh.length ? fresh : group;
    const topic = pool[Math.floor(Math.random() * pool.length)]!;
    this.markUsed(topic);
    return topic;
  }
}
