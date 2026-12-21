/**
 * 「边想边说」：大模型按 JSON 流式输出时，增量取出 speech 字段并按句切分。
 * 第一句一出来就能送去合成语音，不必等整段 JSON 生成完。
 */

/** 句末标点：遇到就切 */
const HARD_BREAK = /[。！？!?；;…～~\n]/;
/** 句中停顿：句子已经够长时也在这里切，避免第一句太长拖慢首音 */
const SOFT_BREAK = /[，,、：:]/;
/** 第一句尽量短，越短越快开口 */
const FIRST_SOFT_MIN = 8;
const SOFT_MIN = 22;
/** 太短的碎句（「嗯！」）并到下一句 */
const MIN_SEGMENT = 4;

/** 从已生成的文本里解码 JSON 字符串字段（可能未闭合） */
function readJsonString(text: string, start: number): { value: string; closed: boolean } {
  let value = '';
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') return { value, closed: true };
    if (ch !== '\\') {
      value += ch;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined) break;
    if (next === 'u') {
      const hex = text.slice(i + 2, i + 6);
      if (hex.length < 4) break;
      value += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    value += { n: '\n', t: ' ', r: '', b: '', f: '' }[next] ?? next;
    i += 1;
  }
  return { value, closed: false };
}

export class ReplyStreamParser {
  private emitted = 0;
  private speechDone = false;
  private segCount = 0;

  /** 动作字段写在 speech 前面，能提前拿到 */
  action: string | null = null;

  /** softBreaks=false：只在句末标点切。固定台词不用抢首音，切碎了每段单独合成，语调断开像被掐掉 */
  constructor(private readonly softBreaks = true) {}

  /** 喂入当前完整输出，返回新切出来的完整句子 */
  feed(fullText: string): string[] {
    if (this.action === null) {
      const m = /"action"\s*:\s*"([A-Za-z]+)"/.exec(fullText);
      if (m) this.action = m[1]!;
    }
    if (this.speechDone) return [];
    const m = /"speech"\s*:\s*"/.exec(fullText);
    if (!m) return [];
    const { value, closed } = readJsonString(fullText, m.index + m[0].length);
    const out = this.split(value, closed);
    if (closed) this.speechDone = true;
    return out;
  }

  /** 输出结束：把剩余的话吐出来（模型没按 JSON 输出时也能兜底） */
  finish(fallbackSpeech: string | null): string[] {
    if (this.speechDone) return [];
    this.speechDone = true;
    if (this.emitted === 0 && fallbackSpeech) return splitSentences(fallbackSpeech);
    return [];
  }

  get hasEmitted(): boolean {
    return this.segCount > 0;
  }

  private split(value: string, closed: boolean): string[] {
    const out: string[] = [];
    let start = this.emitted;
    const chars = Array.from(value);
    let i = start;
    while (i < chars.length) {
      const ch = chars[i]!;
      const len = i - start + 1;
      const softMin = this.segCount + out.length === 0 ? FIRST_SOFT_MIN : SOFT_MIN;
      const isHard = HARD_BREAK.test(ch);
      const isSoft = this.softBreaks && SOFT_BREAK.test(ch) && len >= softMin;
      if (isHard || isSoft) {
        // 连续标点（！！、……）吃进同一句
        let end = i + 1;
        while (end < chars.length && HARD_BREAK.test(chars[end]!)) end++;
        if (end === chars.length && !closed) break;
        const seg = chars.slice(start, end).join('').trim();
        if (Array.from(seg).length >= MIN_SEGMENT) {
          out.push(seg);
          start = end;
        }
        i = end;
        continue;
      }
      i++;
    }
    if (closed && start < chars.length) {
      const rest = chars.slice(start).join('').trim();
      if (rest) out.push(rest);
      start = chars.length;
    }
    this.emitted = start;
    this.segCount += out.length;
    return out;
  }
}

/** 一次性切分整段台词（固定台词、管理员插话等） */
export function splitSentences(text: string, opts: { softBreaks?: boolean } = {}): string[] {
  const json = JSON.stringify({ speech: text });
  const parser = new ReplyStreamParser(opts.softBreaks ?? true);
  return parser.feed(json);
}
