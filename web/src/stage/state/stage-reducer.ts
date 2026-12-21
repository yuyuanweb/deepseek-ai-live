import type { StageEvent, StageSnapshot } from '@bcdh/shared';

const MAX_DANMAKU = 30;

/** 把服务端推送的增量事件合并到本地画面状态。reaction 是瞬时事件，不进状态 */
export function stageReducer(state: StageSnapshot | null, event: StageEvent): StageSnapshot | null {
  if (event.type === 'snapshot') return event.snapshot;
  if (!state) return state;

  switch (event.type) {
    case 'danmaku':
      return { ...state, danmaku: [...state.danmaku, event.item].slice(-MAX_DANMAKU) };
    case 'focus':
      return { ...state, focusIds: event.ids };
    case 'avatar':
      return { ...state, avatar: event.status };
    case 'mode':
      return { ...state, mode: event.mode };
    case 'sound':
      return { ...state, soundEnabled: event.enabled };
    case 'speech':
      return { ...state, speech: event.speech };
    case 'speech_interrupt':
      return { ...state, speech: null };
    case 'board':
      return { ...state, board: event.board };
    case 'code':
      return { ...state, code: event.code };
    case 'scene':
      return { ...state, scene: event.scene };
    case 'stats':
      return { ...state, stats: event.stats };
    case 'layout':
      return { ...state, layout: event.layout };
    default:
      return state;
  }
}
