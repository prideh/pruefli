'use client';

import * as React from 'react';
import { useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import {
  Alert,
  Box,
  Typography,
  Button,
  Grid,
  Card,
  CardContent,
  Stack,
  CircularProgress,
  Chip,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import GroupIcon from '@mui/icons-material/Group';
import HistoryIcon from '@mui/icons-material/History';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import LightbulbIcon from '@mui/icons-material/Lightbulb';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import AssignmentIcon from '@mui/icons-material/Assignment';
import WorkspacePremiumIcon from '@mui/icons-material/WorkspacePremium';
import ArchiveIcon from '@mui/icons-material/Archive';
import UnarchiveIcon from '@mui/icons-material/Unarchive';
import DeleteIcon from '@mui/icons-material/Delete';
import { LineChart } from '@mui/x-charts/LineChart';
import DashboardLayout from '@/components/DashboardLayout';
import ErrorState from '@/components/ErrorState';
import {
  StudentArchiveDialog,
  StudentPermanentDeleteDialog,
} from '@/components/StudentArchiveDialogs';
import { getErrorMessage } from '@/lib/api-error';
import {
  useDataCache,
  invalidateStudents,
  invalidateClasses,
  invalidateExams,
  invalidateSubmissions,
} from '@/lib/dataCache';
import {
  formatStudentDeletedCompletionMessage,
  isStudentDeleteConfirmationValid,
  type StudentDeletionImpact,
} from '@/lib/grading';

interface StudentData {
  id: string;
  name: string;
  className: string;
  classId: string;
  isClassArchived?: boolean;
  isArchived?: boolean;
  archivedAt?: string | null;
  deletionImpact?: StudentDeletionImpact & { summaryText?: string };
  createdAt: string;
}

interface StatsData {
  averageGrade: string;
  classAverage: string;
  totalExamsCorrected: number;
  status?: string;
  strengths: string[];
  weaknesses: string[];
  helpfulTips: string[];
}

interface TrajectoryData {
  date: string;
  examTitle: string;
  grade: number;
}

interface SubmissionHistoryData {
  id: string;
  examTitle: string;
  subject: string;
  points: string;
  grade: string;
  status: string;
  date: string;
}

interface StudentDetailsApiResponse {
  student: StudentData;
  deletionImpact?: StudentDeletionImpact & { summaryText?: string };
  stats: StatsData;
  trajectory: TrajectoryData[];
  submissions: SubmissionHistoryData[];
}

export default function StudentDetailsPage() {
  const router = useRouter();
  const params = useParams();
  const studentId = params.id as string;
  const deletedRedirectingRef = React.useRef(false);

  const fetchStudentApi = React.useCallback(async () => {
    const res = await fetch(`/api/students/${studentId}`);
    if (!res.ok) {
      if (res.status === 404) {
        if (!deletedRedirectingRef.current) {
          router.replace('/classes');
        }
        throw new Error('Schüler nicht gefunden.');
      }
      throw new Error('Schülerdetails konnten nicht geladen werden.');
    }
    const data = await res.json();
    return data as StudentDetailsApiResponse;
  }, [studentId, router]);

  const {
    data: cachedDetails,
    loading,
    error,
    revalidate: fetchData,
  } = useDataCache<StudentDetailsApiResponse>(
    studentId ? `/api/students/${studentId}` : null,
    fetchStudentApi
  );

  const student = cachedDetails?.student || null;
  const stats = cachedDetails?.stats || null;
  const trajectory = cachedDetails?.trajectory || [];
  const submissions = cachedDetails?.submissions || [];

  const isClassArchived = Boolean(student?.isClassArchived);
  const isStudentArchived = Boolean(student?.isArchived);

  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [openArchiveDialog, setOpenArchiveDialog] = useState(false);
  const [openDeleteDialog, setOpenDeleteDialog] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [deleteDataLossConfirmed, setDeleteDataLossConfirmed] = useState(false);
  const [deleteLiveImpact, setDeleteLiveImpact] = useState<StudentDeletionImpact | null>(null);

  const effectiveDeleteImpact: StudentDeletionImpact = React.useMemo(() => {
    if (deleteLiveImpact) return deleteLiveImpact;
    const source = cachedDetails?.deletionImpact || student?.deletionImpact;
    if (source) {
      return {
        submissionsCount: source.submissionsCount ?? 0,
        taskCorrectionsCount: source.taskCorrectionsCount ?? 0,
        scanFilesCount: source.scanFilesCount ?? 0,
      };
    }
    return {
      submissionsCount: submissions.length,
      taskCorrectionsCount: 0,
      scanFilesCount: 0,
    };
  }, [
    deleteLiveImpact,
    cachedDetails?.deletionImpact,
    student?.deletionImpact,
    submissions.length,
  ]);

  const invalidateRelatedCaches = (classId?: string) => {
    invalidateStudents(studentId, classId);
    invalidateClasses(classId);
    invalidateExams(undefined, classId);
    invalidateSubmissions(undefined, undefined, classId, studentId);
  };

  const handleArchiveToggle = async (archived: boolean) => {
    if (!student) return;
    setActionLoading(true);
    setActionError('');
    setActionSuccess('');
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      });
      if (!res.ok) {
        const msg = await getErrorMessage(
          res,
          archived
            ? 'Schüler/in konnte nicht archiviert werden.'
            : 'Schüler/in konnte nicht wiederhergestellt werden.'
        );
        setActionError(msg);
        return;
      }
      setOpenArchiveDialog(false);
      invalidateRelatedCaches(student.classId);
      await fetchData();
      setActionSuccess(
        archived
          ? `„${student.name}“ wurde archiviert. Bewertete Arbeiten bleiben im Klassenschnitt erhalten.`
          : `„${student.name}“ wurde wiederhergestellt und ist wieder in der aktiven Klassenliste.`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Status konnte nicht geändert werden.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenDeleteDialog = () => {
    if (!student) return;
    setActionError('');
    setDeleteConfirmName('');
    setDeleteDataLossConfirmed(false);
    setDeleteLiveImpact(effectiveDeleteImpact);
    setOpenDeleteDialog(true);
    // Load fresh live impact directly from DB
    fetch(`/api/students/${student.id}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.deletionImpact) {
          setDeleteLiveImpact({
            submissionsCount: data.deletionImpact.submissionsCount ?? 0,
            taskCorrectionsCount: data.deletionImpact.taskCorrectionsCount ?? 0,
            scanFilesCount: data.deletionImpact.scanFilesCount ?? 0,
          });
        }
      })
      .catch(() => {});
  };

  const handlePermanentDelete = async () => {
    if (!student) return;
    if (!isStudentDeleteConfirmationValid(student.name, deleteConfirmName)) {
      setActionError(`Bitte gib zur Bestätigung den exakten Namen „${student.name}“ ein.`);
      return;
    }
    if (effectiveDeleteImpact.submissionsCount > 0 && !deleteDataLossConfirmed) {
      setActionError(
        'Bitte bestätige ausdrücklich, dass die vorhandenen bewerteten Arbeiten gelöscht werden.'
      );
      return;
    }

    setActionLoading(true);
    setActionError('');
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmName: deleteConfirmName.trim(),
          confirmDataLoss:
            effectiveDeleteImpact.submissionsCount > 0 ? deleteDataLossConfirmed : true,
        }),
      });
      if (!res.ok) {
        const msg = await getErrorMessage(res, 'Schüler/in konnte nicht gelöscht werden.');
        setActionError(msg);
        return;
      }
      const resData = await res.json().catch(() => null);
      const completionMsg =
        resData?.message ||
        formatStudentDeletedCompletionMessage(student.name, effectiveDeleteImpact);
      deletedRedirectingRef.current = true;
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('pruefli_student_deleted_notice', completionMsg);
      }
      invalidateRelatedCaches(student.classId);
      setOpenDeleteDialog(false);
      router.replace(`/classes/${student.classId}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Fehler beim Löschen.');
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <DashboardLayout>
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 12 }}>
          <CircularProgress size={40} />
        </Box>
      </DashboardLayout>
    );
  }

  if (error) {
    return (
      <DashboardLayout>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
          <Link href="/classes" passHref style={{ textDecoration: 'none' }}>
            <Button
              startIcon={<ArrowBackIcon />}
              sx={{ textTransform: 'none', fontWeight: 650, color: 'text.secondary' }}
            >
              Zurück zur Klassenübersicht
            </Button>
          </Link>
          <ErrorState
            title="Fehler beim Laden der Schülerdetails"
            message={error}
            onRetry={() => {
              fetchData();
            }}
          />
        </Box>
      </DashboardLayout>
    );
  }

  // Pre-process trajectory for MUI Line Chart
  const lineChartXData =
    trajectory.length > 0
      ? trajectory.map((item) => `${item.date}\n(${item.examTitle.split(':')[0]})`)
      : [];
  const lineChartYData = trajectory.length > 0 ? trajectory.map((item) => item.grade) : [];

  return (
    <DashboardLayout>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
        {/* Back navigation and profile title */}
        <Stack spacing={2}>
          {student && (
            <Link href={`/classes/${student.classId}`} passHref style={{ textDecoration: 'none' }}>
              <Button
                startIcon={<ArrowBackIcon />}
                sx={{ textTransform: 'none', fontWeight: 650, color: 'text.secondary' }}
              >
                Zurück zur Klasse {student.className}
              </Button>
            </Link>
          )}

          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 2,
            }}
          >
            <Box>
              <Stack
                direction="row"
                spacing={1.5}
                sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}
              >
                <Typography
                  variant="h4"
                  sx={{ fontWeight: 800, color: '#0f172a', letterSpacing: '-0.02em' }}
                >
                  {student?.name} (Profil)
                </Typography>
                {isStudentArchived && (
                  <Chip
                    icon={<ArchiveIcon sx={{ fontSize: '0.95rem !important' }} />}
                    label="Archiviert"
                    size="small"
                    data-testid="student-archived-chip"
                    sx={{
                      fontWeight: 700,
                      backgroundColor: '#e2e8f0',
                      color: '#334155',
                      borderRadius: '6px',
                    }}
                  />
                )}
              </Stack>
              <Typography variant="body2" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                Klasse: {student?.className} • Eingeschrieben am {student?.createdAt}
                {isStudentArchived && student?.archivedAt
                  ? ` • Archiviert am ${new Date(student.archivedAt).toLocaleDateString('de-CH')}`
                  : ''}
              </Typography>
            </Box>

            {student && !isClassArchived && (
              <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap' }}>
                {!isStudentArchived ? (
                  <Button
                    variant="outlined"
                    startIcon={<ArchiveIcon />}
                    data-testid="student-profile-archive-button"
                    onClick={() => {
                      setActionError('');
                      setOpenArchiveDialog(true);
                    }}
                    sx={{
                      borderRadius: '8px',
                      textTransform: 'none',
                      fontWeight: 650,
                      color: '#334155',
                      borderColor: '#cbd5e1',
                      '&:hover': { backgroundColor: '#f8fafc', borderColor: '#94a3b8' },
                    }}
                  >
                    Archivieren
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="contained"
                      startIcon={
                        actionLoading ? (
                          <CircularProgress size={16} color="inherit" />
                        ) : (
                          <UnarchiveIcon />
                        )
                      }
                      disabled={actionLoading}
                      data-testid="student-profile-unarchive-button"
                      onClick={() => handleArchiveToggle(false)}
                      sx={{
                        borderRadius: '8px',
                        textTransform: 'none',
                        fontWeight: 700,
                        backgroundColor: '#1b77d1',
                      }}
                    >
                      Wiederherstellen
                    </Button>
                    <Button
                      variant="outlined"
                      color="error"
                      startIcon={<DeleteIcon />}
                      disabled={actionLoading}
                      data-testid="student-profile-permanent-delete-button"
                      onClick={handleOpenDeleteDialog}
                      sx={{
                        borderRadius: '8px',
                        textTransform: 'none',
                        fontWeight: 650,
                      }}
                    >
                      Endgültig löschen
                    </Button>
                  </>
                )}
              </Stack>
            )}
          </Box>
        </Stack>

        {isStudentArchived && (
          <Alert
            severity="info"
            icon={<ArchiveIcon sx={{ color: '#0369a1' }} />}
            sx={{
              borderRadius: '12px',
              border: '1px solid #bae6fd',
              backgroundColor: '#f0f9ff',
              color: '#0c4a6e',
            }}
          >
            <strong>Archivierte/r Schüler/in:</strong> Diese Person erscheint nicht mehr in der
            aktiven Klassenliste, im Korrektur-Wizard oder in der Namenserkennung. Alle bewerteten
            Arbeiten, Korrekturen und Scans bleiben unverändert gespeichert und zählen weiterhin im
            Klassenschnitt.
          </Alert>
        )}

        {actionSuccess && (
          <Alert
            severity="success"
            onClose={() => setActionSuccess('')}
            sx={{ borderRadius: '8px', fontWeight: 600 }}
          >
            {actionSuccess}
          </Alert>
        )}

        {actionError && !openArchiveDialog && !openDeleteDialog && (
          <Alert severity="error" onClose={() => setActionError('')} sx={{ borderRadius: '8px' }}>
            {actionError}
          </Alert>
        )}

        {/* 1. Student Summary Statistics Cards */}
        <Grid container spacing={3}>
          {/* Card 1: Student Average */}
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
              <CardContent sx={{ p: 2.5, display: 'flex', alignItems: 'center', gap: 2 }}>
                <Box
                  sx={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '10px',
                    backgroundColor: '#e0f2fe',
                    color: '#1b77d1',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <TrendingUpIcon />
                </Box>
                <Box>
                  <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                    Notenschnitt (Ø)
                  </Typography>
                  <Typography variant="h5" sx={{ fontWeight: 800, color: '#0f172a' }}>
                    {stats?.averageGrade}
                  </Typography>
                </Box>
              </CardContent>
            </Card>
          </Grid>

          {/* Card 2: Comparison Class Average */}
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
              <CardContent sx={{ p: 2.5, display: 'flex', alignItems: 'center', gap: 2 }}>
                <Box
                  sx={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '10px',
                    backgroundColor: '#f1f5f9',
                    color: '#475569',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <GroupIcon />
                </Box>
                <Box>
                  <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                    Klassenschnitt (Ø)
                  </Typography>
                  <Typography variant="h5" sx={{ fontWeight: 800, color: '#475569' }}>
                    {stats?.classAverage}
                  </Typography>
                </Box>
              </CardContent>
            </Card>
          </Grid>

          {/* Card 3: Exams taken */}
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
              <CardContent sx={{ p: 2.5, display: 'flex', alignItems: 'center', gap: 2 }}>
                <Box
                  sx={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '10px',
                    backgroundColor: '#fff7ed',
                    color: '#ea580c',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <AssignmentIcon />
                </Box>
                <Box>
                  <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                    Korrigierte Arbeiten
                  </Typography>
                  <Typography variant="h5" sx={{ fontWeight: 800, color: '#ea580c' }}>
                    {stats?.totalExamsCorrected}
                  </Typography>
                </Box>
              </CardContent>
            </Card>
          </Grid>

          {/* Card 4: Academic Performance indicator */}
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
              <CardContent sx={{ p: 2.5, display: 'flex', alignItems: 'center', gap: 2 }}>
                <Box
                  sx={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '10px',
                    backgroundColor:
                      !stats || stats.totalExamsCorrected === 0 || stats.averageGrade === 'N/A'
                        ? '#f1f5f9'
                        : parseFloat(stats.averageGrade) >= 4.0
                          ? '#dcfce7'
                          : '#fee2e2',
                    color:
                      !stats || stats.totalExamsCorrected === 0 || stats.averageGrade === 'N/A'
                        ? '#64748b'
                        : parseFloat(stats.averageGrade) >= 4.0
                          ? '#16a34a'
                          : '#dc2626',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <WorkspacePremiumIcon />
                </Box>
                <Box>
                  <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                    Status
                  </Typography>
                  <Typography
                    variant="h6"
                    sx={{
                      fontWeight: 800,
                      color:
                        !stats || stats.totalExamsCorrected === 0 || stats.averageGrade === 'N/A'
                          ? '#64748b'
                          : parseFloat(stats.averageGrade) >= 4.0
                            ? '#16a34a'
                            : '#ef4444',
                    }}
                  >
                    {!stats || stats.totalExamsCorrected === 0 || stats.averageGrade === 'N/A'
                      ? 'Keine Daten'
                      : parseFloat(stats.averageGrade) >= 4.0
                        ? 'Genügend'
                        : 'Ungenügend'}
                  </Typography>
                </Box>
              </CardContent>
            </Card>
          </Grid>
        </Grid>

        {/* 2. Visual Analytics: Performance Trajectory Line Chart */}
        <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
          <CardContent sx={{ p: 3 }}>
            <Typography variant="h6" sx={{ fontWeight: 800, color: '#0f172a', mb: 2 }}>
              Notenverlauf (Trajektorie)
            </Typography>
            {trajectory.length === 0 ? (
              <Typography
                variant="body2"
                sx={{ color: 'text.secondary', fontStyle: 'italic', py: 6, textAlign: 'center' }}
              >
                Bisher liegen keine bewerteten Notenergebnisse vor.
              </Typography>
            ) : (
              <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                <LineChart
                  xAxis={[{ scaleType: 'point', data: lineChartXData }]}
                  series={[
                    {
                      data: lineChartYData,
                      label: 'Note',
                      color: '#1b77d1',
                      valueFormatter: (v) => v?.toFixed(1) || '',
                    },
                  ]}
                  height={260}
                  width={680}
                  margin={{ top: 20, bottom: 40, left: 30, right: 20 }}
                />
              </Box>
            )}
          </CardContent>
        </Card>

        {/* 3. Deep AI Feedback Aggregator: Strengths, Weaknesses, Tips */}
        {stats && stats.totalExamsCorrected > 0 && (
          <Grid container spacing={4}>
            {/* Strengths Card */}
            <Grid size={{ xs: 12, md: 6 }}>
              <Card
                sx={{
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                  boxShadow: 'none',
                  height: '100%',
                }}
              >
                <CardContent sx={{ p: 3 }}>
                  <Typography
                    variant="h6"
                    sx={{
                      fontWeight: 800,
                      color: '#15803d',
                      mb: 2,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                    }}
                  >
                    <CheckCircleIcon /> Stärken (Konsolidiert)
                  </Typography>
                  {stats.strengths.length === 0 ? (
                    <Typography
                      variant="body2"
                      sx={{ color: 'text.secondary', fontStyle: 'italic' }}
                    >
                      Bisher keine spezifischen Stärken dokumentiert.
                    </Typography>
                  ) : (
                    <List sx={{ p: 0 }}>
                      {stats.strengths.map((str: string, idx: number) => (
                        <ListItem key={idx} sx={{ px: 0, py: 0.75 }}>
                          <ListItemIcon sx={{ minWidth: '32px', color: '#16a34a' }}>
                            <CheckCircleIcon sx={{ fontSize: '1.2rem' }} />
                          </ListItemIcon>
                          <ListItemText>
                            <Typography
                              variant="body2"
                              sx={{ fontSize: '0.9rem', color: '#334155', fontWeight: 550 }}
                            >
                              {str}
                            </Typography>
                          </ListItemText>
                        </ListItem>
                      ))}
                    </List>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* Weaknesses Card */}
            <Grid size={{ xs: 12, md: 6 }}>
              <Card
                sx={{
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                  boxShadow: 'none',
                  height: '100%',
                }}
              >
                <CardContent sx={{ p: 3 }}>
                  <Typography
                    variant="h6"
                    sx={{
                      fontWeight: 800,
                      color: '#b91c1c',
                      mb: 2,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                    }}
                  >
                    <ErrorIcon /> Entwicklungspotenzial (Fehlerquellen)
                  </Typography>
                  {stats.weaknesses.length === 0 ? (
                    <Typography
                      variant="body2"
                      sx={{ color: 'text.secondary', fontStyle: 'italic' }}
                    >
                      Bisher keine nennenswerten Schwächen festgestellt.
                    </Typography>
                  ) : (
                    <List sx={{ p: 0 }}>
                      {stats.weaknesses.map((weak: string, idx: number) => (
                        <ListItem key={idx} sx={{ px: 0, py: 0.75 }}>
                          <ListItemIcon sx={{ minWidth: '32px', color: '#dc2626' }}>
                            <ErrorIcon sx={{ fontSize: '1.2rem' }} />
                          </ListItemIcon>
                          <ListItemText>
                            <Typography
                              variant="body2"
                              sx={{ fontSize: '0.9rem', color: '#334155', fontWeight: 550 }}
                            >
                              {weak}
                            </Typography>
                          </ListItemText>
                        </ListItem>
                      ))}
                    </List>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* AI Actionable Tips Log */}
            {stats.helpfulTips.length > 0 && (
              <Grid size={{ xs: 12 }}>
                <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
                  <CardContent sx={{ p: 3 }}>
                    <Typography
                      variant="h6"
                      sx={{
                        fontWeight: 800,
                        color: '#ea580c',
                        mb: 2,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1.5,
                      }}
                    >
                      <LightbulbIcon /> Konkrete Lerntipps & Übungshinweise
                    </Typography>
                    <List sx={{ p: 0 }}>
                      {stats.helpfulTips.map((tip: string, idx: number) => (
                        <ListItem key={idx} sx={{ px: 0, py: 1 }}>
                          <ListItemIcon sx={{ minWidth: '32px', color: '#ea580c' }}>
                            <LightbulbIcon sx={{ fontSize: '1.25rem' }} />
                          </ListItemIcon>
                          <ListItemText>
                            <Typography
                              variant="body2"
                              sx={{ fontSize: '0.925rem', color: '#0f172a', fontWeight: 600 }}
                            >
                              {tip}
                            </Typography>
                          </ListItemText>
                        </ListItem>
                      ))}
                    </List>
                  </CardContent>
                </Card>
              </Grid>
            )}
          </Grid>
        )}

        {/* 4. Submissions History Table */}
        <Card sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: 'none' }}>
          <CardContent sx={{ p: 3 }}>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', mb: 2.5 }}>
              <HistoryIcon sx={{ color: '#0f172a' }} />
              <Typography
                variant="h6"
                sx={{ fontWeight: 850, color: '#0f172a', letterSpacing: '-0.01em' }}
              >
                Prüfungshistorie des Schülers
              </Typography>
            </Stack>

            {submissions.length === 0 ? (
              <Typography
                variant="body2"
                sx={{ color: 'text.secondary', fontStyle: 'italic', py: 4, textAlign: 'center' }}
              >
                Bisher wurden keine Prüfungsarbeiten für diesen Schüler hochgeladen.
              </Typography>
            ) : (
              <TableContainer
                component={Box}
                sx={{ border: '1px solid #f1f5f9', borderRadius: '8px' }}
              >
                <Table>
                  <TableHead sx={{ backgroundColor: '#f8fafc' }}>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Prüfungstitel</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Fach</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Punkte</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Note</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Status</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Datum</TableCell>
                      <TableCell sx={{ fontWeight: 'bold', textAlign: 'right' }}>Aktion</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {submissions.map((sub) => (
                      <TableRow
                        key={sub.id}
                        sx={{ '&:last-child td, &:last-child th': { border: 0 } }}
                      >
                        <TableCell sx={{ fontWeight: 650 }}>{sub.examTitle}</TableCell>
                        <TableCell>
                          <Chip
                            label={sub.subject}
                            size="small"
                            sx={{ backgroundColor: '#f1f5f9', color: '#475569', fontWeight: 600 }}
                          />
                        </TableCell>
                        <TableCell sx={{ fontWeight: 600 }}>{sub.points}</TableCell>
                        <TableCell>
                          {sub.status === 'COMPLETED' ? (
                            <Chip
                              label={sub.grade}
                              size="small"
                              sx={{
                                backgroundColor:
                                  parseFloat(sub.grade) >= 4.0 ? '#1b77d1' : '#dc2626',
                                color: '#ffffff',
                                fontWeight: 'bold',
                                borderRadius: '6px',
                              }}
                            />
                          ) : (
                            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                              N/A
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell>
                          <Chip
                            label={sub.status === 'COMPLETED' ? 'Abgeschlossen' : 'Entwurf'}
                            size="small"
                            color={sub.status === 'COMPLETED' ? 'success' : 'warning'}
                            variant="outlined"
                            sx={{ fontWeight: 'bold' }}
                          />
                        </TableCell>
                        <TableCell>{sub.date}</TableCell>
                        <TableCell sx={{ textAlign: 'right' }}>
                          <Link
                            href={`/correct/${sub.id}`}
                            passHref
                            style={{ textDecoration: 'none' }}
                          >
                            <Button
                              variant="outlined"
                              size="small"
                              sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                              Workspace öffnen
                            </Button>
                          </Link>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </CardContent>
        </Card>

        {student && (
          <>
            <StudentArchiveDialog
              open={openArchiveDialog}
              studentName={student.name}
              loading={actionLoading}
              error={actionError}
              onClose={() => {
                setOpenArchiveDialog(false);
                setActionError('');
              }}
              onConfirm={() => {
                void handleArchiveToggle(true);
              }}
            />
            <StudentPermanentDeleteDialog
              open={openDeleteDialog}
              studentName={student.name}
              impact={effectiveDeleteImpact}
              confirmName={deleteConfirmName}
              onConfirmNameChange={(val) => {
                setDeleteConfirmName(val);
                if (actionError) setActionError('');
              }}
              dataLossConfirmed={deleteDataLossConfirmed}
              onDataLossConfirmedChange={(checked) => {
                setDeleteDataLossConfirmed(checked);
                if (actionError) setActionError('');
              }}
              loading={actionLoading}
              error={actionError}
              onClose={() => {
                setOpenDeleteDialog(false);
                setDeleteConfirmName('');
                setDeleteDataLossConfirmed(false);
                setActionError('');
              }}
              onConfirm={() => {
                void handlePermanentDelete();
              }}
            />
          </>
        )}
      </Box>
    </DashboardLayout>
  );
}
