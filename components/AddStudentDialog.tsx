'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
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
import AddIcon from '@mui/icons-material/Add';
import { DUPLICATE_STUDENT_NAME_WARNING, hasDuplicateStudentName } from '@/lib/grading';

export interface AddStudentDialogProps {
  open: boolean;
  onClose: () => void;
  onAddStudent: (name: string) => Promise<{ ok: boolean; error?: string }>;
  existingStudents: ReadonlyArray<
    { name?: string | null; studentName?: string | null } | string | null | undefined
  >;
  title?: string;
  description?: React.ReactNode;
  inputLabel?: string;
  inputPlaceholder?: string;
  submitLabel?: string;
  continueSubmitLabel?: string;
}

export function AddStudentDialog({
  open,
  onClose,
  onAddStudent,
  existingStudents,
  title = 'Schüler/in hinzufügen',
  description,
  inputLabel = 'Vor- und Nachname',
  inputPlaceholder = 'z. B. Sophie Meier',
  submitLabel = 'Hinzufügen',
  continueSubmitLabel = 'Hinzufügen & weiter',
}: AddStudentDialogProps) {
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [keepOpen, setKeepOpen] = useState(false);
  const [addedNames, setAddedNames] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const shouldRefocusRef = useRef(false);

  const focusInput = () => {
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  useEffect(() => {
    if (open && !loading && shouldRefocusRef.current) {
      shouldRefocusRef.current = false;
      inputRef.current?.focus();
    }
  }, [open, loading]);

  const resetState = () => {
    setName('');
    setError('');
    setConfirmDuplicate(false);
    setKeepOpen(false);
    setAddedNames([]);
    shouldRefocusRef.current = false;
  };

  const handleClose = () => {
    if (loading) return;
    resetState();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const trimmed = name.trim();
    if (!trimmed) {
      setError('Bitte gib einen Schülernamen an.');
      focusInput();
      return;
    }

    const combinedExisting = [...existingStudents, ...addedNames];
    if (hasDuplicateStudentName(combinedExisting, trimmed) && !confirmDuplicate) {
      setError('');
      setConfirmDuplicate(true);
      return;
    }

    setLoading(true);
    setError('');

    try {
      const result = await onAddStudent(trimmed);
      if (!result.ok) {
        setError(result.error || 'Schüler/in konnte nicht hinzugefügt werden.');
        return;
      }

      if (keepOpen) {
        setAddedNames((prev) => [...prev, trimmed]);
        setName('');
        setConfirmDuplicate(false);
        setError('');
        shouldRefocusRef.current = true;
      } else {
        resetState();
        onClose();
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Schüler/in konnte nicht hinzugefügt werden.'
      );
    } finally {
      setLoading(false);
    }
  };

  const lastAddedName = addedNames.length > 0 ? addedNames[addedNames.length - 1] : null;

  return (
    <Dialog
      open={open}
      onClose={(_e, reason) => {
        if (loading || reason === 'backdropClick') return;
        handleClose();
      }}
      slotProps={{
        transition: {
          onEntered: focusInput,
          onExited: resetState,
        },
      }}
      maxWidth="xs"
      fullWidth
    >
      <form onSubmit={handleSubmit} noValidate>
        <DialogTitle sx={{ fontWeight: 800, color: '#0f172a' }}>{title}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            {error && <Alert severity="error">{error}</Alert>}
            {confirmDuplicate && (
              <Alert severity="warning">{DUPLICATE_STUDENT_NAME_WARNING}</Alert>
            )}
            {lastAddedName && !error && !confirmDuplicate && (
              <Alert severity="success" data-testid="add-student-success-banner">
                „{lastAddedName}“ wurde hinzugefügt.
                {addedNames.length > 1 ? ` (${addedNames.length} in dieser Sitzung)` : ''}
              </Alert>
            )}
            {description && (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {description}
              </Typography>
            )}
            <TextField
              inputRef={inputRef}
              label={inputLabel}
              placeholder={inputPlaceholder}
              fullWidth
              variant="outlined"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (confirmDuplicate) setConfirmDuplicate(false);
                if (error) setError('');
              }}
              autoFocus
              required
              disabled={loading}
              sx={{ '& .MuiOutlinedInput-root': { borderRadius: '8px' } }}
            />
            <FormControlLabel
              control={
                <Checkbox
                  checked={keepOpen}
                  onChange={(e) => setKeepOpen(e.target.checked)}
                  disabled={loading}
                  size="small"
                />
              }
              label={
                <Typography variant="body2" sx={{ color: '#334155', fontWeight: 500 }}>
                  Weitere/n Schüler/in hinzufügen
                </Typography>
              }
              sx={{ mr: 0, ml: -0.5, userSelect: 'none' }}
            />
          </Stack>
        </DialogContent>
        <DialogActions
          sx={{
            px: 3,
            pb: 2.5,
            pt: 1,
            flexWrap: 'wrap',
            gap: 1,
            justifyContent: 'flex-end',
          }}
        >
          <Button
            type="button"
            onClick={handleClose}
            disabled={loading}
            sx={{ textTransform: 'none', fontWeight: 650 }}
          >
            {addedNames.length > 0 ? 'Fertig' : 'Abbrechen'}
          </Button>
          <Button
            type="submit"
            variant="contained"
            color={confirmDuplicate ? 'warning' : 'primary'}
            disabled={loading}
            startIcon={loading ? <CircularProgress size={16} color="inherit" /> : <AddIcon />}
            sx={{
              textTransform: 'none',
              fontWeight: 700,
              ...(confirmDuplicate ? {} : { backgroundColor: '#1b77d1' }),
              borderRadius: '8px',
            }}
          >
            {loading
              ? 'Wird hinzugefügt...'
              : confirmDuplicate
                ? 'Trotzdem hinzufügen'
                : keepOpen
                  ? continueSubmitLabel
                  : submitLabel}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
