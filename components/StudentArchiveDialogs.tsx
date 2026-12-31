'use client';

import * as React from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  formatStudentDataLossCheckboxLabel,
  formatStudentDeletionConsequences,
  isStudentDeleteConfirmationValid,
  type StudentDeletionImpact,
} from '@/lib/grading';

export interface StudentArchiveDialogProps {
  open: boolean;
  studentName: string;
  loading: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void;
}

export function StudentArchiveDialog({
  open,
  studentName,
  loading,
  error,
  onClose,
  onConfirm,
}: StudentArchiveDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={(_e, reason) => {
        if (loading || reason === 'backdropClick') return;
        onClose();
      }}
      maxWidth="xs"
      fullWidth
    >
      <DialogTitle sx={{ fontWeight: 800, color: '#0f172a' }}>Schüler/in archivieren?</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ mt: 0.5 }}>
          {error && (
            <Alert severity="error" sx={{ borderRadius: '8px' }}>
              {error}
            </Alert>
          )}
          <Typography variant="body2" sx={{ color: 'text.primary' }}>
            Möchtest du <strong>{studentName}</strong> archivieren?
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.5 }}>
            <strong>{studentName}</strong> verschwindet aus der aktiven Klassenliste, der
            Schüler-Zuordnung im Korrektur-Wizard und der automatischen Namenserkennung.
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', lineHeight: 1.5 }}>
            Alle bewerteten Arbeiten, Korrekturen und Scans bleiben unverändert gespeichert und
            zählen weiterhin im Klassenschnitt und in den Statistiken.
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
            Hinweis: Du kannst die Person jederzeit im Bereich „Archiviert“ wiederherstellen oder
            dort endgültig löschen.
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ p: 2, pt: 0 }}>
        <Button
          onClick={onClose}
          disabled={loading}
          sx={{ textTransform: 'none', fontWeight: 650 }}
        >
          Abbrechen
        </Button>
        <Button
          onClick={onConfirm}
          variant="contained"
          disabled={loading}
          data-testid="confirm-archive-student-button"
          startIcon={loading ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{
            textTransform: 'none',
            fontWeight: 700,
            borderRadius: '8px',
            backgroundColor: '#0f172a',
            '&:hover': { backgroundColor: '#1e293b' },
          }}
        >
          Archivieren
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export interface StudentPermanentDeleteDialogProps {
  open: boolean;
  studentName: string;
  impact: StudentDeletionImpact;
  impactLoading?: boolean;
  confirmName: string;
  onConfirmNameChange: (value: string) => void;
  dataLossConfirmed: boolean;
  onDataLossConfirmedChange: (checked: boolean) => void;
  loading: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void;
}

export function StudentPermanentDeleteDialog({
  open,
  studentName,
  impact,
  impactLoading = false,
  confirmName,
  onConfirmNameChange,
  dataLossConfirmed,
  onDataLossConfirmedChange,
  loading,
  error,
  onClose,
  onConfirm,
}: StudentPermanentDeleteDialogProps) {
  const submissionsCount = Math.max(0, Math.trunc(Number(impact.submissionsCount) || 0));
  const taskCorrectionsCount = Math.max(0, Math.trunc(Number(impact.taskCorrectionsCount) || 0));
  const scanFilesCount = Math.max(0, Math.trunc(Number(impact.scanFilesCount) || 0));

  const requiresDataLossCheckbox = submissionsCount > 0;
  const isNameValid = isStudentDeleteConfirmationValid(studentName, confirmName);
  const canConfirm =
    !loading && !impactLoading && isNameValid && (!requiresDataLossCheckbox || dataLossConfirmed);

  return (
    <Dialog
      open={open}
      onClose={(_e, reason) => {
        if (loading || reason === 'backdropClick') return;
        onClose();
      }}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle sx={{ fontWeight: 800, color: '#0f172a' }}>
        Archivierte/n Schüler/in endgültig löschen?
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          {error && (
            <Alert severity="error" sx={{ borderRadius: '8px' }}>
              {error}
            </Alert>
          )}
          <Typography variant="body2" sx={{ color: 'text.primary' }}>
            Du bist dabei, <strong>{studentName}</strong> endgültig und unwiderruflich zu löschen.
          </Typography>

          <Alert
            severity="error"
            data-testid="student-deletion-impact-alert"
            sx={{
              borderRadius: '10px',
              border: '1px solid #fecaca',
              backgroundColor: '#fef2f2',
              color: '#7f1d1d',
            }}
          >
            <Typography variant="subtitle2" sx={{ fontWeight: 800, mb: 0.75 }}>
              Unwiderruflicher Datenverlust (aktuelle Bestandszahlen über alle Prüfungen):
            </Typography>
            <Typography
              variant="body2"
              data-testid="student-deletion-impact-summary"
              sx={{ fontWeight: 700, mb: 1 }}
            >
              {formatStudentDeletionConsequences({
                submissionsCount,
                taskCorrectionsCount,
                scanFilesCount,
              })}
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5, fontSize: '0.82rem' }}>
              <li>
                <strong>
                  {submissionsCount === 1 ? '1 Arbeit' : `${submissionsCount} Arbeiten`}
                </strong>{' '}
                (Abgaben und Bewertungen über alle Prüfungen dieser Klasse)
              </li>
              <li>
                <strong>
                  {taskCorrectionsCount === 1
                    ? '1 Aufgaben-Korrektur'
                    : `${taskCorrectionsCount} Aufgaben-Korrekturen`}
                </strong>{' '}
                inklusive aller Teilschritte und KI-Rückmeldungen
              </li>
              <li>
                <strong>
                  {scanFilesCount === 1 ? '1 Scan-Datei' : `${scanFilesCount} Scan-Dateien`}
                </strong>{' '}
                im Dateispeicher (Storage)
              </li>
            </Box>
            <Typography variant="body2" sx={{ mt: 1.25, fontWeight: 700 }}>
              {submissionsCount > 0
                ? 'Alle bewerteten Arbeiten dieser Person werden mitgelöscht – der Klassenschnitt ändert sich danach.'
                : 'Es sind 0 Arbeiten betroffen; das Profil wird endgültig entfernt und der Klassenschnitt ändert sich danach nicht.'}
            </Typography>
          </Alert>

          {requiresDataLossCheckbox && (
            <FormControlLabel
              control={
                <Checkbox
                  checked={dataLossConfirmed}
                  onChange={(e) => onDataLossConfirmedChange(e.target.checked)}
                  color="error"
                  slotProps={{
                    input: {
                      'data-testid': 'student-delete-dataloss-checkbox',
                    } as React.InputHTMLAttributes<HTMLInputElement>,
                  }}
                />
              }
              label={
                <Typography variant="body2" sx={{ fontWeight: 650, color: '#0f172a' }}>
                  {formatStudentDataLossCheckboxLabel(submissionsCount)}
                </Typography>
              }
            />
          )}

          <Box>
            <Typography variant="body2" sx={{ fontWeight: 650, color: '#0f172a', mb: 1 }}>
              Bitte tippe zur Bestätigung den exakten Namen <strong>{studentName}</strong> ein:
            </Typography>
            <TextField
              label="Name zur Bestätigung"
              placeholder={studentName}
              fullWidth
              size="small"
              value={confirmName}
              onChange={(e) => onConfirmNameChange(e.target.value)}
              autoFocus
              slotProps={{
                htmlInput: {
                  'data-testid': 'student-delete-confirm-name-input',
                },
              }}
              sx={{ '& .MuiOutlinedInput-root': { borderRadius: '8px' } }}
            />
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ p: 2, pt: 0 }}>
        <Button
          onClick={onClose}
          disabled={loading}
          sx={{ textTransform: 'none', fontWeight: 650 }}
        >
          Abbrechen
        </Button>
        <Button
          onClick={onConfirm}
          variant="contained"
          color="error"
          disabled={!canConfirm}
          data-testid="confirm-permanent-delete-student-button"
          sx={{ textTransform: 'none', fontWeight: 700, borderRadius: '8px' }}
        >
          {loading ? <CircularProgress size={20} color="inherit" /> : 'Endgültig löschen'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
