-- Remove any orphaned sessions whose teacher no longer exists before enforcing foreign key cascade
DELETE FROM "teacher_sessions" ts
WHERE NOT EXISTS (
  SELECT 1 FROM "Teacher" t WHERE t."id" = ts."teacher_id"
);

-- Enforce cascading deletion of teacher_sessions rows whenever a Teacher is deleted
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'teacher_sessions_teacher_id_fkey'
  ) THEN
    ALTER TABLE "teacher_sessions"
      ADD CONSTRAINT "teacher_sessions_teacher_id_fkey"
      FOREIGN KEY ("teacher_id") REFERENCES "Teacher"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
