import { randomUUID } from 'node:crypto';
import { estimateSpeechMs, type AudioClip, type SpeechAction, type SpeechView } from '@bcdh/shared';
import type { LiveLog } from '../core/live-log';
import type { StageHub } from '../stage/stage-hub';
import type { SpeechSynthesizer, TtsResult } from '../tts/speech-synthesizer';
import { SAFE_FALLBACK_LINES } from './persona';

export interface SpeechOutputModerator {
  checkSpeechOutput(text: string): { ok: true } | { ok: false; reason?: string; hits?: string[] };
}

/** 同一段话里句与句之间的停顿 */
const GAP_BETWEEN_SEGMENTS_MS = 120;

/** 可被 AbortSignal 立刻打断的等待（避免真人弹幕打断无人轮播时傻等上一句计时结束） */
function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface SpeechClock {
  /** 上一句预计播完的时间 */
  get speechEndsAt(): number;
  set speechEndsAt(at: number);
}

export interface PipelineOptions {
  turnId: string;
  source: string;
  replyTo: string[];
  /** 动作可以晚一点才确定（流式时 action 字段先到） */
  action: () => SpeechAction;
  ttsPriority: boolean;
  soundEnabled: boolean;
  signal?: AbortSignal;
  /** 第一句真正播出去之前回调（这时再换黑板、高亮，不会和上一句打架） */
  onFirstDispatch?: () => void;
  /** 被拦截时：true 表示整段作废 */
  onBlocked?: (text: string, reason: string) => void;
  /**
   * 最多提前合成几句（不含正在等的这句）；不填 = 来一句合成一句。
   * 无人轮播常被打断，只提前合成一两句，被打断时后面的句子不再计费。
   */
  ttsLookahead?: number;
}

/** 插进当前段落的一句话（如无人轮播中途欢迎新观众），用自己的来源和动作 */
export interface Interjection {
  source: string;
  action: SpeechAction;
  replyTo: string[];
}

interface PendingSegment {
  text: string;
  tts: Promise<TtsResult> | null;
  queuedAt: number;
  interjection?: Interjection;
}

/**
 * 分句播报流水线：每来一句立刻并行合成语音，再严格按顺序、一句接一句推给画面。
 * 画面气泡显示的永远是正在念的那一句。
 */
export class SpeechPipeline {
  readonly utteranceId = randomUUID();
  private readonly queue: PendingSegment[] = [];
  private ended = false;
  private finished = false;
  private blocked = false;
  private seq = 0;
  private notify: (() => void) | null = null;
  private firstResolve!: () => void;
  readonly firstDispatched: Promise<void>;
  readonly done: Promise<void>;
  /** 本段第一句播出的时间，用于统计首音延迟 */
  firstAudioAt: number | null = null;
  totalChars = 0;
  spokenText = '';

  constructor(
    private readonly deps: {
      hub: StageHub;
      tts: SpeechSynthesizer;
      moderator: SpeechOutputModerator;
      liveLog: LiveLog;
      clock: SpeechClock;
    },
    private readonly options: PipelineOptions,
  ) {
    this.firstDispatched = new Promise((r) => (this.firstResolve = r));
    options.signal?.addEventListener('abort', () => this.wake(), { once: true });
    this.done = this.run();
  }

  get aborted(): boolean {
    return Boolean(this.options.signal?.aborted);
  }

  get count(): number {
    return this.seq + this.queue.length;
  }

  push(text: string): void {
    const clean = text.trim();
    if (!clean || this.ended || this.aborted) return;
    if (this.blocked) return;
    const review = this.deps.moderator.checkSpeechOutput(clean);
    if (!review.ok) {
      // 有一句没过审：后面的都不说了，换一句安全的话
      this.blocked = true;
      this.options.onBlocked?.(clean, review.reason ?? 'blocked');
      this.deps.liveLog.record('speech_blocked', { turnId: this.options.turnId, text: clean, reason: review.reason, hits: review.hits });
      this.enqueue(SAFE_FALLBACK_LINES[Math.floor(Math.random() * SAFE_FALLBACK_LINES.length)]!);
      return;
    }
    this.enqueue(clean);
  }

  end(): void {
    this.ended = true;
    this.wake();
  }

  /** 还能不能往这段里插话（播完或被打断后就不行了） */
  get canInterject(): boolean {
    return !this.finished && !this.aborted;
  }

  /** 在下一句之前插一句话，原来的句子接着往下播；插不进去时返回 false */
  interject(text: string, meta: Interjection): boolean {
    const clean = text.trim();
    if (!clean || !this.canInterject) return false;
    if (!this.deps.moderator.checkSpeechOutput(clean).ok) return false;
    this.queue.unshift({ text: clean, tts: null, queuedAt: Date.now(), interjection: meta });
    this.startAhead();
    this.wake();
    return true;
  }

  private enqueue(text: string): void {
    this.queue.push({ text, tts: null, queuedAt: Date.now() });
    this.startAhead();
    this.wake();
  }

  private synthesize(text: string): Promise<TtsResult> {
    if (!this.options.soundEnabled) {
      return Promise.resolve({
        clip: null,
        meta: { provider: 'none', outcome: 'skipped_muted', latencyMs: 0, inputChars: Array.from(text).length },
      } as TtsResult);
    }
    return this.deps.tts.synthesizeWithMeta(text, { priority: this.options.ttsPriority, signal: this.options.signal });
  }

  /** 按提前量给排在前面的句子开始合成 */
  private startAhead(): void {
    if (this.aborted) return;
    const limit = this.options.ttsLookahead ?? Infinity;
    for (let i = 0; i < this.queue.length && i < limit; i++) {
      const seg = this.queue[i]!;
      seg.tts ??= this.synthesize(seg.text);
    }
  }

  private wake(): void {
    this.notify?.();
    this.notify = null;
  }

  private async run(): Promise<void> {
    try {
      while (true) {
        if (this.aborted) return;
        const next = this.queue.shift();
        if (!next) {
          if (this.ended) return;
          await new Promise<void>((r) => (this.notify = r));
          continue;
        }
        next.tts ??= this.synthesize(next.text);
        // 这句开始等了，后面按提前量接着合成
        this.startAhead();
        const res = await next.tts;
        if (res.meta.outcome === 'error') {
          this.deps.liveLog.record('runtime_error', {
            component: 'tts',
            turnId: this.options.turnId,
            source: this.options.source,
            provider: res.meta.provider,
            error: res.meta.error,
          });
        }
        if (this.aborted) return;
        const waitMs = Math.max(0, this.deps.clock.speechEndsAt - Date.now());
        if (waitMs > 0) await sleepAbortable(waitMs, this.options.signal);
        if (this.aborted) return;
        this.dispatch(next, res.clip, res, waitMs);
      }
    } finally {
      this.finished = true;
      this.firstResolve();
    }
  }

  private dispatch(seg: PendingSegment, audio: AudioClip | null, res: TtsResult, waitMs: number): void {
    const { hub, liveLog, clock } = this.deps;
    if (this.seq === 0) {
      this.options.onFirstDispatch?.();
      this.firstAudioAt = Date.now();
      this.firstResolve();
    }
    const durationMs = audio?.durationMs || estimateSpeechMs(seg.text);
    const speech: SpeechView = {
      id: randomUUID(),
      utteranceId: this.utteranceId,
      seq: this.seq,
      text: seg.text,
      replyTo: seg.interjection?.replyTo ?? this.options.replyTo,
      action: seg.interjection?.action ?? this.options.action(),
      resources: [],
      at: Date.now(),
      durationMs,
    };
    hub.speak(speech, audio);
    clock.speechEndsAt = Date.now() + durationMs + GAP_BETWEEN_SEGMENTS_MS;
    this.totalChars += Array.from(seg.text).length;
    this.spokenText += seg.text;
    liveLog.record('speech_segment', {
      turnId: this.options.turnId,
      source: seg.interjection?.source ?? this.options.source,
      utteranceId: this.utteranceId,
      seq: this.seq,
      text: seg.text,
      ttsMs: res.meta.latencyMs,
      ttsOutcome: res.meta.outcome,
      ttsCostCny: res.meta.costCny,
      ttsBilledChars: res.meta.billedChars,
      readyAfterQueuedMs: Date.now() - seg.queuedAt - waitMs,
      waitMs,
      durationMs,
      hasAudio: Boolean(audio),
    });
    this.seq += 1;
  }
}
