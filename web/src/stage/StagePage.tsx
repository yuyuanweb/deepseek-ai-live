import { useCallback, useState } from 'react';
import { estimateSpeechMs, type SpeechView } from '@bcdh/shared';
import { BottomBar } from './live/BottomBar';
import { Chalkboard } from './live/Chalkboard';
import { ChatFeed } from './live/ChatFeed';
import { HostStatus } from './live/HostStatus';
import { Safe } from './live/Safe';
import { SceneBackdrop } from './live/SceneBackdrop';
import { SpeechBubble } from './live/SpeechBubble';
import { StageFrame } from './StageFrame';
import { useStageConnection, type SpeechCue } from './state/useStageConnection';
import './live/live.css';

const EMPTY_SET = new Set<string>();

export function StagePage() {
  const [cue, setCue] = useState<SpeechCue | null>(null);
  const onSpeech = useCallback((speech: SpeechView) => {
    setCue({ speech, durationMs: speech.durationMs || estimateSpeechMs(speech.text), startedAt: Date.now() });
  }, []);
  const onSpeechInterrupt = useCallback(() => setCue(null), []);
  const noop = useCallback(() => undefined, []);

  const { state, connected } = useStageConnection({
    onSpeech,
    onSpeechInterrupt,
    onSoundDisabled: noop,
    onReaction: noop,
  });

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
