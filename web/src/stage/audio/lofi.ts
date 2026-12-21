/**
 * 浏览器里实时合成的原创 lo-fi 背景音乐：电钢琴和弦 + 贝斯 + 稀疏旋律 + 轻鼓。
 * 不加 lo-fi 常见的黑胶底噪：直播里听起来像电流声。
 * 不用任何音频文件，没有版权问题；和弦进行、旋律、鼓的花样每 8 小节随机换一次，不容易听腻。
 */

const BPM = 74;
const BEAT = 60 / BPM;
/** 八分音符摇摆（lo-fi 的「慵懒感」） */
const SWING = 0.16;
const LOOKAHEAD_S = 0.4;
const TICK_MS = 100;

/** 每个和弦：根音（MIDI）+ 和弦内音（相对根音的半音数） */
type Chord = { root: number; tones: number[] };
const maj7 = [0, 4, 7, 11, 14];
const min7 = [0, 3, 7, 10, 14];
const dom9 = [0, 4, 10, 14];

/** 几套常见的柔和进行，都在 C 大调附近，听起来温暖不抢戏 */
const PROGRESSIONS: Chord[][] = [
  [{ root: 53, tones: maj7 }, { root: 52, tones: min7 }, { root: 50, tones: min7 }, { root: 48, tones: maj7 }],
  [{ root: 50, tones: min7 }, { root: 55, tones: dom9 }, { root: 48, tones: maj7 }, { root: 45, tones: min7 }],
  [{ root: 45, tones: min7 }, { root: 50, tones: min7 }, { root: 55, tones: dom9 }, { root: 48, tones: maj7 }],
  [{ root: 53, tones: maj7 }, { root: 55, tones: dom9 }, { root: 52, tones: min7 }, { root: 45, tones: min7 }],
];
/** C 大调五声音阶，旋律只从这里挑，怎么组合都不难听 */
const PENTATONIC = [72, 74, 76, 79, 81, 84, 86];

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;

export class LofiEngine {
  private readonly ctx: AudioContext;
  private readonly out: GainNode;
  private readonly bus: GainNode;
  private readonly delaySend: GainNode;
  private readonly noise: AudioBuffer;
  private timer: number | undefined;
  private nextBeatTime = 0;
  private beat = 0;
  private progression = PROGRESSIONS[0]!;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(destination);

    // 整体做旧：削掉刺耳高频 + 轻压缩
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 4200;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.ratio.value = 3;
    this.bus = ctx.createGain();
    this.bus.gain.value = 0.9;
    this.bus.connect(tone).connect(comp).connect(this.out);

    // 旋律用的空间感回声
    const delay = ctx.createDelay(1);
    delay.delayTime.value = BEAT * 0.75;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.32;
    const delayTone = ctx.createBiquadFilter();
    delayTone.type = 'lowpass';
    delayTone.frequency.value = 2200;
    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0.35;
    this.delaySend.connect(delay).connect(delayTone).connect(feedback).connect(delay);
    delayTone.connect(this.bus);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.nextBeatTime = this.ctx.currentTime + 0.1;
    this.beat = 0;
    this.out.gain.cancelScheduledValues(this.ctx.currentTime);
    this.out.gain.setTargetAtTime(1, this.ctx.currentTime, 1.2);
    this.timer = window.setInterval(() => this.schedule(), TICK_MS);
  }

  stop(): void {
    if (this.timer === undefined) return;
    window.clearInterval(this.timer);
    this.timer = undefined;
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(0, now, 0.4);
  }

  private schedule(): void {
    // 页面卡顿或在后台时可能落后，直接跳到现在，别一口气补放一堆音符
    if (this.nextBeatTime < this.ctx.currentTime - 0.2) this.nextBeatTime = this.ctx.currentTime + 0.05;
    while (this.nextBeatTime < this.ctx.currentTime + LOOKAHEAD_S) {
      this.playBeat(this.beat, this.nextBeatTime);
      this.nextBeatTime += BEAT;
      this.beat += 1;
    }
  }

  /** 4/4 拍，每 4 拍一个和弦，每 32 拍（8 小节）换一套进行 */
  private playBeat(beat: number, t: number): void {
    if (beat % 32 === 0) this.progression = pick(PROGRESSIONS);
    const bar = Math.floor(beat / 4);
    const inBar = beat % 4;
    const chord = this.progression[bar % 4]!;
    const half = BEAT / 2;
    const offbeat = t + half + half * SWING;

    // 鼓：1、3 拍底鼓，2、4 拍轻拍手，八分音符踩镲
    if (inBar === 0) this.kick(t);
    if (inBar === 2) this.kick(t + (Math.random() < 0.3 ? half : 0));
    if (inBar === 1 || inBar === 3) this.snare(t);
    this.hat(t, 0.05);
    this.hat(offbeat, 0.032);

    // 和弦：小节第一拍铺开，偶尔在第三拍后半拍补一下
    if (inBar === 0) this.chord(chord, t, BEAT * 3.6);
    if (inBar === 2 && Math.random() < 0.45) this.chord(chord, offbeat, BEAT * 1.4, 0.6);

    // 贝斯：根音，偶尔走到五度
    if (inBar === 0) this.bass(chord.root - 12, t, BEAT * 1.8);
    if (inBar === 2) this.bass(chord.root - 12 + (Math.random() < 0.35 ? 7 : 0), t, BEAT * 1.6);

    // 旋律：稀疏、随机，像有人随手弹几个音
    if (Math.random() < 0.38) this.bell(pick(PENTATONIC), t + (Math.random() < 0.5 ? 0 : half + half * SWING));
  }

  private voice(type: OscillatorType, hz: number, t: number, dur: number, peak: number, attack: number, cutoff: number, dest: AudioNode = this.bus): void {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = hz;
    osc.detune.value = (Math.random() - 0.5) * 8;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(peak, t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(filter).connect(env).connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  /** 电钢琴：正弦基音 + 一点泛音，音符错开像手指拨过 */
  private chord(chord: Chord, t: number, dur: number, level = 1): void {
    chord.tones.forEach((semi, i) => {
      const hz = midiHz(chord.root + 12 + semi);
      const at = t + i * 0.018;
      this.voice('sine', hz, at, dur, 0.06 * level, 0.012, 2400);
      this.voice('triangle', hz * 2, at, dur * 0.4, 0.012 * level, 0.008, 1800);
    });
  }

  private bass(midi: number, t: number, dur: number): void {
    this.voice('sine', midiHz(midi), t, dur, 0.22, 0.02, 400);
    this.voice('triangle', midiHz(midi), t, dur * 0.6, 0.05, 0.02, 600);
  }

  private bell(midi: number, t: number): void {
    const hz = midiHz(midi);
    this.voice('sine', hz, t, 1.6, 0.05, 0.005, 3000, this.delaySend);
    this.voice('sine', hz, t, 1.6, 0.045, 0.005, 3000);
    this.voice('sine', hz * 3, t, 0.4, 0.008, 0.003, 3000);
  }

  private kick(t: number): void {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.42, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.connect(env).connect(this.bus);
    osc.start(t);
    osc.stop(t + 0.4);
  }

  private noiseHit(t: number, dur: number, peak: number, type: BiquadFilterType, freq: number, q = 0.8): void {
    const { ctx } = this;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const env = ctx.createGain();
    env.gain.setValueAtTime(peak, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(env).connect(this.bus);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  private snare(t: number): void {
    this.noiseHit(t, 0.18, 0.12, 'bandpass', 1700, 0.7);
  }

  private hat(t: number, peak: number): void {
    this.noiseHit(t, 0.045, peak * (0.7 + Math.random() * 0.6), 'highpass', 7500);
  }
}
