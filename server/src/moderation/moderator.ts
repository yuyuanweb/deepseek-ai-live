import { readFile } from 'node:fs/promises';
import type { Logger } from '../core/logger';
import { looksLikeInjection } from './injection-guard';
import { looksLikeSpamOrContact, looksLikeUrl } from './spam-guard';
import { WordMatcher } from './word-matcher';

export type ModerationReason = 'empty' | 'too_long' | 'sensitive' | 'injection' | 'spam';

export type ModerationResult = { ok: true } | { ok: false; reason: ModerationReason; hits?: string[] };

const MAX_INPUT_LENGTH = 80;
/** 昵称为空或不能念、不能显示（违规、注入、广告）时的代称 */
export const ANONYMOUS_NAME = '某位观众';
const BUILTIN_WORDS_FILE = new URL('./words/builtin.txt', import.meta.url);

/**
 * 净化外部文本后再拼入 Prompt，防止换行伪造多条消息或闭合 <messages> 标签。
 */
export function sanitizeForPrompt(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/\s+/g, ' ')
    .trim();
}

function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    // 边写边审时最后一段脚本还没闭合
    .replace(/<(script|style)\b[\s\S]*$/i, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z0-9#]+;/gi, ' ');
}

function parseWordList(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/**
 * 本地内容审核：
 * - 输入侧（弹幕、昵称）：长度、提示词注入/标签逃逸、外链/引流广告、敏感词
 * - 输出侧（AI 台词、黑板）：敏感词、引流联系方式（口播台词额外禁止念出外部网址）
 */
export class Moderator {
  private constructor(private readonly matcher: WordMatcher) {}

  static async create(customWordsFile: string | undefined, logger: Logger): Promise<Moderator> {
    const words = parseWordList(await readFile(BUILTIN_WORDS_FILE, 'utf8'));
    if (customWordsFile) {
      words.push(...parseWordList(await readFile(customWordsFile, 'utf8')));
    }
    const matcher = new WordMatcher(words);
    logger.info({ words: matcher.wordCount }, '敏感词库已加载');
    return new Moderator(matcher);
  }

  checkInput(text: string): ModerationResult {
    const trimmed = text.trim();
    if (!trimmed) return { ok: false, reason: 'empty' };
    if (Array.from(trimmed).length > MAX_INPUT_LENGTH) return { ok: false, reason: 'too_long' };
    if (looksLikeInjection(trimmed)) return { ok: false, reason: 'injection' };
    if (looksLikeUrl(trimmed) || looksLikeSpamOrContact(trimmed)) return { ok: false, reason: 'spam' };
    // 「我要加群」是玩法（黑板贴群二维码），但带群号、带拉人话术的是广告
    if (/(加|进|拉).{0,4}群/.test(trimmed) && (/\d{4,}|群号|私聊|加我|扣扣|qq|vx|wx/i.test(trimmed))) return { ok: false, reason: 'spam' };
    return this.checkOutput(trimmed);
  }

  /** 通用输出审核（适合黑板内容，不误杀示例代码里的 https://api...） */
  checkOutput(text: string): ModerationResult {
    const hits = this.matcher.findAll(text);
    if (hits.length) return { ok: false, reason: 'sensitive', hits };
    if (looksLikeSpamOrContact(text)) return { ok: false, reason: 'spam' };
    return { ok: true };
  }

  /** 口播台词专用审核：除敏感词与联系方式外，严禁念出任何外部链接 */
  checkSpeechOutput(text: string): ModerationResult {
    if (looksLikeUrl(text)) return { ok: false, reason: 'spam' };
    return this.checkOutput(text);
  }

  /**
   * 审核观众点的作品页面：
   * - 敏感词扫全文（canvas 上画的字写在 JS 里，只看标签外的文字会漏）；
   * - 广告、联系方式只审看得见的文字和 JS 里的字符串，不审变量名：
   *   打砖块的 `ball.vx = speed` 会被当成「vx 微信号」，12-08 本地连续两个打砖块都被拦。
   */
  checkGeneratedPage(html: string): ModerationResult {
    const hits = this.matcher.findAll(html.replace(/<[^>]+>/g, ' '));
    if (hits.length) return { ok: false, reason: 'sensitive', hits };
    const strings = (html.match(/(["'`])(?:(?!\1)[^\\\n]|\\.)*\1/g) ?? []).join(' ');
    const shown = `${visibleText(html)}\n${strings}`;
    if (looksLikeSpamOrContact(shown)) return { ok: false, reason: 'spam' };
    return { ok: true };
  }

  /** 昵称会显示在直播画面并进入 Prompt：剥离控制符/标签，同时拦截违规、注入与广告昵称 */
  safeName(name: string): string {
    const cleaned = Array.from(sanitizeForPrompt(name)).slice(0, 16).join('').trim();
    if (!cleaned) return ANONYMOUS_NAME;
    if (looksLikeInjection(name) || looksLikeInjection(cleaned)) return ANONYMOUS_NAME;
    if (looksLikeUrl(cleaned) || looksLikeSpamOrContact(cleaned)) return ANONYMOUS_NAME;
    // 审完整昵称而不是截断后的：敏感词跨在第 16 个字前后时截断版会漏掉
    if (!this.checkOutput(name).ok) return ANONYMOUS_NAME;
    return this.checkOutput(cleaned).ok ? cleaned : ANONYMOUS_NAME;
  }

}
