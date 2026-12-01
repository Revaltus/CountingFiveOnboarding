-- 091: in-progress Sitemap-step edits (content_jobs.draft_sitemap).
-- The Sitemap step autosaves page edits/removals here before "Confirm sitemap",
-- so a refresh or navigation no longer loses them. Confirm and "Regenerate with
-- AI" clear it. Same JSON shape as confirmed_sitemap.
ALTER TABLE content_jobs ADD COLUMN IF NOT EXISTS draft_sitemap jsonb;
