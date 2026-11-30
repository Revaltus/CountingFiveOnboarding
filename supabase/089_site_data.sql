-- ============================================================
-- 089: Site data connection + analytics snapshots (measurement Phase B)
-- ============================================================
--
-- site_data_connections: one row per session. Whether the Revaltus service
-- account can read the client's Search Console + GA4 property, and whether the
-- site is in the Revaltus Bing Webmaster account; plus the pre-launch baseline
-- run state (queued → running → done | error, atomic claim like visibility).
-- gsc_property / ga4_property_id / bing_site_url are what the last check
-- actually matched (the baseline reads those, not the free-text settings).
--
-- site_analytics_snapshots: pulled data, one row per (session, source, kind).
-- `data` holds the typed per-source snapshot (lib/site-data/types.ts),
-- `unavailable` the sections that could not be read and why (never estimated).
-- A baseline is immutable: one per (session, source). Phase C adds kind 'weekly'.
--
-- No secrets in either table. Idempotent. Apply, then regenerate types/database.ts.
-- ============================================================

CREATE TABLE IF NOT EXISTS site_data_connections (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id            uuid        NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  gsc_status            text        NOT NULL DEFAULT 'unchecked'
                                    CHECK (gsc_status IN ('unchecked', 'ok', 'no_access', 'not_found', 'error')),
  gsc_detail            text        DEFAULT NULL,
  gsc_property          text        DEFAULT NULL,
  ga4_status            text        NOT NULL DEFAULT 'unchecked'
                                    CHECK (ga4_status IN ('unchecked', 'ok', 'no_access', 'not_found', 'error')),
  ga4_detail            text        DEFAULT NULL,
  ga4_property_id       text        DEFAULT NULL,
  bing_status           text        NOT NULL DEFAULT 'unchecked'
                                    CHECK (bing_status IN ('unchecked', 'ok', 'no_access', 'not_found', 'error')),
  bing_detail           text        DEFAULT NULL,
  bing_site_url         text        DEFAULT NULL,
  last_checked_at       timestamptz DEFAULT NULL,
  baseline_status       text        NOT NULL DEFAULT 'none'
                                    CHECK (baseline_status IN ('none', 'queued', 'running', 'done', 'error')),
  baseline_detail       text        DEFAULT NULL,
  baseline_attempts     int         NOT NULL DEFAULT 0,
  baseline_started_at   timestamptz DEFAULT NULL,
  baseline_captured_at  timestamptz DEFAULT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_analytics_snapshots (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid        NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  source        text        NOT NULL CHECK (source IN ('gsc', 'ga4', 'bing')),
  kind          text        NOT NULL CHECK (kind IN ('baseline', 'weekly')),
  period_start  date        NOT NULL,
  period_end    date        NOT NULL,
  data          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  unavailable   jsonb       NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS site_analytics_snapshots_one_baseline
  ON site_analytics_snapshots (session_id, source)
  WHERE kind = 'baseline';

CREATE INDEX IF NOT EXISTS site_analytics_snapshots_session_idx
  ON site_analytics_snapshots (session_id, kind, created_at DESC);

ALTER TABLE site_data_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_analytics_snapshots ENABLE ROW LEVEL SECURITY;

-- Admin-table membership, like every session-scoped table. Per-client scoping
-- is enforced in app code; routes use the service-role client.
DROP POLICY IF EXISTS "Admins manage site_data_connections" ON site_data_connections;
CREATE POLICY "Admins manage site_data_connections"
  ON site_data_connections FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));

DROP POLICY IF EXISTS "Admins manage site_analytics_snapshots" ON site_analytics_snapshots;
CREATE POLICY "Admins manage site_analytics_snapshots"
  ON site_analytics_snapshots FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
