import { useCallback, useEffect, useRef, useState } from 'react';
import type { DanmakuItem, StageClientTelemetry } from '@bcdh/shared';
import { useBgm } from './audio/useBgm';
import { FishAvatar } from './avatar/FishAvatar';
import type { WanderBounds } from './avatar/useWander';
import { useAvatarDirector } from './avatar/useAvatarDirector';
import { useReaction } from './avatar/useReaction';
import { BottomBar } from './live/BottomBar';
import { Chalkboard, type WorkHealthReport } from './live/Chalkboard';
import { ChatFeed } from './live/ChatFeed';
import { HostStatus } from './live/HostStatus';
import { Safe } from './live/Safe';
import { SceneBackdrop } from './live/SceneBackdrop';
import { SideCard } from './live/SideCard';
import { SpeechBubble } from './live/SpeechBubble';
import { StageFrame } from './StageFrame';
import { useCueActive } from './state/useCueActive';
import { useSpeechPlayer } from './state/useSpeechPlayer';
import { useStageConnection } from './state/useStageConnection';
import './live/live.css';

/**
 * 大肥鱼的活动范围（相对默认站位 x≈1280 的水平偏移，画布 1920 宽）。
 * 12-08 起弹幕在右侧信息卡下面、黑板放大到 980 宽，她站在两者中间：
 * - 黑板上有讲解或作品：只在黑板和右侧弹幕之间活动，不挡内容
 * - 黑板空着：可以走到黑板前面，但不走进右侧弹幕栏
 */
const WANDER_BUSY_BOARD: WanderBounds = { min: -90, max: 90 };
const WANDER_FREE: WanderBounds = { min: -860, max: 90 };

const EMPTY: string[] = [];

/** 回答过的弹幕：高亮过、然后高亮撤掉的那些，弹幕区打 ✓，观众知道自己被回了 */
function useAnsweredIds(focusIds: string[]): Set<string> {
  const [answered, setAnswered] = useState<Set<string>>(() => new Set());
  const prev = useRef<string[]>([]);
  useEffect(() => {
    const done = prev.current.filter((id) => !focusIds.includes(id));
    prev.current = focusIds;
    if (!done.length) return;
    setAnswered((old) => {
      const next = new Set(old);
      done.forEach((id) => next.add(id));
      // 只留最近的，弹幕列表本来也只保留几十条
      return next.size > 200 ? new Set([...next].slice(-100)) : next;
    });
  }, [focusIds]);
  return answered;
}

/** 气泡顶上的「回复 @谁：原话」：只在这句话确实是回正在高亮的那几条弹幕时显示 */
function replyLineOf(danmaku: DanmakuItem[], focusIds: string[], replyTo: string[]): { userName: string; text: string; more: number } | null {
  if (!focusIds.length || !replyTo.length) return null;
  const hits = danmaku.filter((d) => focusIds.includes(d.id) && d.kind === 'danmaku' && replyTo.includes(d.userName));
  const first = hits[hits.length - 1];
  if (!first) return null;
  const users = new Set(hits.map((d) => d.userName));
  return { userName: first.userName, text: first.text, more: users.size - 1 };
}

export function StagePage() {
  const sendTelemetryRef = useRef<(msg: StageClientTelemetry) => void>(() => undefined);
  const handleTelemetry = useCallback((msg: StageClientTelemetry) => sendTelemetryRef.current(msg), []);
  const onRenderError = useCallback(
    (component: string, error: string) => sendTelemetryRef.current({ type: 'telemetry', kind: 'render_error', component, error }),
    [],
  );
  const onWorkHealth = useCallback(
    (msg: WorkHealthReport) => sendTelemetryRef.current({ type: 'telemetry', kind: 'work_health', ...msg }),
    [],
  );
  const { cue, play, stop, silence, unlock, readLevel } = useSpeechPlayer(handleTelemetry);
  const { reaction, push: pushReaction } = useReaction();
  const { state, connected, sendTelemetry } = useStageConnection({
    onSpeech: play,
    onSpeechInterrupt: stop,
    onSoundDisabled: silence,
    onReaction: pushReaction,
  });
  sendTelemetryRef.current = sendTelemetry;
  useEffect(() => {
    window.addEventListener('click', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('click', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [unlock]);
  const speaking = useCueActive(cue);
  // 背景音乐：后台关声音时停，说话时自动压低
  useBgm({ enabled: Boolean(state) && state?.soundEnabled !== false, ducked: speaking });
  const resting = connected && state?.mode === 'resting';
  const boardBusy = Boolean(state?.board || state?.code);
  const wanderBounds = boardBusy ? WANDER_BUSY_BOARD : WANDER_FREE;
  const focusIds = state?.focusIds ?? EMPTY;
  const answeredIds = useAnsweredIds(focusIds);
  const replyLine = replyLineOf(state?.danmaku ?? [], focusIds, speaking && cue ? cue.speech.replyTo : EMPTY);
  const direction = useAvatarDirector({
    status: state?.avatar ?? 'idle',
    resting,
    speechAction: speaking && cue ? cue.speech.action : null,
    reaction,
  });

  return (
    <StageFrame>
      <Safe name="backdrop" onError={onRenderError}>
        <SceneBackdrop scene={state?.scene ?? null} />
      </Safe>
      {state ? (
        <div className="live">
          <Safe name="board" onError={onRenderError}>
            <Chalkboard board={state.board} code={state.code} onWorkHealth={onWorkHealth} />
          </Safe>
          <div className="live__avatar">
            <Safe name="avatar" onError={onRenderError}>
              <FishAvatar direction={direction} speaking={speaking} readLevel={readLevel} wanderBounds={wanderBounds} />
            </Safe>
          </div>
          <Safe name="bubble" onError={onRenderError}>
            <SpeechBubble cue={cue} replyLine={replyLine} />
          </Safe>
          <div className="live__right">
            <Safe name="host" onError={onRenderError}>
              <HostStatus stats={state.stats} mode={state.mode} connected={connected} aiName={state.aiName} />
            </Safe>
            {state.layout.side === 'status' && (
              <Safe name="side" onError={onRenderError}>
                <SideCard layout={state.layout} />
              </Safe>
            )}
            <Safe name="chat" onError={onRenderError}>
              <div className="live__chat">
                <ChatFeed items={state.danmaku} focusIds={state.focusIds} answeredIds={answeredIds} />
              </div>
            </Safe>
          </div>
          <Safe name="bar" onError={onRenderError}>
            <BottomBar showcase={state.showcase} layout={state.layout} />
          </Safe>
          {resting && (
            <div className="live__rest">
              <div>{state.aiName}去吃白米饭了，稍后回来～</div>
            </div>
          )}
        </div>
      ) : (
        <div className="live__loading">正在连接直播间…</div>
      )}
    </StageFrame>
  );
}
