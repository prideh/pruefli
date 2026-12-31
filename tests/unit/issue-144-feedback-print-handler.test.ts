import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openFeedbackPrintView, resolveSubmissionIdParam } from '@/lib/ux-polish';

describe('Issue #144: Deterministic "Feedback drucken" handler on /correct/[id]', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('resolveSubmissionIdParam', () => {
    it('extracts a trimmed string from scalar or array route params and falls back cleanly', () => {
      expect(resolveSubmissionIdParam('  sub-42  ')).toBe('sub-42');
      expect(resolveSubmissionIdParam(['sub-first', 'sub-second'])).toBe('sub-first');
      expect(resolveSubmissionIdParam(undefined, 'sub-fallback')).toBe('sub-fallback');
      expect(resolveSubmissionIdParam('   ', '  sub-fallback  ')).toBe('sub-fallback');
      expect(resolveSubmissionIdParam([], 'sub-fallback')).toBe('sub-fallback');
      expect(resolveSubmissionIdParam(undefined, undefined)).toBeNull();
      expect(resolveSubmissionIdParam('', '')).toBeNull();
    });
  });

  describe('openFeedbackPrintView', () => {
    it('navigates in the current tab, prevents default and stops propagation, and never opens a popup or calls fallbackPrint', () => {
      const windowOpenSpy = vi.fn();
      vi.stubGlobal('window', { open: windowOpenSpy });

      const navigate = vi.fn();
      const fallbackNavigate = vi.fn();
      const fallbackPrint = vi.fn();
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();

      const result = openFeedbackPrintView({
        examId: 'exam-123',
        submissionId: 'sub-456',
        navigate,
        fallbackNavigate,
        fallbackPrint,
        event: { preventDefault, stopPropagation },
      });

      expect(result).toEqual({
        action: 'navigate',
        href: '/exams/exam-123/print?submissionId=sub-456',
      });
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(stopPropagation).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledWith('/exams/exam-123/print?submissionId=sub-456');
      expect(fallbackNavigate).not.toHaveBeenCalled();
      expect(fallbackPrint).not.toHaveBeenCalled();
      expect(windowOpenSpy).not.toHaveBeenCalled();
    });

    it('is deterministic across repeated clicks and never leaves stray about:blank popups', () => {
      const windowOpenSpy = vi.fn();
      vi.stubGlobal('window', { open: windowOpenSpy });

      const navigate = vi.fn();
      const fallbackPrint = vi.fn();

      for (let attempt = 0; attempt < 10; attempt++) {
        const res = openFeedbackPrintView({
          examId: 'exam-prod-1',
          submissionId: 'sub-prod-9',
          navigate,
          fallbackPrint,
        });
        expect(res).toEqual({
          action: 'navigate',
          href: '/exams/exam-prod-1/print?submissionId=sub-prod-9',
        });
      }

      expect(navigate).toHaveBeenCalledTimes(10);
      expect(fallbackPrint).not.toHaveBeenCalled();
      expect(windowOpenSpy).not.toHaveBeenCalled();
    });

    it('handles array route params and undefined params without coercing to "undefined"', () => {
      const navigate = vi.fn();

      const fromArray = openFeedbackPrintView({
        examId: 'exam-7',
        submissionId: ['sub-77', 'ignored'],
        navigate,
      });
      expect(fromArray).toEqual({
        action: 'navigate',
        href: '/exams/exam-7/print?submissionId=sub-77',
      });

      const fromFallbackId = openFeedbackPrintView({
        examId: 'exam-7',
        submissionId: undefined,
        fallbackSubmissionId: 'sub-from-data',
        navigate,
      });
      expect(fromFallbackId).toEqual({
        action: 'navigate',
        href: '/exams/exam-7/print?submissionId=sub-from-data',
      });

      const withoutAnySubmissionId = openFeedbackPrintView({
        examId: 'exam-7',
        submissionId: undefined,
        fallbackSubmissionId: null,
        navigate,
      });
      expect(withoutAnySubmissionId).toEqual({
        action: 'navigate',
        href: '/exams/exam-7/print',
      });
      expect(withoutAnySubmissionId.href).not.toContain('undefined');
    });

    it('falls back to same-tab fallbackNavigate if SPA router navigation throws, without calling fallbackPrint or window.open', () => {
      const windowOpenSpy = vi.fn();
      vi.stubGlobal('window', { open: windowOpenSpy });

      const navigate = vi.fn(() => {
        throw new Error('router unavailable');
      });
      const fallbackNavigate = vi.fn();
      const fallbackPrint = vi.fn();

      const result = openFeedbackPrintView({
        examId: 'exam-123',
        submissionId: 'sub-456',
        navigate,
        fallbackNavigate,
        fallbackPrint,
      });

      expect(result).toEqual({
        action: 'fallback-navigate',
        href: '/exams/exam-123/print?submissionId=sub-456',
      });
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(fallbackNavigate).toHaveBeenCalledTimes(1);
      expect(fallbackNavigate).toHaveBeenCalledWith('/exams/exam-123/print?submissionId=sub-456');
      expect(fallbackPrint).not.toHaveBeenCalled();
      expect(windowOpenSpy).not.toHaveBeenCalled();
    });

    it('propagates navigation error when no fallbackNavigate is provided', () => {
      const navigate = vi.fn(() => {
        throw new Error('router failure');
      });

      expect(() =>
        openFeedbackPrintView({
          examId: 'exam-123',
          submissionId: 'sub-456',
          navigate,
        })
      ).toThrow('router failure');
    });

    it('invokes fallbackPrint only when examId is missing and returns noop if no fallbackPrint is given', () => {
      const windowOpenSpy = vi.fn();
      vi.stubGlobal('window', { open: windowOpenSpy });

      const navigate = vi.fn();
      const fallbackPrint = vi.fn();

      const printResult = openFeedbackPrintView({
        examId: '   ',
        submissionId: 'sub-456',
        navigate,
        fallbackPrint,
      });

      expect(printResult).toEqual({ action: 'print', href: null });
      expect(navigate).not.toHaveBeenCalled();
      expect(fallbackPrint).toHaveBeenCalledTimes(1);
      expect(windowOpenSpy).not.toHaveBeenCalled();

      const noopResult = openFeedbackPrintView({
        examId: null,
        submissionId: 'sub-456',
        navigate,
      });
      expect(noopResult).toEqual({ action: 'noop', href: null });
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe('Wiring and full click-path audit on /correct/[id] -> /exams/[id]/print', () => {
    it('wires "Feedback drucken" with prefetch, single-flight guard, lazy QrScannerDialog, and zero window.open/target=_blank', () => {
      const correctPageSource = fs.readFileSync(
        path.resolve(__dirname, '../../app/correct/[id]/page.tsx'),
        'utf-8'
      );

      expect(correctPageSource).toContain('openFeedbackPrintView({');
      expect(correctPageSource).toContain('navigate: (href) => router.push(href)');
      expect(correctPageSource).toContain(
        'fallbackNavigate: (href) => window.location.assign(href)'
      );
      expect(correctPageSource).toContain('fallbackPrint: () => window.print()');
      expect(correctPageSource).toContain('router.prefetch(feedbackPrintHref)');
      expect(correctPageSource).toContain('printNavigationInFlightRef');
      expect(correctPageSource).toContain("dynamic(() => import('@/components/QrScannerDialog')");
      expect(correctPageSource).toContain('{qrOpen && (');
      expect(correctPageSource).toContain('type="button"');
      expect(correctPageSource).not.toContain('window.open');
      expect(correctPageSource).not.toContain('target="_blank"');
      expect(correctPageSource).not.toContain('ß');
    });

    it('contains zero window.open, target="_blank", or popup-creating form/base tags anywhere in the click path', () => {
      const clickPathFiles = [
        '../../app/layout.tsx',
        '../../lib/ThemeRegistry.tsx',
        '../../app/correct/layout.tsx',
        '../../app/correct/[id]/page.tsx',
        '../../app/exams/layout.tsx',
        '../../app/exams/[id]/print/page.tsx',
        '../../components/ExamPrintFeedbackContent.tsx',
        '../../components/EmailVerificationAiBanner.tsx',
        '../../lib/ux-polish.ts',
      ];

      for (const relPath of clickPathFiles) {
        const source = fs.readFileSync(path.resolve(__dirname, relPath), 'utf-8');
        // Strip block and line comments so docstrings explaining the invariant do not trigger false matches
        const executableSource = source
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/(^|\s)\/\/.*$/gm, '');

        expect(executableSource, `${relPath} must not call window.open`).not.toMatch(
          /\b(?:window|globalThis|self)\.open\s*\(/
        );
        expect(executableSource, `${relPath} must not render target="_blank"`).not.toMatch(
          /target\s*=\s*["']_blank["']/
        );
        expect(executableSource, `${relPath} must not render <base target=...>`).not.toMatch(
          /<base\b[^>]*target=/i
        );
        expect(executableSource, `${relPath} must not render <form target=...>`).not.toMatch(
          /<form\b[^>]*target=/i
        );
        expect(source, `${relPath} must follow Swiss German orthography (no Eszett)`).not.toContain(
          'ß'
        );
      }
    });
  });
});
