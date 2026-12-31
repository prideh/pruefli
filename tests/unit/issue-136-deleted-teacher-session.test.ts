import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';

const { mockTeacherFindUnique, mockQueryRawUnsafe, mockExecuteRawUnsafe } = vi.hoisted(() => ({
  mockTeacherFindUnique: vi.fn(),
  mockQueryRawUnsafe: vi.fn(),
  mockExecuteRawUnsafe: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    teacher: {
      findUnique: mockTeacherFindUnique,
    },
    $queryRawUnsafe: mockQueryRawUnsafe,
    $executeRawUnsafe: mockExecuteRawUnsafe,
  },
}));

import { GET as meGet } from '@/app/api/auth/me/route';
import { proxy } from '@/proxy';
import {
  SESSION_COOKIE_NAME,
  createSession,
  createSessionRecord,
  deleteTeacherSessions,
  getSessionRecordById,
  verifySessionToken,
  resetSessionStoreForTests,
} from '@/lib/session';
import { signJWT } from '@/lib/jwt';
import {
  parseAuthMeTeacher,
  fetchClientSession,
  invalidateClientSessionAndRedirectToLogin,
} from '@/lib/client-session';
import { getCachedTeacher, setCachedTeacher, clearSessionCache } from '@/lib/sessionCache';

describe('Issue #136: Stale Session eines geloeschten Accounts & Client-Redirect auf /login', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSessionStoreForTests();
    clearSessionCache();
    // Default: simulate SQL unavailable unless a specific SQL test configures mockQueryRawUnsafe
    mockQueryRawUnsafe.mockResolvedValue(undefined);
    mockExecuteRawUnsafe.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Server-side invalidation in /api/auth/me + proxy.ts for a deleted teacher', () => {
    it('revokes the session row server-side, clears the cookie, and stops /login from bouncing back to /dashboard', async () => {
      const { sessionId, token } = await createSession('teacher-deleted-136');

      // Initially the session exists and is valid
      const beforeRecord = await getSessionRecordById(sessionId);
      expect(beforeRecord).not.toBeNull();
      expect(beforeRecord?.revokedAt).toBeNull();
      expect(await verifySessionToken(token)).not.toBeNull();

      // Teacher is deleted server-side
      mockTeacherFindUnique.mockResolvedValue(null);

      // Client checks /api/auth/me with the stale cookie
      const meRes = await meGet(
        new Request('http://localhost:3000/api/auth/me', {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
        })
      );

      expect(meRes.status).toBe(401);
      const body = await meRes.json();
      expect(body.authenticated).toBe(false);
      expect(body.error).toBe('Benutzer existiert nicht mehr.');

      // Cookie must be cleared on the 401 response
      const setCookie = meRes.headers.get('set-cookie');
      expect(setCookie).not.toBeNull();
      expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=;`);
      expect(setCookie).toContain('Max-Age=0');

      // Session row must be revoked server-side (in-memory + SQL UPDATE)
      const afterRecord = await getSessionRecordById(sessionId);
      expect(afterRecord?.revokedAt).not.toBeNull();

      const executedSqls = mockExecuteRawUnsafe.mock.calls.map((c) => String(c[0]));
      expect(
        executedSqls.some((sql) =>
          sql.includes('UPDATE teacher_sessions SET revoked_at = $1 WHERE id = $2')
        )
      ).toBe(true);
      expect(
        executedSqls.some((sql) =>
          sql.includes(
            'UPDATE teacher_sessions SET revoked_at = $1 WHERE teacher_id = $2 AND revoked_at IS NULL'
          )
        )
      ).toBe(true);

      // Replaying the same token is immediately rejected
      expect(await verifySessionToken(token)).toBeNull();

      // proxy.ts now redirects /dashboard to /login and clears the cookie
      const dashboardRes = await proxy(
        new NextRequest('http://localhost:3000/dashboard', {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
        })
      );
      expect(dashboardRes.status).toBe(307);
      expect(dashboardRes.headers.get('location')).toBe('http://localhost:3000/login');
      expect(dashboardRes.headers.get('set-cookie')).toContain(`${SESSION_COOKIE_NAME}=;`);

      // proxy.ts allows /login to render (does NOT bounce back to /dashboard) and clears the cookie
      const loginRes = await proxy(
        new NextRequest('http://localhost:3000/login', {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
        })
      );
      expect(loginRes.status).toBe(200);
      expect(loginRes.headers.get('location')).toBeNull();
      expect(loginRes.headers.get('set-cookie')).toContain(`${SESSION_COOKIE_NAME}=;`);
    });
  });

  describe('2. Authoritative SQL session validation & teacher deletion cleanup', () => {
    it('rejects a cached in-memory session immediately when the teacher_sessions row was cascade-deleted in PostgreSQL', async () => {
      const { session, token } = await createSessionRecord('teacher-cascade-136');

      // Simulate PostgreSQL returning 0 rows after ON DELETE CASCADE removed the teacher_sessions row
      mockQueryRawUnsafe.mockResolvedValueOnce([]);

      const verified = await verifySessionToken(token);
      expect(verified).toBeNull();

      // Stale in-memory cache entry must also be evicted
      mockQueryRawUnsafe.mockResolvedValueOnce([]);
      expect(await getSessionRecordById(session.id)).toBeNull();
    });

    it('rejects and revokes an orphaned SQL teacher_sessions row when LEFT JOIN "Teacher" reports teacher_exists = false', async () => {
      const now = new Date('2026-06-01T10:00:00.000Z');
      const { session, token } = await createSessionRecord('teacher-orphan-sql', { now });

      mockQueryRawUnsafe.mockResolvedValueOnce([
        {
          id: session.id,
          teacher_id: session.teacherId,
          created_at: session.createdAt,
          expires_at: session.expiresAt,
          last_seen_at: session.lastSeenAt,
          last_renewed_at: session.lastRenewedAt,
          revoked_at: null,
          user_agent: null,
          token_version: 1,
          is_legacy_converted: false,
          teacher_exists: false,
          teacher_revoked_before: null,
        },
      ]);

      const verified = await verifySessionToken(token, { now });
      expect(verified).toBeNull();

      const executedSqls = mockExecuteRawUnsafe.mock.calls.map((c) => String(c[0]));
      expect(
        executedSqls.some((sql) =>
          sql.includes('UPDATE teacher_sessions SET revoked_at = $1 WHERE id = $2')
        )
      ).toBe(true);
    });

    it('deleteTeacherSessions deletes all sessions for the deleted teacher (modern and legacy) without touching other teachers', async () => {
      const t0 = new Date('2026-06-01T08:00:00.000Z');
      const deletedA1 = await createSessionRecord('teacher-to-delete', { now: t0 });
      const deletedA2 = await createSessionRecord('teacher-to-delete', { now: t0 });
      const legacyDeletedToken = await signJWT({ userId: 'teacher-to-delete' }, '7d', t0);
      const otherTeacher = await createSessionRecord('teacher-keep', { now: t0 });

      const removed = await deleteTeacherSessions(
        'teacher-to-delete',
        new Date('2026-06-01T09:00:00.000Z')
      );
      expect(removed).toBe(2);

      // SQL DELETE must target only the deleted teacher's rows
      expect(mockExecuteRawUnsafe).toHaveBeenCalledWith(
        'DELETE FROM teacher_sessions WHERE teacher_id = $1',
        'teacher-to-delete'
      );

      // All sessions (including legacy tokens) for the deleted teacher are rejected
      const tAfter = new Date('2026-06-01T09:01:00.000Z');
      expect(await verifySessionToken(deletedA1.token, { now: tAfter })).toBeNull();
      expect(await verifySessionToken(deletedA2.token, { now: tAfter })).toBeNull();
      expect(await verifySessionToken(legacyDeletedToken, { now: tAfter })).toBeNull();

      // Other teacher's session remains active
      expect(await verifySessionToken(otherTeacher.token, { now: tAfter })).not.toBeNull();
    });

    it('defines ON DELETE CASCADE between Teacher and teacher_sessions in Prisma schema and migration SQL', () => {
      const schemaContent = fs.readFileSync(
        path.resolve(__dirname, '../../prisma/schema.prisma'),
        'utf-8'
      );
      expect(schemaContent).toContain('sessions     TeacherSession[]');
      expect(schemaContent).toContain(
        'teacher           Teacher   @relation(fields: [teacherId], references: [id], onDelete: Cascade)'
      );

      const migrationContent = fs.readFileSync(
        path.resolve(
          __dirname,
          '../../prisma/migrations/20261231120000_teacher_sessions_cascade_delete/migration.sql'
        ),
        'utf-8'
      );
      expect(migrationContent).toContain('DELETE FROM "teacher_sessions"');
      expect(migrationContent).toContain('FOREIGN KEY ("teacher_id") REFERENCES "Teacher"("id")');
      expect(migrationContent).toContain('ON DELETE CASCADE');
    });
  });

  describe('3. Client session check & guaranteed redirect to /login (no infinite "Sitzung wird geladen...")', () => {
    it('parseAuthMeTeacher accepts valid teacher payloads and rejects malformed/unexpected shapes', () => {
      const valid = parseAuthMeTeacher({
        authenticated: true,
        teacher: { id: 't-1', name: 'Frau Meier', email: 'meier@schule.ch' },
        isEmailVerified: true,
        emailVerificationRequired: false,
      });
      expect(valid).toEqual({
        id: 't-1',
        name: 'Frau Meier',
        email: 'meier@schule.ch',
        isEmailVerified: true,
        emailVerificationRequired: false,
        isGrandfathered: undefined,
        liveSendingEnabled: undefined,
        session: null,
      });

      for (const badPayload of [
        null,
        undefined,
        'html',
        [],
        {},
        { authenticated: false },
        { authenticated: true },
        { authenticated: true, teacher: null },
        { authenticated: true, teacher: { id: '', name: 'A', email: 'a@schule.ch' } },
        { authenticated: true, teacher: { id: 't-1', name: 'A' } },
        { teacher: { id: 't-1', name: 'A', email: 'a@schule.ch' } },
      ]) {
        expect(parseAuthMeTeacher(badPayload)).toBeNull();
      }
    });

    it('fetchClientSession resolves cleanly to ok:false on 401, 5xx, unexpected 200 JSON/HTML, network errors, and timeouts', async () => {
      // 401 -> immediate unauthorized
      const fetch401 = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ authenticated: false, error: 'Benutzer existiert nicht mehr.' }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      );
      const res401 = await fetchClientSession({ fetchImpl: fetch401, retryDelayMs: 0 });
      expect(res401).toEqual({ ok: false, reason: 'unauthorized', status: 401 });
      expect(fetch401).toHaveBeenCalledTimes(1);

      // 500 -> bounded retry then server_error
      const fetch500 = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ authenticated: false, error: 'Interner Serverfehler.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const res500 = await fetchClientSession({
        fetchImpl: fetch500,
        maxTransientRetries: 1,
        retryDelayMs: 0,
      });
      expect(res500).toEqual({ ok: false, reason: 'server_error', status: 500 });
      expect(fetch500).toHaveBeenCalledTimes(2);

      // 200 with unexpected JSON
      const fetchBadJson = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ unexpected: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const resBadJson = await fetchClientSession({ fetchImpl: fetchBadJson, retryDelayMs: 0 });
      expect(resBadJson).toEqual({ ok: false, reason: 'unexpected_response', status: 200 });

      // 200 with non-JSON HTML body
      const fetchHtml = vi
        .fn()
        .mockResolvedValue(
          new Response('<html><body>Gateway Error</body></html>', { status: 200 })
        );
      const resHtml = await fetchClientSession({ fetchImpl: fetchHtml, retryDelayMs: 0 });
      expect(resHtml).toEqual({ ok: false, reason: 'unexpected_response', status: 200 });

      // Network failure
      const fetchNetErr = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
      const resNetErr = await fetchClientSession({
        fetchImpl: fetchNetErr,
        maxTransientRetries: 1,
        retryDelayMs: 0,
      });
      expect(resNetErr).toEqual({ ok: false, reason: 'network_error' });

      // Hung request -> timeout
      const fetchHung = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          })
      );
      const resTimeout = await fetchClientSession({
        fetchImpl: fetchHung,
        timeoutMs: 25,
        maxTransientRetries: 0,
        retryDelayMs: 0,
      });
      expect(resTimeout).toEqual({ ok: false, reason: 'timeout' });
    });

    it('invalidateClientSessionAndRedirectToLogin clears session cache, invokes /api/auth/logout, and redirects to /login (with recovery reason fallback if logout fails)', async () => {
      const originalWindow = global.window;
      global.window = {} as unknown as Window & typeof globalThis;

      try {
        setCachedTeacher({ id: 't-stale', name: 'Alt', email: 'alt@schule.ch' });
        expect(getCachedTeacher()).not.toBeNull();

        const replace = vi.fn();
        const okLogoutFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));

        const url1 = await invalidateClientSessionAndRedirectToLogin({
          router: { replace },
          currentPath: '/dashboard',
          fetchImpl: okLogoutFetch,
        });

        expect(getCachedTeacher()).toBeNull();
        expect(okLogoutFetch).toHaveBeenCalledWith(
          '/api/auth/logout',
          expect.objectContaining({ method: 'POST', cache: 'no-store' })
        );
        expect(url1).toBe('/login');
        expect(replace).toHaveBeenCalledWith('/login');

        // Fallback when /api/auth/logout also fails: append reason=revoked so proxy.ts clears the cookie instead of looping
        replace.mockClear();
        const failingLogoutFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 500 }));
        const url2 = await invalidateClientSessionAndRedirectToLogin({
          router: { replace },
          currentPath: '/classes',
          fetchImpl: failingLogoutFetch,
        });
        expect(url2).toBe('/login?returnTo=%2Fclasses&reason=revoked');
        expect(replace).toHaveBeenCalledWith('/login?returnTo=%2Fclasses&reason=revoked');
      } finally {
        global.window = originalWindow;
      }
    });

    it('proxy.ts lets /login?reason=revoked render and clears the cookie even if a cookie is still attached', async () => {
      const { token } = await createSessionRecord('teacher-still-has-cookie');
      const res = await proxy(
        new NextRequest('http://localhost:3000/login?reason=revoked', {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
        })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('set-cookie')).toContain(`${SESSION_COOKIE_NAME}=;`);
    });
  });

  describe('4. Schweizer Rechtschreibung (kein Eszett)', () => {
    it('enthaelt kein Eszett in allen geaenderten Dateien fuer Issue #136', () => {
      const files = [
        '../../prisma/schema.prisma',
        '../../prisma/migrations/20261231120000_teacher_sessions_cascade_delete/migration.sql',
        '../../lib/session.ts',
        '../../lib/client-session.ts',
        '../../app/api/auth/me/route.ts',
        '../../app/api/auth/logout/route.ts',
        '../../proxy.ts',
        '../../app/dashboard/page.tsx',
        '../../components/DashboardLayout.tsx',
        '../../app/login/page.tsx',
        '../../app/register/page.tsx',
      ];
      for (const rel of files) {
        const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf-8');
        expect(content, `Datei ${rel} enthaelt Eszett`).not.toContain('\u00df');
      }
    });
  });
});
