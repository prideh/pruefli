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

interface MockSubmission {
  id: string;
  examId: string;
  examTitle: string;
  subject: string;
  gradeRaw: number;
  gradeRounded: string;
  earnedPoints: number;
  maxPoints: number;
  taskCount: number;
  scanCount: number;
}

interface MockStudent {
  id: string;
  name: string;
  isArchived: boolean;
  archivedAt: string | null;
  submissions: MockSubmission[];
}

async function setupStatefulArchiveMocks(page: Page) {
  const students: MockStudent[] = [
    {
      id: 'student-anna',
      name: 'Anna Beispiel',
      isArchived: false,
      archivedAt: null,
      submissions: [
        {
          id: 'sub-anna-1',
          examId: 'exam-1',
          examTitle: 'Bruchrechnen 1',
          subject: 'Mathematik',
          gradeRaw: 6.0,
          gradeRounded: '6.0',
          earnedPoints: 20,
          maxPoints: 20,
          taskCount: 4,
          scanCount: 1,
        },
      ],
    },
    {
      id: 'student-ben',
      name: 'Ben Archivtest',
      isArchived: false,
      archivedAt: null,
      submissions: [
        {
          id: 'sub-ben-1',
          examId: 'exam-1',
          examTitle: 'Bruchrechnen 1',
          subject: 'Mathematik',
          gradeRaw: 4.0,
          gradeRounded: '4.0',
          earnedPoints: 12,
          maxPoints: 20,
          taskCount: 4,
          scanCount: 1,
        },
        {
          id: 'sub-ben-2',
          examId: 'exam-2',
          examTitle: 'Geometrie 2',
          subject: 'Mathematik',
          gradeRaw: 4.0,
          gradeRounded: '4.0',
          earnedPoints: 12,
          maxPoints: 20,
          taskCount: 5,
          scanCount: 2,
        },
      ],
    },
    {
      id: 'student-zero',
      name: 'QA Zaehler Test',
      isArchived: false,
      archivedAt: null,
      submissions: [],
    },
  ];

  const computeImpact = (student: MockStudent) => {
    const submissionsCount = student.submissions.length;
    const taskCorrectionsCount = student.submissions.reduce((sum, s) => sum + s.taskCount, 0);
    const scanFilesCount = student.submissions.reduce((sum, s) => sum + s.scanCount, 0);
    const subLabel = submissionsCount === 1 ? '1 Arbeit' : `${submissionsCount} Arbeiten`;
    const taskLabel =
      taskCorrectionsCount === 1
        ? '1 Aufgaben-Korrektur'
        : `${taskCorrectionsCount} Aufgaben-Korrekturen`;
    const scanLabel = scanFilesCount === 1 ? '1 Scan-Datei' : `${scanFilesCount} Scan-Dateien`;
    return {
      submissionsCount,
      taskCorrectionsCount,
      scanFilesCount,
      summaryText: `${subLabel}, ${taskLabel}, ${scanLabel}`,
    };
  };

  const computeClassStats = () => {
    const allSubs = students.flatMap((s) => s.submissions);
    const totalSubmissions = allSubs.length;
    if (totalSubmissions === 0) {
      return {
        averageGrade: 'N/A',
        passRate: '0%',
        highestGrade: 'N/A',
        lowestGrade: 'N/A',
        stdDev: '0.00',
        totalSubmissions: 0,
        gradeDistribution: {
          '1.0-2.0': 0,
          '2.0-3.0': 0,
          '3.0-4.0': 0,
          '4.0-5.0': 0,
          '5.0-6.0': 0,
        },
      };
    }
    const avg = allSubs.reduce((sum, s) => sum + s.gradeRaw, 0) / totalSubmissions;
    return {
      averageGrade: avg.toFixed(2),
      passRate: '100.0%',
      highestGrade: Math.max(...allSubs.map((s) => s.gradeRaw)).toFixed(1),
      lowestGrade: Math.min(...allSubs.map((s) => s.gradeRaw)).toFixed(1),
      stdDev: '0.50',
      totalSubmissions,
      gradeDistribution: {
        '1.0-2.0': 0,
        '2.0-3.0': 0,
        '3.0-4.0': 0,
        '4.0-5.0': allSubs.filter((s) => s.gradeRaw >= 4.0 && s.gradeRaw < 5.0).length,
        '5.0-6.0': allSubs.filter((s) => s.gradeRaw >= 5.0).length,
      },
    };
  };

  const formatRosterStudent = (s: MockStudent) => {
    const avg =
      s.submissions.length > 0
        ? (
            s.submissions.reduce((sum, sub) => sum + sub.gradeRaw, 0) / s.submissions.length
          ).toFixed(2)
        : 'N/A';
    return {
      id: s.id,
      name: s.name,
      totalExamsCorrected: s.submissions.length,
      averageGrade: avg,
      isArchived: s.isArchived,
      archivedAt: s.archivedAt,
      deletionImpact: computeImpact(s),
    };
  };

  const token = createTestSessionToken('teacher-143');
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
          id: 'teacher-143',
          name: 'Lehrperson Test',
          email: 'teacher@schule.ch',
          emailVerified: true,
          paidAiVerificationRequired: false,
        },
      }),
    })
  );

  await page.route('**/api/subjects', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ savedSubjects: ['Mathematik'] }),
    })
  );

  await page.route('**/api/classes', (route) => {
    const activeCount = students.filter((s) => !s.isArchived).length;
    const archivedCount = students.filter((s) => s.isArchived).length;
    const stats = computeClassStats();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        classes: [
          {
            id: 'class-1',
            name: 'Sek 2a',
            createdAt: '2026-09-01T00:00:00.000Z',
            subjects: ['Mathematik'],
            isArchived: false,
            archivedAt: null,
            _count: { students: activeCount, exams: 2 },
            archivedStudentsCount: archivedCount,
            totalExams: 2,
            totalSubmissions: stats.totalSubmissions,
            averageGrade: stats.averageGrade,
          },
        ],
      }),
    });
  });

  await page.route('**/api/classes/class-1/students**', (route) => {
    const activeStudents = students
      .filter((s) => !s.isArchived)
      .map((s) => ({ id: s.id, name: s.name, classId: 'class-1', isArchived: false }));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ students: activeStudents }),
    });
  });

  await page.route('**/api/classes/class-1/exams', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        exams: [
          { id: 'exam-1', title: 'Bruchrechnen 1', subject: 'Mathematik', maxPoints: 20 },
          { id: 'exam-2', title: 'Geometrie 2', subject: 'Mathematik', maxPoints: 20 },
        ],
      }),
    })
  );

  await page.route('**/api/classes/class-1', (route) => {
    const stats = computeClassStats();
    const active = students.filter((s) => !s.isArchived).map(formatRosterStudent);
    const archived = students.filter((s) => s.isArchived).map(formatRosterStudent);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        class: {
          id: 'class-1',
          name: 'Sek 2a',
          createdAt: '01.09.2026',
          teacherId: 'teacher-143',
          subjects: ['Mathematik'],
          isArchived: false,
          archivedAt: null,
          activeStudentsCount: active.length,
          archivedStudentsCount: archived.length,
        },
        stats,
        students: active,
        archivedStudents: archived,
        exams: [
          {
            id: 'exam-1',
            title: 'Bruchrechnen 1',
            subject: 'Mathematik',
            maxPoints: 20,
            submissionsCount: students
              .flatMap((s) => s.submissions)
              .filter((sub) => sub.examId === 'exam-1').length,
            averageGrade: stats.averageGrade,
          },
        ],
      }),
    });
  });

  await page.route('**/api/submissions**', (route) => {
    const activeStudents = students
      .filter((s) => !s.isArchived)
      .map((s) => ({ id: s.id, name: s.name }));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        submissions: [],
        studentsByClass: { 'class-1': activeStudents },
        allExams: [
          {
            id: 'exam-1',
            title: 'Bruchrechnen 1',
            subject: 'Mathematik',
            classId: 'class-1',
            className: 'Sek 2a',
          },
        ],
        totalExamsCount: 2,
      }),
    });
  });

  await page.route('**/api/students/*', async (route) => {
    const url = new URL(route.request().url());
    const studentId = url.pathname.split('/').pop() || '';
    const idx = students.findIndex((s) => s.id === studentId);
    if (idx === -1) {
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Schüler nicht gefunden.' }),
      });
    }
    const student = students[idx];
    const method = route.request().method();

    if (method === 'GET') {
      const impact = computeImpact(student);
      const classStats = computeClassStats();
      const studentAvg =
        student.submissions.length > 0
          ? (
              student.submissions.reduce((sum, s) => sum + s.gradeRaw, 0) /
              student.submissions.length
            ).toFixed(2)
          : 'N/A';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          student: {
            id: student.id,
            name: student.name,
            classId: 'class-1',
            className: 'Sek 2a',
            isClassArchived: false,
            isArchived: student.isArchived,
            archivedAt: student.archivedAt,
            deletionImpact: impact,
            createdAt: '01.09.2026',
          },
          deletionImpact: impact,
          stats: {
            averageGrade: studentAvg,
            classAverage: classStats.averageGrade,
            totalExamsCorrected: student.submissions.length,
            status: student.submissions.length > 0 ? 'Genügend' : 'Keine Daten',
            strengths: [],
            weaknesses: [],
            helpfulTips: [],
          },
          trajectory: [],
          submissions: student.submissions.map((sub) => ({
            id: sub.id,
            examTitle: sub.examTitle,
            subject: sub.subject,
            points: `${sub.earnedPoints.toFixed(1)} / ${sub.maxPoints}`,
            grade: sub.gradeRounded,
            status: 'COMPLETED',
            date: '10.09.2026',
          })),
        }),
      });
    }

    if (method === 'PUT' || method === 'PATCH') {
      const body = route.request().postDataJSON() as { archived?: boolean };
      if (typeof body?.archived === 'boolean') {
        student.isArchived = body.archived;
        student.archivedAt = body.archived ? '2026-12-31T12:00:00.000Z' : null;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            student: formatRosterStudent(student),
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, student }),
      });
    }

    if (method === 'DELETE') {
      if (!student.isArchived) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error:
              'Aktive Schüler/innen können nicht direkt gelöscht werden. Bitte archiviere die Person zuerst.',
          }),
        });
      }
      const body = route.request().postDataJSON() as {
        confirmName?: string;
        confirmDataLoss?: boolean;
      };
      if ((body?.confirmName || '').trim() !== student.name.trim()) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error: `Zur Bestätigung muss der exakte Name „${student.name}“ eingegeben werden.`,
          }),
        });
      }
      const impact = computeImpact(student);
      if (impact.submissionsCount > 0 && body?.confirmDataLoss === false) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error:
              'Bitte bestätige ausdrücklich, dass die vorhandenen bewerteten Arbeiten unwiderruflich gelöscht werden sollen.',
          }),
        });
      }
      students.splice(idx, 1);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          message: `Die archivierte Person „${student.name}“ (${impact.summaryText}) wurde endgültig und unwiderruflich gelöscht.`,
          deletedImpact: impact,
        }),
      });
    }

    return route.continue();
  });

  return { students };
}

test.describe('Issue #143: Schüler/innen archivieren & geschützt endgültig löschen', () => {
  test('Klassenliste: Archivieren, Wiederherstellen, Statistik-Erhalt und geschütztes endgültiges Löschen (mit & ohne Arbeiten) ohne Reload', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await setupStatefulArchiveMocks(page);

    await page.goto('/classes/class-1');
    await expect(page.getByText('Klassenliste (Schüler/innen)')).toBeVisible();
    // Initial class average: (6.0 + 4.0 + 4.0) / 3 = 4.67
    await expect(page.getByText('4.67').first()).toBeVisible();
    await expect(page.getByTestId('class-students-tab-active')).toContainText(
      'Aktive Schüler/innen (3)'
    );
    await expect(page.getByTestId('class-students-tab-archived')).toContainText('Archiviert (0)');

    // 1. Active roster rows offer "Archivieren" instead of a direct delete button
    const activeTable = page.getByTestId('active-students-table');
    const benRow = activeTable.getByRole('row', { name: /Ben Archivtest/ });
    await expect(benRow.getByRole('button', { name: 'Archivieren' })).toBeVisible();
    await expect(benRow.getByRole('button', { name: /löschen/i })).toHaveCount(0);

    // 2. Archive Ben Archivtest -> moves to Archiviert, active counter updates, class average stays 4.67!
    await benRow.getByRole('button', { name: 'Archivieren' }).click();
    const archiveDialog = page.getByRole('dialog');
    await expect(archiveDialog).toBeVisible();
    await expect(archiveDialog).toContainText('Klassenschnitt');
    await archiveDialog.getByTestId('confirm-archive-student-button').click();
    await expect(archiveDialog).toBeHidden();

    // Live update without reload: active count drops to 2, archived becomes 1, class average STAYS 4.67
    await expect(page.getByTestId('class-students-tab-active')).toContainText(
      'Aktive Schüler/innen (2)'
    );
    await expect(page.getByTestId('class-students-tab-archived')).toContainText('Archiviert (1)');
    await expect(activeTable).not.toContainText('Ben Archivtest');
    await expect(page.getByText('4.67').first()).toBeVisible();

    // 3. Switch to Archiviert tab -> Wiederherstellen brings Ben back to active roster
    await page.getByTestId('class-students-tab-archived').click();
    const archivedTable = page.getByTestId('archived-students-table');
    const benArchivedRow = archivedTable.getByRole('row', { name: /Ben Archivtest/ });
    await expect(benArchivedRow).toBeVisible();
    await benArchivedRow.getByRole('button', { name: 'Wiederherstellen' }).click();

    await expect(page.getByTestId('class-students-tab-active')).toContainText(
      'Aktive Schüler/innen (3)'
    );
    await expect(page.getByTestId('class-students-tab-archived')).toContainText('Archiviert (0)');

    // 4. Archive Ben again and perform protected permanent delete (2 Arbeiten, 9 Aufgaben-Korrekturen, 3 Scan-Dateien)
    await page.getByTestId('class-students-tab-active').click();
    await page
      .getByTestId('active-students-table')
      .getByRole('row', { name: /Ben Archivtest/ })
      .getByRole('button', { name: 'Archivieren' })
      .click();
    await page.getByTestId('confirm-archive-student-button').click();
    await expect(page.getByTestId('class-students-tab-archived')).toContainText('Archiviert (1)');

    await page.getByTestId('class-students-tab-archived').click();
    await page
      .getByTestId('archived-students-table')
      .getByRole('row', { name: /Ben Archivtest/ })
      .getByRole('button', { name: 'Endgültig löschen' })
      .click();

    const deleteDialog = page.getByRole('dialog');
    await expect(deleteDialog).toBeVisible();
    await expect(deleteDialog.getByTestId('student-deletion-impact-summary')).toHaveText(
      '2 Arbeiten, 9 Aufgaben-Korrekturen, 3 Scan-Dateien'
    );
    await expect(deleteDialog).toContainText('der Klassenschnitt ändert sich danach');

    const confirmBtn = deleteDialog.getByTestId('confirm-permanent-delete-student-button');
    const nameInput = deleteDialog.getByTestId('student-delete-confirm-name-input');
    const dataLossCheckbox = deleteDialog.getByTestId('student-delete-dataloss-checkbox');

    // Wrong name -> disabled
    await expect(confirmBtn).toBeDisabled();
    await nameInput.fill('ben archivtest');
    await expect(confirmBtn).toBeDisabled();

    // Exact name without checkbox -> still disabled because 2 graded works exist
    await nameInput.fill('Ben Archivtest');
    await expect(confirmBtn).toBeDisabled();

    // Checking explicit data-loss checkbox -> enabled
    await expect(deleteDialog).toContainText(
      'Ich weiss, dass 2 bewertete Arbeiten gelöscht werden'
    );
    await dataLossCheckbox.check();
    await expect(confirmBtn).toBeEnabled();

    // Confirm deletion -> Ben removed, class average updates immediately from 4.67 to 6.00 without reload!
    await confirmBtn.click();
    await expect(deleteDialog).toBeHidden();
    await expect(page.getByTestId('student-action-success-alert')).toContainText(
      'Die archivierte Person „Ben Archivtest“ (2 Arbeiten, 9 Aufgaben-Korrekturen, 3 Scan-Dateien) wurde endgültig und unwiderruflich gelöscht.'
    );
    await expect(page.getByTestId('class-students-tab-archived')).toContainText('Archiviert (0)');
    await expect(page.getByText('6.00').first()).toBeVisible();

    // 5. Randfall: Kind mit 0 Arbeiten ("QA Zaehler Test") -> archive & delete directly without extra checkbox
    await page.getByTestId('class-students-tab-active').click();
    await page
      .getByTestId('active-students-table')
      .getByRole('row', { name: /QA Zaehler Test/ })
      .getByRole('button', { name: 'Archivieren' })
      .click();
    await page.getByTestId('confirm-archive-student-button').click();

    await page.getByTestId('class-students-tab-archived').click();
    await page
      .getByTestId('archived-students-table')
      .getByRole('row', { name: /QA Zaehler Test/ })
      .getByRole('button', { name: 'Endgültig löschen' })
      .click();

    const zeroDialog = page.getByRole('dialog');
    await expect(zeroDialog.getByTestId('student-deletion-impact-summary')).toHaveText(
      '0 Arbeiten, 0 Aufgaben-Korrekturen, 0 Scan-Dateien'
    );
    await expect(zeroDialog.getByTestId('student-delete-dataloss-checkbox')).toHaveCount(0);
    await zeroDialog.getByTestId('student-delete-confirm-name-input').fill('QA Zaehler Test');
    await expect(zeroDialog.getByTestId('confirm-permanent-delete-student-button')).toBeEnabled();
    await zeroDialog.getByTestId('confirm-permanent-delete-student-button').click();
    await expect(zeroDialog).toBeHidden();
    await expect(page.getByTestId('class-students-tab-active')).toContainText(
      'Aktive Schüler/innen (1)'
    );
  });

  test('Schülerprofil (/students/[id]): Archivieren, Wiederherstellen und endgültiges Löschen mit Weiterleitung', async ({
    page,
  }) => {
    test.setTimeout(60000);
    await setupStatefulArchiveMocks(page);

    await page.goto('/students/student-zero');
    await expect(page.getByText('QA Zaehler Test (Profil)')).toBeVisible();

    await page.getByTestId('student-profile-archive-button').click();
    await page.getByTestId('confirm-archive-student-button').click();

    await expect(page.getByTestId('student-archived-chip')).toBeVisible();
    await expect(page.getByTestId('student-profile-unarchive-button')).toBeVisible();
    await expect(page.getByTestId('student-profile-permanent-delete-button')).toBeVisible();

    await page.getByTestId('student-profile-permanent-delete-button').click();
    const deleteDialog = page.getByRole('dialog');
    await expect(deleteDialog.getByTestId('student-deletion-impact-summary')).toContainText(
      '0 Arbeiten'
    );
    await deleteDialog.getByTestId('student-delete-confirm-name-input').fill('QA Zaehler Test');
    await deleteDialog.getByTestId('confirm-permanent-delete-student-button').click();

    await expect(page).toHaveURL(/\/classes\/class-1/);
    await expect(page.getByTestId('student-action-success-alert')).toContainText('QA Zaehler Test');
  });

  test('Korrektur-Wizard (/dashboard): archiviertes Kind verschwindet aus der Auswahl und Zähler aktualisieren sich live', async ({
    page,
  }) => {
    test.setTimeout(60000);
    const { students } = await setupStatefulArchiveMocks(page);

    // Archive Ben Archivtest before visiting dashboard
    const ben = students.find((s) => s.id === 'student-ben')!;
    ben.isArchived = true;
    ben.archivedAt = '2026-12-31T12:00:00.000Z';

    await page.goto('/dashboard');
    await expect(page.getByText('Sek 2a (2 Schüler)')).toBeVisible({ timeout: 15000 });

    // Open student assignment dropdown in wizard -> Ben Archivtest must NOT appear
    await page.getByLabel('Schüler-Zuordnung').click();
    await expect(page.getByRole('option', { name: /Anna Beispiel/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /QA Zaehler Test/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /Ben Archivtest/ })).toHaveCount(0);
    await expect(page.getByRole('option', { name: /Automatische Namenserkennung/ })).toBeVisible();
  });
});
