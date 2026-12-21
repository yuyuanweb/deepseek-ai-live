/** 没有音频时，按字数估算台词停留时长 */
export function estimateSpeechMs(text: string): number {
  return Math.min(1_500 + text.length * 220, 15_000);
}
