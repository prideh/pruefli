import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/session';
import { requireVerifiedEmailForApi } from '@/lib/email-verification';
import { serverCache, CacheTags, invalidateClassCache, invalidateLogsCache } from '@/lib/cache';
import { deleteClassScanFiles, StorageCleanupError } from '@/lib/storage-cleanup';
import { validateClassName } from '@/lib/payload-limits';
import { computeClassSubjectBreakdown } from '@/lib/grading';
import {
  getClassSavedSubjects,
  saveClassSubjects,
  deleteClassSubjects,
} from '@/lib/teacher-subjects';
import {
  isClassArchived,
  getClassArchivedAt,
  archiveClass,
  unarchiveClass,
  deleteClassArchive,
  formatClassDeletionConsequences,
  formatClassDeletedCompletionMessage,
  isClassDeleteConfirmationValid,
} from '@/lib/class-archive';
import {
  getArchivedStudentsMap,
  deleteStudentArchives,
  computeStudentDeletionImpact,
  formatStudentDeletionConsequences,
  type StudentSubmissionImpactInput,
} from '@/lib/student-archive';

// GET: Fetch class details, students roster, and class statistics
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
    }
    const unverifiedResponse = await requireVerifiedEmailForApi(session.userId, request);
    if (unverifiedResponse) return unverifiedResponse;

    const { id: classId } = await params;

    const cacheKey = `teacher:${session.userId}:class:${classId}:detail`;
    const cached = await serverCache.get<{
      class: unknown;
      stats: unknown;
      students: unknown;
      archivedStudents: unknown;
      exams: unknown;
    }>(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    // Verify class belongs to this teacher
    const schoolClass = await db.class.findFirst({
      where: { id: classId, teacherId: session.userId },
      include: {
        students: {
          include: {
            submissions: {
              include: {
                exam: true,
                _count: {
                  select: {
                    tasks: true,
                  },
                },
              },
            },
          },
          orderBy: { name: 'asc' },
        },
        exams: {
          include: {
            _count: {
              select: { submissions: true },
            },
            submissions: {
              where: { status: 'COMPLETED', studentId: { not: null } },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!schoolClass) {
      return NextResponse.json({ error: 'Klasse nicht gefunden.' }, { status: 404 });
    }

    // 1. Calculate stats across all completed submissions for this class
    //    (Archived students' graded works remain included in class average and statistics by design)
    const allCompletedSubmissions = schoolClass.students.flatMap((s) =>
      s.submissions.filter((sub) => sub.status === 'COMPLETED')
    );
    const totalSubmissions = allCompletedSubmissions.length;

    let averageGrade = 0;
    let passingCount = 0;
    let highestGrade = 0;
    let lowestGrade = 6.0;
    let stdDev = 0;
    const gradeDistribution = {
      '1.0-2.0': 0,
      '2.0-3.0': 0,
      '3.0-4.0': 0,
      '4.0-5.0': 0,
      '5.0-6.0': 0,
    };

    if (totalSubmissions > 0) {
      const grades = allCompletedSubmissions.map((sub) => sub.gradeRaw);
      const sum = grades.reduce((a, b) => a + b, 0);
      averageGrade = sum / totalSubmissions;

      grades.forEach((g) => {
        if (g >= 4.0) passingCount++;
        if (g > highestGrade) highestGrade = g;
        if (g < lowestGrade) lowestGrade = g;

        // Bucketing for distribution (clamped to [1.0, 6.0] Swiss scale)
        const clampedG = Math.min(6.0, Math.max(1.0, g));
        if (clampedG >= 1.0 && clampedG < 2.0) gradeDistribution['1.0-2.0']++;
        else if (clampedG >= 2.0 && clampedG < 3.0) gradeDistribution['2.0-3.0']++;
        else if (clampedG >= 3.0 && clampedG < 4.0) gradeDistribution['3.0-4.0']++;
        else if (clampedG >= 4.0 && clampedG < 5.0) gradeDistribution['4.0-5.0']++;
        else if (clampedG >= 5.0 && clampedG <= 6.0) gradeDistribution['5.0-6.0']++;
      });

      // Calculate Standard Deviation
      const variance =
        grades.reduce((sqSum, val) => sqSum + Math.pow(val - averageGrade, 2), 0) /
        totalSubmissions;
      stdDev = Math.sqrt(variance);
    } else {
      lowestGrade = 0;
    }

    const studentIds = schoolClass.students.map((s) => s.id);
    const [classSubjects, archivedAtDate, archivedStudentsMap] = await Promise.all([
      getClassSavedSubjects(classId),
      getClassArchivedAt(classId),
      getArchivedStudentsMap(studentIds),
    ]);

    // 2. Format active and archived students rosters with individual averages and deletion impact
    const allStudentsRoster = schoolClass.students.map((student) => {
      const completedSubmissions = student.submissions.filter((sub) => sub.status === 'COMPLETED');
      let studentAvg = 0;
      if (completedSubmissions.length > 0) {
        const sum = completedSubmissions.reduce((a, b) => a + b.gradeRaw, 0);
        studentAvg = sum / completedSubmissions.length;
      }

      const studentArchivedDate =
        archivedStudentsMap.get(student.id) ||
        ((student as { archivedAt?: Date | string | null }).archivedAt
          ? new Date((student as { archivedAt?: Date | string }).archivedAt!)
          : null);
      const isStudentArchivedFlag = Boolean(studentArchivedDate);

      const rawStudentImpact = computeStudentDeletionImpact(
        student.submissions as unknown as StudentSubmissionImpactInput[]
      );

      return {
        id: student.id,
        name: student.name,
        totalExamsCorrected: completedSubmissions.length,
        averageGrade: studentAvg > 0 ? studentAvg.toFixed(2) : 'N/A',
        isArchived: isStudentArchivedFlag,
        archivedAt: studentArchivedDate ? studentArchivedDate.toISOString() : null,
        deletionImpact: {
          ...rawStudentImpact,
          summaryText: formatStudentDeletionConsequences(rawStudentImpact),
        },
      };
    });

    const studentsRoster = allStudentsRoster.filter((s) => !s.isArchived);
    const archivedStudentsRoster = allStudentsRoster.filter((s) => s.isArchived);

    // 3. Format exams list with averages (only completed submissions assigned to a student)
    const examsList = schoolClass.exams.map((exam) => {
      const subs = exam.submissions.filter((s) => !('studentId' in s) || Boolean(s.studentId));
      let examAvg = 0;
      if (subs.length > 0) {
        const sum = subs.reduce((a, b) => a + b.gradeRaw, 0);
        examAvg = sum / subs.length;
      }

      return {
        id: exam.id,
        title: exam.title,
        subject: exam.subject,
        maxPoints: exam.maxPoints,
        createdAt: exam.createdAt.toLocaleDateString('de-CH'),
        submissionsCount: subs.length,
        averageGrade: examAvg > 0 ? examAvg.toFixed(2) : 'N/A',
      };
    });

    const stats = {
      averageGrade: averageGrade > 0 ? averageGrade.toFixed(2) : 'N/A',
      passRate:
        totalSubmissions > 0 ? ((passingCount / totalSubmissions) * 100).toFixed(1) + '%' : '0%',
      highestGrade: highestGrade > 0 ? highestGrade.toFixed(1) : 'N/A',
      lowestGrade: lowestGrade > 0 ? lowestGrade.toFixed(1) : 'N/A',
      stdDev: stdDev > 0 ? stdDev.toFixed(2) : '0.00',
      totalSubmissions,
      gradeDistribution,
    };

    const isArchived =
      Boolean(archivedAtDate) ||
      Boolean((schoolClass as { archivedAt?: Date | string | null }).archivedAt);
    const resolvedArchivedAt =
      archivedAtDate ||
      ((schoolClass as { archivedAt?: Date | string | null }).archivedAt
        ? new Date((schoolClass as { archivedAt?: Date | string }).archivedAt!)
        : null);
    const subjectStats = computeClassSubjectBreakdown(examsList, classSubjects);
    const examsSubmissionsTotal = schoolClass.exams.reduce(
      (sum, ex) =>
        sum +
        ((ex as { _count?: { submissions?: number } })._count?.submissions ??
          ex.submissions?.length ??
          0),
      0
    );
    const totalCorrectionsCount = Math.max(totalSubmissions, examsSubmissionsTotal);
    const deletionImpact = {
      studentsCount: schoolClass.students.length,
      examsCount: schoolClass.exams.length,
      submissionsCount: totalCorrectionsCount,
      summaryText: formatClassDeletionConsequences({
        studentsCount: schoolClass.students.length,
        examsCount: schoolClass.exams.length,
        submissionsCount: totalCorrectionsCount,
      }),
    };

    const responsePayload = {
      class: {
        id: schoolClass.id,
        name: schoolClass.name,
        createdAt: schoolClass.createdAt.toLocaleDateString('de-CH'),
        subjects: classSubjects,
        isArchived,
        archivedAt: resolvedArchivedAt ? resolvedArchivedAt.toISOString() : null,
        activeStudentsCount: studentsRoster.length,
        archivedStudentsCount: archivedStudentsRoster.length,
        deletionImpact,
      },
      deletionImpact,
      stats,
      subjectStats,
      students: studentsRoster,
      archivedStudents: archivedStudentsRoster,
      exams: examsList,
    };

    await serverCache.set(cacheKey, responsePayload, {
      tags: [
        CacheTags.teacher(session.userId),
        CacheTags.classes(session.userId),
        CacheTags.class(session.userId, classId),
      ],
    });

    return NextResponse.json(responsePayload);
  } catch (error) {
    console.error('Error fetching class details:', error);
    return NextResponse.json({ error: 'Fehler beim Laden der Klassendetails.' }, { status: 500 });
  }
}

// PUT: Update class name, subjects, or archive status
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
    }
    const unverifiedResponse = await requireVerifiedEmailForApi(session.userId, request);
    if (unverifiedResponse) return unverifiedResponse;

    const { id: classId } = await params;
    const body = await request.json();
    const { name, archived } = body;

    const isPureArchiveToggle =
      typeof archived === 'boolean' && name === undefined && body.subjects === undefined;

    if (!isPureArchiveToggle) {
      const validation = validateClassName(name);
      if (!validation.valid) {
        return NextResponse.json({ error: validation.error }, { status: validation.status || 400 });
      }
    }

    // Verify class ownership
    const schoolClass = await db.class.findFirst({
      where: { id: classId, teacherId: session.userId },
    });

    if (!schoolClass) {
      return NextResponse.json({ error: 'Klasse nicht gefunden.' }, { status: 404 });
    }

    // Handle pure archive / unarchive toggle
    if (isPureArchiveToggle) {
      let archivedAtIso: string | null = null;
      if (archived) {
        const archivedAt = await archiveClass(classId);
        archivedAtIso = archivedAt.toISOString();
      } else {
        await unarchiveClass(classId);
      }
      await invalidateClassCache(session.userId, classId);
      return NextResponse.json({
        success: true,
        class: {
          ...schoolClass,
          isArchived: archived,
          archivedAt: archivedAtIso,
        },
      });
    }

    const currentlyArchived =
      (await isClassArchived(classId)) ||
      Boolean((schoolClass as { archivedAt?: Date | string | null }).archivedAt);
    if (currentlyArchived && archived !== false) {
      return NextResponse.json(
        {
          error:
            'Archivierte Klassen sind schreibgeschützt und können nicht bearbeitet werden. Stelle die Klasse zuerst wieder her.',
        },
        { status: 400 }
      );
    }

    if (archived === false) {
      await unarchiveClass(classId);
    }

    const trimmedName = (name as string).trim();
    const updatedClass = await db.class.update({
      where: { id: classId },
      data: { name: trimmedName },
    });

    const savedSubjects = Array.isArray(body.subjects)
      ? await saveClassSubjects(classId, body.subjects)
      : undefined;

    await invalidateClassCache(session.userId, classId);

    return NextResponse.json({
      success: true,
      class:
        savedSubjects !== undefined ? { ...updatedClass, subjects: savedSubjects } : updatedClass,
    });
  } catch (error) {
    console.error('Error updating class:', error);
    return NextResponse.json({ error: 'Fehler beim Aktualisieren der Klasse.' }, { status: 500 });
  }
}

export const PATCH = PUT;

// DELETE: Delete class (only allowed for archived classes; cleans up scan files in storage, then cascade deletes all students, exams, and submissions via Prisma)
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
    }
    const unverifiedResponse = await requireVerifiedEmailForApi(session.userId, request);
    if (unverifiedResponse) return unverifiedResponse;

    const { id: classId } = await params;

    // Verify class ownership and load current DB counts for deletion consequence verification
    const schoolClass = await db.class.findFirst({
      where: { id: classId, teacherId: session.userId },
      include: {
        _count: {
          select: { students: true, exams: true },
        },
        students: {
          select: { id: true },
        },
        exams: {
          select: {
            _count: {
              select: { submissions: true },
            },
          },
        },
      },
    });

    if (!schoolClass) {
      return NextResponse.json({ error: 'Klasse nicht gefunden.' }, { status: 404 });
    }

    // 1. Endgueltiges Klassen-Loeschen ist nur im Archiv-Bereich verfuegbar (Klasse muss zuerst archiviert sein)
    const currentlyArchived =
      (await isClassArchived(classId)) ||
      Boolean((schoolClass as { archivedAt?: Date | string | null }).archivedAt);
    if (!currentlyArchived) {
      return NextResponse.json(
        {
          error:
            'Aktive Klassen können nicht direkt gelöscht werden. Bitte archiviere die Klasse zuerst.',
        },
        { status: 400 }
      );
    }

    // 2. Tipp-Bestaetigung pruefen, sofern confirmName im Body oder Query uebergeben wurde
    let confirmName: string | undefined;
    const url = request?.url ? new URL(request.url) : null;
    if (url?.searchParams.has('confirmName')) {
      confirmName = url.searchParams.get('confirmName') ?? '';
    } else {
      try {
        const rawBody = await request.text();
        if (rawBody && rawBody.trim().length > 0) {
          const parsed = JSON.parse(rawBody) as { confirmName?: string };
          if ('confirmName' in parsed) {
            confirmName = typeof parsed.confirmName === 'string' ? parsed.confirmName : '';
          }
        }
      } catch {
        // Kein JSON-Body uebergeben
      }
    }

    if (
      confirmName !== undefined &&
      !isClassDeleteConfirmationValid(schoolClass.name, confirmName)
    ) {
      return NextResponse.json(
        {
          error: `Zur Bestätigung muss der exakte Klassenname „${schoolClass.name}“ eingegeben werden.`,
        },
        { status: 400 }
      );
    }

    const classWithCounts = schoolClass as {
      _count?: { students?: number; exams?: number };
      students?: Array<{ id: string }>;
      exams?: Array<{ _count?: { submissions?: number } }>;
    };
    const deletedImpact = {
      studentsCount: classWithCounts._count?.students ?? 0,
      examsCount: classWithCounts._count?.exams ?? 0,
      submissionsCount: Array.isArray(classWithCounts.exams)
        ? classWithCounts.exams.reduce((sum, ex) => sum + (ex._count?.submissions ?? 0), 0)
        : 0,
    };

    // Storage-Bereinigung VOR der DB-Kaskadenloeschung ausfuehren.
    // Schlaegt das Loeschen im Storage fehl, bricht der Vorgang ab und die DB-Referenzen bleiben erhalten.
    await deleteClassScanFiles(classId);

    const classStudentIds = Array.isArray(classWithCounts.students)
      ? classWithCounts.students.map((s) => s.id)
      : [];

    await db.class.delete({
      where: { id: classId },
    });
    await deleteClassSubjects(classId);
    await deleteClassArchive(classId);
    if (classStudentIds.length > 0) {
      await deleteStudentArchives(classStudentIds);
    }

    await invalidateClassCache(session.userId, classId);
    await invalidateLogsCache(session.userId);

    const completionMessage = formatClassDeletedCompletionMessage(schoolClass.name, deletedImpact);

    return NextResponse.json({
      success: true,
      message: completionMessage,
      deletedImpact: {
        ...deletedImpact,
        summaryText: formatClassDeletionConsequences(deletedImpact),
      },
    });
  } catch (error) {
    if (error instanceof StorageCleanupError) {
      console.error(
        'Storage-Bereinigung beim Löschen der Klasse fehlgeschlagen:',
        error.failedFiles
      );
      return NextResponse.json(
        {
          error:
            'Löschen der zugehörigen Scan-Dateien fehlgeschlagen. Die Klasse wurde in der Datenbank nicht gelöscht, um verwaiste Daten zu verhindern.',
          failedFiles: error.failedFiles,
        },
        { status: 500 }
      );
    }

    console.error('Error deleting class:', error);
    return NextResponse.json({ error: 'Fehler beim Löschen der Klasse.' }, { status: 500 });
  }
}
