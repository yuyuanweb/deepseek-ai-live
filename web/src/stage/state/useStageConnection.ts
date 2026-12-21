import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { AudioClip, AvatarReaction, SpeechView, StageClientTelemetry, StageEvent } from '@bcdh/shared';
import { stageReducer } from './stage-reducer';

export interface SpeechCue {
  speech: SpeechView;
  durationMs: number;
  /** 本地收到的时间，用于计算台词是否还在播 */
  startedAt: number;
}

interface StageHandlers {
  onSpeech: (speech: SpeechView, audio: AudioClip | null) => void;
  onSpeechInterrupt: () => void;
  onSoundDisabled: () => void;
  onReaction: (reaction: AvatarReaction) => void;
}

const RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 8_000;

function stageSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/ws/stage`;
}

/** 连接服务端画面通道。断线会一直重连；解析失败不能把整页状态清掉 */
export function useStageConnection(handlers: StageHandlers) {
  const [state, dispatch] = useReducer(stageReducer, null);
  const [connected, setConnected] = useState(false);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const socketRef = useRef<WebSocket | null>(null);

  const sendTelemetry = useCallback((msg: StageClientTelemetry) => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let disposed = false;
    let delay = RECONNECT_DELAY_MS;
    let hasConnectedOnce = false;
    let disconnectedAt = 0;
    let reconnectAttempts = 0;

    const connect = () => {
      if (disposed) return;
      socket = new WebSocket(stageSocketUrl());
      socketRef.current = socket;
      socket.onopen = () => {
        delay = RECONNECT_DELAY_MS;
        setConnected(true);
        if (hasConnectedOnce && disconnectedAt > 0) {
          const payload: StageClientTelemetry = {
            type: 'telemetry',
            kind: 'ws_reconnected',
            attempts: Math.max(1, reconnectAttempts),
            downtimeMs: Math.max(0, Date.now() - disconnectedAt),
          };
          try {
            socket?.send(JSON.stringify(payload));
          } catch {
            // ignore
          }
        }
        hasConnectedOnce = true;
        disconnectedAt = 0;
        reconnectAttempts = 0;
      };
      socket.onmessage = (e) => {
        try {
          const event = JSON.parse(e.data as string) as StageEvent;
          if (event.type === 'ping') return;
          if (event.type === 'reaction') {
            handlersRef.current.onReaction(event.reaction);
            return;
          }
          dispatch(event);
          if ((event.type === 'sound' && !event.enabled) || (event.type === 'snapshot' && event.snapshot.soundEnabled === false)) {
            handlersRef.current.onSoundDisabled();
          }
          if (event.type === 'speech') handlersRef.current.onSpeech(event.speech, event.audio);
          if (event.type === 'speech_interrupt') handlersRef.current.onSpeechInterrupt();
        } catch {
          // 单帧坏了不能拆整条连接
        }
      };
      socket.onerror = () => undefined;
      socket.onclose = () => {
        setConnected(false);
        if (disposed) return;
        if (hasConnectedOnce) {
          if (!disconnectedAt) disconnectedAt = Date.now();
          reconnectAttempts += 1;
        }
        retryTimer = window.setTimeout(() => {
          delay = Math.min(delay * 2, MAX_RECONNECT_DELAY_MS);
          connect();
        }, delay);
      };
    };

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      socket?.close();
      socketRef.current = null;
    };
  }, []);

  return { state, connected, sendTelemetry };
}
