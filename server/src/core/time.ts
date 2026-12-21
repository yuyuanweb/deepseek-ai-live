const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 以北京时间表示的 Date（只用 getUTC* 读取） */
export function toBeijing(at: Date = new Date()): Date {
  return new Date(at.getTime() + BEIJING_OFFSET_MS);
}

/** 北京时间自然日，形如 2026-10-09 */
export function beijingDate(at: Date = new Date()): string {
  return toBeijing(at).toISOString().slice(0, 10);
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
