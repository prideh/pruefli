import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const { mockQueryRaw } = vi.hoisted(() => ({
  mockQueryRaw: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    $queryRaw: mockQueryRaw,
  },
}));

import { GET, dynamic } from '@/app/api/health/db/route';

describe('Database Health Check Route (GET /api/health/db, Issue #135)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports dynamic = "force-dynamic" to disable Next.js route caching', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('executes SELECT 1 through db.$queryRaw and returns 200 { ok: true } with Cache-Control: no-store', async () => {
    mockQueryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);

    const response = await GET();

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const [sqlTemplate] = mockQueryRaw.mock.calls[0];
    expect(Array.isArray(sqlTemplate)).toBe(true);
    expect(sqlTemplate.join('').trim()).toBe('SELECT 1');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const body = await response.json();
    expect(body).toEqual({ ok: true });
    expect(Object.keys(body)).toEqual(['ok']);
  });

  it('returns 503 { ok: false } without leaking host, credentials, or driver errors on DB failure', async () => {
    const sensitiveError = new Error(
      'getaddrinfo ENOTFOUND dpg-deleted-old-host.frankfurt-postgres.render.com (postgresql://admin:supersecret@10.0.1.5:5432/grade_ai)'
    );
    mockQueryRaw.mockRejectedValueOnce(sensitiveError);

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const rawText = await response.text();
    expect(rawText).not.toContain('dpg-deleted-old-host');
    expect(rawText).not.toContain('ENOTFOUND');
    expect(rawText).not.toContain('supersecret');
    expect(rawText).not.toContain('10.0.1.5');
    expect(rawText).not.toContain('postgresql://');

    const body = JSON.parse(rawText);
    expect(body).toEqual({ ok: false });
    expect(Object.keys(body)).toEqual(['ok']);
  });

  it('returns 503 { ok: false } when db.$queryRaw throws synchronously', async () => {
    mockQueryRaw.mockImplementationOnce(() => {
      throw new Error('ECONNREFUSED 127.0.0.1:5432');
    });

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: false });
  });

  it('returns 503 { ok: false } on query timeout without leaking internal details', async () => {
    vi.useFakeTimers();

    let rejectLater: ((err: Error) => void) | undefined;
    mockQueryRaw.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLater = reject;
        })
    );

    const responsePromise = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await responsePromise;

    // Ensure a late driver rejection after timeout is safely handled
    rejectLater?.(new Error('ETIMEDOUT 10.20.30.40:5432'));
    await Promise.resolve();

    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const body = await response.json();
    expect(body).toEqual({ ok: false });
    expect(Object.keys(body)).toEqual(['ok']);
  });

  it('uses Swiss German orthography (no Eszett) in the route file', () => {
    const routePath = path.resolve(__dirname, '../../app/api/health/db/route.ts');
    const content = fs.readFileSync(routePath, 'utf-8');
    expect(content).not.toContain(String.fromCharCode(0xdf));
  });
});
