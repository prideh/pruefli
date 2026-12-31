-- Add student_archives shadow table for non-destructive student archiving (Issue #143)
CREATE TABLE IF NOT EXISTS "student_archives" (
  "student_id" TEXT PRIMARY KEY,
  "archived_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
