# Plan v2: Approved Content library (expert articles, client voice, facts untouched)

## Conflicts with the codebase today (decide before Phase 1)
- C1 (RESOLVED: no migration; promote seeds the library) Old library has no bodies: `content_job_library_selections` points at `blog_batches`, which are only briefs (title, angle, keywords). Each client gets a fresh free-written post. Moving them in "as approved" would create approved articles with no text and no facts to lock. Recommendation: move them in as `draft` briefs (content_type post, body empty) so a human adds the expert body before approval. The new picker then starts empty until the first articles are approved. Alternative: a "brief-only approved" status that keeps today's free-write behavior.
- C2 Capability CHECK: `admins.capabilities` is limited to {manager, auditor, editor, owner} (mig 058). `content_reviewer` needs a widened CHECK, user-management route rules (it combines with anything but `owner`) and `requireContentReviewer()` in `access.ts`. Admins hold it implicitly.
- C3 There's no generator that writes from a source body: `generateResourceDraft` writes from an idea. Approved articles need a new adapter (source body + locks + MBP → post) that reuses its commit, slug, categories, dates, nav and llms steps.
- C4 QA Desk doesn't run on posts. It covers `generated_pages`, not `resource_ideas` posts, so the "QA treats locks verbatim" rule only matters if QA later covers posts. The check after generation is the guard instead.
- C5 Lock overrides are only visible in our editor: client edits go to GitHub through the editor files route and the AI editor's `commitFile`. A save guard (like `validatePostDateEdit`) can catch and log them. Edits made directly in git or in WordPress can't be seen, so the log covers our editor only. The post's frontmatter needs `approved_article_id` + `approved_version` to make the link.
- C6 Storage: library uploads aren't tied to a session, so .docx files need a new private path `library/{articleId}/…` (add it to CLAUDE.md). Also new dependency: `mammoth`. `file-type` reports docx from the zip bytes.
- C7 Canonical: the generator sets `canonical_url` to the client's own URL, and the template honors a frontmatter `canonical_url`. A cross-domain canonical is possible, but see section 4.
- C8 Nav: the sidebar label is "Content" (→ "Clients"), and "Batch content" is lowercase, so "Approved content" should match it. Token-usage "Content" labels are a usage category, so they stay.

## Phase 1: core (approved v2 + promote moved in)
- Schema (mig 094): approved_articles, _versions, _locks, _tags, _events, _targets as in v2 (source = import | promoted | generated, source_ref = {sessionId, resourceIdeaId, path}).
- `content_reviewer` capability (widened CHECK, user-management rules, `requireContentReviewer()`), no self-approval.
- Entry A, import: paste or .docx (mammoth + file-type, private `library/{articleId}/` path) → draft v1 → lock suggestions.
- Entry B, promote (main seeding path): read the client post from its repo → neutralize (Sonnet strips the firm, staff, city, phone, URL and client examples while keeping the facts) → leak check against that client's MBP → lock suggestions → draft v1. A leak blocks submit-for-review and lists the matches, and the operator can edit the draft and re-check.
- Promote finder (Clients side, `/admin/content/promote`): browse and search completed posts across clients, filtered by client, date and source batch. Posts from the same batch are grouped as siblings so you can pick the best one. Multi-select promote makes one draft each, and posts that are already promoted are marked.
- Library UI (`/admin/approved-content`): a list with status, tag and Needs-review filters, plus an article page with an editor, lock review (tick or untick suggestions, add a section lock), tags, version history, change log, submit, approve or reject, and send.
- Approval flow: edits make a new version, edits to an approved article send it back to in_review, and locks carry forward by anchor (unmatched locks need re-confirming).
- Send to clients: approved version → choose clients filtered by tag against industry → targets → pool runner → adapter → two-sided check (retry once, else error, never commit) → draft post on the repo branch with frontmatter `approved_article_id` + `approved_version` and an optional attribution line.
- Duplicate-content guard: required differences in each copy, plus an overlap score stored as a warning (section 4).
- Lock override logging: a save guard on the editor files route + `commitFile` writes `lock_override` events.
- Onboarding picker: the old batch library stays untouched, and approved articles are added next to it (selections get a nullable `approved_article_id`, run through the same adapter and check).
- Nav: Content → Clients, add "Approved content" after "Batch content", AdminTopBar and the home command box.

## Section 4: duplicate content (recommendation)
- Required differences in every copy: a unique intro and conclusion, two or more client-specific examples or local framing paragraphs, reworded H2s (the structure can stay), and a unique title, meta and CTA. Target at least 40% new prose, measured with a shingle-overlap score against the source and stored in the check report as a warning.
- Canonical to a source URL: its weakness is that it gives the ranking to the source, and there's no single public source site. Not recommended as the default.
- Attribution only: an optional "Contributed by {author_name}" byline line and no canonical. It adds expertise (E-E-A-T) and keeps each client's own ranking.
- Recommendation: required differences + an attribution option + the overlap warning, with cross-domain canonical left out of Phase 1.

## Phase 2: brainstorm and generate
- Use the Batch Content idea refiner to get an idea, then write a firm-agnostic expert draft (no MBP). It goes in as a draft with lock suggestions, and the usual approval applies.

## Phase 3: version updates and freshness
- When a new version is approved, the targets on older versions are flagged and each client gets an "Update available" diff. Applying it re-runs the adapter as a new draft, never overwriting automatically.
- A "Needs review" filter (review_by < today) and a dashboard count. A changed figure can be traced to every client copy through `targets.version`.

## Not planned now
- Retiring the old batch library picker (a separate later decision).
