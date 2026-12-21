import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type {
  AudioClip,
  AvatarReaction,
  AvatarStatus,
  CodePreview,
  DanmakuItem,
  HostStats,
  LessonBoard,
  ResourceView,
  SceneView,
  SpeechView,
  StageEvent,
  StageLayout,
  StageMode,
  StageSnapshot,
} from '@bcdh/shared';
import type { LiveLog } from '../core/live-log';
import { SlidingWindowLimiter } from '../core/rate-limiter';
import { resolveResources } from '../knowledge/catalog';

const MAX_DANMAKU = 30;
const MAX_BUFFERED_BYTES = 512_000;
const MAX_CLIENTS = 50;
const PING_INTERVAL_MS = 15_000;
const MAX_TELEMETRY_BYTES = 2_048;

const TelemetrySchema = z.discriminatedUnion('kind', [
  z.object({
    type: z.literal('telemetry'),
    kind: z.literal('autoplay_blocked'),
    speechId: z.string().max(64),
    error: z.string().max(200),
  }),
  z.object({
    type: z.literal('telemetry'),
    kind: z.literal('audio_error'),
    speechId: z.string().max(64),
    error: z.string().max(200),
  }),
  z.object({
    type: z.literal('telemetry'),
    kind: z.literal('render_error'),
    component: z.string().max(64),
    error: z.string().max(200),
  }),
  z.object({
    type: z.literal('telemetry'),
    kind: z.literal('work_health'),
    workId: z.string().regex(/^[0-9a-f]{8}$/),
    status: z.enum(['ok', 'error', 'blank']),
    errors: z.number().int().min(0).max(10_000),
    error: z.string().max(200),
  }),
  z.object({
    type: z.literal('telemetry'),
    kind: z.literal('ws_reconnected'),
    attempts: z.number().int().min(1).max(10_000),
    downtimeMs: z.number().min(0).max(86_400_000),
  }),
]);

/**
 * 直播画面状态中心：维护当前画面状态并广播增量事件。
 * 新连入的画面（如 OBS 刷新）先收到完整快照，保证画面可随时恢复。
 */
export class StageHub {
  private readonly clients = new Set<WebSocket>();
  private readonly state: StageSnapshot;
  private readonly pingTimer: NodeJS.Timeout;
  private readonly backpressureLogLimiter = new SlidingWindowLimiter(10, 60_000);
  private readonly telemetryLogLimiter = new SlidingWindowLimiter(30, 60_000);

  /** 画面组件渲染出错时的回调（自愈：重发快照） */
  onRenderError: ((component: string) => void) | null = null;
  /** 画面端报音频播放失败时的回调（用于告警） */
  onAudioError: ((clientId: string, error: string) => void) | null = null;
  /**
   * 作品自检结果（见 shared/work-health.ts）。作品能伪造、局域网里谁都能连画面端发这条消息：
   * 接收方只认当前作品的 id，失败的后果有上限，报错原文不进模型。
   */
  onWorkHealth: ((report: { clientId: string; workId: string; status: 'ok' | 'error' | 'blank'; errors: number; error: string }) => void) | null =
    null;

  constructor(
    aiName: string,
    showcase: ResourceView[],
    stats: HostStats,
    private readonly liveLog?: LiveLog,
  ) {
    this.state = {
      aiName,
      mode: 'live',
      soundEnabled: true,
      avatar: 'idle',
      danmaku: [],
      focusIds: [],
      speech: null,
      board: null,
      code: null,
      scene: null,
      stats,
      layout: StageHub.defaultLayout(),
      showcase,
    };
    this.pingTimer = setInterval(() => this.broadcast({ type: 'ping', at: Date.now() }), PING_INTERVAL_MS);
    this.pingTimer.unref();
  }

  attach(socket: WebSocket): void {
    if (this.clients.size >= MAX_CLIENTS) {
      try {
        socket.close(1013, 'too many clients');
      } catch {
        // ignore
      }
      return;
    }
    const clientId = randomUUID().slice(0, 8);
    const connectedAt = Date.now();
    this.clients.add(socket);
    this.liveLog?.record('stage_client', {
      action: 'connected',
      clientId,
      totalClients: this.clients.size,
    });

    let closed = false;
    const onDisconnect = (closeCode?: number) => {
      if (closed) return;
      closed = true;
      this.clients.delete(socket);
      this.liveLog?.record('stage_client', {
        action: 'disconnected',
        clientId,
        totalClients: this.clients.size,
        durationMs: Date.now() - connectedAt,
        closeCode,
      });
    };

    socket.on('close', (code) => onDisconnect(code));
    socket.on('error', () => onDisconnect());
    socket.on('message', (raw) => this.handleClientMessage(clientId, raw));
    this.send(socket, { type: 'snapshot', snapshot: this.state });
  }

  static defaultLayout(): StageLayout {
    return { side: 'none', spotlightId: null };
  }

  /** 只读快照，供导演和自愈巡检读取当前画面 */
  get snapshot(): Readonly<StageSnapshot> {
    return this.state;
  }

  /** 重新给所有画面发一次完整快照（自愈用） */
  resync(): void {
    this.broadcast({ type: 'snapshot', snapshot: this.state });
  }

  get clientCount(): number {
    return this.clients.size;
  }

  get mode(): StageMode {
    return this.state.mode;
  }

  pushDanmaku(item: DanmakuItem): void {
    this.state.danmaku = [...this.state.danmaku, item].slice(-MAX_DANMAKU);
    this.broadcast({ type: 'danmaku', item });
  }

  setFocus(ids: string[]): void {
    this.state.focusIds = ids;
    this.broadcast({ type: 'focus', ids });
  }

  setAvatarStatus(status: AvatarStatus): void {
    if (this.state.avatar === status) return;
    this.state.avatar = status;
    this.broadcast({ type: 'avatar', status });
  }

  /** 瞬时事件，不进快照 */
  pushReaction(reaction: AvatarReaction): void {
    this.broadcast({ type: 'reaction', reaction });
  }

  setMode(mode: StageMode): void {
    if (this.state.mode === mode) return;
    this.state.mode = mode;
    this.broadcast({ type: 'mode', mode });
  }

  setSoundEnabled(enabled: boolean): void {
    if (this.state.soundEnabled === enabled) return;
    this.state.soundEnabled = enabled;
    this.broadcast({ type: 'sound', enabled });
  }

  speak(speech: SpeechView, audio: AudioClip | null): void {
    this.state.speech = speech;
    this.broadcast({ type: 'speech', speech, audio: this.state.soundEnabled ? audio : null });
  }

  /** 打断当前正在播放的语音和字幕（用于真人互动打断无人轮播、或暂停直播） */
  interruptSpeech(): void {
    this.state.speech = null;
    this.broadcast({ type: 'speech_interrupt' });
  }

  setBoard(board: LessonBoard | null): void {
    this.state.board = board;
    this.broadcast({ type: 'board', board });
  }

  setCode(code: CodePreview | null): void {
    this.state.code = code;
    this.broadcast({ type: 'code', code });
  }

  setScene(scene: SceneView | null): void {
    this.state.scene = scene;
    this.broadcast({ type: 'scene', scene });
  }

  setStats(stats: HostStats): void {
    this.state.stats = stats;
    this.broadcast({ type: 'stats', stats });
  }

  setLayout(patch: Partial<Pick<StageLayout, 'side' | 'spotlightId'>>): void {
    const layout = { ...this.state.layout, ...patch };
    const spotlightResource = layout.spotlightId ? resolveResources([layout.spotlightId], 1)[0] : undefined;
    this.state.layout = { ...layout, spotlightResource };
    this.broadcast({ type: 'layout', layout: this.state.layout });
  }

  private handleClientMessage(clientId: string, raw: unknown): void {
    if (!this.liveLog) return;
    const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : '';
    if (!text || text.length > MAX_TELEMETRY_BYTES) return;
    try {
      const parsed = TelemetrySchema.safeParse(JSON.parse(text));
      if (!parsed.success) return;
      // 音频故障检测不受日志限频影响，否则刷屏时反而发现不了
      if (parsed.data.kind === 'audio_error') this.onAudioError?.(clientId, parsed.data.error);
      if (parsed.data.kind === 'work_health') {
        const { workId, status, errors, error } = parsed.data;
        this.onWorkHealth?.({ clientId, workId, status, errors, error });
      }
      if (!this.telemetryLogLimiter.tryAcquire()) return;
      const { type: _type, ...rest } = parsed.data;
      this.liveLog.record('client_telemetry', { clientId, ...rest });
      if (parsed.data.kind === 'render_error') this.onRenderError?.(parsed.data.component);
    } catch {
      // 忽略非法消息
    }
  }

  private broadcast(event: StageEvent): void {
    let payload: string;
    try {
      payload = JSON.stringify(event);
    } catch {
      return;
    }
    for (const client of this.clients) this.sendRaw(client, payload, event.type);
  }

  private send(socket: WebSocket, event: StageEvent): void {
    try {
      this.sendRaw(socket, JSON.stringify(event), event.type);
    } catch {
      this.clients.delete(socket);
    }
  }

  private sendRaw(socket: WebSocket, payload: string, eventType: StageEvent['type']): void {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      if (this.backpressureLogLimiter.tryAcquire()) {
        this.liveLog?.record('stage_backpressure', {
          eventType,
          bufferedBytes: socket.bufferedAmount,
          payloadBytes: payload.length,
        });
      } else {
        this.liveLog?.countBackpressureDrop();
      }
      return;
    }
    try {
      socket.send(payload);
    } catch {
      this.clients.delete(socket);
    }
  }
}
