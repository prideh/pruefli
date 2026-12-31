import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  archiveStudent,
  unarchiveStudent,
  isStudentArchived,
  getStudentArchivedAt,
  getArchivedStudentIds,
  getArchivedStudentsMap,
  deleteStudentArchive,
  deleteStudentArchives,
  resetStudentArchiveMemoryState,
  computeStudentDeletionImpact,
  formatStudentDeletionConsequences,
  isStudentDeleteConfirmationValid,
  formatStudentDataLossCheckboxLabel,
  formatStudentDeletedCompletionMessage,
} from '@/lib/student-archive';
import { archiveClass, resetClassArchiveMemoryState } from '@/lib/class-archive';
import { resolveWizardStudentSelection } from '@/lib/ux-polish';
import { GET as getClasses } from '@/app/api/classes/route';
import { GET as getClassDetails, DELETE as deleteClass } from '@/app/api/classes/[id]/route';
import { GET as getClassStudents } from '@/app/api/classes/[id]/students/route';
import {
  GET as getStudentDetails,
  PUT as updateStudentPut,
  PATCH as updateStudentPatch,
  DELETE as deleteStudent,
} from '@/app/api/students/[id]/route';
import { GET as getExamDetails } from '@/app/api/exams/[id]/route';
import { GET as getSubmissions } from '@/app/api/submissions/route';
import {
  GET as getSubmissionDetails,
  PATCH as reassignSubmissionPatch,
} from '@/app/api/submissions/[id]/route';
import { GET as getMobileRelay } from '@/app/api/mobile-relay/route';
import * as sessionModule from '@/lib/session';
import * as storageCleanupModule from '@/lib/storage-cleanup';
import * as jwtModule from '@/lib/jwt';
import { db } from '@/lib/db';

vi.mock('@/lib/session', () => ({
  getSession: vi.fn(),
}));

vi.mock('@/lib/jwt', () => ({
  signMobileRelayToken: vi.fn(),
  verifyMobileRelayToken: vi.fn(),
}));

vi.mock('@/lib/relay-store', () => ({
  getScannedRelayDocumentAsync: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/email-verification', () => ({
  requireVerifiedEmailForApi: vi.fn().mockResolvedValue(null),
  requireVerifiedEmailForPaidAi: vi.fn().mockResolvedValue(null),
  isEmailVerified: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/lib/cache', () => ({
  serverCache: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    invalidateTags: vi.fn().mockResolvedValue(undefined),
  },
  CacheTags: {
    teacher: vi.fn((id: string) => `teacher:${id}`),
    class: vi.fn((t: string, id: string) => `teacher:${t}:class:${id}`),
    classes: vi.fn((id: string) => `teacher:${id}:classes`),
    exam: vi.fn((t: string, id: string) => `teacher:${t}:exam:${id}`),
    exams: vi.fn((id: string) => `teacher:${id}:exams`),
    student: vi.fn((t: string, id: string) => `teacher:${t}:student:${id}`),
    students: vi.fn((id: string) => `teacher:${id}:students`),
    submission: vi.fn((t: string, id: string) => `teacher:${t}:submission:${id}`),
    submissions: vi.fn((id: string) => `teacher:${id}:submissions`),
    logs: vi.fn((id: string) => `teacher:${id}:logs`),
  },
  invalidateClassCache: vi.fn().mockResolvedValue(undefined),
  invalidateExamCache: vi.fn().mockResolvedValue(undefined),
  invalidateStudentCache: vi.fn().mockResolvedValue(undefined),
  invalidateSubmissionCache: vi.fn().mockResolvedValue(undefined),
  invalidateLogsCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/storage-cleanup', () => {
  class MockStorageCleanupError extends Error {
    public readonly failedFiles: Array<{ submissionId: string; url: string; error: string }>;
    constructor(
      message: string,
      failedFiles: Array<{ submissionId: string; url: string; error: string }> = []
    ) {
      super(message);
      this.name = 'StorageCleanupError';
      this.failedFiles = failedFiles;
    }
  }
  return {
    deleteClassScanFiles: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    deleteStudentScanFiles: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    deleteExamScanFiles: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    StorageCleanupError: MockStorageCleanupError,
  };
});

vi.mock('@/lib/db', () => ({
  db: {
    teacher: {
      findUnique: vi.fn(),
    },
    class: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
    student: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    exam: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    submission: {
      count: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    correctionLog: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

describe('Schüler/innen archivieren & geschützt endgültig löschen (#143)', () => {
  const teacherId = 'teacher-143';
  const classId = 'class-143';
  const activeStudentId = 'student-active-1';
  const archivedStudentId = 'student-archived-2';

  beforeEach(() => {
    vi.clearAllMocks();
    resetStudentArchiveMemoryState();
    resetClassArchiveMemoryState();
    vi.mocked(sessionModule.getSession).mockResolvedValue({
      userId: teacherId,
    });
    vi.mocked(storageCleanupModule.deleteStudentScanFiles).mockResolvedValue({ deletedCount: 0 });
    vi.mocked(storageCleanupModule.deleteClassScanFiles).mockResolvedValue({ deletedCount: 0 });
  });

  describe('1. Persistenz-Hilfsfunktionen (lib/student-archive.ts)', () => {
    it('archiviert, prüft, listet und stellt Schüler/innen sauber wieder her', async () => {
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
      expect(await getStudentArchivedAt(archivedStudentId)).toBeNull();

      const archivedDate = await archiveStudent(archivedStudentId);
      expect(archivedDate).toBeInstanceOf(Date);
      expect(await isStudentArchived(archivedStudentId)).toBe(true);
      expect(await getStudentArchivedAt(archivedStudentId)).toEqual(archivedDate);

      const archivedIds = await getArchivedStudentIds([activeStudentId, archivedStudentId]);
      expect(archivedIds.has(archivedStudentId)).toBe(true);
      expect(archivedIds.has(activeStudentId)).toBe(false);

      const archivedMap = await getArchivedStudentsMap([activeStudentId, archivedStudentId]);
      expect(archivedMap.get(archivedStudentId)).toEqual(archivedDate);
      expect(archivedMap.has(activeStudentId)).toBe(false);

      await unarchiveStudent(archivedStudentId);
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
      expect(await getStudentArchivedAt(archivedStudentId)).toBeNull();
    });

    it('bereinigt einzelne und mehrere Archiv-Einträge bei endgültiger Löschung', async () => {
      await archiveStudent(activeStudentId);
      await archiveStudent(archivedStudentId);

      await deleteStudentArchive(activeStudentId);
      expect(await isStudentArchived(activeStudentId)).toBe(false);
      expect(await isStudentArchived(archivedStudentId)).toBe(true);

      await deleteStudentArchives([archivedStudentId]);
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
    });
  });

  describe('2. Impact-Berechnung, Formatierung, Checkbox-Text & Namensbestätigung', () => {
    it('berechnet Impact für 0 Arbeiten korrekt', () => {
      const impact = computeStudentDeletionImpact([]);
      expect(impact).toEqual({
        submissionsCount: 0,
        taskCorrectionsCount: 0,
        scanFilesCount: 0,
      });
      expect(formatStudentDeletionConsequences(impact)).toBe(
        '0 Arbeiten, 0 Aufgaben-Korrekturen, 0 Scan-Dateien'
      );
    });

    it('formatiert Singular-Fälle (1 Arbeit, 1 Aufgaben-Korrektur, 1 Scan-Datei) und Checkbox-Text exakt', () => {
      const impact = computeStudentDeletionImpact([
        { studentExamUrl: '/uploads/scan-single.pdf', _count: { tasks: 1 } },
      ]);
      expect(impact).toEqual({
        submissionsCount: 1,
        taskCorrectionsCount: 1,
        scanFilesCount: 1,
      });
      expect(formatStudentDeletionConsequences(impact)).toBe(
        '1 Arbeit, 1 Aufgaben-Korrektur, 1 Scan-Datei'
      );
      expect(formatStudentDataLossCheckboxLabel(1)).toBe(
        'Ich weiss, dass 1 bewertete Arbeit gelöscht wird'
      );
    });

    it('zählt Arbeiten, Aufgaben-Korrekturen und mehrseitige Scan-Dateien über mehrere Prüfungen derselben Klasse zusammen', () => {
      const impact = computeStudentDeletionImpact([
        {
          studentExamUrl: '/uploads/exam1-p1.pdf',
          _count: { tasks: 4 },
        },
        {
          studentExamUrl: JSON.stringify(['/uploads/exam2-p1.jpg', '/uploads/exam2-p2.jpg']),
          _count: { tasks: 6 },
        },
        {
          studentExamUrl: null,
          tasks: [{ id: 't1' }, { id: 't2' }],
        },
      ]);

      expect(impact).toEqual({
        submissionsCount: 3,
        taskCorrectionsCount: 12,
        scanFilesCount: 3,
      });
      expect(formatStudentDeletionConsequences(impact)).toBe(
        '3 Arbeiten, 12 Aufgaben-Korrekturen, 3 Scan-Dateien'
      );
      expect(formatStudentDataLossCheckboxLabel(3)).toBe(
        'Ich weiss, dass 3 bewertete Arbeiten gelöscht werden'
      );
    });

    it('prüft die Namensbestätigung strikt (exakter Match nach Trimming, case-sensitive)', () => {
      expect(isStudentDeleteConfirmationValid('QA Zaehler Test', 'QA Zaehler Test')).toBe(true);
      expect(isStudentDeleteConfirmationValid('QA Zaehler Test', '  QA Zaehler Test  ')).toBe(true);
      expect(isStudentDeleteConfirmationValid('QA Zaehler Test', 'qa zaehler test')).toBe(false);
      expect(isStudentDeleteConfirmationValid('QA Zaehler Test', 'QA Zaehler')).toBe(false);
      expect(isStudentDeleteConfirmationValid('QA Zaehler Test', '')).toBe(false);
      expect(isStudentDeleteConfirmationValid('', '')).toBe(false);
    });

    it('erzeugt die Abschlussmeldung inkl. Impact-Zusammenfassung', () => {
      expect(
        formatStudentDeletedCompletionMessage('Lena Muster', {
          submissionsCount: 2,
          taskCorrectionsCount: 7,
          scanFilesCount: 3,
        })
      ).toBe(
        'Die archivierte Person „Lena Muster“ (2 Arbeiten, 7 Aufgaben-Korrekturen, 3 Scan-Dateien) wurde endgültig und unwiderruflich gelöscht.'
      );
    });
  });

  describe('3. Archivieren, Schreibschutz, Wiederherstellen & Lesen auf /api/students/[id]', () => {
    const mockStudentRecord = {
      id: archivedStudentId,
      name: 'Lena Muster',
      classId,
      createdAt: new Date('2026-08-20T08:00:00Z'),
      updatedAt: new Date('2026-08-20T08:00:00Z'),
      class: {
        id: classId,
        name: 'Sek 2a',
        teacherId,
      },
      submissions: [
        {
          id: 'sub-1',
          examId: 'exam-1',
          status: 'COMPLETED',
          gradeRaw: 5.5,
          gradeRounded: '5.5',
          earnedPoints: 18,
          strengths: ['Saubere Schritte'],
          weaknesses: [],
          helpfulTip: 'Weiter so',
          studentExamUrl: '/uploads/lena-exam1.pdf',
          createdAt: new Date('2026-09-10T08:00:00Z'),
          exam: { title: 'Algebra 1', subject: 'Mathematik', maxPoints: 20 },
          _count: { tasks: 4 },
        },
        {
          id: 'sub-2',
          examId: 'exam-2',
          status: 'COMPLETED',
          gradeRaw: 4.5,
          gradeRounded: '4.5',
          earnedPoints: 14,
          strengths: [],
          weaknesses: ['Vorzeichen'],
          helpfulTip: null,
          studentExamUrl: JSON.stringify(['/uploads/lena-e2-p1.jpg', '/uploads/lena-e2-p2.jpg']),
          createdAt: new Date('2026-10-05T08:00:00Z'),
          exam: { title: 'Geometrie 2', subject: 'Mathematik', maxPoints: 20 },
          _count: { tasks: 5 },
        },
      ],
    };

    it('archiviert via PUT { archived: true }, schützt im Archiv vor Bearbeitung, bleibt lesbar mit Impact-Zahlen und stellt via PATCH/PUT { archived: false } wieder her', async () => {
      vi.mocked(db.student.findUnique).mockResolvedValue(
        mockStudentRecord as unknown as Awaited<ReturnType<typeof db.student.findUnique>>
      );
      vi.mocked(db.submission.findMany).mockResolvedValue([
        { gradeRaw: 5.5 },
        { gradeRaw: 4.5 },
      ] as unknown as Awaited<ReturnType<typeof db.submission.findMany>>);

      // 1. Archivieren
      const archiveRes = await updateStudentPut(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archived: true }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(archiveRes.status).toBe(200);
      const archiveJson = await archiveRes.json();
      expect(archiveJson.student.isArchived).toBe(true);
      expect(archiveJson.student.archivedAt).toBeTruthy();
      expect(await isStudentArchived(archivedStudentId)).toBe(true);

      // 2. Umbenennen im archivierten Zustand wird mit 400 abgelehnt
      const renameRes = await updateStudentPut(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Lena Geändert' }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(renameRes.status).toBe(400);
      expect((await renameRes.json()).error).toContain(
        'Archivierte Schüler/innen sind schreibgeschützt'
      );
      expect(db.student.update).not.toHaveBeenCalled();

      // 3. Profil bleibt im Archiv lesbar und liefert Impact über alle Prüfungen
      const getRes = await getStudentDetails(
        new Request(`http://localhost/api/students/${archivedStudentId}`),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(getRes.status).toBe(200);
      const getJson = await getRes.json();
      expect(getJson.student.isArchived).toBe(true);
      expect(getJson.student.archivedAt).toBeTruthy();
      expect(getJson.deletionImpact).toEqual({
        submissionsCount: 2,
        taskCorrectionsCount: 9,
        scanFilesCount: 3,
        summaryText: '2 Arbeiten, 9 Aufgaben-Korrekturen, 3 Scan-Dateien',
      });
      expect(getJson.stats.classAverage).toBe('5.00');

      // 4. Wiederherstellen via PATCH { archived: false }
      const restoreRes = await updateStudentPatch(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archived: false }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(restoreRes.status).toBe(200);
      expect((await restoreRes.json()).student.isArchived).toBe(false);
      expect(await isStudentArchived(archivedStudentId)).toBe(false);

      // 5. Nach Wiederherstellung ist Bearbeiten wieder möglich
      vi.mocked(db.student.update).mockResolvedValueOnce({
        ...mockStudentRecord,
        name: 'Lena Aktiv',
      } as unknown as Awaited<ReturnType<typeof db.student.update>>);
      const editAfterRestore = await updateStudentPut(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Lena Aktiv' }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(editAfterRestore.status).toBe(200);
    });

    it('blockiert Archivieren, wenn die übergeordnete Klasse archiviert ist', async () => {
      await archiveClass(classId);
      vi.mocked(db.student.findUnique).mockResolvedValueOnce(
        mockStudentRecord as unknown as Awaited<ReturnType<typeof db.student.findUnique>>
      );

      const res = await updateStudentPut(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archived: true }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(res.status).toBe(400);
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
    });
  });

  describe('4. Ausblendung aus Listen/Wizard/Vorschlägen bei Erhalt der Klassenstatistik', () => {
    it('trennt in GET /api/classes/[id] aktive und archivierte Kinder, behält aber bewertete Arbeiten im Klassenschnitt', async () => {
      await archiveStudent(archivedStudentId);

      vi.mocked(db.class.findFirst).mockResolvedValueOnce({
        id: classId,
        name: 'Sek 2a',
        teacherId,
        createdAt: new Date('2026-08-15T08:00:00Z'),
        students: [
          {
            id: activeStudentId,
            name: 'Anna Aktiv',
            submissions: [
              {
                id: 'sub-a',
                status: 'COMPLETED',
                gradeRaw: 6.0,
                studentExamUrl: '/uploads/a.pdf',
                exam: { maxPoints: 20 },
                _count: { tasks: 2 },
              },
            ],
          },
          {
            id: archivedStudentId,
            name: 'Ben Archiv',
            submissions: [
              {
                id: 'sub-b1',
                status: 'COMPLETED',
                gradeRaw: 4.0,
                studentExamUrl: '/uploads/b1.pdf',
                exam: { maxPoints: 20 },
                _count: { tasks: 3 },
              },
              {
                id: 'sub-b2',
                status: 'COMPLETED',
                gradeRaw: 5.0,
                studentExamUrl: JSON.stringify(['/uploads/b2-1.jpg', '/uploads/b2-2.jpg']),
                exam: { maxPoints: 20 },
                _count: { tasks: 4 },
              },
            ],
          },
        ],
        exams: [
          {
            id: 'exam-1',
            title: 'Algebra',
            subject: 'Mathematik',
            maxPoints: 20,
            createdAt: new Date('2026-09-10T08:00:00Z'),
            _count: { submissions: 3 },
            submissions: [
              { status: 'COMPLETED', gradeRaw: 6.0, studentId: activeStudentId },
              { status: 'COMPLETED', gradeRaw: 4.0, studentId: archivedStudentId },
              { status: 'COMPLETED', gradeRaw: 5.0, studentId: archivedStudentId },
            ],
          },
        ],
      } as unknown as Awaited<ReturnType<typeof db.class.findFirst>>);

      const res = await getClassDetails(new Request(`http://localhost/api/classes/${classId}`), {
        params: Promise.resolve({ id: classId }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();

      // Aktive Klassenliste enthält nur Anna Aktiv
      expect(data.students).toHaveLength(1);
      expect(data.students[0].id).toBe(activeStudentId);
      expect(data.students[0].isArchived).toBe(false);

      // Archiviert-Bereich enthält Ben Archiv mit vollständigem Impact über mehrere Prüfungen
      expect(data.archivedStudents).toHaveLength(1);
      expect(data.archivedStudents[0].id).toBe(archivedStudentId);
      expect(data.archivedStudents[0].isArchived).toBe(true);
      expect(data.archivedStudents[0].deletionImpact).toEqual({
        submissionsCount: 2,
        taskCorrectionsCount: 7,
        scanFilesCount: 3,
        summaryText: '2 Arbeiten, 7 Aufgaben-Korrekturen, 3 Scan-Dateien',
      });

      // Klassenschnitt und Statistik zählen Ben Archivs bewertete Arbeiten weiterhin mit: (6 + 4 + 5) / 3 = 5.00
      expect(data.stats.totalSubmissions).toBe(3);
      expect(data.stats.averageGrade).toBe('5.00');
      expect(data.class.activeStudentsCount).toBe(1);
      expect(data.class.archivedStudentsCount).toBe(1);
      // Klassen-Lösch-Impact zählt alle DB-Kinder (aktiv + archiviert)
      expect(data.deletionImpact.studentsCount).toBe(2);
    });

    it('zählt in GET /api/classes nur aktive Schüler im Zähler, behält aber alle Noten im Klassenschnitt', async () => {
      await archiveStudent(archivedStudentId);

      vi.mocked(db.class.findMany).mockResolvedValueOnce([
        {
          id: classId,
          name: 'Sek 2a',
          teacherId,
          createdAt: new Date('2026-08-15T08:00:00Z'),
          _count: { students: 2, exams: 1 },
          students: [{ id: activeStudentId }, { id: archivedStudentId }],
          exams: [
            {
              _count: { submissions: 2 },
              submissions: [
                { gradeRaw: 6.0, studentId: activeStudentId },
                { gradeRaw: 4.0, studentId: archivedStudentId },
              ],
            },
          ],
        },
      ] as unknown as Awaited<ReturnType<typeof db.class.findMany>>);

      const res = await getClasses(new Request('http://localhost/api/classes'));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.classes[0]._count.students).toBe(1);
      expect(data.classes[0].archivedStudentsCount).toBe(1);
      expect(data.classes[0].deletionImpact.studentsCount).toBe(2);
      expect(data.classes[0].averageGrade).toBe('5.00');
    });

    it('blendet archivierte Kinder in GET /api/classes/[id]/students standardmässig aus und liefert sie via ?status=archived', async () => {
      await archiveStudent(archivedStudentId);

      vi.mocked(db.class.findFirst).mockResolvedValue({
        id: classId,
        name: 'Sek 2a',
        teacherId,
      } as unknown as Awaited<ReturnType<typeof db.class.findFirst>>);
      vi.mocked(db.student.findMany).mockResolvedValue([
        { id: activeStudentId, name: 'Anna Aktiv', classId },
        { id: archivedStudentId, name: 'Ben Archiv', classId },
      ] as unknown as Awaited<ReturnType<typeof db.student.findMany>>);

      const activeRes = await getClassStudents(
        new Request(`http://localhost/api/classes/${classId}/students`),
        { params: Promise.resolve({ id: classId }) }
      );
      expect(activeRes.status).toBe(200);
      const activeData = await activeRes.json();
      expect(activeData.students.map((s: { id: string }) => s.id)).toEqual([activeStudentId]);

      const archivedRes = await getClassStudents(
        new Request(`http://localhost/api/classes/${classId}/students?status=archived`),
        { params: Promise.resolve({ id: classId }) }
      );
      expect(archivedRes.status).toBe(200);
      const archivedData = await archivedRes.json();
      expect(archivedData.students.map((s: { id: string }) => s.id)).toEqual([archivedStudentId]);
    });

    it('entfernt archivierte Kinder aus studentsByClass & Vorschlägen in /api/submissions, blockiert PATCH-Zuordnung, behält aber bestehende Arbeiten', async () => {
      await archiveStudent(archivedStudentId);

      vi.mocked(db.submission.count).mockResolvedValueOnce(2);
      vi.mocked(db.submission.findMany).mockResolvedValueOnce([
        {
          id: 'sub-existing-archived',
          examId: 'exam-1',
          studentId: archivedStudentId,
          targetStudentId: null,
          suggestedStudentId: archivedStudentId,
          extractedStudentName: 'Ben Archiv',
          isStudentMatchUncertain: false,
          isExamMatchUncertain: false,
          status: 'COMPLETED',
          earnedPoints: 16,
          gradeRaw: 5.0,
          gradeRounded: '5.0',
          createdAt: new Date('2026-09-10T08:00:00Z'),
          errorMessage: null,
          student: { id: archivedStudentId, name: 'Ben Archiv' },
          exam: {
            id: 'exam-1',
            title: 'Algebra',
            subject: 'Mathematik',
            maxPoints: 20,
            classId,
            class: { name: 'Sek 2a' },
          },
          tasks: [],
        },
        {
          id: 'sub-unassigned',
          examId: 'exam-1',
          studentId: null,
          targetStudentId: null,
          suggestedStudentId: archivedStudentId, // veralteter Vorschlag auf archiviertes Kind
          extractedStudentName: 'Ben Archiv',
          isStudentMatchUncertain: true,
          isExamMatchUncertain: false,
          status: 'COMPLETED',
          earnedPoints: 14,
          gradeRaw: 4.5,
          gradeRounded: '4.5',
          createdAt: new Date('2026-09-11T08:00:00Z'),
          errorMessage: null,
          student: null,
          exam: {
            id: 'exam-1',
            title: 'Algebra',
            subject: 'Mathematik',
            maxPoints: 20,
            classId,
            class: { name: 'Sek 2a' },
          },
          tasks: [],
        },
      ] as unknown as Awaited<ReturnType<typeof db.submission.findMany>>);
      vi.mocked(db.student.findMany).mockResolvedValueOnce([
        { id: activeStudentId, name: 'Anna Aktiv', classId },
        { id: 'student-active-2', name: 'Clara Aktiv', classId },
        { id: archivedStudentId, name: 'Ben Archiv', classId },
      ] as unknown as Awaited<ReturnType<typeof db.student.findMany>>);
      vi.mocked(db.exam.findMany).mockResolvedValueOnce([
        {
          id: 'exam-1',
          title: 'Algebra',
          subject: 'Mathematik',
          classId,
          class: { name: 'Sek 2a' },
        },
      ] as unknown as Awaited<ReturnType<typeof db.exam.findMany>>);

      const res = await getSubmissions(new Request('http://localhost/api/submissions'));
      expect(res.status).toBe(200);
      const data = await res.json();

      // studentsByClass enthält nur aktive Kinder
      expect(data.studentsByClass[classId].map((s: { id: string }) => s.id)).toEqual([
        activeStudentId,
        'student-active-2',
      ]);
      // Bestehende Arbeit des archivierten Kindes bleibt sichtbar mit Namen
      const existingSub = data.submissions.find(
        (s: { id: string }) => s.id === 'sub-existing-archived'
      );
      expect(existingSub.studentName).toBe('Ben Archiv');
      // Unzugeordnete Arbeit schlägt niemals das archivierte Kind vor
      const unassignedSub = data.submissions.find((s: { id: string }) => s.id === 'sub-unassigned');
      expect(unassignedSub.suggestedStudentId).toBeNull();

      // GET /api/submissions/[id] unterdrückt archivierte suggestedStudentId ebenfalls
      vi.mocked(db.submission.findUnique).mockResolvedValueOnce({
        id: 'sub-unassigned',
        examId: 'exam-1',
        studentId: null,
        suggestedStudentId: archivedStudentId,
        extractedStudentName: 'Ben Archiv',
        isStudentMatchUncertain: true,
        isExamMatchUncertain: false,
        status: 'COMPLETED',
        earnedPoints: 14,
        gradeRaw: 4.5,
        gradeRounded: '4.5',
        studentExamUrl: null,
        errorMessage: null,
        strengths: [],
        weaknesses: [],
        helpfulTip: null,
        exerciseRecommendation: null,
        createdAt: new Date('2026-09-11T08:00:00Z'),
        student: null,
        exam: {
          id: 'exam-1',
          title: 'Algebra',
          subject: 'Mathematik',
          maxPoints: 20,
          gradingFormula: 'LINEAR_60',
          gradeRounding: '0.1',
          classId,
          class: { name: 'Sek 2a', teacherId },
        },
        tasks: [],
      } as unknown as Awaited<ReturnType<typeof db.submission.findUnique>>);
      vi.mocked(db.submission.findMany).mockResolvedValueOnce([]);
      vi.mocked(db.correctionLog.findFirst).mockResolvedValueOnce(null);

      const detailRes = await getSubmissionDetails(
        new Request('http://localhost/api/submissions/sub-unassigned'),
        { params: Promise.resolve({ id: 'sub-unassigned' }) }
      );
      expect(detailRes.status).toBe(200);
      expect((await detailRes.json()).suggestedStudentId).toBeNull();

      // PATCH /api/submissions/[id] blockiert manuelle Zuordnung auf ein archiviertes Kind
      vi.mocked(db.submission.findUnique).mockResolvedValueOnce({
        id: 'sub-unassigned',
        examId: 'exam-1',
        studentId: null,
        exam: { classId, class: { teacherId } },
      } as unknown as Awaited<ReturnType<typeof db.submission.findUnique>>);
      vi.mocked(db.student.findUnique).mockResolvedValueOnce({
        id: archivedStudentId,
        name: 'Ben Archiv',
        classId,
      } as unknown as Awaited<ReturnType<typeof db.student.findUnique>>);

      const patchRes = await reassignSubmissionPatch(
        new Request('http://localhost/api/submissions/sub-unassigned', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId: archivedStudentId }),
        }),
        { params: Promise.resolve({ id: 'sub-unassigned' }) }
      );
      expect(patchRes.status).toBe(400);
      expect((await patchRes.json()).error).toContain('Archivierte Schüler/innen');
    });

    it('blendet archivierte Kinder ohne Abgabe im Prüfungs-Roster aus, behält aber archivierte Kinder mit bewerteter Arbeit in Roster und Statistik', async () => {
      const archivedWithWorkId = 'student-archived-with-work';
      const archivedWithoutWorkId = 'student-archived-no-work';
      await archiveStudent(archivedWithWorkId);
      await archiveStudent(archivedWithoutWorkId);

      vi.mocked(db.exam.findUnique).mockResolvedValueOnce({
        id: 'exam-1',
        title: 'Algebra',
        subject: 'Mathematik',
        maxPoints: 20,
        rubricText: 'Musterlösung',
        examTemplateText: null,
        gradingNotes: null,
        gradingFormula: 'LINEAR_60',
        gradeRounding: '0.1',
        classId,
        createdAt: new Date('2026-09-10T08:00:00Z'),
        class: {
          id: classId,
          name: 'Sek 2a',
          teacherId,
          students: [
            { id: activeStudentId, name: 'Anna Aktiv' },
            { id: archivedWithWorkId, name: 'Ben MitArbeit' },
            { id: archivedWithoutWorkId, name: 'Chris OhneArbeit' },
          ],
        },
        submissions: [
          {
            id: 'sub-anna',
            studentId: activeStudentId,
            targetStudentId: null,
            suggestedStudentId: null,
            status: 'COMPLETED',
            gradeRaw: 6.0,
            gradeRounded: '6.0',
            earnedPoints: 20,
            errorMessage: null,
            createdAt: new Date('2026-09-10T08:00:00Z'),
            student: { id: activeStudentId, name: 'Anna Aktiv' },
            tasks: [],
          },
          {
            id: 'sub-ben',
            studentId: archivedWithWorkId,
            targetStudentId: null,
            suggestedStudentId: null,
            status: 'COMPLETED',
            gradeRaw: 4.0,
            gradeRounded: '4.0',
            earnedPoints: 12,
            errorMessage: null,
            createdAt: new Date('2026-09-10T08:00:00Z'),
            student: { id: archivedWithWorkId, name: 'Ben MitArbeit' },
            tasks: [],
          },
        ],
        tasks: [],
      } as unknown as Awaited<ReturnType<typeof db.exam.findUnique>>);

      const res = await getExamDetails(new Request('http://localhost/api/exams/exam-1'), {
        params: Promise.resolve({ id: 'exam-1' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();

      // Chris OhneArbeit (archiviert, keine Abgabe) ist nicht im Roster
      expect(data.roster.map((r: { studentId: string }) => r.studentId)).toEqual([
        activeStudentId,
        archivedWithWorkId,
      ]);
      expect(
        data.roster.find((r: { studentId: string }) => r.studentId === archivedWithWorkId)
          ?.isArchived
      ).toBe(true);
      // Statistik enthält beide bewerteten Arbeiten: (6 + 4) / 2 = 5.00
      expect(data.stats.totalCompleted).toBe(2);
      expect(data.stats.totalStudents).toBe(2);
      expect(data.stats.averageGrade).toBe('5.00');
    });

    it('setzt die Wizard-Auswahl auf AUTO zurück, wenn das ausgewählte Kind archiviert oder gelöscht wurde', () => {
      const activeStudents = [{ id: activeStudentId }];
      expect(resolveWizardStudentSelection(activeStudentId, activeStudents)).toBe(activeStudentId);
      expect(resolveWizardStudentSelection(archivedStudentId, activeStudents)).toBe('AUTO');
      expect(resolveWizardStudentSelection(archivedStudentId, [])).toBe('AUTO');
      expect(resolveWizardStudentSelection('AUTO', activeStudents)).toBe('AUTO');
      expect(resolveWizardStudentSelection('', activeStudents)).toBe('AUTO');
    });

    it('filtert archivierte Kinder aus GET /api/mobile-relay und setzt archivierte lockedStudentId zurück', async () => {
      await archiveStudent(archivedStudentId);

      vi.mocked(jwtModule.verifyMobileRelayToken).mockResolvedValueOnce({
        purpose: 'mobile_relay',
        teacherId,
        sessionId: 'relay-session-1',
        targetMode: 'SUBMISSION',
        classId,
        examId: 'exam-1',
        studentId: archivedStudentId,
        submissionId: null,
      });
      vi.mocked(db.teacher.findUnique).mockResolvedValueOnce({
        id: teacherId,
        name: 'Frau Muster',
      } as unknown as Awaited<ReturnType<typeof db.teacher.findUnique>>);
      vi.mocked(db.exam.findMany).mockResolvedValueOnce([
        {
          id: 'exam-1',
          title: 'Algebra',
          subject: 'Mathematik',
          classId,
          class: {
            id: classId,
            name: 'Sek 2a',
            students: [
              { id: activeStudentId, name: 'Anna Aktiv' },
              { id: archivedStudentId, name: 'Ben Archiv' },
            ],
          },
        },
      ] as unknown as Awaited<ReturnType<typeof db.exam.findMany>>);
      vi.mocked(db.submission.findMany).mockResolvedValueOnce([]);

      const res = await getMobileRelay(
        new Request('http://localhost/api/mobile-relay?token=valid-token')
      );
      expect(res.status).toBe(200);
      const data = await res.json();

      expect(data.exams[0].students).toEqual([{ id: activeStudentId, name: 'Anna Aktiv' }]);
      expect(data.lockedStudentId).toBeNull();
      expect(data.lockedStudentName).toBeNull();
    });
  });

  describe('5. Geschütztes endgültiges Löschen (DELETE /api/students/[id])', () => {
    it('blockiert direktes Löschen eines aktiven (nicht archivierten) Schülers selbst mit korrektem confirmName', async () => {
      vi.mocked(db.student.findUnique).mockResolvedValueOnce({
        id: activeStudentId,
        name: 'Anna Aktiv',
        classId,
        class: { teacherId },
        submissions: [],
      } as unknown as Awaited<ReturnType<typeof db.student.findUnique>>);

      const res = await deleteStudent(
        new Request(`http://localhost/api/students/${activeStudentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: 'Anna Aktiv' }),
        }),
        { params: Promise.resolve({ id: activeStudentId }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain(
        'Aktive Schüler/innen können nicht direkt gelöscht werden'
      );
      expect(storageCleanupModule.deleteStudentScanFiles).not.toHaveBeenCalled();
      expect(db.student.delete).not.toHaveBeenCalled();
    });

    it('lehnt endgültiges Löschen ab, wenn confirmName fehlt, falsch oder falsch geschrieben ist', async () => {
      await archiveStudent(archivedStudentId);
      const mockArchived = {
        id: archivedStudentId,
        name: 'QA Zaehler Test',
        classId,
        class: { teacherId },
        submissions: [],
      };

      // 1. Fehlender confirmName
      vi.mocked(db.student.findUnique).mockResolvedValueOnce(
        mockArchived as unknown as Awaited<ReturnType<typeof db.student.findUnique>>
      );
      const missingRes = await deleteStudent(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(missingRes.status).toBe(400);
      expect((await missingRes.json()).error).toContain('Zur Bestätigung muss der exakte Name');
      expect(db.student.delete).not.toHaveBeenCalled();

      // 2. Falsche Gross-/Kleinschreibung
      vi.mocked(db.student.findUnique).mockResolvedValueOnce(
        mockArchived as unknown as Awaited<ReturnType<typeof db.student.findUnique>>
      );
      const wrongCaseRes = await deleteStudent(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: 'qa zaehler test' }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(wrongCaseRes.status).toBe(400);
      expect(db.student.delete).not.toHaveBeenCalled();
    });

    it('ermöglicht direktes Löschen eines archivierten Kindes mit 0 Arbeiten und meldet "0 Arbeiten"', async () => {
      await archiveStudent(archivedStudentId);
      vi.mocked(db.student.findUnique).mockResolvedValueOnce({
        id: archivedStudentId,
        name: 'QA Zaehler Test',
        classId,
        class: { teacherId },
        submissions: [],
      } as unknown as Awaited<ReturnType<typeof db.student.findUnique>>);
      vi.mocked(db.student.delete).mockResolvedValueOnce({
        id: archivedStudentId,
      } as unknown as Awaited<ReturnType<typeof db.student.delete>>);

      const res = await deleteStudent(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: 'QA Zaehler Test' }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.deletedImpact).toEqual({
        submissionsCount: 0,
        taskCorrectionsCount: 0,
        scanFilesCount: 0,
        summaryText: '0 Arbeiten, 0 Aufgaben-Korrekturen, 0 Scan-Dateien',
      });
      expect(json.message).toContain('0 Arbeiten');
      expect(storageCleanupModule.deleteStudentScanFiles).toHaveBeenCalledWith(archivedStudentId);
      expect(db.student.delete).toHaveBeenCalledWith({ where: { id: archivedStudentId } });
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
    });

    it('lehnt Löschen mit confirmDataLoss: false ab, wenn Arbeiten vorhanden sind, und löscht bei Bestätigung inkl. Storage-Bereinigung und Impact-Meldung', async () => {
      await archiveStudent(archivedStudentId);
      const mockWithWorks = {
        id: archivedStudentId,
        name: 'Lena Muster',
        classId,
        class: { teacherId },
        submissions: [
          {
            id: 'sub-1',
            studentExamUrl: '/uploads/lena-1.pdf',
            _count: { tasks: 4 },
          },
          {
            id: 'sub-2',
            studentExamUrl: JSON.stringify(['/uploads/lena-2a.jpg', '/uploads/lena-2b.jpg']),
            _count: { tasks: 5 },
          },
        ],
      };

      // 1. Explizit verneinte Checkbox (confirmDataLoss: false) -> 400
      vi.mocked(db.student.findUnique).mockResolvedValueOnce(
        mockWithWorks as unknown as Awaited<ReturnType<typeof db.student.findUnique>>
      );
      const deniedRes = await deleteStudent(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: 'Lena Muster', confirmDataLoss: false }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(deniedRes.status).toBe(400);
      expect(db.student.delete).not.toHaveBeenCalled();

      // 2. Exakte Bestätigung -> Storage-Bereinigung VOR DB-Löschung + Log-/Vorschlagsbereinigung
      vi.mocked(db.student.findUnique).mockResolvedValueOnce(
        mockWithWorks as unknown as Awaited<ReturnType<typeof db.student.findUnique>>
      );
      vi.mocked(db.student.delete).mockResolvedValueOnce({
        id: archivedStudentId,
      } as unknown as Awaited<ReturnType<typeof db.student.delete>>);

      const okRes = await deleteStudent(
        new Request(`http://localhost/api/students/${archivedStudentId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: 'Lena Muster', confirmDataLoss: true }),
        }),
        { params: Promise.resolve({ id: archivedStudentId }) }
      );
      expect(okRes.status).toBe(200);
      const okJson = await okRes.json();
      expect(okJson.deletedImpact).toEqual({
        submissionsCount: 2,
        taskCorrectionsCount: 9,
        scanFilesCount: 3,
        summaryText: '2 Arbeiten, 9 Aufgaben-Korrekturen, 3 Scan-Dateien',
      });
      expect(okJson.message).toBe(
        formatStudentDeletedCompletionMessage('Lena Muster', {
          submissionsCount: 2,
          taskCorrectionsCount: 9,
          scanFilesCount: 3,
        })
      );
      expect(storageCleanupModule.deleteStudentScanFiles).toHaveBeenCalledWith(archivedStudentId);
      expect(db.correctionLog.updateMany).toHaveBeenCalledWith({
        where: { submissionId: { in: ['sub-1', 'sub-2'] } },
        data: { submissionId: null },
      });
      expect(db.student.delete).toHaveBeenCalledWith({ where: { id: archivedStudentId } });
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
    });

    it('bereinigt student_archives auch beim endgültigen Löschen der gesamten Klasse', async () => {
      await archiveClass(classId);
      await archiveStudent(archivedStudentId);

      vi.mocked(db.class.findFirst).mockResolvedValueOnce({
        id: classId,
        name: 'Sek 2a',
        teacherId,
        _count: { students: 1, exams: 0 },
        students: [{ id: archivedStudentId }],
        exams: [],
      } as unknown as Awaited<ReturnType<typeof db.class.findFirst>>);
      vi.mocked(db.class.delete).mockResolvedValueOnce({ id: classId } as unknown as Awaited<
        ReturnType<typeof db.class.delete>
      >);

      const res = await deleteClass(
        new Request(`http://localhost/api/classes/${classId}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmName: 'Sek 2a' }),
        }),
        { params: Promise.resolve({ id: classId }) }
      );
      expect(res.status).toBe(200);
      expect(await isStudentArchived(archivedStudentId)).toBe(false);
    });
  });

  describe('6. Schema-Konsistenz & Schweizer Rechtschreibung (kein Eszett)', () => {
    it('definiert student_archives als Shadow-Tabelle in prisma/schema.prisma ohne Core-Spalte auf Student', () => {
      const schemaContent = fs.readFileSync(
        path.resolve(__dirname, '../../prisma/schema.prisma'),
        'utf-8'
      );
      expect(schemaContent).toContain('@@map("student_archives")');
      expect(schemaContent).not.toContain('\u00df');
    });

    it('enthält kein Eszett in allen neu erstellten und geänderten Dateien', () => {
      const filesToCheck = [
        '../../lib/student-archive.ts',
        '../../lib/grading.ts',
        '../../lib/ux-polish.ts',
        '../../components/StudentArchiveDialogs.tsx',
        '../../app/api/students/[id]/route.ts',
        '../../app/api/classes/route.ts',
        '../../app/api/classes/[id]/route.ts',
        '../../app/api/classes/[id]/students/route.ts',
        '../../app/api/submissions/route.ts',
        '../../app/api/submissions/[id]/route.ts',
        '../../app/api/submissions/[id]/replace/route.ts',
        '../../app/api/exams/[id]/route.ts',
        '../../app/api/correct/route.ts',
        '../../app/api/mobile-relay/route.ts',
        '../../app/api/mobile-relay/upload/route.ts',
        '../../app/classes/page.tsx',
        '../../app/classes/[id]/page.tsx',
        '../../app/exams/[id]/page.tsx',
        '../../app/students/[id]/page.tsx',
        '../../app/dashboard/page.tsx',
      ];
      for (const rel of filesToCheck) {
        const fullPath = path.resolve(__dirname, rel);
        const content = fs.readFileSync(fullPath, 'utf-8');
        expect(content, `Datei ${rel} enthält Eszett`).not.toContain('\u00df');
      }
    });
  });
});
