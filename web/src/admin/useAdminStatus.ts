import { useCallback, useEffect, useState } from 'react';
import type { AdminStatus } from '@bcdh/shared';
import { adminApi, UnauthorizedError } from './admin-api';

const POLL_INTERVAL_MS = 3_000;

export function useAdminStatus(enabled: boolean, onUnauthorized: () => void) {
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await adminApi.status());
      setError(null);
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized();
      setError((err as Error).message);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = window.setInterval(refresh, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, refresh]);

  return { status, error, refresh };
}
