-- ============================================================
-- Revaltus Onboarding — Approved Content library
-- Run this entire file in Supabase → SQL Editor (or via the
-- Management API query endpoint).
-- ============================================================
-- A library of expert-written articles (thought leadership) that are
-- approved once and then rewritten for each client's voice WITHOUT
-- changing their key facts. Facts are protected by rows in
-- approved_article_locks (never by inline markers, which an editor, a
-- .docx import or a model can strip).
--
-- Sending an approved version to clients reuses Batch Content: a
-- blog_batches row carries (approved_article_id, approved_version), its
-- per-client resource_ideas carry the same pair, and the existing
-- runner / progress page / sweep / onboarding library picker all apply.
-- approved_article_targets is a view over those rows so every client
-- copy can be traced to the exact version it was written from.
-- ============================================================

-- content_reviewer: may approve Approved Content versions (admins hold it implicitly).
ALTER TABLE admins DROP CONSTRAINT admins_capabilities_valid;
ALTER TABLE admins
  ADD CONSTRAINT admins_capabilities_valid
  CHECK (capabilities <@ ARRAY['manager', 'auditor', 'editor', 'owner', 'content_reviewer']::text[]);

CREATE TABLE approved_articles (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  title            text        NOT NULL,
  summary          text        DEFAULT NULL,
  -- Posts only for now; the column lets later phases add other content types.
  content_type     text        NOT NULL DEFAULT 'post' CHECK (content_type IN ('post')),
  status           text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'in_review', 'approved', 'retired')),
  current_version  integer     NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  -- The version clients may receive. Stays set while a newer version is in
  -- review, so an approved article remains sendable during re-review.
  approved_version integer     DEFAULT NULL,
  -- Expert byline. Separate from created_by (the staff member who imported it).
  author_name      text        DEFAULT NULL,
  facts_as_of      date        DEFAULT NULL,
  review_by        date        DEFAULT NULL,
  source           text        NOT NULL CHECK (source IN ('import', 'promoted', 'generated')),
  -- promoted: { sessionId, resourceIdeaId, path, batchId? }
  source_ref       jsonb       DEFAULT NULL,
  -- Promote leak check (client details left after neutralizing). Submit for
  -- review is refused while leak_matches is non-empty.
  leak_matches     jsonb       NOT NULL DEFAULT '[]',
  created_by       uuid        REFERENCES admins(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_approved_articles_status ON approved_articles(status);
-- One live library draft per promoted client post.
CREATE UNIQUE INDEX idx_approved_articles_promoted_source
  ON approved_articles ((source_ref->>'resourceIdeaId'))
  WHERE source = 'promoted' AND status <> 'retired';

-- Immutable snapshot of every saved version.
CREATE TABLE approved_article_versions (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id  uuid        NOT NULL REFERENCES approved_articles(id) ON DELETE CASCADE,
  version     integer     NOT NULL CHECK (version >= 1),
  title       text        NOT NULL,
  body_md     text        NOT NULL,
  created_by  uuid        REFERENCES admins(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (article_id, version)
);

CREATE TABLE approved_article_locks (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id       uuid        NOT NULL REFERENCES approved_articles(id) ON DELETE CASCADE,
  version          integer     NOT NULL,
  -- fact: the value itself must survive (the sentence may be reshaped).
  -- section: the exact text must survive byte for byte (tables, legal wording, quotes).
  lock_type        text        NOT NULL CHECK (lock_type IN ('fact', 'section')),
  kind             text        NOT NULL
                     CHECK (kind IN ('number', 'percent', 'currency', 'date', 'citation', 'source', 'quote', 'table', 'legal', 'other')),
  exact_text       text        NOT NULL CHECK (length(exact_text) > 0),
  -- Canonical value for numeric kinds ("$6,500" -> "6500", "12.5%" -> "12.5").
  normalized_value text        DEFAULT NULL,
  -- Surrounding words, used to carry a lock forward to the next version.
  context_anchor   text        DEFAULT NULL,
  -- AI-suggested locks stay 'suggested' until a person confirms them.
  state            text        NOT NULL DEFAULT 'suggested' CHECK (state IN ('suggested', 'confirmed')),
  confirmed_by     uuid        REFERENCES admins(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (article_id, version) REFERENCES approved_article_versions(article_id, version) ON DELETE CASCADE
);

CREATE INDEX idx_approved_article_locks_version ON approved_article_locks(article_id, version);

CREATE TABLE approved_article_tags (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id  uuid        NOT NULL REFERENCES approved_articles(id) ON DELETE CASCADE,
  kind        text        NOT NULL CHECK (kind IN ('industry', 'category', 'service', 'audience')),
  value       text        NOT NULL CHECK (length(trim(value)) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_approved_article_tags_unique
  ON approved_article_tags(article_id, kind, lower(value));
CREATE INDEX idx_approved_article_tags_kind_value ON approved_article_tags(kind, lower(value));

-- Append-only change log. lock_override rows come from client editors and
-- carry session_id + old/new values in detail.
CREATE TABLE approved_article_events (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id  uuid        NOT NULL REFERENCES approved_articles(id) ON DELETE CASCADE,
  version     integer     DEFAULT NULL,
  actor       uuid        REFERENCES admins(id) ON DELETE SET NULL,
  action      text        NOT NULL CHECK (action IN (
                'created', 'edited', 'locks_changed', 'tags_changed', 'details_changed',
                'leak_checked', 'submitted', 'approved', 'rejected', 'retired', 'restored',
                'sent', 'lock_override')),
  session_id  uuid        REFERENCES sessions(id) ON DELETE SET NULL,
  detail      jsonb       NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_approved_article_events_article ON approved_article_events(article_id, created_at DESC);

CREATE OR REPLACE FUNCTION approved_article_events_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'approved_article_events is append-only';
END;
$$;

CREATE TRIGGER approved_article_events_no_update
  BEFORE UPDATE OR DELETE ON approved_article_events
  FOR EACH ROW
  WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION approved_article_events_append_only();

-- Batch Content carries the approved version it was sent from …
ALTER TABLE blog_batches
  ADD COLUMN approved_article_id uuid    REFERENCES approved_articles(id) ON DELETE RESTRICT,
  ADD COLUMN approved_version    integer DEFAULT NULL,
  ADD COLUMN approved_attribution boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT blog_batches_approved_pair
    CHECK ((approved_article_id IS NULL) = (approved_version IS NULL));

CREATE INDEX idx_blog_batches_approved_article ON blog_batches(approved_article_id)
  WHERE approved_article_id IS NOT NULL;

-- … and so does each per-client idea (the drafter reads it from here).
ALTER TABLE resource_ideas
  ADD COLUMN approved_article_id uuid    REFERENCES approved_articles(id) ON DELETE RESTRICT,
  ADD COLUMN approved_version    integer DEFAULT NULL,
  ADD COLUMN approved_check      jsonb   DEFAULT NULL,
  -- Add the expert's "Contributed by" line to this client's copy.
  ADD COLUMN approved_attribution boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT resource_ideas_approved_pair
    CHECK ((approved_article_id IS NULL) = (approved_version IS NULL));

CREATE INDEX idx_resource_ideas_approved_article ON resource_ideas(approved_article_id)
  WHERE approved_article_id IS NOT NULL;

-- Every client copy, with the version it was written from.
CREATE VIEW approved_article_targets WITH (security_invoker = true) AS
  SELECT
    ri.id                  AS resource_idea_id,
    ri.approved_article_id AS article_id,
    ri.approved_version    AS version,
    ri.session_id,
    ri.content_job_id,
    ri.slug,
    ri.draft_status,
    ri.draft_error,
    ri.approved_check,
    bbt.batch_id,
    bbt.status             AS target_status,
    ri.created_at,
    ri.updated_at
  FROM resource_ideas ri
  LEFT JOIN blog_batch_targets bbt ON bbt.resource_idea_id = ri.id
  WHERE ri.approved_article_id IS NOT NULL;

-- ------------------------------------------------------------
-- ROW LEVEL SECURITY — admins-table membership (as in 041/061).
-- API routes use the service-role client; gates live in app code.
-- ------------------------------------------------------------
ALTER TABLE approved_articles         ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_article_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_article_locks    ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_article_tags     ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_article_events   ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage approved_articles" ON approved_articles FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
CREATE POLICY "Admins manage approved_article_versions" ON approved_article_versions FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
CREATE POLICY "Admins manage approved_article_locks" ON approved_article_locks FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
CREATE POLICY "Admins manage approved_article_tags" ON approved_article_tags FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
CREATE POLICY "Admins read approved_article_events" ON approved_article_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
CREATE POLICY "Admins append approved_article_events" ON approved_article_events FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM admins WHERE admins.id = auth.uid()));
