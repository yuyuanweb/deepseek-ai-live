import { useCallback, useEffect, useRef, useState } from 'react';
import { estimateSpeechMs, type AudioClip, type SpeechView, type StageClientTelemetry } from '@bcdh/shared';
import type { SpeechCue } from './useStageConnection';

/** 音量读数，0~1。没有音频在播时返回 null，由调用方模拟口型 */
export type LevelReader = () => number | null;

const FFT_SIZE = 512;
/** 积压太多句时丢掉旧的追上进度（网络卡顿后） */
const MAX_BACKLOG = 4;
/** 连续几句播放失败后重建 audio 元素和 AudioContext */
const AUDIO_RESET_AFTER = 3;
/** 重建后仍连续失败，刷新整个页面（OBS 浏览器源会自动重连、拿快照恢复画面） */
const AUDIO_RELOAD_AFTER = 6;
/** 两次自动刷新之间至少隔多久，防止刷新死循环 */
const RELOAD_MIN_INTERVAL_MS = 5 * 60_000;
const RELOAD_KEY = 'bcdh:audio-reload-at';

/** 刷新页面；距上次自动刷新太近时不刷，返回 false */
function reloadPageOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < RELOAD_MIN_INTERVAL_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // sessionStorage 不可用时也照常刷新
  }
  window.location.reload();
  return true;
}

interface QueuedSegment {
  speech: SpeechView;
  clip: AudioClip | null;
}

/**
 * 分句播放：服务端一句一句推过来，这里排队一句接一句播；
 * 气泡显示的 cue 永远是正在念的这一句，文字和声音对得上。
 * 同时用 AnalyserNode 读音量驱动口型。OBS 浏览器源允许自动播放；普通浏览器需要点一下页面解锁。
 */
export function useSpeechPlayer(onTelemetry?: (msg: StageClientTelemetry) => void) {
  /**
   * 整个页面只用一个 <audio> 元素、只接一次 AudioContext，每句只换 src。
   * 不能每句 new Audio()：createMediaElementSource 会让旧元素永远挂在音频图上无法回收，
   * Chromium 每页约 1000 个媒体播放器封顶，播满后报 "error creating media player"，整场静音。
   */
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** 当前是否有一句真实音频在播（readLevel / unlock / silence 只认这个） */
  const activeRef = useRef(false);
  const currentSpeechIdRef = useRef<string | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const samplesRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const telemetryRef = useRef(onTelemetry);
  telemetryRef.current = onTelemetry;
  const queueRef = useRef<QueuedSegment[]>([]);
  const playingRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  const [cue, setCue] = useState<SpeechCue | null>(null);

  const playNextRef = useRef<() => void>(() => undefined);

  const finishCurrent = useCallback(() => {
    window.clearTimeout(timerRef.current);
    playingRef.current = false;
    playNextRef.current();
  }, []);

  /** 连续播放失败几句了（成功开播一次就清零） */
  const errorStreakRef = useRef(0);
  const lastErrorSpeechRef = useRef<string | null>(null);

  /** 丢掉当前的 audio 元素和音频图，下一句重新建（兜底：播放器坏掉后自愈） */
  const resetAudio = useCallback(() => {
    const audio = audioRef.current;
    audioRef.current = null;
    analyserRef.current = null;
    samplesRef.current = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    const context = contextRef.current;
    contextRef.current = null;
    void context?.close().catch(() => undefined);
  }, []);

  const reportError = useCallback(
    (kind: 'audio_error' | 'autoplay_blocked', error: string) => {
      const speechId = currentSpeechIdRef.current;
      if (!speechId) return;
      telemetryRef.current?.({ type: 'telemetry', kind, speechId, error: error.slice(0, 180) });
      if (kind !== 'audio_error') return;
      // 同一句会连报两次（onerror + play() 被拒），按句计数
      if (lastErrorSpeechRef.current === speechId) return;
      lastErrorSpeechRef.current = speechId;
      const streak = (errorStreakRef.current += 1);
      if (streak >= AUDIO_RELOAD_AFTER && reloadPageOnce()) return;
      if (streak % AUDIO_RESET_AFTER === 0) resetAudio();
    },
    [resetAudio],
  );

  const getAudio = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.onplaying = () => {
      errorStreakRef.current = 0;
    };
    audio.onended = () => {
      if (activeRef.current) {
        activeRef.current = false;
        finishCurrent();
      }
    };
    audio.onerror = () => {
      // 清空 src 时也会触发 error，只上报正在播的那句
      if (!activeRef.current) return;
      reportError('audio_error', audio.error?.message || `media_error_code_${audio.error?.code ?? 'unknown'}`);
    };
    audioRef.current = audio;
    try {
      const context = (contextRef.current ??= new AudioContext());
      const analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      context.createMediaElementSource(audio).connect(analyser);
      analyser.connect(context.destination);
      analyserRef.current = analyser;
      samplesRef.current = new Uint8Array(analyser.fftSize);
    } catch {
      // 没有 Web Audio 也能直接出声，只是口型改为模拟
      analyserRef.current = null;
    }
    return audio;
  }, [finishCurrent, reportError]);

  /** 停掉当前音频并释放上一句的解码缓冲（元素本身保留复用） */
  const release = useCallback(() => {
    activeRef.current = false;
    const audio = audioRef.current;
    if (!audio || !audio.getAttribute('src')) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }, []);

  const playNext = useCallback(() => {
    if (playingRef.current) return;
    const next = queueRef.current.shift();
    if (!next) {
      release();
      currentSpeechIdRef.current = null;
      return;
    }
    playingRef.current = true;
    const { speech, clip } = next;
    const durationMs = clip?.durationMs || speech.durationMs || estimateSpeechMs(speech.text);
    setCue({ speech, durationMs, startedAt: Date.now() });
    release();
    currentSpeechIdRef.current = speech.id;

    if (!clip) {
      timerRef.current = window.setTimeout(finishCurrent, durationMs);
      return;
    }
    // 兜底计时：音频事件丢了也不会卡住队列
    // 留足余量：直播机开播慢时，600ms 会把句尾掐掉
    timerRef.current = window.setTimeout(finishCurrent, durationMs + 1_500);
    const audio = getAudio();
    void contextRef.current?.resume().catch(() => undefined);
    activeRef.current = true;
    audio.src = `data:${clip.mime};base64,${clip.base64}`;
    void audio.play().catch((err: unknown) => {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') return;
      const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      reportError(name === 'NotAllowedError' ? 'autoplay_blocked' : 'audio_error', message);
    });
  }, [finishCurrent, getAudio, release, reportError]);
  playNextRef.current = playNext;

  const play = useCallback(
    (speech: SpeechView, clip: AudioClip | null) => {
      const queue = queueRef.current;
      queue.push({ speech, clip });
      while (queue.length > MAX_BACKLOG) queue.shift();
      playNext();
    },
    [playNext],
  );

  const silence = useCallback(() => {
    release();
  }, [release]);

  const stop = useCallback(() => {
    queueRef.current = [];
    window.clearTimeout(timerRef.current);
    playingRef.current = false;
    currentSpeechIdRef.current = null;
    silence();
    setCue(null);
  }, [silence]);

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      release();
    },
    [release],
  );

  const unlock = useCallback(() => {
    void contextRef.current?.resume().catch(() => undefined);
    const audio = audioRef.current;
    if (audio && activeRef.current && audio.paused && !audio.ended) void audio.play().catch(() => undefined);
  }, []);

  const readLevel = useCallback<LevelReader>(() => {
    const audio = audioRef.current;
    const analyser = analyserRef.current;
    const samples = samplesRef.current;
    if (!audio || !activeRef.current || audio.paused || audio.ended || !analyser || !samples) return null;
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += ((s - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / samples.length) * 4);
  }, []);

  return { cue, play, stop, silence, unlock, readLevel };
}
