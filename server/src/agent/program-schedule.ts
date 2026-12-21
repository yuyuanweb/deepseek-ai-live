import { cartLineOf, pitchOf, productCardOf, type ProductCard } from '../knowledge/catalog';

/**
 * 节目单：每个整点和半点是「产品时间」，轮流详细介绍一个团队产品，开始前 10 分钟口头预告。
 * 12-08 观众反馈：只会被动回弹幕，观众不知道接下来会干什么；定时预告也正好用来介绍团队产品。
 * 台词都是固定模板（时间和产品名会变），不调用大模型。
 */
export const PROGRAM_PERIOD_MS = 30 * 60_000;
export const PROGRAM_ANNOUNCE_BEFORE_MS = 10 * 60_000;
/** 档期开始后这么久之内还没播（比如正在回别人），仍然补播；再晚就算错过，避免重启后补播旧档 */
export const PROGRAM_LATE_LIMIT_MS = 5 * 60_000;

/** 轮播顺序：主力产品排前面。训练营不放（只在观众明确有需要时才推荐），代码小抄太小不单独讲 */
const PROGRAM_PRODUCTS = [
  'codefather',
  'mianshiya',
  'ai-nav',
  'dogyupi',
  'laoyujianli',
  'mianduoduo',
  'vibe-coding',
  'ai-model-world',
  'vibefather',
  'algo',
];

export interface ProgramSlot {
  /** 第几档（从 1970 年起每半小时一档），用来判断播过没有 */
  index: number;
  at: number;
  productId: string;
  name: string;
  card: ProductCard;
}

export function slotOf(index: number): ProgramSlot | null {
  const products = PROGRAM_PRODUCTS.filter((id) => productCardOf(id));
  if (!products.length) return null;
  const productId = products[((index % products.length) + products.length) % products.length]!;
  const card = productCardOf(productId)!;
  return { index, at: index * PROGRAM_PERIOD_MS, productId, name: card.link.name, card };
}

export function currentSlotIndex(now: number): number {
  return Math.floor(now / PROGRAM_PERIOD_MS);
}

/** 「5 点半」「6 点整」：按直播机本地时间念 */
export function spokenTime(at: number): string {
  const d = new Date(at);
  const h = d.getHours() % 12 || 12;
  return `${h} 点${d.getMinutes() >= 30 ? '半' : '整'}`;
}

export function announceLine(slot: ProgramSlot): string {
  const tagline = slot.card.tagline.split(' · ').join('，');
  return `预告一下，${spokenTime(slot.at)}我给大家详细介绍「${slot.name}」，${tagline}，想了解的别走开～`;
}

export function showtimeLine(slot: ProgramSlot, withCart: boolean): string {
  const intro = `${spokenTime(slot.at)}到啦，产品时间！这次好好聊聊「${slot.name}」。`;
  const pitch = pitchOf(slot.productId) ?? '';
  const points = `它主要有这几个亮点：${slot.card.points.join('；')}。`;
  const cart = withCart ? cartLineOf(slot.productId) : '';
  return intro + pitch + points + slot.card.say + cart;
}
