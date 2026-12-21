import { randomUUID } from 'node:crypto';
import type { InjectDanmakuBody } from '@bcdh/shared';
import type { DanmakuSource, LiveStatus, LiveStatusSink, ViewerActivity, ViewerActivitySink, ViewerEventSink } from '../types';

/** 由管理后台手动注入弹幕，用于本地调试和真人房管兜底 */
export class MockSource implements DanmakuSource {
  readonly name = 'mock';
  private sink: ViewerEventSink | null = null;
  private activitySink: ViewerActivitySink | null = null;
  private liveStatusSink: LiveStatusSink | null = null;

  async start(sink: ViewerEventSink, onActivity?: ViewerActivitySink, onLiveStatus?: LiveStatusSink): Promise<void> {
    this.sink = sink;
    this.activitySink = onActivity ?? null;
    this.liveStatusSink = onLiveStatus ?? null;
  }

  async stop(): Promise<void> {
    this.sink = null;
    this.activitySink = null;
    this.liveStatusSink = null;
  }

  isConnected(): boolean {
    return this.sink !== null;
  }

  inject(body: InjectDanmakuBody): void {
    this.sink?.({
      id: randomUUID(),
      kind: body.kind ?? 'danmaku',
      user: { id: `mock:${body.userName}`, name: body.userName },
      text: body.text,
      valueCny: body.valueCny ?? 0,
      at: Date.now(),
    });
  }

  injectActivity(kind: ViewerActivity['kind'], userName: string): void {
    this.activitySink?.({
      kind,
      user: { id: `mock:${userName}`, name: userName },
      at: Date.now(),
    });
  }

  injectLiveStatus(status: LiveStatus): void {
    this.liveStatusSink?.(status);
  }
}
