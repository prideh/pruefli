import { db } from './db';
import {
  computeStudentDeletionImpact,
  formatStudentDeletionConsequences,
  isStudentDeleteConfirmationValid,
  formatStudentDataLossCheckboxLabel,
  formatStudentDeletedCompletionMessage,
  type StudentDeletionImpact,
  type StudentSubmissionImpactInput,
} from './grading';

export {
  computeStudentDeletionImpact,
  formatStudentDeletionConsequences,
  isStudentDeleteConfirmationValid,
  formatStudentDataLossCheckboxLabel,
  formatStudentDeletedCompletionMessage,
  type StudentDeletionImpact,
  type StudentSubmissionImpactInput,
};

const inMemoryArchivedStudents = new Map<string, Date>();
let tableInitialized = false;

/**
 * Initialisiert die Tabelle student_archives in PostgreSQL, falls eine Verbindung besteht.
 * Im Testbetrieb (VITEST) oder ohne DB-Verbindung greift der In-Memory-Fallback.
 */
export async function ensureStudentArchiveTable(): Promise<void> {
  if (tableInitialized || process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
    return;
  }
  try {
    await db.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS student_archives (
        student_id TEXT PRIMARY KEY,
        archived_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    tableInitialized = true;
  } catch {
    // In-Memory-Fallback aktiv
  }
}

/**
 * Prueft, ob eine Schuelerin / ein Schueler archiviert ist.
 */
export async function isStudentArchived(studentId: string): Promise<boolean> {
  if (!studentId || typeof studentId !== 'string') return false;

  if (inMemoryArchivedStudents.has(studentId)) {
    return true;
  }

  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    try {
      await ensureStudentArchiveTable();
      const rows = await db.$queryRawUnsafe<
        Array<{ student_id?: string; archived_at?: Date | string }>
      >(
        `SELECT student_id, archived_at FROM student_archives WHERE student_id = $1 LIMIT 1`,
        studentId
      );
      if (Array.isArray(rows) && rows.length > 0) {
        const row = rows[0];
        const dateVal = row.archived_at ? new Date(row.archived_at) : new Date();
        inMemoryArchivedStudents.set(studentId, dateVal);
        return true;
      }
    } catch {
      // Fallback auf In-Memory
    }
  }

  return inMemoryArchivedStudents.has(studentId);
}

/**
 * Gibt den Archivierungszeitpunkt einer Schuelerin / eines Schuelers zurueck, oder null falls aktiv.
 */
export async function getStudentArchivedAt(studentId: string): Promise<Date | null> {
  if (!studentId || typeof studentId !== 'string') return null;

  if (inMemoryArchivedStudents.has(studentId)) {
    return inMemoryArchivedStudents.get(studentId) || null;
  }

  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    try {
      await ensureStudentArchiveTable();
      const rows = await db.$queryRawUnsafe<Array<{ archived_at?: Date | string }>>(
        `SELECT archived_at FROM student_archives WHERE student_id = $1 LIMIT 1`,
        studentId
      );
      if (Array.isArray(rows) && rows.length > 0 && rows[0].archived_at) {
        const dateVal = new Date(rows[0].archived_at);
        inMemoryArchivedStudents.set(studentId, dateVal);
        return dateVal;
      }
    } catch {
      // Fallback
    }
  }

  return inMemoryArchivedStudents.get(studentId) || null;
}

/**
 * Ermittelt alle archivierten Schueler-IDs samt Archivierungszeitpunkt fuer eine Liste (oder gesamt).
 */
export async function getArchivedStudentsMap(studentIds?: string[]): Promise<Map<string, Date>> {
  const result = new Map<string, Date>();

  for (const [id, archivedAt] of inMemoryArchivedStudents.entries()) {
    if (!studentIds || studentIds.includes(id)) {
      result.set(id, archivedAt);
    }
  }

  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    try {
      await ensureStudentArchiveTable();
      if (Array.isArray(studentIds)) {
        const validIds = studentIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
        if (validIds.length > 0) {
          const placeholders = validIds.map((_, i) => `$${i + 1}`).join(', ');
          const rows = await db.$queryRawUnsafe<
            Array<{ student_id?: string; archived_at?: Date | string }>
          >(
            `SELECT student_id, archived_at FROM student_archives WHERE student_id IN (${placeholders})`,
            ...validIds
          );
          if (Array.isArray(rows)) {
            for (const r of rows) {
              if (r.student_id) {
                const dateVal = r.archived_at ? new Date(r.archived_at) : new Date();
                result.set(r.student_id, dateVal);
                inMemoryArchivedStudents.set(r.student_id, dateVal);
              }
            }
          }
        }
      } else {
        const rows = await db.$queryRawUnsafe<
          Array<{ student_id?: string; archived_at?: Date | string }>
        >(`SELECT student_id, archived_at FROM student_archives`);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            if (r.student_id) {
              const dateVal = r.archived_at ? new Date(r.archived_at) : new Date();
              result.set(r.student_id, dateVal);
              inMemoryArchivedStudents.set(r.student_id, dateVal);
            }
          }
        }
      }
    } catch {
      // In-Memory-Werte genuegen als Fallback
    }
  }

  return result;
}

/**
 * Ermittelt alle archivierten Schueler-IDs fuer eine gegebene Liste oder den gesamten Mandanten.
 */
export async function getArchivedStudentIds(studentIds?: string[]): Promise<Set<string>> {
  const map = await getArchivedStudentsMap(studentIds);
  return new Set(map.keys());
}

/**
 * Archiviert eine Schuelerin / einen Schueler atomar (ohne Aenderung an Arbeiten, Korrekturen oder Scans).
 */
export async function archiveStudent(studentId: string): Promise<Date> {
  if (!studentId || typeof studentId !== 'string') {
    throw new Error('Gueltige studentId ist fuer die Archivierung erforderlich.');
  }

  const now = new Date();
  inMemoryArchivedStudents.set(studentId, now);

  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    try {
      await ensureStudentArchiveTable();
      await db.$executeRawUnsafe(
        `INSERT INTO student_archives (student_id, archived_at)
         VALUES ($1, $2)
         ON CONFLICT (student_id) DO UPDATE SET archived_at = $2`,
        studentId,
        now
      );
    } catch {
      // In-Memory-Fallback bleibt gesetzt
    }
  }

  return now;
}

/**
 * Stellt eine archivierte Schuelerin / einen archivierten Schueler wieder her (de-archivieren).
 */
export async function unarchiveStudent(studentId: string): Promise<void> {
  if (!studentId || typeof studentId !== 'string') return;

  inMemoryArchivedStudents.delete(studentId);

  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    try {
      await ensureStudentArchiveTable();
      await db.$executeRawUnsafe(`DELETE FROM student_archives WHERE student_id = $1`, studentId);
    } catch {
      // In-Memory-Delete wirksam
    }
  }
}

/**
 * Entfernt den Archiveintrag, wenn eine Schuelerin / ein Schueler endgueltig geloescht wird.
 */
export async function deleteStudentArchive(studentId: string): Promise<void> {
  await unarchiveStudent(studentId);
}

/**
 * Entfernt mehrere Archiveintraege (z. B. wenn eine ganze Klasse endgueltig geloescht wird).
 */
export async function deleteStudentArchives(studentIds: string[]): Promise<void> {
  if (!Array.isArray(studentIds) || studentIds.length === 0) return;
  const validIds = studentIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
  if (validIds.length === 0) return;

  for (const id of validIds) {
    inMemoryArchivedStudents.delete(id);
  }

  if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
    try {
      await ensureStudentArchiveTable();
      const placeholders = validIds.map((_, i) => `$${i + 1}`).join(', ');
      await db.$executeRawUnsafe(
        `DELETE FROM student_archives WHERE student_id IN (${placeholders})`,
        ...validIds
      );
    } catch {
      // In-Memory-Deletes wirksam
    }
  }
}

/**
 * Setzt den In-Memory-Zustand zurueck (fuer Unit-Tests).
 */
export function resetStudentArchiveMemoryState(): void {
  inMemoryArchivedStudents.clear();
}
