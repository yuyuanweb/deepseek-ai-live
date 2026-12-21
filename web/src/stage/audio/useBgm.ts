import { useEffect, useRef } from 'react';
import { LofiEngine } from './lofi';

/** 平时的 BGM 音量（相对 TTS 的 1.0） */
const BASE_VOLUME = 0.5;
/** 大肥鱼说话时压到这么低，保证听清 */
const DUCK_VOLUME = 0.15;
/** 压低快、恢复慢，说话间隙不会一顿一顿地忽大忽小 */
const DUCK_ATTACK_S = 0.15;
const DUCK_RELEASE_S = 0.9;

/**
 * 可选：自己有授权的曲子时，放进 web/public/bgm/，并写 web/public/bgm/playlist.json：
 *   ["song-a.mp3", "song-b.mp3"]
 * 有歌单就随机轮播这些曲子；没有就用浏览器实时合成的原创 lo-fi（不涉及版权）。
 */
const PLAYLIST_URL = '/bgm/playlist.json';

async function loadPlaylist(): Promise<string[]> {
  try {
    const res = await fetch(PLAYLIST_URL, { cache: 'no-store' });
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return [];
    const list: unknown = await res.json();
    if (!Array.isArray(list)) return [];
    // 只接受 bgm 目录下的文件名，不接受路径和外链
    return list.filter((f): f is string => typeof f === 'string' && /^[\w\-. ]+\.(mp3|ogg|m4a|wav)$/i.test(f)).map((f) => `/bgm/${encodeURIComponent(f)}`);
  } catch {
    return [];
  }
}

/** 歌单播放器：随机顺序轮播，接到同一条音量总线上 */
class PlaylistPlayer {
  private readonly audio = new Audio();
  private order: string[] = [];
  private playing = false;

  constructor(ctx: AudioContext, destination: AudioNode, private readonly tracks: string[]) {
    this.audio.preload = 'auto';
    this.audio.addEventListener('ended', () => this.next());
    this.audio.addEventListener('error', () => window.setTimeout(() => this.next(), 1_000));
    ctx.createMediaElementSource(this.audio).connect(destination);
  }

  start(): void {
    if (this.playing) return;
    this.playing = true;
    if (this.audio.src) void this.audio.play().catch(() => undefined);
    else this.next();
  }

  stop(): void {
    this.playing = false;
    this.audio.pause();
  }

  private next(): void {
    if (!this.playing) return;
    if (!this.order.length) this.order = [...this.tracks].sort(() => Math.random() - 0.5);
    this.audio.src = this.order.shift()!;
    void this.audio.play().catch(() => undefined);
  }
}

interface BgmOptions {
  /** 后台「声音」开关 */
  enabled: boolean;
  /** 大肥鱼正在说话 */
  ducked: boolean;
}

/**
 * 直播间背景音乐。说话时自动压低音量（ducking），关声音时停。
 * OBS 浏览器源允许自动播放；普通浏览器要先点一下页面（和语音一样）。
 */
export function useBgm({ enabled, ducked }: BgmOptions): void {
  const ctxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const playerRef = useRef<{ start(): void; stop(): void } | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  // 建音频链路、选音源；浏览器要求用户交互后才能出声，点一下页面就恢复
  useEffect(() => {
    let disposed = false;
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = BASE_VOLUME;
    gain.connect(ctx.destination);
    ctxRef.current = ctx;
    gainRef.current = gain;

    void loadPlaylist().then((tracks) => {
      if (disposed) return;
      playerRef.current = tracks.length ? new PlaylistPlayer(ctx, gain, tracks) : new LofiEngine(ctx, gain);
      if (enabledRef.current) playerRef.current.start();
    });

    const unlock = () => void ctx.resume().catch(() => undefined);
    unlock();
    window.addEventListener('click', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      disposed = true;
      window.removeEventListener('click', unlock);
      window.removeEventListener('keydown', unlock);
      playerRef.current?.stop();
      playerRef.current = null;
      void ctx.close().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    if (enabled) player.start();
    else player.stop();
  }, [enabled]);

  useEffect(() => {
    const ctx = ctxRef.current;
    const gain = gainRef.current;
    if (!ctx || !gain) return;
    gain.gain.cancelScheduledValues(ctx.currentTime);
    gain.gain.setTargetAtTime(ducked ? DUCK_VOLUME : BASE_VOLUME, ctx.currentTime, ducked ? DUCK_ATTACK_S : DUCK_RELEASE_S);
  }, [ducked]);
}
