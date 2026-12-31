import { test, expect } from '@playwright/test';
import { Pool } from 'pg';
import crypto from 'crypto';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5432/grade_ai?schema=public';

function createLegacyTestSessionToken(userId: string): string {
  const secret = process.env.JWT_SECRET || 'pruefli-dev-secret-key-safe-fallback';
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId,
      iat: now,
      exp: now + 7 * 24 * 60 * 60,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

test.describe('Issue #136: Stale Session eines geloeschten Accounts & Client-Redirect auf /login', () => {
  test('1. Deleting a teacher in PostgreSQL cascades teacher_sessions deletion and redirects stale browser cookie on /dashboard cleanly to /login', async ({
    page,
  }) => {
    const uniqueSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const email = `issue136.deleted.${uniqueSuffix}@schule.ch`;
    const password = 'SwissPruefliPassword2026!';

    // Register a real teacher via API so browser holds a real modern session cookie
    const registerRes = await page.request.post('/api/auth/register', {
      data: {
        name: 'Frau Geloescht',
        email,
        password,
        confirmPassword: password,
      },
    });
    expect(registerRes.status()).toBe(200);
    const registerJson = await registerRes.json();
    const teacherId: string = registerJson.teacher.id;
    expect(teacherId).toBeTruthy();

    // Confirm dashboard renders normally while teacher exists
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText('Sitzung wird geladen...')).toHaveCount(0);

    // Verify cookie is present in browser context before deletion
    const cookiesBefore = await page.context().cookies();
    const sessionCookieBefore = cookiesBefore.find((c) => c.name === 'grade_ai_session');
    expect(sessionCookieBefore?.value).toBeTruthy();

    const pool = new Pool({ connectionString: DATABASE_URL });
    try {
      // Verify teacher_sessions row was persisted in PostgreSQL
      const sessionsBefore = await pool.query(
        'SELECT id FROM teacher_sessions WHERE teacher_id = $1',
        [teacherId]
      );
      expect(sessionsBefore.rows.length).toBeGreaterThanOrEqual(1);

      // Delete the teacher server-side in PostgreSQL
      await pool.query('DELETE FROM "Teacher" WHERE id = $1', [teacherId]);

      // Verify ON DELETE CASCADE removed all teacher_sessions rows for the deleted teacher
      const sessionsAfter = await pool.query(
        'SELECT id FROM teacher_sessions WHERE teacher_id = $1',
        [teacherId]
      );
      expect(sessionsAfter.rows.length).toBe(0);
    } finally {
      await pool.end();
    }

    // With the stale session cookie still in the browser, navigating to /dashboard MUST land on /login
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/, { timeout: 10000 });
    await expect(page.getByText('Sitzung wird geladen...')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Anmelden/i })).toBeVisible();

    // Browser session cookie must have been cleared
    const cookiesAfter = await page.context().cookies();
    const sessionCookieAfter = cookiesAfter.find((c) => c.name === 'grade_ai_session');
    expect(sessionCookieAfter?.value || '').toBe('');
  });

  test('2. GET /api/auth/me with a valid legacy token for a nonexistent teacher revokes the session, clears the cookie, and redirects /dashboard to /login', async ({
    page,
  }) => {
    const ghostTeacherId = `ghost-teacher-136-${Date.now()}`;
    const ghostToken = createLegacyTestSessionToken(ghostTeacherId);

    // Put the stale legacy cookie into the browser context (proxy lets initial legacy token reach /dashboard,
    // which then hits real GET /api/auth/me against PostgreSQL!)
    await page.context().addCookies([
      {
        name: 'grade_ai_session',
        value: ghostToken,
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);

    // Visiting /dashboard hits real /api/auth/me -> 401 "Benutzer existiert nicht mehr." + revokes session + clears cookie -> lands on /login
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/, { timeout: 10000 });
    await expect(page.getByText('Sitzung wird geladen...')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Anmelden/i })).toBeVisible();

    // Cookie must be cleared
    const cookiesAfter = await page.context().cookies();
    const remainingCookie = cookiesAfter.find((c) => c.name === 'grade_ai_session');
    expect(remainingCookie?.value || '').toBe('');

    // Replaying the revoked token directly against /api/auth/me must still return 401
    const replayRes = await page.request.get('/api/auth/me', {
      headers: { Cookie: `grade_ai_session=${ghostToken}` },
    });
    expect(replayRes.status()).toBe(401);
  });

  test('3. Client never hangs on "Sitzung wird geladen...": 401, 500, and unexpected 200 responses from /api/auth/me all land on /login', async ({
    page,
  }) => {
    const scenarios: Array<{
      name: string;
      route: string;
      expectedUrlPattern: RegExp;
      fulfill: { status: number; contentType: string; body: string };
    }> = [
      {
        name: 'dashboard-401',
        route: '/dashboard',
        expectedUrlPattern: /\/login/,
        fulfill: {
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ authenticated: false, error: 'Benutzer existiert nicht mehr.' }),
        },
      },
      {
        name: 'dashboard-500',
        route: '/dashboard',
        expectedUrlPattern: /\/login/,
        fulfill: {
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ authenticated: false, error: 'Interner Serverfehler.' }),
        },
      },
      {
        name: 'dashboard-unexpected-json',
        route: '/dashboard',
        expectedUrlPattern: /\/login/,
        fulfill: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ unexpected: true }),
        },
      },
      {
        name: 'dashboard-unexpected-html',
        route: '/dashboard',
        expectedUrlPattern: /\/login/,
        fulfill: {
          status: 200,
          contentType: 'text/html',
          body: '<html><body>Unexpected Proxy Page</body></html>',
        },
      },
      {
        name: 'classes-layout-500',
        route: '/classes',
        expectedUrlPattern: /\/login\?returnTo=%2Fclasses/,
        fulfill: {
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ authenticated: false, error: 'Interner Serverfehler.' }),
        },
      },
    ];

    for (const scenario of scenarios) {
      const token = createLegacyTestSessionToken(`teacher-136-${scenario.name}-${Date.now()}`);
      await page.context().clearCookies();
      await page.context().addCookies([
        {
          name: 'grade_ai_session',
          value: token,
          domain: 'localhost',
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);

      await page.unroute('**/api/auth/me');
      await page.route('**/api/auth/me', (route) => route.fulfill(scenario.fulfill));

      await page.goto(scenario.route);
      await expect(page, `Scenario ${scenario.name} must redirect to /login`).toHaveURL(
        scenario.expectedUrlPattern,
        { timeout: 10000 }
      );
      await expect(page.getByText('Sitzung wird geladen...')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Anmelden/i })).toBeVisible();
    }

    await page.unroute('**/api/auth/me');
  });
});
