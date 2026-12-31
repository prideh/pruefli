import {
  buildLoginRedirectUrl,
  clearSessionCache,
  type SessionLifecycleMetadata,
  type TeacherSession,
} from './sessionCache';

export type ClientSessionFailureReason =
  | 'unauthorized'
  | 'server_error'
  | 'unexpected_response'
  | 'network_error'
  | 'timeout'
  | 'aborted';

export type ClientSessionCheckResult =
  | {
      ok: true;
      teacher: TeacherSession;
    }
  | {
      ok: false;
      reason: ClientSessionFailureReason;
      status?: number;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and normalizes the JSON response returned by GET /api/auth/me.
 * Returns null for any unexpected, malformed, or unauthenticated payload.
 */
export function parseAuthMeTeacher(data: unknown): TeacherSession | null {
  if (!isPlainObject(data) || data.authenticated !== true) {
    return null;
  }

  const rawTeacher = data.teacher;
  if (!isPlainObject(rawTeacher)) {
    return null;
  }

  const id = typeof rawTeacher.id === 'string' ? rawTeacher.id.trim() : '';
  const name = typeof rawTeacher.name === 'string' ? rawTeacher.name : null;
  const email = typeof rawTeacher.email === 'string' ? rawTeacher.email.trim() : '';

  if (!id || name === null || !email) {
    return null;
  }

  const resolveBoolean = (topLevel: unknown, nested: unknown): boolean | undefined => {
    if (typeof topLevel === 'boolean') return topLevel;
    if (typeof nested === 'boolean') return nested;
    return undefined;
  };

  const rawSession = data.session ?? rawTeacher.session ?? null;
  const session: SessionLifecycleMetadata | null = isPlainObject(rawSession)
    ? {
        id: typeof rawSession.id === 'string' ? rawSession.id : null,
        createdAt: typeof rawSession.createdAt === 'string' ? rawSession.createdAt : null,
        expiresAt: typeof rawSession.expiresAt === 'string' ? rawSession.expiresAt : null,
        remainingSeconds:
          typeof rawSession.remainingSeconds === 'number' ? rawSession.remainingSeconds : null,
        expiringSoon: Boolean(rawSession.expiringSoon),
      }
    : null;

  return {
    id,
    name,
    email,
    isEmailVerified: resolveBoolean(data.isEmailVerified, rawTeacher.isEmailVerified),
    emailVerificationRequired: resolveBoolean(
      data.emailVerificationRequired,
      rawTeacher.emailVerificationRequired
    ),
    isGrandfathered: resolveBoolean(data.isGrandfathered, rawTeacher.isGrandfathered),
    liveSendingEnabled: resolveBoolean(data.liveSendingEnabled, rawTeacher.liveSendingEnabled),
    session,
  };
}

function delayWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Fetches GET /api/auth/me with bounded timeout and transient retry handling.
 * Never throws: any 401, 5xx, timeout, network error, or malformed response resolves
 * cleanly to `{ ok: false, reason }` so the UI can never hang on "Sitzung wird geladen...".
 */
export async function fetchClientSession(options?: {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTransientRetries?: number;
  retryDelayMs?: number;
}): Promise<ClientSessionCheckResult> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const maxTransientRetries = options?.maxTransientRetries ?? 1;
  const retryDelayMs = options?.retryDelayMs ?? 250;
  const externalSignal = options?.signal;

  for (let attempt = 0; attempt <= maxTransientRetries; attempt++) {
    if (externalSignal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }

    const attemptController = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => {
      attemptController.abort();
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      attemptController.abort();
    }, timeoutMs);

    try {
      const res = await fetchFn('/api/auth/me', {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: attemptController.signal,
      });

      if (res.status === 401) {
        return { ok: false, reason: 'unauthorized', status: 401 };
      }

      if (res.status >= 500) {
        if (attempt < maxTransientRetries) {
          const shouldContinue = await delayWithSignal(
            retryDelayMs * (attempt + 1),
            externalSignal
          );
          if (!shouldContinue) {
            return { ok: false, reason: 'aborted' };
          }
          continue;
        }
        return { ok: false, reason: 'server_error', status: res.status };
      }

      if (!res.ok) {
        return { ok: false, reason: 'unexpected_response', status: res.status };
      }

      let payload: unknown;
      try {
        payload = await res.json();
      } catch {
        return { ok: false, reason: 'unexpected_response', status: res.status };
      }

      const teacher = parseAuthMeTeacher(payload);
      if (!teacher) {
        return { ok: false, reason: 'unexpected_response', status: res.status };
      }

      return { ok: true, teacher };
    } catch {
      if (externalSignal?.aborted) {
        return { ok: false, reason: 'aborted' };
      }
      if (timedOut) {
        return { ok: false, reason: 'timeout' };
      }
      if (attempt < maxTransientRetries) {
        const shouldContinue = await delayWithSignal(retryDelayMs * (attempt + 1), externalSignal);
        if (!shouldContinue) {
          return { ok: false, reason: 'aborted' };
        }
        continue;
      }
      return { ok: false, reason: 'network_error' };
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  return { ok: false, reason: 'network_error' };
}

/**
 * Clears client session cache, makes a best-effort request to clear any lingering HttpOnly
 * session cookie via /api/auth/logout (preventing proxy /login -> /dashboard bounce-backs
 * after 5xx or unexpected responses), and redirects to /login via SPA navigation.
 */
export async function invalidateClientSessionAndRedirectToLogin(options: {
  router: { replace: (url: string) => void };
  currentPath?: string | null;
  reason?: 'expired' | 'revoked' | 'session_error';
  fetchImpl?: typeof fetch;
  logoutTimeoutMs?: number;
}): Promise<string> {
  clearSessionCache();

  const fetchFn = options.fetchImpl ?? fetch;
  const logoutTimeoutMs = options.logoutTimeoutMs ?? 2_000;
  let logoutClearedCookie = false;

  const logoutController = new AbortController();
  const timer = setTimeout(() => logoutController.abort(), logoutTimeoutMs);
  try {
    const logoutRes = await fetchFn('/api/auth/logout', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: logoutController.signal,
    });
    logoutClearedCookie = logoutRes.ok;
  } catch {
    logoutClearedCookie = false;
  } finally {
    clearTimeout(timer);
  }

  const fallbackReason = logoutClearedCookie ? options.reason : (options.reason ?? 'revoked');
  const targetUrl = buildLoginRedirectUrl(options.currentPath, fallbackReason);
  options.router.replace(targetUrl);
  return targetUrl;
}
