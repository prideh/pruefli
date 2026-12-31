/**
 * Pure UX state & validation helpers for Issue #119:
 * 1. Deduplicating redundant ErrorState title and body messages
 * 2. Allowing exam creation on /exams when classes are loaded even if the exam list fails
 * 3. Clearing stale validation banners in the Dashboard Wizard & Exam dialogs as soon as conditions are met
 * 4. Updating class student counters and Dashboard stat cards immediately after adding a student
 */

export const DEFAULT_ERROR_RECOVERY_HINT = 'Bitte Verbindung prüfen und erneut versuchen.';

function normalizeErrorTextForComparison(text: string | null | undefined): string {
  return (text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?:;]+$/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Prevents ErrorState from displaying an identical heading and body text
 * (e.g. title="Fehler beim Laden der Prüfungen" and message="Fehler beim Laden der Prüfungen.").
 * Replaces redundant or empty body text with an actionable recovery hint.
 */
export function resolveErrorStateMessage(
  title: string | undefined,
  message: string | undefined,
  fallbackHint: string = DEFAULT_ERROR_RECOVERY_HINT
): string {
  const effectiveTitle = title ?? 'Fehler beim Laden';
  const trimmedMessage = (message || '').trim();
  if (!trimmedMessage) {
    return fallbackHint;
  }
  if (
    normalizeErrorTextForComparison(effectiveTitle) ===
    normalizeErrorTextForComparison(trimmedMessage)
  ) {
    return fallbackHint;
  }
  return trimmedMessage;
}

export interface CanCreateExamParams {
  classesLoading: boolean;
  classesError?: string | null;
  classesCount: number;
}

/**
 * Determines whether the "Prüfung generieren" and "Manuell anlegen" actions on /exams
 * can be used. Creating an exam requires available classes, not the existing exams list.
 */
export function canCreateExamWithClasses(params: CanCreateExamParams): boolean {
  if (params.classesLoading) return false;
  if (params.classesError && params.classesError.trim().length > 0) return false;
  return params.classesCount > 0;
}

export interface CreateExamDisabledHintParams extends CanCreateExamParams {
  isUnverified?: boolean;
  forAiGeneration?: boolean;
}

/**
 * Returns an explanatory tooltip/hint when an exam creation button on /exams is disabled.
 */
export function resolveCreateExamDisabledHint(params: CreateExamDisabledHintParams): string {
  if (params.forAiGeneration && params.isUnverified) {
    return 'Bitte bestätige zuerst deine E-Mail-Adresse, um KI-Prüfungen zu generieren.';
  }
  if (params.classesLoading) {
    return 'Klassen werden geladen...';
  }
  if (params.classesError && params.classesError.trim().length > 0) {
    return 'Prüfungen können erst angelegt werden, sobald die Klassenliste geladen werden konnte.';
  }
  if (params.classesCount <= 0) {
    return 'Erstelle zuerst eine Klasse, um Prüfungen anzulegen.';
  }
  return '';
}

export interface WizardValidationSnapshot {
  hasClass: boolean;
  hasStudent: boolean;
  isNewExam: boolean;
  hasTitle: boolean;
  hasSubject: boolean;
  hasValidMaxPoints: boolean;
  hasFiles: boolean;
}

/**
 * Determines whether a currently displayed validation error banner in the Dashboard Wizard
 * is stale because the user has now satisfied the required condition.
 */
export function shouldClearWizardValidationError(
  currentError: string,
  state: WizardValidationSnapshot
): boolean {
  const err = (currentError || '').trim();
  if (!err) return false;

  if (
    (err === 'Fach ist erforderlich.' || err === 'Bitte gib ein Fach an.') &&
    (state.hasSubject || !state.isNewExam)
  ) {
    return true;
  }

  if (
    (err === 'Prüfungstitel ist erforderlich.' || err.includes('zuerst einen Prüfungstitel ein')) &&
    (state.hasTitle || !state.isNewExam)
  ) {
    return true;
  }

  if (
    err === 'Bitte gib einen Prüfungstitel und ein Fach für die neue Prüfung an.' &&
    ((state.hasTitle && state.hasSubject) || !state.isNewExam)
  ) {
    return true;
  }

  if (
    (err === 'Bitte gib eine gültige Maximalpunktzahl grösser als 0 an.' ||
      err === 'Maximale Punktzahl muss eine positive Zahl sein.') &&
    (state.hasValidMaxPoints || !state.isNewExam)
  ) {
    return true;
  }

  if (
    (err === 'Bitte wähle eine Klasse aus.' || err === 'Klasse muss ausgewählt sein.') &&
    state.hasClass
  ) {
    return true;
  }

  if (err === 'Bitte wähle einen Schüler oder Auto-Match aus.' && state.hasStudent) {
    return true;
  }

  if (err === 'Bitte lade mindestens eine Schülerarbeit (PDF oder Bild) hoch.' && state.hasFiles) {
    return true;
  }

  return false;
}

export interface ClassWithStudentCount {
  id: string;
  name: string;
  _count?: {
    students?: number;
  };
  studentsCount?: number;
}

/**
 * Updates the student counter on a class entry in memory so Dashboard stat cards
 * and class selector dropdowns reflect newly added students immediately without page reload.
 */
export function applyUpdatedClassStudentCount<T extends ClassWithStudentCount>(
  classes: T[],
  targetClassId: string,
  nextStudentsCount: number
): T[] {
  const safeCount = Math.max(0, Math.trunc(Number(nextStudentsCount) || 0));
  return classes.map((cls) => {
    if (cls.id !== targetClassId) return cls;
    return {
      ...cls,
      ...(typeof cls.studentsCount === 'number' ? { studentsCount: safeCount } : {}),
      _count: {
        ...cls._count,
        students: safeCount,
      },
    };
  });
}

/**
 * Builds the dedicated print view URL (/exams/<examId>/print) for a single submission
 * or for the entire exam cohort so "Feedback drucken" on /correct/<id> opens the rendered
 * feedback sheet instead of a blank about:blank popup.
 */
export function buildFeedbackPrintHref(
  examId: string | null | undefined,
  submissionId?: string | null
): string | null {
  const trimmedExamId = (examId || '').trim();
  if (!trimmedExamId) return null;
  const base = `/exams/${encodeURIComponent(trimmedExamId)}/print`;
  const trimmedSubmissionId = (submissionId || '').trim();
  if (!trimmedSubmissionId) return base;
  return `${base}?submissionId=${encodeURIComponent(trimmedSubmissionId)}`;
}

/**
 * Normalizes a Next.js route parameter (`string | string[] | undefined`) into a trimmed
 * non-empty submission ID, falling back to an optional entity ID so `undefined` is never
 * coerced into the literal string `"undefined"`.
 */
export function resolveSubmissionIdParam(
  routeParam: string | string[] | null | undefined,
  fallbackId?: string | null
): string | null {
  const raw = Array.isArray(routeParam) ? routeParam[0] : routeParam;
  const trimmedParam = typeof raw === 'string' ? raw.trim() : '';
  if (trimmedParam) return trimmedParam;
  const trimmedFallback = typeof fallbackId === 'string' ? fallbackId.trim() : '';
  return trimmedFallback || null;
}

export interface OpenFeedbackPrintViewOptions {
  examId: string | null | undefined;
  submissionId?: string | string[] | null;
  fallbackSubmissionId?: string | null;
  /** Primary same-tab SPA navigation (e.g. Next.js `router.push`). */
  navigate: (href: string) => void;
  /** Same-tab navigation fallback if SPA navigation throws (e.g. `window.location.assign`). */
  fallbackNavigate?: (href: string) => void;
  /** Fallback print action invoked only when no print view URL can be built (missing examId). */
  fallbackPrint?: () => void;
  /** Optional UI event whose default action and propagation are stopped before navigation. */
  event?: { preventDefault?: () => void; stopPropagation?: () => void };
}

export type OpenFeedbackPrintViewResult =
  | { action: 'navigate'; href: string }
  | { action: 'fallback-navigate'; href: string }
  | { action: 'print'; href: null }
  | { action: 'noop'; href: null };

/**
 * Deterministically opens the feedback print view in the current tab (Issue #144).
 *
 * Never calls `window.open(...)`, ensuring no stray `about:blank` tab or popup window can be
 * left behind. When a valid print view URL (`/exams/<examId>/print?submissionId=<id>`) exists,
 * navigates strictly in the current tab (with an optional same-tab fallback if SPA routing throws)
 * and never triggers `fallbackPrint`. Only when `examId` is unavailable does it fall back to
 * `fallbackPrint`.
 */
export function openFeedbackPrintView(
  options: OpenFeedbackPrintViewOptions
): OpenFeedbackPrintViewResult {
  options.event?.preventDefault?.();
  options.event?.stopPropagation?.();

  const resolvedSubmissionId = resolveSubmissionIdParam(
    options.submissionId,
    options.fallbackSubmissionId
  );
  const printHref = buildFeedbackPrintHref(options.examId, resolvedSubmissionId);

  if (printHref) {
    try {
      options.navigate(printHref);
      return { action: 'navigate', href: printHref };
    } catch (error) {
      if (options.fallbackNavigate) {
        options.fallbackNavigate(printHref);
        return { action: 'fallback-navigate', href: printHref };
      }
      throw error;
    }
  }

  if (options.fallbackPrint) {
    options.fallbackPrint();
    return { action: 'print', href: null };
  }

  return { action: 'noop', href: null };
}

/**
 * Filters feedback sheets on /exams/[id]/print when a target submissionId is provided
 * via query parameter.
 * IMPORTANT: If an explicit targetSubmissionId is requested and not found in `sheets`,
 * returns an empty array `[]` (NEVER falls back to all student sheets) to prevent
 * accidentally displaying or printing another student's feedback report.
 */
export function filterFeedbackSheetsForPrint<T extends { submissionId: string }>(
  sheets: T[],
  targetSubmissionId?: string | null
): T[] {
  const trimmedId = (targetSubmissionId || '').trim();
  if (!trimmedId) return sheets;
  return sheets.filter((sheet) => sheet.submissionId === trimmedId);
}

/**
 * Normalizes raw user input in maximum-points fields (Issue #127):
 * - Preserves empty string `""` while the teacher clears or edits the field (no forced fallback to `0`).
 * - Strips sticky leading zeros before digits (e.g. `"017"` -> `"17"`, `"0020"` -> `"20"`, `"00.5"` -> `"0.5"`),
 *   while preserving single `"0"` and decimal prefixes like `"0."` or `"0.5"` during typing.
 */
export function normalizeMaxPointsInput(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim().replace(',', '.');
  if (!trimmed) return '';
  return trimmed.replace(/^(-?)0+(?=\d)/, '$1');
}

/**
 * Parses a maximum-points input into a valid positive finite number (`> 0`),
 * or returns `null` when empty, zero, negative, or non-numeric.
 */
export function parseMaxPointsInput(value: string | number | null | undefined): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const normalized = normalizeMaxPointsInput(value);
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Returns true if the maximum-points input represents a valid finite number greater than 0.
 */
export function isValidMaxPointsInput(value: string | number | null | undefined): boolean {
  return parseMaxPointsInput(value) !== null;
}

/**
 * Ensures the grading wizard student selection falls back to 'AUTO'
 * ("Automatische Namenserkennung") whenever the previously selected student
 * is no longer part of the class's active student list (e.g. archived or deleted).
 */
export function resolveWizardStudentSelection(
  selectedStudentId: string | null | undefined,
  activeStudents: ReadonlyArray<{ id: string }>
): string {
  if (!selectedStudentId || selectedStudentId === 'AUTO') {
    return 'AUTO';
  }
  return activeStudents.some((s) => s.id === selectedStudentId) ? selectedStudentId : 'AUTO';
}
