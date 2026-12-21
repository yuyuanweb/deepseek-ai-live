import { useCallback, useEffect, useRef } from 'react';
import type { StageClientTelemetry } from '@bcdh/shared';
import { BottomBar } from './live/BottomBar';
import { Chalkboard } from './live/Chalkboard';
import { ChatFeed } from './live/ChatFeed';
import { HostStatus } from './live/HostStatus';
import { Safe } from './live/Safe';
import { SceneBackdrop } from './live/SceneBackdrop';
import { SpeechBubble } from './live/SpeechBubble';
import { StageFrame } from './StageFrame';
import { useSpeechPlayer } from './state/useSpeechPlayer';
import { useStageConnection } from './state/useStageConnection';
import './live/live.css';

const EMPTY_SET = new Set<string>();

export function StagePage() {
  const sendTelemetryRef = useRef<(msg: StageClientTelemetry) => void>(() => undefined);
  const handleTelemetry = useCallback((msg: StageClientTelemetry) => sendTelemetryRef.current(msg), []);
  const noop = useCallback(() => undefined, []);

  const { cue, play, stop, silence, unlock } = useSpeechPlayer(handleTelemetry);
  const { state, connected, sendTelemetry } = useStageConnection({
    onSpeech: play,
    onSpeechInterrupt: stop,
    onSoundDisabled: silence,
    onReaction: noop,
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

  return (
    <StageFrame>
      <Safe name="backdrop">
        <SceneBackdrop scene={state?.scene ?? null} />
      </Safe>
      {state ? (
        <div className="live">
          <Safe name="board">
            <Chalkboard board={state.board} />
          </Safe>
          <div className="live__avatar">
            <img className="fish__sprite" src="/avatar/idle.webp" alt={state.aiName} style={{ height: 640, objectFit: 'contain' }} />
          </div>
          <Safe name="bubble">
            <SpeechBubble cue={cue} replyLine={null} />
          </Safe>
          <div className="live__right">
            <Safe name="host">
              <HostStatus stats={state.stats} mode={state.mode} connected={connected} aiName={state.aiName} />
            </Safe>
            <Safe name="chat">
              <div className="live__chat">
                <ChatFeed items={state.danmaku} focusIds={state.focusIds} answeredIds={EMPTY_SET} />
              </div>
            </Safe>
          </div>
          <Safe name="bar">
            <BottomBar showcase={state.showcase} layout={state.layout} />
          </Safe>
        </div>
      ) : (
        <div className="live__loading">正在连接直播间…</div>
      )}
    </StageFrame>
  );
}
