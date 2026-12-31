import { test, expect } from '@playwright/test';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

function createTestSessionToken(userId: string): string {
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

const FEEDBACK_SHEETS_PAYLOAD = {
  examTitle: 'Bruchrechnen 1',
  subject: 'Mathematik',
  className: 'Sek 2a',
  totalCount: 2,
  completedCount: 2,
  ungradedCount: 0,
  sheets: [
    {
      submissionId: 'sub-144-other',
      examId: 'exam-144',
      examTitle: 'Bruchrechnen 1',
      fach: 'Mathematik',
      className: 'Sek 2a',
      schuelerName: 'Anna Beispiel',
      datum: '31.12.2026',
      gesamterzieltePunkte: 18,
      gesamtmaximalPunkte: 20,
      note: '5.5',
      aufgaben: [
        {
          aufgabeId: '1',
          titel: 'Aufgabe 1: Brüche kürzen',
          schuelerAntwort: '3/4',
          erzieltePunkte: 4,
          maximalPunkte: 4,
          status: 'Korrekt',
          lehrerKommentar: 'Sehr sauber gelöst.',
        },
      ],
      schuelerFeedback: {
        staerken: ['Sicheres Kürzen'],
        schwaechen: [],
        hilfreicherTipp: 'Weiter so.',
        uebungsEmpfehlung: 'Keine.',
      },
    },
    {
      submissionId: 'sub-144-target',
      examId: 'exam-144',
      examTitle: 'Bruchrechnen 1',
      fach: 'Mathematik',
      className: 'Sek 2a',
      schuelerName: 'Ben Muster',
      datum: '31.12.2026',
      gesamterzieltePunkte: 15,
      gesamtmaximalPunkte: 20,
      note: '4.8',
      aufgaben: [
        {
          aufgabeId: '1',
          titel: 'Aufgabe 1: Brüche kürzen',
          schuelerAntwort: '6/8',
          erzieltePunkte: 3,
          maximalPunkte: 4,
          status: 'Folgefehler',
          lehrerKommentar: 'Nicht vollständig gekürzt.',
        },
      ],
      schuelerFeedback: {
        staerken: ['Guter Ansatz'],
        schwaechen: ['Endresultat vollständig kürzen'],
        hilfreicherTipp: 'Prüfe den grössten gemeinsamen Teiler.',
        uebungsEmpfehlung: 'Übungsblatt 2, Aufgaben 5–8.',
      },
    },
  ],
};

function buildSubmissionPayload(studentExamUrl: string | null) {
  return {
    id: 'sub-144-target',
    examId: 'exam-144',
    examTitle: 'Bruchrechnen 1',
    status: 'COMPLETED',
    classId: 'class-144',
    className: 'Sek 2a',
    studentId: 'student-144',
    schuelerName: 'Ben Muster',
    fach: 'Mathematik',
    datum: '31.12.2026',
    gesamterzieltePunkte: 15,
    gesamtmaximalPunkte: 20,
    note: '4.8',
    gradingFormula: 'LINEAR_60',
    gradeRounding: '0.1',
    studentExamUrl,
    aufgaben: [
      {
        aufgabeId: '1',
        titel: 'Aufgabe 1: Brüche kürzen',
        schuelerAntwort: '6/8',
        erzieltePunkte: 3,
        maximalPunkte: 4,
        status: 'Folgefehler',
        lehrerKommentar: 'Nicht vollständig gekürzt.',
        schritte: [
          {
            id: 'step-144',
            schrittIndex: 0,
            schrittText: '6/8 -> 3/4',
            istKorrekt: false,
            fehlerTyp: 'Folgefehler',
            erreichtePunkte: 3,
            maximalPunkte: 4,
            begruendung: 'Nicht vollständig gekürzt.',
            istUnsicher: false,
          },
        ],
      },
    ],
    schuelerFeedback: {
      staerken: ['Guter Ansatz'],
      schwaechen: ['Endresultat vollständig kürzen'],
      hilfreicherTipp: 'Prüfe den grössten gemeinsamen Teiler.',
      uebungsEmpfehlung: 'Übungsblatt 2, Aufgaben 5–8.',
    },
    siblingSubmissions: [],
  };
}

test.describe('Issue #144: Fresh-page first click on "Feedback drucken" (/correct/[id])', () => {
  const scenarios: Array<{
    name: string;
    studentExamUrl: string | null;
    pdfDelayMs?: number;
  }> = [
    { name: 'fresh page with transcript only (null scan)', studentExamUrl: null },
    {
      name: 'fresh page with embedded PDF scan iframe (clicked immediately while loading)',
      studentExamUrl: '/uploads/scan-144.pdf',
      pdfDelayMs: 400,
    },
    { name: 'fresh page with PNG scan image', studentExamUrl: '/uploads/scan-144.png' },
  ];

  for (const scenario of scenarios) {
    test(`First click after cold page load (${scenario.name}) opens print view in same tab with zero extra about:blank tabs`, async ({
      browser,
      baseURL,
    }) => {
      const origin = baseURL || 'http://localhost:3000';
      const pdfBytes = fs.readFileSync(
        path.resolve(__dirname, '../fixtures/reportlab-scan-batch.pdf')
      );

      // Completely isolated browser context per trial to ensure zero warm SPA router or chunk state
      const context = await browser.newContext();
      try {
        const token = createTestSessionToken('teacher-144-fresh');
        await context.addCookies([
          {
            name: 'grade_ai_session',
            value: token,
            domain: new URL(origin).hostname,
            path: '/',
            httpOnly: true,
            sameSite: 'Lax',
          },
        ]);

        const page = await context.newPage();

        const extraOpenedTabUrls: string[] = [];
        context.on('page', (newPage) => {
          extraOpenedTabUrls.push(newPage.url());
        });

        await page.addInitScript(() => {
          const w = window as unknown as {
            __issue144WindowOpenCalls?: unknown[][];
            __issue144WindowPrintCalls?: number;
          };
          w.__issue144WindowOpenCalls = [];
          w.__issue144WindowPrintCalls = 0;

          const origOpen = window.open.bind(window);
          window.open = function (...args: Parameters<typeof window.open>) {
            w.__issue144WindowOpenCalls?.push(args);
            return origOpen(...args);
          };

          const origPrint = window.print.bind(window);
          window.print = function () {
            w.__issue144WindowPrintCalls = (w.__issue144WindowPrintCalls || 0) + 1;
            return origPrint();
          };
        });

        await page.route('**/api/auth/me', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              authenticated: true,
              teacher: {
                id: 'teacher-144-fresh',
                name: 'Lehrperson Test',
                email: 'teacher@schule.ch',
                isEmailVerified: true,
                emailVerificationRequired: false,
              },
            }),
          })
        );

        await page.route('**/api/submissions/sub-144-target', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(buildSubmissionPayload(scenario.studentExamUrl)),
          })
        );

        await page.route('**/uploads/scan-144.pdf', async (route) => {
          if (scenario.pdfDelayMs) {
            await new Promise((r) => setTimeout(r, scenario.pdfDelayMs));
          }
          try {
            await route.fulfill({
              status: 200,
              contentType: 'application/pdf',
              body: pdfBytes,
            });
          } catch {
            // Route may already be aborted after navigation unmounts the iframe
          }
        });

        await page.route('**/uploads/scan-144.png', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
              'base64'
            ),
          })
        );

        await page.route('**/api/exams/exam-144/feedback-sheets', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(FEEDBACK_SHEETS_PAYLOAD),
          })
        );

        // Cold, direct navigation to /correct/<id> (never a second click on a warmed page)
        await page.goto(`${origin}/correct/sub-144-target`);

        const printBtn = page.getByRole('button', { name: 'Feedback drucken' });
        await expect(printBtn).toBeVisible();

        // Confirm zero target="_blank" elements are mounted anywhere on /correct/<id>
        await expect(page.locator('[target="_blank"]')).toHaveCount(0);

        // Click the button ONCE on the fresh page load
        await printBtn.click();

        await expect(page).toHaveURL(/\/exams\/exam-144\/print\?submissionId=sub-144-target$/);
        await expect(page.locator('.print-page')).toHaveCount(1);
        await expect(page.getByText('Schüler: Ben Muster')).toBeVisible();
        await expect(page.getByText('Anna Beispiel')).toHaveCount(0);
        await expect(page.locator('[target="_blank"]')).toHaveCount(0);

        // Verify the tab strip contains strictly 1 tab and zero popups / window.open / window.print calls
        await page.waitForLoadState('networkidle');
        expect(extraOpenedTabUrls).toEqual([]);
        expect(context.pages().map((p) => p.url())).toEqual([
          `${origin}/exams/exam-144/print?submissionId=sub-144-target`,
        ]);

        const spyCounts = await page.evaluate(() => {
          const w = window as unknown as {
            __issue144WindowOpenCalls?: unknown[][];
            __issue144WindowPrintCalls?: number;
          };
          return {
            windowOpenCalls: w.__issue144WindowOpenCalls?.length ?? 0,
            windowPrintCalls: w.__issue144WindowPrintCalls ?? 0,
          };
        });
        expect(spyCounts).toEqual({ windowOpenCalls: 0, windowPrintCalls: 0 });
      } finally {
        await context.close();
      }
    });
  }
});
