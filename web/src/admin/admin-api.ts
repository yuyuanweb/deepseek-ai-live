import type { AdminStatus, AnalyticsResponse, ChangelogResponse, InjectDanmakuBody, LogsResponse, ObsStreamBody, ObsStreamStatus, ReportItem, SayBody, SettingsBody, SidePanel } from '@bcdh/shared';

export type StageOpBody =
  | { op: 'clear_board' }
  | { op: 'scene'; value: string }
  | { op: 'panel'; value: SidePanel }
  | { op: 'recommend'; value: string }
  | { op: 'code'; value: string };

const TOKEN_KEY = 'bcdh-admin-token';

export class UnauthorizedError extends Error {}

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY) ?? '',
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

async function request<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/admin${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${tokenStore.get()}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401) throw new UnauthorizedError('口令错误');
  if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? `请求失败 ${res.status}`);
  return (await res.json()) as T;
}

export const adminApi = {
  status: () => request<AdminStatus>('/status'),
  injectDanmaku: (body: InjectDanmakuBody) => request('/danmaku', { method: 'POST', body }),
  say: (body: SayBody) => request('/say', { method: 'POST', body }),
  pause: () => request('/pause', { method: 'POST' }),
  resume: () => request('/resume', { method: 'POST' }),
  setSettings: (body: SettingsBody) => request('/settings', { method: 'POST', body }),
  clearBoard: () => request('/board/clear', { method: 'POST' }),
  op: (body: StageOpBody) => request('/op', { method: 'POST', body }),
  logs: (since: number) => request<LogsResponse>(`/logs?since=${since}`),
  reports: () => request<{ reports: ReportItem[] }>('/reports'),
  runReport: () => request<{ report: ReportItem }>('/reports/run', { method: 'POST' }),
  analytics: (days: number) => request<AnalyticsResponse>(`/analytics?days=${days}`),
  changelog: () => request<ChangelogResponse>('/changelog'),
  obs: () => request<ObsStreamStatus>('/obs'),
  obsStream: (body: ObsStreamBody) => request<ObsStreamStatus>('/obs/stream', { method: 'POST', body }),
};
