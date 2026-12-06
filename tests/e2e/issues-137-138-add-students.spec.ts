import { test, expect, type Page } from '@playwright/test';
import crypto from 'crypto';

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

interface MockStudent {
  id: string;
  name: string;
  totalExamsCorrected: number;
  averageGrade: string;
}

async function setupStatefulMocks(
  page: Page,
  options: { isArchived?: boolean; initialStudents?: MockStudent[] } = {}
) {
  const isArchived = Boolean(options.isArchived);
  const students: MockStudent[] = options.initialStudents
    ? options.initialStudents.map((s) => ({ ...s }))
    : [
        {
          id: 'student-1',
          name: 'Anna Beispiel',
          totalExamsCorrected: 1,
          averageGrade: '5.5',
        },
        {
          id: 'student-2',
          name: 'Ben Muster',
          totalExamsCorrected: 1,
          averageGrade: '4.8',
        },
      ];

  let nextStudentSeq = 100;
  let failNextStudentCreate = false;

  const token = createTestSessionToken('teacher-137');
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

  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: true,
        teacher: {
          id: 'teacher-137',
          name: 'Lehrperson Test',
          email: 'teacher@schule.ch',
          emailVerified: true,
          paidAiVerificationRequired: false,
        },
      }),
    })
  );

  await page.route('**/api/classes', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        classes: [
          {
            id: 'class-1',
            name: 'Sek 2a',
            subjects: ['Mathematik'],
            isArchived,
            archivedAt: isArchived ? '2026-10-01T00:00:00.000Z' : null,
            _count: { students: students.length, exams: 1 },
          },
        ],
      }),
    })
  );

  await page.route('**/api/exams', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ exams: [] }),
    })
  );

  await page.route('**/api/subjects', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ savedSubjects: ['Mathematik'] }),
    })
  );

  await page.route('**/api/classes/class-1/students', async (route) => {
    if (route.request().method() === 'POST') {
      if (failNextStudentCreate) {
        failNextStudentCreate = false;
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Serverfehler beim Speichern.' }),
        });
      }
      const body = route.request().postDataJSON() as { name?: string };
      const trimmed = (body?.name || '').trim();
      if (!trimmed) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Schülername ist erforderlich.' }),
        });
      }
      const newStudent: MockStudent = {
        id: `student-${nextStudentSeq++}`,
        name: trimmed,
        totalExamsCorrected: 0,
        averageGrade: 'N/A',
      };
      students.push(newStudent);
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ student: newStudent }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ students }),
    });
  });

  await page.route('**/api/classes/class-1', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        class: {
          id: 'class-1',
          name: 'Sek 2a',
          createdAt: '2026-09-01T00:00:00.000Z',
          teacherId: 'teacher-137',
          subjects: ['Mathematik'],
          isArchived,
          archivedAt: isArchived ? '2026-10-01T00:00:00.000Z' : null,
        },
        stats: {
          averageGrade: '5.1',
          passRate: '100',
          highestGrade: '5.5',
          lowestGrade: '4.8',
          stdDev: '0.35',
          totalSubmissions: 2,
          gradeDistribution: {},
        },
        students,
        exams: [
          {
            id: 'exam-1',
            title: 'Bruchrechnen 1',
            subject: 'Mathematik',
            maxPoints: 20,
            submissionsCount: 2,
            averageGrade: '5.1',
          },
        ],
      }),
    })
  );

  await page.route('**/api/exams/exam-1', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        exam: {
          id: 'exam-1',
          title: 'Bruchrechnen 1',
          classId: 'class-1',
          className: 'Sek 2a',
          isClassArchived: isArchived,
          subject: 'Mathematik',
          maxPoints: 20,
          rubricText: 'Aufgabe 1: 4 P.',
          examTemplateText: 'Aufgabe 1',
          gradingNotes: '',
          gradingFormula: 'LINEAR_60',
          gradeRounding: '0.1',
          isApproved: true,
          isGenerated: false,
        },
        stats: {
          averageGrade: '5.1',
          passRate: '100',
          totalSubmissions: 2,
        },
        roster: students.map((s) => ({
          studentId: s.id,
          studentName: s.name,
          status: s.totalExamsCorrected > 0 ? 'COMPLETED' : 'UNSTARTED',
          earnedPoints: s.totalExamsCorrected > 0 ? 18 : 'N/A',
          grade: s.totalExamsCorrected > 0 ? s.averageGrade : 'N/A',
          date: s.totalExamsCorrected > 0 ? '08.11.2026' : '—',
          submissionId: s.totalExamsCorrected > 0 ? `sub-${s.id}` : null,
        })),
        failedSubmissions: [],
        taskAnalysis: null,
      }),
    })
  );

  return {
    students,
    triggerNextCreateFailure: () => {
      failNextStudentCreate = true;
    },
  };
}

test.describe('Issues #137 & #138: Add missing students from exam/class list & continuous multi-add', () => {
  test('Exam page (#137 + #138): non-empty roster entry points, single add, continuous Enter-add, duplicates, validation, cancel/reopen, error recovery, and persistence', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const state = await setupStatefulMocks(page);

    await page.goto('/exams/exam-1');
    await expect(page.getByText('Korrektur-Status (Klassenliste)')).toBeVisible();
    await expect(page.getByText('Anna Beispiel')).toBeVisible();

    // #137: Both header and footer add buttons are present even when roster already has students
    const headerAddBtn = page.getByTestId('exam-roster-header-add-student');
    const footerAddBtn = page.getByTestId('exam-roster-footer-add-student');
    await expect(headerAddBtn).toBeVisible();
    await expect(footerAddBtn).toBeVisible();

    // 1. Validation: submitting whitespace shows error and does not call API
    await headerAddBtn.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const nameInput = dialog.getByLabel('Vor- und Nachname');
    await nameInput.fill('   ');
    await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
    await expect(dialog.getByText('Bitte gib einen Schülernamen an.')).toBeVisible();

    // 2. Cancel & Reopen resets transient state
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
    await footerAddBtn.click();
    await expect(dialog).toBeVisible();
    await expect(nameInput).toHaveValue('');
    await expect(dialog.getByText('Bitte gib einen Schülernamen an.')).toBeHidden();

    // 3. Normal single add (checkbox unchecked -> closes after submit)
    await nameInput.fill('Sophie Meier');
    await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Sophie Meier')).toBeVisible();

    // 4. Continuous multi-add (#138): keep-open checkbox + Enter key keeps dialog open & focused
    await headerAddBtn.click();
    await expect(dialog).toBeVisible();
    const keepOpenCheckbox = dialog.getByLabel('Weitere/n Schüler/in hinzufügen');
    await keepOpenCheckbox.check();
    await expect(dialog.getByRole('button', { name: 'Hinzufügen & weiter' })).toBeVisible();

    await nameInput.fill('Liam Weber');
    await nameInput.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('add-student-success-banner')).toContainText(
      '„Liam Weber“ wurde hinzugefügt.'
    );
    await expect(nameInput).toHaveValue('');
    await expect(nameInput).toBeFocused();

    // Add second student in the same session via Enter
    await nameInput.fill('Mia Keller');
    await nameInput.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('add-student-success-banner')).toContainText(
      '„Mia Keller“ wurde hinzugefügt. (2 in dieser Sitzung)'
    );
    await expect(nameInput).toHaveValue('');
    await expect(nameInput).toBeFocused();

    // 5. Duplicate detection within the same keep-open session (case-insensitive + whitespace)
    await nameInput.fill('  liam  weber ');
    await nameInput.press('Enter');
    await expect(
      dialog.getByText('Ein/e Schüler/in mit diesem Namen existiert bereits in dieser Klasse')
    ).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Trotzdem hinzufügen' })).toBeVisible();

    // Editing the input clears the duplicate warning
    await nameInput.fill('Noah Graf');
    await expect(
      dialog.getByText('Ein/e Schüler/in mit diesem Namen existiert bereits in dieser Klasse')
    ).toBeHidden();

    // 6. Error recovery: API failure preserves typed input and allows immediate retry
    state.triggerNextCreateFailure();
    await nameInput.press('Enter');
    await expect(dialog.getByText('Serverfehler beim Speichern.')).toBeVisible();
    await expect(nameInput).toHaveValue('Noah Graf');

    // Retry succeeds
    await dialog.getByRole('button', { name: 'Hinzufügen & weiter' }).click();
    await expect(dialog.getByTestId('add-student-success-banner')).toContainText(
      '„Noah Graf“ wurde hinzugefügt. (3 in dieser Sitzung)'
    );

    // Close with "Fertig"
    await dialog.getByRole('button', { name: 'Fertig' }).click();
    await expect(dialog).toBeHidden();

    // 7. Persistence across page reload
    await page.reload();
    await expect(page.getByText('Sophie Meier')).toBeVisible();
    await expect(page.getByText('Liam Weber')).toBeVisible();
    await expect(page.getByText('Mia Keller')).toBeVisible();
    await expect(page.getByText('Noah Graf')).toBeVisible();
  });

  test('Class page (#137 + #138): footer add button on non-empty table & continuous "Schüler/in einschreiben" flow', async ({
    page,
  }) => {
    await setupStatefulMocks(page);

    await page.goto('/classes/class-1');
    await expect(page.getByText('Klassenliste (Schüler/innen)')).toBeVisible();
    await expect(page.getByText('Anna Beispiel')).toBeVisible();

    // #137: Footer add button is visible below the non-empty student table
    const classFooterAddBtn = page.getByTestId('class-roster-footer-add-student');
    await expect(classFooterAddBtn).toBeVisible();
    await classFooterAddBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Schüler/in einschreiben')).toBeVisible();

    const nameInput = dialog.getByLabel('Name des Schülers / der Schülerin');
    await dialog.getByLabel('Weitere/n Schüler/in hinzufügen').check();
    await expect(dialog.getByRole('button', { name: 'Einschreiben & weiter' })).toBeVisible();

    await nameInput.fill('Elena Frei');
    await nameInput.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('add-student-success-banner')).toContainText(
      '„Elena Frei“ wurde hinzugefügt.'
    );
    await expect(nameInput).toBeFocused();

    // Duplicate check against existing class list ("Anna Beispiel")
    await nameInput.fill('anna beispiel');
    await nameInput.press('Enter');
    await expect(
      dialog.getByText('Ein/e Schüler/in mit diesem Namen existiert bereits in dieser Klasse')
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Trotzdem hinzufügen' }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('add-student-success-banner')).toContainText(
      '(2 in dieser Sitzung)'
    );

    await dialog.getByRole('button', { name: 'Fertig' }).click();
    await expect(dialog).toBeHidden();

    await page.reload();
    await expect(page.getByText('Elena Frei')).toBeVisible();
  });

  test('Archive handling (#137): add buttons are disabled/hidden for archived classes', async ({
    page,
  }) => {
    await setupStatefulMocks(page, { isArchived: true });

    await page.goto('/exams/exam-1');
    await expect(page.getByTestId('exam-roster-header-add-student')).toBeDisabled();
    await expect(page.getByTestId('exam-roster-footer-add-student')).toBeDisabled();

    await page.goto('/classes/class-1');
    await expect(page.getByTestId('class-roster-footer-add-student')).toHaveCount(0);
  });

  test('Mobile layout (375x667): no horizontal overflow on exam/class pages or inside AddStudentDialog', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await setupStatefulMocks(page);

    await page.goto('/exams/exam-1');
    await expect(page.getByTestId('exam-roster-header-add-student')).toBeVisible();
    await expect(page.getByTestId('exam-roster-footer-add-student')).toBeVisible();

    const examPageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(examPageOverflow).toBe(false);

    await page.getByTestId('exam-roster-header-add-student').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(375);

    const submitBtnBox = await dialog.getByRole('button', { name: 'Hinzufügen' }).boundingBox();
    expect(submitBtnBox).not.toBeNull();
    expect(submitBtnBox!.x + submitBtnBox!.width).toBeLessThanOrEqual(375);
  });
});
