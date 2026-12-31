import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/session';
import { requireVerifiedEmailForApi } from '@/lib/email-verification';
import { serverCache, CacheTags, invalidateStudentCache, invalidateLogsCache } from '@/lib/cache';
import { deleteStudentScanFiles, StorageCleanupError } from '@/lib/storage-cleanup';
import { isClassArchived } from '@/lib/class-archive';
import {
  isStudentArchived,
  getStudentArchivedAt,
  archiveStudent,
  unarchiveStudent,
  deleteStudentArchive,
  computeStudentDeletionImpact,
  formatStudentDeletionConsequences,
  isStudentDeleteConfirmationValid,
  formatStudentDeletedCompletionMessage,
  type StudentSubmissionImpactInput,
} from '@/lib/student-archive';

// GET: Fetch student details, analytics, grade trajectory, archive status, deletion impact, and AI feedback aggregation
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
    }
    const unverifiedResponse = await requireVerifiedEmailForApi(session.userId, request);
    if (unverifiedResponse) return unverifiedResponse;

    const { id: studentId } = await params;

    const cacheKey = `teacher:${session.userId}:student:${studentId}:detail`;
    const cached = await serverCache.get<{
      student: unknown;
      deletionImpact: unknown;
      stats: unknown;
      trajectory: unknown;
      submissions: unknown;
    }>(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    // Fetch student and verify teacher ownership
    const student = await db.student.findUnique({
      where: { id: studentId },
      include: {
        class: true,
        submissions: {
          include: {
            exam: true,
            _count: {
              select: {
                tasks: true,
              },
            },
          },
          orderBy: {
            createdAt: 'asc', // Chronological order for trajectory plotting
          },
        },
      },
    });

    if (!student) {
      return NextResponse.json({ error: 'Schüler nicht gefunden.' }, { status: 404 });
    }

    // Verify teacher owns the student's class
    if (student.class.teacherId !== session.userId) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 403 });
    }

    // 1. Filter completed submissions for calculations
    const completedSubmissions = student.submissions.filter((s) => s.status === 'COMPLETED');
    const totalExamsCorrected = completedSubmissions.length;

    let averageGrade = 0;
    const strengthsSet = new Set<string>();
    const weaknessesSet = new Set<string>();
    const helpfulTips: string[] = [];

    if (totalExamsCorrected > 0) {
      const sum = completedSubmissions.reduce((a, b) => a + b.gradeRaw, 0);
      averageGrade = sum / totalExamsCorrected;

      completedSubmissions.forEach((s) => {
        s.strengths.forEach((st) => strengthsSet.add(st));
        s.weaknesses.forEach((we) => weaknessesSet.add(we));
        if (s.helpfulTip) helpfulTips.push(s.helpfulTip);
      });
    }

    // 2. Fetch the class average for comparison (includes archived students' graded work by design)
    const allClassSubmissions = await db.submission.findMany({
      where: {
        status: 'COMPLETED',
        student: {
          classId: student.classId,
        },
      },
    });

    let classAverage = 0;
    if (allClassSubmissions.length > 0) {
      const sum = allClassSubmissions.reduce((a, b) => a + b.gradeRaw, 0);
      classAverage = sum / allClassSubmissions.length;
    }

    // 3. Map trajectory for MUI Line Chart
    const trajectory = completedSubmissions.map((s) => ({
      id: s.id,
      date: s.createdAt.toLocaleDateString('de-CH'),
      examTitle: s.exam.title,
      grade: s.gradeRaw, // Numeric value for line chart
      gradeRounded: s.gradeRounded, // Display string
      earnedPoints: s.earnedPoints,
      maxPoints: s.exam.maxPoints,
    }));

    // 4. Detailed submission list
    const submissionsList = student.submissions.map((s) => ({
      id: s.id,
      examId: s.examId,
      examTitle: s.exam.title,
      subject: s.exam.subject,
      status: s.status,
      grade: s.gradeRounded,
      points: `${s.earnedPoints.toFixed(1)} / ${s.exam.maxPoints}`,
      date: s.createdAt.toLocaleDateString('de-CH'),
    }));

    const [classIsArchivedFlag, studentArchivedAt] = await Promise.all([
      isClassArchived(student.classId),
      getStudentArchivedAt(studentId),
    ]);
    const isParentClassArchived =
      classIsArchivedFlag ||
      Boolean((student.class as { archivedAt?: Date | string | null })?.archivedAt);
    const resolvedStudentArchivedAt =
      studentArchivedAt ||
      ((student as { archivedAt?: Date | string | null }).archivedAt
        ? new Date((student as { archivedAt?: Date | string }).archivedAt!)
        : null);
    const isStudentArchivedFlag = Boolean(resolvedStudentArchivedAt);

    const rawImpact = computeStudentDeletionImpact(
      student.submissions as unknown as StudentSubmissionImpactInput[]
    );
    const deletionImpact = {
      ...rawImpact,
      summaryText: formatStudentDeletionConsequences(rawImpact),
    };

    const responsePayload = {
      student: {
        id: student.id,
        name: student.name,
        classId: student.classId,
        className: student.class.name,
        isClassArchived: isParentClassArchived,
        isArchived: isStudentArchivedFlag,
        archivedAt: resolvedStudentArchivedAt ? resolvedStudentArchivedAt.toISOString() : null,
        deletionImpact,
        createdAt: student.createdAt.toLocaleDateString('de-CH'),
      },
      deletionImpact,
      stats: {
        averageGrade: averageGrade > 0 ? averageGrade.toFixed(2) : 'N/A',
        classAverage: classAverage > 0 ? classAverage.toFixed(2) : 'N/A',
        totalExamsCorrected,
        status:
          totalExamsCorrected > 0
            ? averageGrade >= 4.0
              ? 'Genügend'
              : 'Ungenügend'
            : 'Keine Daten',
        strengths: Array.from(strengthsSet),
        weaknesses: Array.from(weaknessesSet),
        helpfulTips,
      },
      trajectory,
      submissions: submissionsList,
    };

    await serverCache.set(cacheKey, responsePayload, {
      tags: [
        CacheTags.teacher(session.userId),
        CacheTags.students(session.userId),
        CacheTags.student(session.userId, studentId),
        CacheTags.class(session.userId, student.classId),
      ],
    });

    return NextResponse.json(responsePayload);
  } catch (error) {
    console.error('Error fetching student details:', error);
    return NextResponse.json({ error: 'Fehler beim Laden der Schülerdetails.' }, { status: 500 });
  }
}

// PUT: Update student name, transfer class, or toggle archive status
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
    }
    const unverifiedResponse = await requireVerifiedEmailForApi(session.userId, request);
    if (unverifiedResponse) return unverifiedResponse;

    const { id: studentId } = await params;
    const body = await request.json();
    const { name, classId, archived } = body;

    // Fetch existing student
    const student = await db.student.findUnique({
      where: { id: studentId },
      include: { class: true },
    });

    if (!student) {
      return NextResponse.json({ error: 'Schüler nicht gefunden.' }, { status: 404 });
    }

    // Verify teacher owns current class
    if (student.class.teacherId !== session.userId) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 403 });
    }

    if (
      (await isClassArchived(student.classId)) ||
      Boolean((student.class as { archivedAt?: Date | string | null })?.archivedAt)
    ) {
      return NextResponse.json(
        {
          error:
            'Archivierte Klassen sind schreibgeschützt. Schüler/innen können nicht bearbeitet, archiviert oder verschoben werden.',
        },
        { status: 400 }
      );
    }

    const isPureArchiveToggle =
      typeof archived === 'boolean' && name === undefined && classId === undefined;

    if (isPureArchiveToggle) {
      let archivedAtIso: string | null = null;
      if (archived) {
        const archivedAt = await archiveStudent(studentId);
        archivedAtIso = archivedAt.toISOString();
      } else {
        await unarchiveStudent(studentId);
      }

      await invalidateStudentCache(session.userId, studentId, student.classId);

      return NextResponse.json({
        success: true,
        student: {
          ...student,
          isArchived: archived,
          archivedAt: archivedAtIso,
        },
      });
    }

    const currentlyArchived =
      (await isStudentArchived(studentId)) ||
      Boolean((student as { archivedAt?: Date | string | null }).archivedAt);
    if (currentlyArchived && archived !== false) {
      return NextResponse.json(
        {
          error:
            'Archivierte Schüler/innen sind schreibgeschützt und können nicht bearbeitet oder verschoben werden. Stelle die Person zuerst wieder her.',
        },
        { status: 400 }
      );
    }

    if (archived === false) {
      await unarchiveStudent(studentId);
    }

    // If transferring class, verify teacher owns new class
    if (classId && classId !== student.classId) {
      const newClass = await db.class.findFirst({
        where: { id: classId, teacherId: session.userId },
      });
      if (!newClass) {
        return NextResponse.json({ error: 'Neue Klasse nicht gefunden.' }, { status: 404 });
      }
      if (
        (await isClassArchived(classId)) ||
        Boolean((newClass as { archivedAt?: Date | string | null })?.archivedAt)
      ) {
        return NextResponse.json(
          {
            error: 'Schüler/innen können nicht in eine archivierte Klasse verschoben werden.',
          },
          { status: 400 }
        );
      }
    }

    const updatedStudent = await db.student.update({
      where: { id: studentId },
      data: {
        name: name !== undefined ? name.trim() : undefined,
        classId: classId !== undefined ? classId : undefined,
      },
    });

    await invalidateStudentCache(session.userId, studentId, student.classId);
    if (classId && classId !== student.classId) {
      await invalidateStudentCache(session.userId, studentId, classId);
    }

    return NextResponse.json({ success: true, student: updatedStudent });
  } catch (error) {
    console.error('Error updating student:', error);
    return NextResponse.json({ error: 'Fehler beim Aktualisieren des Schülers.' }, { status: 500 });
  }
}

export const PATCH = PUT;

// DELETE: Permanently delete archived student (requires archive state + exact confirmName;
// cleans up scan files in storage first, then cascade deletes submissions, task corrections and step corrections via Prisma)
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
    }
    const unverifiedResponse = await requireVerifiedEmailForApi(session.userId, request);
    if (unverifiedResponse) return unverifiedResponse;

    const { id: studentId } = await params;

    // Fetch existing student with submissions & task counts for deletion impact verification
    const student = await db.student.findUnique({
      where: { id: studentId },
      include: {
        class: true,
        submissions: {
          select: {
            id: true,
            studentExamUrl: true,
            _count: {
              select: {
                tasks: true,
              },
            },
          },
        },
      },
    });

    if (!student) {
      return NextResponse.json({ error: 'Schüler nicht gefunden.' }, { status: 404 });
    }

    // Verify teacher owns class
    if (student.class.teacherId !== session.userId) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 403 });
    }

    if (
      (await isClassArchived(student.classId)) ||
      Boolean((student.class as { archivedAt?: Date | string | null })?.archivedAt)
    ) {
      return NextResponse.json(
        {
          error:
            'Archivierte Klassen sind schreibgeschützt. Schüler/innen können nicht gelöscht werden.',
        },
        { status: 400 }
      );
    }

    // 1. Endgueltiges Loeschen ist nur im Archiv-Bereich erlaubt (Person muss zuerst archiviert sein)
    const currentlyArchived =
      (await isStudentArchived(studentId)) ||
      Boolean((student as { archivedAt?: Date | string | null }).archivedAt);
    if (!currentlyArchived) {
      return NextResponse.json(
        {
          error:
            'Aktive Schüler/innen können nicht direkt gelöscht werden. Bitte archiviere die Person zuerst.',
        },
        { status: 400 }
      );
    }

    // 2. Tipp-Bestaetigung (exakter Name) strikt pruefen (via Query oder JSON-Body)
    let confirmName: string | undefined;
    let confirmDataLoss: boolean | undefined;
    const url = request?.url ? new URL(request.url) : null;
    if (url?.searchParams.has('confirmName')) {
      confirmName = url.searchParams.get('confirmName') ?? '';
    }
    if (url?.searchParams.has('confirmDataLoss')) {
      confirmDataLoss = url.searchParams.get('confirmDataLoss') === 'true';
    }
    if (confirmName === undefined || confirmDataLoss === undefined) {
      try {
        const rawBody = await request.text();
        if (rawBody && rawBody.trim().length > 0) {
          const parsed = JSON.parse(rawBody) as {
            confirmName?: unknown;
            confirmDataLoss?: unknown;
          };
          if (confirmName === undefined && 'confirmName' in parsed) {
            confirmName = typeof parsed.confirmName === 'string' ? parsed.confirmName : '';
          }
          if (confirmDataLoss === undefined && typeof parsed.confirmDataLoss === 'boolean') {
            confirmDataLoss = parsed.confirmDataLoss;
          }
        }
      } catch {
        // Kein JSON-Body uebergeben
      }
    }

    if (!isStudentDeleteConfirmationValid(student.name, confirmName ?? '')) {
      return NextResponse.json(
        {
          error: `Zur Bestätigung muss der exakte Name „${student.name}“ eingegeben werden.`,
        },
        { status: 400 }
      );
    }

    const studentSubmissions = Array.isArray(
      (student as { submissions?: StudentSubmissionImpactInput[] }).submissions
    )
      ? (student as { submissions: Array<StudentSubmissionImpactInput & { id?: string }> })
          .submissions
      : [];
    const deletedImpact = computeStudentDeletionImpact(studentSubmissions);

    if (deletedImpact.submissionsCount > 0 && confirmDataLoss === false) {
      return NextResponse.json(
        {
          error:
            'Bitte bestätige ausdrücklich, dass die vorhandenen bewerteten Arbeiten unwiderruflich gelöscht werden sollen.',
        },
        { status: 400 }
      );
    }

    // Storage-Bereinigung VOR der DB-Kaskadenloeschung ausfuehren.
    // Schlaegt das Loeschen im Storage fehl, bricht der Vorgang ab und die DB-Referenzen bleiben erhalten.
    await deleteStudentScanFiles(studentId);

    // Entkoppelte CorrectionLog-Eintraege und offene Zuordnungsvorschlaege sauber bereinigen
    const deletedSubmissionIds = studentSubmissions
      .map((s) => s.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (deletedSubmissionIds.length > 0 && typeof db.correctionLog?.updateMany === 'function') {
      await db.correctionLog.updateMany({
        where: { submissionId: { in: deletedSubmissionIds } },
        data: { submissionId: null },
      });
    }
    if (typeof db.submission?.updateMany === 'function') {
      await db.submission.updateMany({
        where: { studentId: null, suggestedStudentId: studentId },
        data: { suggestedStudentId: null },
      });
      await db.submission.updateMany({
        where: { studentId: null, targetStudentId: studentId },
        data: { targetStudentId: null },
      });
    }

    await db.student.delete({
      where: { id: studentId },
    });
    await deleteStudentArchive(studentId);

    await invalidateStudentCache(session.userId, studentId, student.classId);
    await invalidateLogsCache(session.userId);

    const completionMessage = formatStudentDeletedCompletionMessage(student.name, deletedImpact);

    return NextResponse.json({
      success: true,
      message: completionMessage,
      deletedImpact: {
        ...deletedImpact,
        summaryText: formatStudentDeletionConsequences(deletedImpact),
      },
    });
  } catch (error) {
    if (error instanceof StorageCleanupError) {
      console.error(
        'Storage-Bereinigung beim Löschen des Schülers fehlgeschlagen:',
        error.failedFiles
      );
      return NextResponse.json(
        {
          error:
            'Löschen der zugehörigen Scan-Dateien fehlgeschlagen. Der Schüler wurde in der Datenbank nicht gelöscht, um verwaiste Daten zu verhindern.',
          failedFiles: error.failedFiles,
        },
        { status: 500 }
      );
    }

    console.error('Error deleting student:', error);
    return NextResponse.json({ error: 'Fehler beim Löschen des Schülers.' }, { status: 500 });
  }
}
