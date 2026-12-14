-- ============================================================
-- Revaltus Onboarding — "Republish from URL" source on resource ideas
-- Run this entire file in Supabase → SQL Editor
-- ============================================================
-- An operator can paste a blog post URL in the editor's Resources panel. The
-- route fetches it and creates a resource idea carrying the source; the normal
-- resource drafter (lib/content/resource-draft-generator.ts) then re-fetches the
-- source and writes an MBP-grounded post from it.
--   source_mode = 'own_site'    → the client's own earlier post, refreshed
--   source_mode = 'third_party' → another publisher's article, used as research
--                                 only (original take, overlap-checked)
-- keep_source_date: an own-site refresh keeps the original publish day.
-- ============================================================

ALTER TABLE resource_ideas
  ADD COLUMN source_url       text    DEFAULT NULL,
  ADD COLUMN source_mode      text    DEFAULT NULL
    CHECK (source_mode IS NULL OR source_mode IN ('own_site', 'third_party')),
  ADD COLUMN keep_source_date boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT resource_ideas_source_pair
    CHECK ((source_url IS NULL) = (source_mode IS NULL));

-- One live republish per source per job (a dismissed one may be redone).
CREATE UNIQUE INDEX idx_resource_ideas_job_source
  ON resource_ideas (content_job_id, source_url)
  WHERE source_url IS NOT NULL AND status <> 'dismissed';
