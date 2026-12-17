-- ============================================================
-- Revaltus Onboarding — Approved Content: byline + summary per version
-- Run this entire file in Supabase → SQL Editor (or via the
-- Management API query endpoint).
-- ============================================================
-- The byline ("Contributed by" line) and the summary (the writer's brief)
-- reach clients, so they belong to a version like the title and body. A
-- change to either saves a new version; clients keep receiving the approved
-- version's values until the new one is approved.
-- approved_articles.summary / author_name stay as a copy of the CURRENT
-- version's values, for the library lists.
-- ============================================================

ALTER TABLE approved_article_versions
  ADD COLUMN summary     text DEFAULT NULL,
  ADD COLUMN author_name text DEFAULT NULL;

-- Existing versions take the article's current values.
UPDATE approved_article_versions v
   SET summary = a.summary,
       author_name = a.author_name
  FROM approved_articles a
 WHERE a.id = v.article_id;
