import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { hasDuplicateStudentName } from '@/lib/grading';

describe('Issues #137 & #138: AddStudentDialog & entry points', () => {
  it('enthält kein "ß" in AddStudentDialog, Exams-Seite, Klassen-Seite und E2E-Test (Schweizer Rechtschreibung)', () => {
    const files = [
      '../../components/AddStudentDialog.tsx',
      '../../app/exams/[id]/page.tsx',
      '../../app/classes/[id]/page.tsx',
      '../e2e/issues-137-138-add-students.spec.ts',
    ];
    for (const relPath of files) {
      const content = fs.readFileSync(path.resolve(__dirname, relPath), 'utf-8');
      expect(content).not.toContain('ß');
    }
  });

  it('erkennt Duplikate auch über bereits in derselben Sitzung hinzugefügte Namen hinweg', () => {
    const existingRoster = [{ studentName: 'Anna Beispiel' }];
    const addedInSession = ['Liam Weber'];
    const combined = [...existingRoster, ...addedInSession];

    expect(hasDuplicateStudentName(combined, '  anna   beispiel ')).toBe(true);
    expect(hasDuplicateStudentName(combined, 'liam weber')).toBe(true);
    expect(hasDuplicateStudentName(combined, 'Mia Keller')).toBe(false);
  });
});
