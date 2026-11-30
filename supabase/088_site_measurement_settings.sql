-- ============================================================
-- 088: Per-client Measurement setup (measurement playbook, Phase A)
-- ============================================================
--
-- One row per session. `settings` holds the typed MeasurementSettings
-- (lib/content/measurement-file.ts): GA4 / GTM / Search Console / Bing ids,
-- social profile URLs, the Sendible account reference, /r/ short links and the
-- auto-generated IndexNow key. NO secrets live here. The public subset is also
-- written to the client repo as content/measurement.json.
-- `checklist` records the manual day-zero items (who ticked each, and when).
--
-- Idempotent. Apply, then regenerate types/database.ts.
-- ============================================================

CREATE TABLE IF NOT EXISTS site_measurement_settings (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid        NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  settings    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  checklist   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  updated_by  uuid        DEFAULT NULL REFERENCES admins(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE site_measurement_settings ENABLE ROW LEVEL SECURITY;

-- Admin-table membership, like every session-scoped table. Per-client scoping
-- is enforced in app code; routes use the service-role client.
DROP POLICY IF EXISTS "Admins manage site_measurement_settings" ON site_measurement_settings;
CREATE POLICY "Admins manage site_measurement_settings"
  ON site_measurement_settings FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
