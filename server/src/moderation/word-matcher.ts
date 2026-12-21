import { normalizeForMatch } from './text-normalizer';

interface TrieNode {
  children: Map<string, TrieNode>;
  word?: string;
}

/** 基于字典树的多关键词匹配 */
export class WordMatcher {
  private readonly root: TrieNode = { children: new Map() };
  private size = 0;

  constructor(words: Iterable<string>) {
    for (const word of words) this.add(word);
  }

  get wordCount(): number {
    return this.size;
  }

  /** 返回命中的敏感词（去重） */
  findAll(text: string): string[] {
    const chars = Array.from(normalizeForMatch(text));
    const hits = new Set<string>();
    for (let start = 0; start < chars.length; start++) {
      let node: TrieNode | undefined = this.root;
      for (let i = start; i < chars.length && node; i++) {
        node = node.children.get(chars[i]!);
        if (node?.word) hits.add(node.word);
      }
    }
    return [...hits];
  }

  private add(raw: string): void {
    const word = normalizeForMatch(raw);
    if (!word) return;
    let node = this.root;
    for (const ch of word) {
      let next = node.children.get(ch);
      if (!next) {
        next = { children: new Map() };
        node.children.set(ch, next);
      }
      node = next;
    }
    if (!node.word) this.size++;
    node.word = raw.trim();
  }
}
