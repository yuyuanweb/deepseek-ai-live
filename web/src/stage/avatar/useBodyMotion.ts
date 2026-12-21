import { useEffect, useRef, type RefObject } from 'react';
import type { LevelReader } from '../state/useSpeechPlayer';
import { AvatarMeshRenderer, CANVAS_SIZE, SPRITE_BASE } from './avatar-mesh';
import { allPoseUrls, POSE_SCALE, poseUrl, TALK_POSES, type AvatarPose, type MotionKind } from './pose-config';

/** 一帧的骨骼形变参数（均以“自然站立”为 0） */
interface RigPose {
  /** 竖直离地高度（px，正值向上） */
  jumpY: number;
  /** 整体水平微移（px） */
  shiftX: number;
  /** 脊柱弯曲角（deg，脚底钉地，上半身弯曲） */
  bodyBend: number;
  /** 髋部/躯干水平重心摆动（px） */
  bodyShiftX: number;
  /** 独立头部歪头角（deg） */
  headTilt: number;
  /** 独立头部点头偏移（px，正值向上） */
  headNod: number;
  /** 伪 2.5D 转头（-1 左看，+1 右看） */
  headYaw: number;
  /** 局部胸口呼吸（-1..1） */
  breath: number;
  /** 整体挤压拉伸 */
  squashX: number;
  squashY: number;
  /** 头发/裙摆二次飘动幅度 */
  flutter: number;
  /** 可选：旋转相位（rad，0 表示不转） */
  spinPhase: number;
}

export type BodyMotion = MotionKind | 'walk';

const ZERO: RigPose = {
  jumpY: 0,
  shiftX: 0,
  bodyBend: 0,
  bodyShiftX: 0,
  headTilt: 0,
  headNod: 0,
  headYaw: 0,
  breath: 0,
  squashX: 0,
  squashY: 0,
  flutter: 0.45,
  spinPhase: 0,
};

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const sin = (t: number, period: number, phase = 0) => Math.sin((TAU * t) / period + phase);
const wave = (t: number, period: number) => 0.5 - 0.5 * Math.cos((TAU * t) / period);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * 21 套分区骨骼动作曲线。
 * 躯干和头部采用错开相位（phase lag），让头部自然跟随身体而不是整张图一起硬转。
 */
const MOTIONS: Record<BodyMotion, (t: number, local: number, facing: number) => Partial<RigPose>> = {
  breathe: (t) => {
    const b = sin(t, 3.2);
    // 待机时偶尔自然歪头、左右张望、轻移重心，打破静态循环感
    const look = Math.pow(Math.max(0, sin(t, 7.6)), 3) - Math.pow(Math.max(0, -sin(t, 9.1, 1.4)), 3);
    const shift = sin(t, 6.4);
    return {
      breath: 0.55 * b,
      bodyBend: 0.9 * shift,
      bodyShiftX: 4 * shift,
      headTilt: 2.8 * sin(t, 6.4, -0.7) + 3.2 * look,
      headNod: 2.5 * sin(t, 3.2, -0.5),
      headYaw: 0.42 * look,
      flutter: 0.45 + 0.15 * Math.abs(shift),
    };
  },
  nod: (t) => {
    const n = wave(t, 1.05);
    const s = sin(t, 2.6);
    return {
      bodyBend: 1.4 * s,
      bodyShiftX: 3.5 * s,
      headTilt: -2.2 * n + 2.4 * sin(t, 2.6, -0.6),
      headNod: -7 * n + 2.5,
      headYaw: 0.18 * sin(t, 3.8),
      breath: 0.45 * sin(t, 2.4),
      squashY: 0.012 * (1 - n),
      flutter: 0.65,
    };
  },
  explain: (t) => {
    const beat = wave(t, 1.15);
    const sway = sin(t, 2.8);
    return {
      bodyBend: -1.8 + 1.8 * sway,
      bodyShiftX: 5 * sway,
      headTilt: 3.5 * sin(t, 2.8, -0.55),
      headNod: -5.5 * beat + 3,
      headYaw: -0.22 + 0.25 * sin(t, 4.5),
      breath: 0.5 * sin(t, 2.3),
      squashY: 0.014 * beat,
      squashX: -0.008 * beat,
      flutter: 0.72,
    };
  },
  point: (t) => {
    const pulse = wave(t, 1.3);
    const lean = sin(t, 2.6);
    return {
      bodyBend: -3.2 + 1.4 * lean,
      bodyShiftX: -6 + 4 * lean,
      headTilt: 3.0 * sin(t, 2.6, -0.6),
      headNod: -4.5 * pulse + 2,
      headYaw: -0.35 + 0.18 * sin(t, 3.4),
      squashY: 0.014 * pulse,
      flutter: 0.68,
    };
  },
  wave: (t) => {
    const s = sin(t, 1.5);
    const b = Math.abs(sin(t, 1.5));
    return {
      jumpY: 5 * b,
      bodyBend: 3.2 * s,
      bodyShiftX: 8 * s,
      headTilt: 5.5 * sin(t, 1.5, -0.45),
      headNod: 4 * b,
      headYaw: 0.25 * s,
      squashY: 0.016 * b,
      squashX: -0.01 * b,
      flutter: 1.15,
    };
  },
  cheer: (t) => {
    const u = (t % 0.78) / 0.78;
    const air = u > 0.16 && u < 0.84 ? Math.sin((Math.PI * (u - 0.16)) / 0.68) : 0;
    const crouch = u <= 0.16 ? Math.sin((Math.PI * u) / 0.32) : u >= 0.84 ? Math.sin((Math.PI * (1 - u)) / 0.32) : 0;
    const side = sin(t, 1.56);
    return {
      jumpY: 44 * air,
      bodyBend: 2.8 * side,
      headTilt: 5.2 * sin(t, 1.56, -0.4),
      headNod: 6 * air - 5 * crouch,
      squashY: 0.055 * air - 0.075 * crouch,
      squashX: -0.028 * air + 0.062 * crouch,
      flutter: 1.45,
    };
  },
  heart: (t) => {
    const beat = Math.abs(Math.sin((Math.PI * t) / 0.72));
    const land = Math.pow(1 - beat, 5);
    const sway = sin(t, 1.44);
    return {
      jumpY: 11 * beat,
      bodyBend: 2.6 * sway,
      bodyShiftX: 6 * sway,
      headTilt: 6.8 * sin(t, 1.44, -0.5),
      headNod: 3 * beat - 2 * land,
      headYaw: 0.22 * sway,
      squashY: 0.024 * beat - 0.045 * land,
      squashX: 0.036 * land,
      flutter: 1.0,
    };
  },
  thumbsUp: (t) => {
    const pop = wave(t, 0.9);
    return {
      jumpY: 9 * pop,
      bodyBend: -1.5 + 1.8 * sin(t, 1.8),
      headTilt: 4.0 * sin(t, 1.8, -0.5),
      headNod: -5 * pop + 3,
      breath: 0.65 * pop,
      squashY: 0.024 * pop - 0.015 * (1 - pop),
      squashX: -0.012 * pop + 0.012 * (1 - pop),
      flutter: 0.85,
    };
  },
  shy: (t) => {
    const shiver = sin(t, 0.42);
    const sway = sin(t, 2.2);
    return {
      shiftX: 3.5 * shiver,
      bodyBend: 2.2 * sway,
      bodyShiftX: 5 * sway,
      headTilt: -4.5 + 3.2 * sin(t, 2.2, -0.6),
      headNod: -6 + 1.5 * Math.abs(shiver),
      headYaw: -0.28 * sway,
      squashY: -0.026,
      squashX: 0.02,
      flutter: 0.9,
    };
  },
  surprised: (_t, local) => {
    if (local > 1.1) {
      const s = sin(local, 0.5);
      return { headTilt: 2.5 * s, breath: 0.6 * sin(local, 1.2), flutter: 0.9 };
    }
    const u = (local % 0.52) / 0.52;
    const air = u < 0.68 ? Math.sin((Math.PI * u) / 0.68) : 0;
    const land = u >= 0.68 ? Math.sin((Math.PI * (u - 0.68)) / 0.32) : 0;
    return {
      jumpY: 34 * air,
      bodyBend: -3.2 * air,
      headTilt: 4.5 * sin(local, 0.35),
      headNod: 7 * air - 5 * land,
      squashY: 0.042 * air - 0.068 * land,
      squashX: -0.022 * air + 0.055 * land,
      flutter: 1.5,
    };
  },
  think: (t) => {
    const s = sin(t, 3.4);
    const aha = Math.pow(Math.max(0, sin(t, 4.8)), 6);
    return {
      bodyBend: 1.8 * s,
      bodyShiftX: 4.5 * s,
      headTilt: 5.5 + 3.0 * sin(t, 3.4, -0.7),
      headNod: 3 * s - 5 * aha,
      headYaw: 0.32 * sin(t, 5.2),
      breath: 0.45 * sin(t, 3.6),
      flutter: 0.5,
    };
  },
  munch: (t) => {
    const chew = wave(t, 0.46);
    const sway = sin(t, 1.84);
    return {
      bodyBend: 1.6 * sway,
      headTilt: 3.5 * sway,
      headNod: -5.5 * chew,
      squashY: -0.03 * chew,
      squashX: 0.022 * chew,
      flutter: 0.6,
    };
  },
  type: (t) => {
    const tap = wave(t, 0.28);
    const focus = sin(t, 2.4);
    return {
      bodyBend: -1.6 + 1.0 * focus,
      headTilt: 2.6 * sin(t, 2.4, -0.5),
      headNod: -3.5 * tap - 2,
      headYaw: 0.16 * sin(t, 3.1),
      squashY: -0.012 * tap,
      flutter: 0.55,
    };
  },
  doze: (t) => {
    const d = wave(t, 4.2);
    // 偶尔打盹点头再惊醒抬一下头
    const droop = Math.pow(wave(t, 5.6), 3);
    return {
      breath: 0.85 * d,
      bodyBend: -2.2 * d,
      headTilt: -4.2 * d - 4.5 * droop,
      headNod: -9 * droop - 3 * d,
      squashY: 0.018 * d - 0.02 * droop,
      squashX: -0.01 * d + 0.015 * droop,
      flutter: 0.25,
    };
  },
  // 走路只给姿态（前倾、看向前方）；起伏、重心转移和迈腿在主循环里按走过的距离驱动，脚步不打滑
  walk: (_t, _l, facing) => {
    return {
      bodyBend: -2.4 * facing,
      headYaw: 0.22 * facing,
      flutter: 1.15,
    };
  },
  groove: (t) => {
    // 听歌小摇摆：节拍弹跳 + 左右交替歪头 + 裙摆飘动
    const beat = Math.abs(Math.sin((Math.PI * t) / 0.54));
    const land = Math.pow(1 - beat, 4);
    const sway = sin(t, 1.08);
    return {
      jumpY: 10 * beat,
      bodyBend: 3.8 * sway,
      bodyShiftX: 11 * sway,
      headTilt: 7.5 * sin(t, 1.08, -0.45),
      headNod: -4.5 * land + 3 * beat,
      headYaw: 0.34 * sway,
      squashY: 0.022 * beat - 0.04 * land,
      squashX: 0.032 * land,
      flutter: 1.35,
    };
  },
  peek: (t) => {
    // 好奇探头左右张望
    const s = sin(t, 2.8);
    const lean = Math.sign(s) * Math.pow(Math.abs(s), 0.75);
    return {
      bodyBend: 5.0 * lean,
      bodyShiftX: 14 * lean,
      headTilt: 7.0 * lean,
      headNod: 3 * Math.abs(lean),
      headYaw: 0.58 * lean,
      squashY: 0.015 * Math.abs(lean),
      flutter: 0.85,
    };
  },
  stretch: (_t, local) => {
    // 伸懒腰：缓慢拉高舒展，再松弛落回
    const cycle = (local % 4.0) / 4.0;
    const reach = cycle < 0.65 ? Math.sin((Math.PI * cycle) / 0.65) : 0;
    const sigh = cycle >= 0.65 ? Math.sin((Math.PI * (cycle - 0.65)) / 0.35) : 0;
    return {
      jumpY: 8 * reach,
      bodyBend: -2.8 * reach + 1.5 * sigh,
      headTilt: 5.5 * reach * Math.sin(local * 2.2),
      headNod: 7 * reach - 5 * sigh,
      breath: 0.9 * reach - 0.4 * sigh,
      squashY: 0.068 * reach - 0.035 * sigh,
      squashX: -0.036 * reach + 0.026 * sigh,
      flutter: 0.75 + 0.5 * reach,
    };
  },
  spin: (_t, local) => {
    // 开心转圈：每 1.8s 优雅转一圈带小跳
    const u = (local % 1.8) / 1.8;
    const turn = u < 0.55 ? 0.5 - 0.5 * Math.cos((Math.PI * u) / 0.55) : 1;
    const hop = u < 0.55 ? Math.sin((Math.PI * u) / 0.55) : 0;
    return {
      jumpY: 22 * hop,
      bodyBend: 3.0 * Math.sin(u * TAU),
      headTilt: 5.0 * Math.sin(u * TAU - 0.5),
      squashY: 0.032 * hop - 0.025 * (1 - hop),
      squashX: -0.016 * hop + 0.02 * (1 - hop),
      flutter: 1.55,
      spinPhase: turn * TAU,
    };
  },
  proud: (t) => {
    // 得意小晃脑 + 挺胸
    const bounce = Math.abs(Math.sin((Math.PI * t) / 0.8));
    const sway = sin(t, 1.6);
    return {
      jumpY: 7 * bounce,
      bodyBend: -2.0 + 2.2 * sway,
      bodyShiftX: 6 * sway,
      headTilt: 5.5 * sin(t, 1.6, -0.5),
      headNod: 4.5 * bounce,
      headYaw: 0.25 * sway,
      breath: 0.7 * bounce,
      squashY: 0.025 * bounce,
      flutter: 0.95,
    };
  },
  dance: (_t, local) => {
    // 一小节 4 拍、每拍 0.5 秒，按小节轮换：左右踏步 → 扭胯摇摆 → 转圈跳 → 定点 pose，循环
    const BEAT = 0.5;
    const bar = Math.floor(local / (BEAT * 4)) % 4;
    const b = (local % (BEAT * 4)) / BEAT; // 小节内第几拍（0..4）
    const beat = b % 1;
    const bounce = Math.sin(Math.PI * beat);
    const land = Math.pow(1 - bounce, 4);
    const side = Math.floor(b) % 2 === 0 ? 1 : -1;
    if (bar === 0) {
      // 左右踏步：每拍跳到一边，落地挤压
      // 从上一拍那边跳到这一边，首尾两拍收到中间，和前后小节接得上
      const env = Math.min(1, b * 2, (4 - b) * 2);
      const step = env * side * -Math.cos(Math.PI * Math.min(1, beat * 1.6));
      return {
        jumpY: 16 * bounce,
        shiftX: 26 * step,
        bodyBend: 5 * step,
        headTilt: 9 * step,
        headNod: 5 * bounce - 4 * land,
        headYaw: 0.4 * step,
        squashY: 0.035 * bounce - 0.06 * land,
        squashX: -0.02 * bounce + 0.05 * land,
        flutter: 1.5,
      };
    }
    if (bar === 1) {
      // 扭胯摇摆：身体大幅左右甩，头反向跟
      const sway = Math.sin((Math.PI * b) / 1);
      return {
        jumpY: 8 * Math.abs(sway),
        bodyBend: 7 * sway,
        bodyShiftX: 18 * sway,
        headTilt: -8 * sway,
        headNod: 4 * Math.abs(sway),
        headYaw: -0.45 * sway,
        squashY: 0.02 * Math.abs(sway),
        flutter: 1.45,
      };
    }
    if (bar === 2) {
      // 两拍蓄力下蹲，两拍转一整圈带大跳
      if (b < 2) {
        const dip = Math.sin((Math.PI * b) / 2);
        return { jumpY: -4 * dip, bodyBend: -3 * dip, headNod: -6 * dip, squashY: -0.06 * dip, squashX: 0.045 * dip, flutter: 0.9 };
      }
      const u = (b - 2) / 2;
      const hop = Math.sin(Math.PI * u);
      return {
        jumpY: 48 * hop,
        headNod: 6 * hop,
        squashY: 0.06 * hop,
        squashX: -0.03 * hop,
        flutter: 1.7,
        spinPhase: (0.5 - 0.5 * Math.cos(Math.PI * u)) * TAU,
      };
    }
    // 定点 pose：两拍歪头定住，后两拍松开、小碎步颠，结束时回到中间接下一轮
    const hold = b < 2 ? Math.min(1, b * 3) : Math.max(0, 1 - (b - 2) * 2);
    const env = b < 2 ? 0 : Math.min(1, (b - 2) * 2, (4 - b) * 2);
    const tap = Math.abs(Math.sin(Math.PI * b * 2)) * env;
    return {
      jumpY: 6 * hold + 9 * tap,
      bodyBend: -4 * hold,
      bodyShiftX: 6 * side * env,
      headTilt: 11 * hold + 5 * side * env,
      headNod: 4 * hold + 3 * tap,
      headYaw: 0.3 * hold,
      breath: 0.8 * hold,
      squashY: 0.03 * hold + 0.02 * tap,
      flutter: 1.0 + 0.2 * env,
    };
  },
  fidget: (t) => {
    // 害羞/无聊的小踱步摇晃
    const s = sin(t, 1.9);
    const tap = Math.pow(Math.abs(sin(t, 0.95)), 3);
    return {
      bodyBend: 2.5 * s,
      bodyShiftX: 8 * s,
      headTilt: -4.0 * sin(t, 1.9, -0.6),
      headNod: -3.5 - 2.5 * tap,
      headYaw: -0.32 * s,
      squashY: -0.018 * tap,
      squashX: 0.014 * tap,
      flutter: 0.75,
    };
  },
};

/** 动作切换时的混合时间常数（秒） */
const BLEND_TAU = 0.16;
/** 换姿势交叉淡化时长（秒） */
const CROSSFADE_SEC = 0.22;
/** 侧身走路的帧：左脚在前 → 交错 → 右脚在前 → 交错（立绘朝右，往左走时镜像） */
const WALK_FRAMES = ['/avatar/walk-a.webp', '/avatar/walk-pass.webp', '/avatar/walk-b.webp', '/avatar/walk-pass.webp'];
/** 侧身走路帧的张嘴版（说话时用来对口型） */
const walkTalkUrl = (url: string) => url.replace(/\.webp$/, '-talk.webp');
/** 迈步幅度超过这个值才转成侧身，刚起步/快停下时保持正面，避免一挪一挪地来回转身 */
const SIDE_WALK_ON = 0.55;
const SIDE_WALK_OFF = 0.3;
/** 正面和侧身之间转身的淡入淡出时长 */
const TURN_SEC = 0.16;
/** 走多远（画布像素）完成一个步态周期，左右各一步：越小步子越碎 */
const GAIT_CYCLE_PX = 105;
/** 没有音频时的模拟口型周期 */
const FAKE_LIP_PERIOD_MS = 170;

export interface MotionInput {
  motion: BodyMotion;
  pose: AvatarPose;
  facing: 1 | -1;
  wanderTargetX: number;
  speaking: boolean;
  readLevel: LevelReader;
  container: RefObject<HTMLDivElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  shadow: RefObject<HTMLDivElement | null>;
  onFallback?: () => void;
}

/**
 * 逐帧骨骼形变 + 二次物理惯性 + WebGL 网格渲染引擎。
 * 统一在同一帧驱动：水平溜达（带真实速度供头发/裙摆拖尾）、动作混合、
 * 头部弹簧惯性、语音口型与点头联动、姿势交叉淡化以及脚底阴影。
 */
export function useBodyMotion(input: MotionInput): void {
  const latest = useRef(input);
  latest.current = input;

  useEffect(() => {
    const canvas = latest.current.canvas.current;
    if (!canvas) return;

    const renderer = AvatarMeshRenderer.create(canvas);
    if (!renderer) {
      latest.current.onFallback?.();
      return;
    }
    renderer.resize(CANVAS_SIZE);
    renderer.preload([...allPoseUrls(), ...WALK_FRAMES, ...WALK_FRAMES.map(walkTalkUrl)]);

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const amp = reduced ? 0.35 : 1;

    const weights = new Map<BodyMotion, number>([[latest.current.motion, 1]]);
    const startedAt = new Map<BodyMotion, number>();
    let lastMotion: BodyMotion | null = null;

    let currentPose: AvatarPose = latest.current.pose;
    let prevPoseUrl: string | null = null;
    let crossfade = 1;
    let poseScale = POSE_SCALE[currentPose] ?? 1;

    // 弹簧状态：姿势切换挤压、转身、水平溜达、头部惯性滞后、呆毛垂直弹跳
    let squash = 0;
    let squashVel = 0;
    let flip = latest.current.facing as number;
    let flipVel = 0;
    let posX = latest.current.wanderTargetX;
    let publishedX = Number.POSITIVE_INFINITY;
    let velX = 0;
    let headLagX = 0;
    let headLagVel = 0;
    let prevTargetHeadX = 0;
    let headBounce = 0;
    let headBounceVel = 0;
    let prevJumpY = 0;
    let mouthMix = 0;
    // 迈步：相位按走过的距离推进（一个完整步态周期 = 左右各迈一步）
    let legPhase = 0;
    let legAmt = 0;
    // 侧身走路：正在用侧身帧画、上一帧画的是哪张图（转身时淡入淡出用）
    let sideWalk = false;
    let lastUrl: string | null = null;
    let turnFade = 1;
    let turnFromUrl: string | null = null;
    let smoothVoice = 0;

    let prevMs = performance.now();
    let frame = 0;

    const loop = (nowMs: number) => {
      const dt = Math.min((nowMs - prevMs) / 1000, 0.05);
      prevMs = nowMs;
      const t = nowMs / 1000;

      const { motion, pose, facing, wanderTargetX, speaking, readLevel, container, shadow } = latest.current;

      // 1. 姿势切换：触发交叉淡化 + 欠阻尼挤压回弹
      if (pose !== currentPose) {
        prevPoseUrl = poseUrl(currentPose, false);
        currentPose = pose;
        crossfade = 0;
        squashVel -= 1.45;
      }
      if (crossfade < 1) {
        crossfade = Math.min(1, crossfade + dt / CROSSFADE_SEC);
      }
      const targetScale = POSE_SCALE[currentPose] ?? 1;
      poseScale += (targetScale - poseScale) * (1 - Math.exp(-dt / 0.14));

      // 2. 动作权重平滑混合
      if (motion !== lastMotion) {
        lastMotion = motion;
        startedAt.set(motion, t);
        if (!weights.has(motion)) weights.set(motion, 0);
      }
      const k = 1 - Math.exp(-dt / BLEND_TAU);
      let total = 0;
      for (const [m, w] of weights) {
        const next = w + ((m === motion ? 1 : 0) - w) * k;
        if (next < 0.002 && m !== motion) weights.delete(m);
        else {
          weights.set(m, next);
          total += next;
        }
      }

      const out: RigPose = { ...ZERO, flutter: 0 };
      for (const [m, w] of weights) {
        const p = MOTIONS[m](t, t - (startedAt.get(m) ?? t), facing);
        const wn = w / total;
        out.jumpY += (p.jumpY ?? 0) * wn;
        out.shiftX += (p.shiftX ?? 0) * wn;
        out.bodyBend += (p.bodyBend ?? 0) * wn;
        out.bodyShiftX += (p.bodyShiftX ?? 0) * wn;
        out.headTilt += (p.headTilt ?? 0) * wn;
        out.headNod += (p.headNod ?? 0) * wn;
        out.headYaw += (p.headYaw ?? 0) * wn;
        out.breath += (p.breath ?? 0) * wn;
        out.squashX += (p.squashX ?? 0) * wn;
        out.squashY += (p.squashY ?? 0) * wn;
        out.flutter += (p.flutter ?? 0.45) * wn;
        out.spinPhase += (p.spinPhase ?? 0) * wn;
      }

      // 常驻底层轻呼吸，避免任何时刻完全僵硬
      const baseBreath = sin(t, 3.6);
      out.breath += 0.35 * baseBreath;

      // 3. 实时语音音量驱动平滑口型 + 说话微点头
      const canTalk = speaking && TALK_POSES.has(currentPose);
      let targetMouth = 0;
      let voiceEnergy = 0;
      if (canTalk) {
        const level = readLevel();
        if (level === null) {
          const fake = 0.5 + 0.5 * Math.sin(nowMs / FAKE_LIP_PERIOD_MS) * Math.cos(nowMs / (FAKE_LIP_PERIOD_MS * 0.43));
          targetMouth = fake > 0.42 ? 1 : 0;
          voiceEnergy = fake * 0.55;
        } else {
          voiceEnergy = clamp((level - 0.06) / 0.28, 0, 1);
          targetMouth = clamp((level - 0.09) / 0.12, 0, 1);
        }
      }
      mouthMix += (targetMouth - mouthMix) * (1 - Math.exp(-dt / 0.045));
      smoothVoice += (voiceEnergy - smoothVoice) * (1 - Math.exp(-dt / 0.09));
      out.headNod += smoothVoice * 4.5 * amp;
      out.breath += smoothVoice * 0.35;

      // 4. 水平溜达：平滑二阶阻尼追踪目标位置，输出真实 velX 驱动头发/裙摆拖尾
      const dx = wanderTargetX - posX;
      const desiredVel = clamp(dx * 2.4, -155, 155);
      velX += (desiredVel - velX) * (1 - Math.exp(-dt / 0.16));
      if (Math.abs(dx) < 0.4 && Math.abs(velX) < 1) {
        posX = wanderTargetX;
        velX = 0;
      } else {
        posX += velX * dt;
      }
      const normVelX = clamp(velX / 150, -1, 1);

      // 4b. 步态：每走 GAIT_CYCLE_PX 迈完左右两步；幅度随速度和「走路」动作权重变化，停下时腿自然收回
      const speed = Math.abs(velX);
      legPhase = (legPhase + (speed * dt * TAU) / GAIT_CYCLE_PX) % TAU;
      const walkWeight = (weights.get('walk') ?? 0) / Math.max(total, 1e-6);
      const targetLegAmt = clamp(speed / 70, 0, 1) * walkWeight;
      legAmt += (targetLegAmt - legAmt) * (1 - Math.exp(-dt / 0.12));
      if (legAmt > 0.001) {
        const stepBob = 0.5 - 0.5 * Math.cos(2 * legPhase); // 每迈一步起伏一次
        const sway = Math.sin(legPhase); // 重心在两脚之间左右转移
        out.jumpY += 5 * stepBob * legAmt;
        out.squashY += (0.012 * stepBob - 0.01) * legAmt;
        out.bodyShiftX += 4 * sway * legAmt;
        out.bodyBend += 1.6 * sway * legAmt;
        out.headTilt += -2.4 * Math.sin(legPhase - 0.5) * legAmt;
        out.headNod += 2 * stepBob * legAmt;
      }

      // 5. 换姿势挤压回弹弹簧
      squashVel += (-300 * squash - 15 * squashVel) * dt;
      squash += squashVel * dt;
      out.squashY += squash;
      out.squashX -= squash * 0.58;

      // 6. 转身弹簧 + 可选 360° 转圈
      flipVel += (220 * (facing - flip) - 26 * flipVel) * dt;
      flip += flipVel * dt;
      const rawFlip = out.spinPhase > 0.001 ? flip * Math.cos(out.spinPhase) : flip;
      const safeFlip = Math.sign(rawFlip || 1) * Math.max(Math.abs(rawFlip), 0.16);

      // 7. 头部水平惯性滞后 + 头顶呆毛弹跳（真实二次物理）
      const targetHeadX = out.bodyShiftX / SPRITE_BASE + normVelX * 0.04;
      const headAccX = (targetHeadX - prevTargetHeadX) / Math.max(dt, 0.008);
      prevTargetHeadX = targetHeadX;
      headLagVel += (-120 * headLagX - 11 * headLagVel - clamp(headAccX * 0.25, -1.8, 1.8)) * dt;
      headLagX = clamp(headLagX + headLagVel * dt, -0.045, 0.045);

      const jumpVel = (out.jumpY - prevJumpY) / Math.max(dt, 0.008);
      prevJumpY = out.jumpY;
      headBounceVel += (-180 * headBounce - 12 * headBounceVel - clamp(jumpVel / SPRITE_BASE, -2.5, 2.5) * 0.16) * dt;
      headBounce = clamp(headBounce + headBounceVel * dt, -0.035, 0.035);

      // 8. 应用外层水平位置与脚底阴影联动
      if (container.current) {
        container.current.style.transform = `translate3d(${posX.toFixed(2)}px, 0, 0)`;
        // 把实时位置交给舞台，说话气泡跟着她走
        if (Math.abs(posX - publishedX) >= 0.5) {
          publishedX = posX;
          container.current.closest<HTMLElement>('.live')?.style.setProperty('--avatar-x', `${posX.toFixed(1)}px`);
        }
      }
      if (shadow.current) {
        const lift = clamp(out.jumpY * amp, 0, 60) / 60;
        const sx = 1 - lift * 0.34 + out.squashX * amp;
        const shX = (out.shiftX + out.bodyShiftX * 0.45) * amp;
        shadow.current.style.transform = `translate3d(${shX.toFixed(1)}px, 0, 0) scale(${sx.toFixed(3)})`;
        shadow.current.style.opacity = String(1 - lift * 0.48);
      }

      // 9. GPU 网格形变渲染
      // 侧身走路：走起来以后换成侧身帧，按走过的距离逐帧切换；帧没加载好就继续用正面迈腿
      const sideReady = WALK_FRAMES.every((u) => renderer.isReady(u));
      const wantSide = sideReady && legAmt > (sideWalk ? SIDE_WALK_OFF : SIDE_WALK_ON);
      const frontUrl = poseUrl(currentPose, false);
      const curUrl = wantSide ? WALK_FRAMES[Math.floor((legPhase / TAU) * WALK_FRAMES.length) % WALK_FRAMES.length]! : frontUrl;
      // 正面 ↔ 侧身切换时做一次快速淡入淡出（像转身）；侧身帧之间直接切，不糊
      if (wantSide !== sideWalk) {
        sideWalk = wantSide;
        // 方便在开发者工具里看她现在是正面还是侧身
        if (container.current) container.current.dataset.view = wantSide ? 'side' : 'front';
        turnFromUrl = lastUrl;
        turnFade = 0;
      }
      turnFade = Math.min(1, turnFade + dt / TURN_SEC);
      lastUrl = curUrl;
      // 侧身边走边说：用对应走路帧的张嘴版；张嘴版没加载好就不动嘴
      const sideTalk = sideWalk ? walkTalkUrl(curUrl) : null;
      const curTalkUrl = sideTalk ? (renderer.isReady(sideTalk) ? sideTalk : curUrl) : TALK_POSES.has(currentPose) ? poseUrl(currentPose, true) : curUrl;
      const fadeFrom = turnFade < 1 ? turnFromUrl : crossfade < 1 ? prevPoseUrl : null;
      const fadeMix = turnFade < 1 ? turnFade * turnFade * (3 - 2 * turnFade) : crossfade * crossfade * (3 - 2 * crossfade);

      renderer.render(curUrl, curTalkUrl, fadeFrom, {
        time: t,
        poseScale,
        jumpY: (out.jumpY * amp) / SPRITE_BASE,
        shiftX: (out.shiftX * amp) / SPRITE_BASE,
        bodyBend: out.bodyBend * amp * DEG,
        bodyShiftX: (out.bodyShiftX * amp) / SPRITE_BASE,
        headTilt: out.headTilt * amp * DEG,
        headNod: (out.headNod * amp) / SPRITE_BASE,
        headLagX: headLagX * amp,
        // 侧身帧本身就转过去了，不再做伪 3D 转头
        headYaw: sideWalk ? 0 : clamp(out.headYaw * amp, -1, 1),
        headBounce: headBounce * amp,
        breath: out.breath * amp * 0.055,
        squashX: out.squashX * amp,
        squashY: out.squashY * amp,
        flutter: out.flutter * amp,
        velX: normVelX * amp * safeFlip,
        flipX: safeFlip,
        mouthMix,
        crossfade: fadeFrom ? fadeMix : 1,
        legPhase,
        legAmt: sideWalk ? 0 : legAmt * amp,
      });

      frame = requestAnimationFrame(loop);
    };

    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      renderer.destroy();
    };
  }, []);
}
