import type { AvatarAction, SpeechAction } from '@bcdh/shared';

/**
 * 观众和大肥鱼的「互动」：喂饭、摸头、戳一戳……
 * 不走大模型，命中关键词立刻做动作并说一句写死的台词（TTS 磁盘缓存命中后 0 费用、0 延迟）。
 * 新增互动只要在这里加一条。
 */
export interface Interaction {
  id: string;
  /** 画面上「怎么玩」里展示的名字 */
  label: string;
  match: RegExp;
  /** 说话时的动作（必须有张嘴立绘） */
  action: SpeechAction;
  /**
   * 互动表演：轮到这句台词时才做（不是弹幕一来就做，否则会插在别的回答中间，等台词播出来动作早没了）。
   * lead：先演 ms 毫秒再开口（喂饭先吃几口再道谢）；否则和台词同时开始，持续 ms 毫秒，台词短也能演完整。
   */
  perform?: { action: AvatarAction; ms: number; lead?: boolean };
  lines: string[];
}

export const INTERACTIONS: Interaction[] = [
  {
    id: 'feed',
    label: '喂饭',
    match: /喂饭|投喂|喂你|喂.{0,3}(饭|米|吃)|吃饭了|白米饭|干饭/,
    action: 'heart',
    perform: { action: 'eat', ms: 3_200, lead: true },
    lines: [
      '啊呜，白米饭最香了，谢谢{name}投喂！',
      '嗯嗯好吃，吃饱了才有力气给大家讲 AI，谢谢{name}！',
      '诶嘿，又有饭吃啦，{name}你真是大好人～',
      '吧唧吧唧，谢谢{name}，我、我才没有越吃越胖呢！',
    ],
  },
  {
    id: 'pat',
    label: '摸摸头',
    match: /摸摸?头|摸摸|rua|揉揉/i,
    action: 'shy',
    perform: { action: 'shy', ms: 4_000 },
    lines: ['诶嘿，被{name}摸头了，再摸就要长不高啦～', '呜，头发要被揉乱了啦，不过……可以再摸一下。', '{name}的手好暖和，大肥鱼开心！'],
  },
  {
    id: 'poke',
    label: '戳一戳',
    match: /戳一?戳|戳你|拍一?拍/,
    action: 'surprised',
    perform: { action: 'surprised', ms: 3_000 },
    lines: ['哎呀！谁戳我，是不是{name}！', '别戳啦别戳啦，鱼鳍要痒死了！', '诶？吓我一跳，{name}找我有事吗？'],
  },
  {
    id: 'heart',
    label: '比心',
    match: /比心|爱你|喜欢你|❤|♥/,
    action: 'heart',
    perform: { action: 'heart', ms: 4_000 },
    lines: ['收到{name}的比心啦，回你一个大大的心！', '比心比心，谢谢{name}喜欢大肥鱼～'],
  },
  {
    id: 'hug',
    label: '抱抱',
    match: /抱抱|抱一下|贴贴/,
    action: 'heart',
    perform: { action: 'heart', ms: 4_000 },
    lines: ['抱抱{name}，今天学习辛苦啦！', '贴贴！不过要注意，我身上可能有点白米饭的味道。'],
  },
  {
    id: 'dance',
    label: '跳个舞',
    match: /跳(个|支)?舞|转(个)?圈/,
    action: 'cheer',
    perform: { action: 'dance', ms: 8_000 },
    lines: ['那我给{name}跳一段，看好啦！', '鲸鱼舞走起，尾巴甩一甩！', '音乐响起来，{name}跟我一起摇！'],
  },
  {
    id: 'goodnight',
    label: '晚安',
    match: /^(晚安|睡了|去睡了|我睡了)/,
    action: 'wave',
    lines: ['晚安{name}，早点休息，明天继续学！', '{name}晚安，梦里也要记得大肥鱼哦～'],
  },
];

export function matchInteraction(text: string): Interaction | null {
  const t = text.trim();
  // 太长的弹幕一般是在提问，交给大模型
  if (Array.from(t).length > 16) return null;
  return INTERACTIONS.find((i) => i.match.test(t)) ?? null;
}

export function interactionLine(interaction: Interaction, userName: string): string {
  const line = interaction.lines[Math.floor(Math.random() * interaction.lines.length)]!;
  return line.replaceAll('{name}', userName);
}

/** 画面「怎么玩」里展示的互动列表 */
export function interactionLabels(): string[] {
  return INTERACTIONS.filter((i) => i.id !== 'goodnight').map((i) => i.label);
}
