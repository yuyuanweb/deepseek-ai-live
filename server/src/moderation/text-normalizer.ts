/**
 * 归一化后再匹配，抵御常见绕过手法：
 * 全角/半角、大小写、中间插空格或符号（如「赌 博」「赌*博」）
 */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}
