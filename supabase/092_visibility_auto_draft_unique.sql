-- 092: at most one cron auto-drafted Visibility Report per client per month.
-- The daily /api/cron/site-data-monthly does check-then-insert; overlapping or
-- retried invocations could both insert. Staff-created reports are unaffected
-- (several per month stay allowed), hence a dedicated flag rather than keying
-- on created_by (which ON DELETE SET NULL can turn null).
ALTER TABLE visibility_reports ADD COLUMN IF NOT EXISTS auto_draft boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS visibility_reports_one_auto_draft
  ON visibility_reports (session_id, period_month)
  WHERE auto_draft;
