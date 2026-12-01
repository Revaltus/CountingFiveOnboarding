-- ============================================================
-- 090: Monthly analytics snapshots + Visibility Report Results layer
--      (measurement Phase C)
-- ============================================================
--
-- site_analytics_snapshots gains kind 'monthly': one full calendar month per
-- (session, source, period_start). Pre-launch months ARE the baseline (the
-- average of the 12 complete months before launch_date), so every comparison
-- is like for like. Unique per month so captures are idempotent.
--
-- site_data_connections.launch_date: the DNS cutover. Set on the Measurement
-- page; gates the Results layer. monthly_claimed_at: CAS lock so one capture
-- worker runs per session (sweep-stuck-jobs clears it after 15 min).
--
-- visibility_reports.period_month / results: the month a report covers and its
-- computed Results layer, frozen at run time so a published report never
-- shifts. NULL on site-only reports.
--
-- Idempotent. Apply, then regenerate types/database.ts.
-- ============================================================

ALTER TABLE site_analytics_snapshots DROP CONSTRAINT IF EXISTS site_analytics_snapshots_kind_check;
ALTER TABLE site_analytics_snapshots
  ADD CONSTRAINT site_analytics_snapshots_kind_check CHECK (kind IN ('baseline', 'weekly', 'monthly'));

CREATE UNIQUE INDEX IF NOT EXISTS site_analytics_snapshots_one_month
  ON site_analytics_snapshots (session_id, source, period_start)
  WHERE kind = 'monthly';

ALTER TABLE site_data_connections ADD COLUMN IF NOT EXISTS launch_date date DEFAULT NULL;
ALTER TABLE site_data_connections ADD COLUMN IF NOT EXISTS monthly_claimed_at timestamptz DEFAULT NULL;

ALTER TABLE visibility_reports ADD COLUMN IF NOT EXISTS period_month date DEFAULT NULL;
ALTER TABLE visibility_reports ADD COLUMN IF NOT EXISTS results jsonb DEFAULT NULL;

CREATE INDEX IF NOT EXISTS visibility_reports_session_period_idx
  ON visibility_reports (session_id, period_month)
  WHERE period_month IS NOT NULL;
