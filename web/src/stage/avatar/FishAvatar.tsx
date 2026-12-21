import { useCallback, useRef, useState } from 'react';
import type { LevelReader } from '../state/useSpeechPlayer';
import { AvatarEffect } from './AvatarEffect';
import { CANVAS_SIZE } from './avatar-mesh';
import { ACTION_STYLES, IDLE_STYLE, NO_FLIP_POSES, POSE_SCALE, poseUrl, TALK_POSES, type AvatarPose } from './pose-config';

/** 走路时允许保留的姿势（普通站姿、讲解），其余手势姿势走路时先换成站姿 */
const WALK_POSES: ReadonlySet<AvatarPose> = new Set(['idle', 'explain']);
import type { AvatarDirection } from './useAvatarDirector';
import { useBodyMotion } from './useBodyMotion';
import { useLipSync } from './useLipSync';
import { useWander, type WanderBounds } from './useWander';
import './avatar.css';

interface FishAvatarProps {
  direction: AvatarDirection;
  speaking: boolean;
  readLevel: LevelReader;
  /** 当前允许活动的水平范围（相对默认站位）；不传就在原地附近小范围溜达 */
  wanderBounds?: WanderBounds;
}

/** 大肥鱼：WebGL 网格骨骼形变 + 二次物理飘动 + 头顶特效 + 平滑口型 + 溜达 */
const DEFAULT_BOUNDS: WanderBounds = { min: -110, max: 110 };

export function FishAvatar({ direction, speaking, readLevel, wanderBounds = DEFAULT_BOUNDS }: FishAvatarProps) {
  const [fallback, setFallback] = useState(false);
  const style = direction.action ? ACTION_STYLES[direction.action] : IDLE_STYLE;
  const effect = direction.effect ?? style.effect;
  const wander = useWander(direction.roaming, wanderBounds);
  // 走路时只用能朝向前进方向的站姿：指向黑板之类的手势立绘不能镜像，走起来会像倒着走
  const pose = wander.walking && !WALK_POSES.has(style.pose) ? 'idle' : style.pose;
  const flipped = wander.facing === 'left' && !NO_FLIP_POSES.has(pose);
  const motion = wander.walking ? 'walk' : (direction.motion ?? style.motion);

  // 仅在 WebGL 不可用降级到 <img> 时启用离散口型
  const fallbackLipSync = fallback && speaking && TALK_POSES.has(pose);
  const mouthOpen = useLipSync(fallbackLipSync, readLevel);

  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const onFallback = useCallback(() => setFallback(true), []);

  useBodyMotion({
    motion,
    pose: pose,
    facing: flipped ? -1 : 1,
    wanderTargetX: wander.x,
    speaking,
    readLevel,
    container,
    canvas,
    shadow,
    onFallback,
  });

  return (
    <div ref={container} className="fish">
      {direction.caption && (
        <div className="fish__caption" key={direction.caption}>
          {direction.caption}
        </div>
      )}
      <AvatarEffect key={effect} kind={effect} />
      <div className="fish__body">
        {fallback ? (
          <img
            key={pose}
            className="fish__sprite"
            src={poseUrl(pose, fallbackLipSync && mouthOpen)}
            alt=""
            draggable={false}
            style={{ scale: `${flipped ? -1 : 1} 1`, height: `${(POSE_SCALE[pose] ?? 1) * 100}%` }}
          />
        ) : (
          <canvas ref={canvas} className="fish__canvas" style={{ width: CANVAS_SIZE, height: CANVAS_SIZE }} aria-hidden />
        )}
      </div>
      <div ref={shadow} className="fish__shadow" />
    </div>
  );
}
