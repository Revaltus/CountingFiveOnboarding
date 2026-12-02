# Post Dates & Scheduling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let staff backdate or schedule posts. A future-dated post ships to `main` but stays hidden on the site until its day, and WordPress mirrors both cases.

**Architecture:**
- The client template hides posts whose `date` is after today in `America/New_York`, at build time.
- A daily onboarding cron stamps newly due posts into `main`'s `content/lastmod.json`. That commit starts the Vercel rebuild that reveals them.
- The WP feed carries `date_local` and `status`. Plugin 1.6.0 schedules (`future`) and unschedules explicitly.

**Tech Stack:** Next.js 16 (onboarding + template), Vitest, Supabase, GitHub App repo helpers (`lib/github/repo-files.ts`), PHP 8.2 WordPress plugin.

**Spec:** `docs/superpowers/specs/2026-12-02-post-dates-scheduling-design.md`

## Global Constraints
- Dates are day-only: `YYYY-MM-DD`. Precision is the day.
- Site time zone: `SITE_TZ = 'America/New_York'`, the same constant in the app and the template.
- Template release: `2026.09.17`. App constant: `SCHEDULING_MIN_TEMPLATE = '2026.09.17'`. Compare only with `compareTemplateVersions` (`lib/content/block-catalog.ts`).
- Scheduling gate: the site's **draft** `c5-template.json` version (`readDraftTemplateVersion`), as in the categories route. The draft template and the post reach `main` in the same publish.
- An empty or invalid date counts as **live**, never hidden.
- Scheduled posts are hidden on staging AND live. They're visible only in the admin editor.
- Cron schedule: `0 10 * * *`. Fail-closed bearer via `requireCronBearer` (`lib/auth/cron-bearer.ts`).
- Plugin version `1.6.0`. WP local publish time `06:00:00`. Keep sending `date_gmt` for older plugins.
- Repo rules (CLAUDE.md):
  - no `console.log`; 5xx bodies via `internalError`;
  - `resolveEditContext` gates every `/api/edit/[id]/*` route;
  - decode, then normalise, client paths with `app/api/edit/[id]/_path.ts`;
  - token colours only (`info`, `warning`), pill buttons.
- Onboarding work goes on branch `feat/post-scheduling`; template work on a branch of the same name in `../counting-five-client-template`.

## Review Focus
1. **Legacy posts with no `lastmod.json` entry:** the cron's first run must NOT treat them as due, or every site rebuilds and gets wrong sitemap dates. Test in Task 8.
2. **Midnight boundary:** at 03:00 UTC it's still "yesterday" in ET, so a post dated the UTC day must stay hidden. Test in Tasks 1 and 2.
3. **Pulling a scheduled post:** if it's deleted or unpublished before its date, WordPress must draft it, not publish it later. Test in Task 7.
4. **Future → past:** when a scheduled post's date moves to today or earlier, it must publish in WP and appear on the site's next build. Tests in Tasks 6 and 7.
5. **Garbage or empty date:** the post is never hidden (template), never "scheduled" (app), and the feed status is `publish`. Tests in Tasks 1, 2 and 6.

---

### Task 1: Template — hide future posts (release 2026.09.17)

**Repo:** `/Users/webhank/LocalSites/counting-five-client-template` (`git checkout -b feat/post-scheduling`)

**Files:**
- Create: `src/lib/content/post-visibility.ts`
- Create: `src/lib/content/post-visibility.test.ts`
- Create: `src/lib/content/get-post.test.ts`
- Modify: `src/lib/content/get-post.ts`
- Modify: `c5-template.json`, `CHANGELOG.md`, `docs/authoring-content.md`

**Interfaces:**
- Produces:
  - `SITE_TZ: 'America/New_York'`
  - `todayInSiteTz(now?: Date): string` (`YYYY-MM-DD`)
  - `isPostLive(date: string | undefined, today?: string): boolean`
- `getPost(slug)` returns `null` for a future post. `listPostSlugs()` returns only live slugs. `listPostsMeta()` and `relatedPosts()` exclude future posts.

- [ ] **Step 1: Write the failing tests in `post-visibility.test.ts`**
  - `todayInSiteTz(new Date('2026-12-03T03:00:00Z')) === '2026-12-02'`
  - `todayInSiteTz(new Date('2026-07-01T05:00:00Z')) === '2026-07-01'` (DST)
  - `isPostLive('2026-12-02', '2026-12-02') === true`
  - `isPostLive('2026-12-03', '2026-12-02') === false`
  - `isPostLive('', '2026-12-02') === true`, `isPostLive(undefined, …) === true`
  - `isPostLive('soon', '2026-12-02') === true` (invalid counts as live)

- [ ] **Step 2: Write the failing tests in `get-post.test.ts`**
  - Setup: `vi.mock('next/cache', () => ({ cacheLife: () => {} }))`, a tmp dir with `content/posts/{past,today,future}.md`, `vi.spyOn(process, 'cwd')`, and `vi.useFakeTimers().setSystemTime(...)`.
  - Assertions:
    - `getPost('future')` is `null`, and `getPost('past')` is not `null`;
    - `listPostSlugs()` sorted equals `['past','today']`;
    - `listPostsMeta()` slugs exclude `future`;
    - `relatedPosts('past')` excludes `future`.

- [ ] **Step 3: Run `npx vitest run src/lib/content/post-visibility.test.ts src/lib/content/get-post.test.ts`.** Expected: FAIL.

- [ ] **Step 4: Implement**
  - `todayInSiteTz`: `new Intl.DateTimeFormat('en-CA', { timeZone: SITE_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)`.
  - `isPostLive`: a value that doesn't match `/^\d{4}-\d{2}-\d{2}$/` is live; otherwise `date <= today`.
  - In `get-post.ts`:
    - rename the current `listPostSlugs` body into a private `listPostFileSlugs()`;
    - `getPost` returns `null` when `!isPostLive(frontmatter.date)`, after parsing;
    - the new `listPostSlugs()` keeps the filename slugs whose `getPost(slug) !== null`;
    - `listPostsMeta` iterates `listPostFileSlugs()`.
  - Update the JSDoc to say future posts are excluded until a rebuild on or after their date.

- [ ] **Step 5: Run the tests, then the whole suite.** Run `npm test`, then `npm run lint`, then `npx tsc --noEmit`. Expected: all pass.

- [ ] **Step 6: Build check.**
  1. Add a temporary `content/posts/zz-future-check.md` with `date: 2099-01-01`.
  2. Run `npm run build`.
  3. Confirm `zz-future-check` is absent from `.next/server/app/sitemap.xml.body`, `feed.xml` and `llms.txt` output, and has no prerendered `resources/zz-future-check` page.
  4. Delete the file.

- [ ] **Step 7: Release notes.**
  - Set `c5-template.json` `templateVersion` to `"2026.09.17"`.
  - Add a `CHANGELOG.md` entry `## [2026.09.17] — Scheduled posts`: future-dated posts are hidden from every surface until a rebuild on or after their date (America/New_York); the onboarding app's daily job triggers that rebuild.
  - Add a short "Post dates" paragraph to `docs/authoring-content.md`.

- [ ] **Step 8: Commit.** `git commit -m "feat: hide future-dated posts until their date (2026.09.17)"`

---

### Task 2: App — post date helpers

**Files:**
- Create: `lib/content/post-dates.ts`
- Create: `lib/content/post-dates.test.ts`

**Interfaces:**
- Produces:
  - `SITE_TZ`
  - `SCHEDULING_MIN_TEMPLATE = '2026.09.17'`
  - `todayInSiteTz(now?: Date): string`
  - `isValidPostDate(s: string): boolean`: strict `YYYY-MM-DD` that is also a real calendar day, so `2026-02-30` is false
  - `isScheduled(date: string, today?: string): boolean`: valid and `> today`
  - `spreadDates(start: string, count: number, everyNDays: number): string[]`
  - `templateSupportsScheduling(version: string | null): boolean`

- [ ] **Step 1: Write the failing tests**
  - `todayInSiteTz` has the same two cases as Task 1.
  - `isValidPostDate`:
    - `'2026-02-28'` is true;
    - `'2026-02-30'`, `'2026-2-3'` and `'2026-12-02T00:00'` are false.
  - `isScheduled`:
    - `isScheduled('2026-12-03','2026-12-02')` is true;
    - `isScheduled('2026-12-02','2026-12-02')` is false;
    - `isScheduled('junk','2026-12-02')` is false.
  - `spreadDates('2026-12-30', 3, 7)` deep-equals `['2026-12-30','2027-01-06','2027-01-13']`, and `spreadDates('2026-03-07', 2, 1)` deep-equals `['2026-03-07','2026-03-08']` across DST.
  - `templateSupportsScheduling`: `'2026.09.17'` and `'2026.09.20'` are true; `'2026.09.16'` and `null` are false.

- [ ] **Step 2: Run `npx vitest run lib/content/post-dates.test.ts`.** Expected: FAIL.

- [ ] **Step 3: Implement.** Do the date arithmetic on UTC-noon `Date`s so DST never shifts a day.

- [ ] **Step 4: Run the tests.** Expected: PASS. Then run `npx tsc --noEmit`.

- [ ] **Step 5: Commit.** `feat(posts): shared post-date helpers`

---

### Task 3: App — validate post dates on every save path

**Files:**
- Create: `lib/editor/post-date-guard.ts`
- Create: `lib/editor/post-date-guard.test.ts`
- Modify: `app/api/edit/[id]/files/route.ts` (beside `validateFrontmatterYaml`, ~line 66)
- Modify: `app/api/edit/[id]/chat/route.ts` (where it calls `validateFrontmatterYaml` at commit)

**Interfaces:**
- Consumes: Task 2 helpers.
- Produces: `validatePostDateEdit(args: { path: string; nextContent: string; prevContent: string | null; templateVersion: string | null; today?: string }): string | null`, which returns a user-facing error or `null`.

- [ ] **Step 1: Write the failing tests**
  - A non-post path returns `null`.
  - A post with `date: 2026-13-01` returns an error containing `YYYY-MM-DD`.
  - A post with a future date on template `'2026.09.16'` returns an error containing `"update the site template"`, but returns `null` on `'2026.09.17'`.
  - A future date that is **unchanged** from `prevContent` on an old template returns `null`, so an existing post stays editable.
  - A past date on an old template returns `null`.
  - A post without a `date` key returns `null`.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement**
  - Read `date` with `splitFile` (`lib/editor/frontmatter.ts`), stripping quotes.
  - In the files route:
    - read `readDraftTemplateVersion(ctx.githubRepo)` only when the path starts with `content/posts/`;
    - for `prevContent`, read the current draft file with `readFile` (FileNotFoundError → `null`);
    - return 422 with the message.
  - In the chat route: apply the same guard at the point where each edited file passes `validateFrontmatterYaml`, so the AI editor and Site Assistant commits share the check.

- [ ] **Step 4: Run the tests.** Expected: PASS. Then run `npx tsc --noEmit` and `npx vitest run app/api/edit`.

- [ ] **Step 5: Commit.** `feat(editor): validate post dates and gate scheduling on template 2026.09.17`

---

### Task 4: App — editor date picker

**Files:**
- Modify: `components/editor/PageEditor.tsx` (post fields loop, ~lines 268–280)

**Interfaces:**
- Consumes: `isScheduled`, `templateSupportsScheduling`, `todayInSiteTz` from Task 2, and the existing `templateVersion` prop.
- First confirm that `templateVersion` is the draft version: trace it from `EditorShell`. If it isn't, pass the draft version down.

- [ ] **Step 1: Render the field**
  - For `isPost && key === 'date'`, render `<input type="date">` and keep the other fields as text.
  - When `!templateSupportsScheduling(templateVersion)`:
    - set `max={todayInSiteTz()}`;
    - show a helper line in `text-text-secondary`: "Future dates need site template 2026.09.17 or later."
  - When `isScheduled(value)`, show an `info`-token note: "Scheduled — goes live {Mon D, YYYY} (Eastern). Publishing now ships it hidden."
  - When the date is valid and in the past, show nothing extra.

- [ ] **Step 2: Verify.**
  - Run `npx tsc --noEmit` and `npx vitest run components/editor`.
  - Run the dev server (`npm run dev`, port 3001), open a post, and check that the picker writes `date: YYYY-MM-DD`, the note appears for a future date, and the 422 from Task 3 surfaces as the editor's save error.

- [ ] **Step 3: Commit.** `feat(editor): date picker with scheduled note for posts`

---

### Task 5: App — keep dates on re-draft and import

**Files:**
- Create: `lib/content/published-date.ts`
- Create: `lib/content/published-date.test.ts`
- Modify: `lib/content/resource-draft-generator.ts:777`
- Modify: `lib/content/article-import-generator.ts:371`
- Modify: `lib/content/post-category-assign.ts`
  - extract a shared `readExistingPostFrontmatter(githubRepo, path): Promise<Frontmatter | null>` from the existing read at lines 32–35, then use it in both places.

**Interfaces:**
- Produces:
  - `extractPublishedDate(html: string): string | null`: tries `meta[property="article:published_time"]`, then JSON-LD `datePublished` (incl. `@graph`), then the first `<time datetime>`. Returns the `YYYY-MM-DD` slice when it passes `isValidPostDate`.
  - `readExistingPostFrontmatter(githubRepo: string, path: string): Promise<Frontmatter | null>`

- [ ] **Step 1: Write the failing tests for `extractPublishedDate`**
  - `article:published_time` of `2023-04-05T10:00:00-05:00` gives `'2023-04-05'`.
  - A JSON-LD `@graph` Article `datePublished` gives its date.
  - `<time datetime="2022-01-09">` gives `'2022-01-09'`.
  - No date returns `null`, and a garbage date returns `null`.

- [ ] **Step 2: Write a failing test for re-draft.** Find the resource-draft-generator's existing tests (`lib/content/resource-draft-generator*.test.ts`) and add one in their mocking style: when the existing post has `date: 2025-01-15`, the written markdown contains `date: 2025-01-15`.

- [ ] **Step 3: Run them.** Expected: FAIL.

- [ ] **Step 4: Implement**
  - Re-draft: `date = existing && isValidPostDate(existingDate) ? existingDate : todayInSiteTz()`. Read the frontmatter once and pass it to `resolvePostCategories` too, so there's no second read.
  - Import: `date = extractPublishedDate(html) ?? todayInSiteTz()`. `html` is already in scope at line 345.
  - First check that imports run at all (memory says the import path has failed before): `grep -rn "article-import" app` and look at recent `article_imports` rows via the Supabase API. Report what you find. The extractor ships either way.

- [ ] **Step 5: Run the tests.** Expected: PASS. Then run `npx tsc --noEmit`.

- [ ] **Step 6: Commit.** `fix(posts): re-drafts keep their date; imports keep the original publish date`

---

### Task 6: App — WP feed `date_local` + `status`

**Files:**
- Modify: `lib/wordpress/feed-builder.ts` (`WpFeedPost` type, `FeedOptions`, `postFromRepoFile`)
- Test: the existing feed-builder test file (`lib/wordpress/feed-builder.test.ts`)

**Interfaces:**
- Produces: `WpFeedPost.date_local: string` (`YYYY-MM-DD` or `''`) and `WpFeedPost.status: 'publish' | 'future'`. `FeedOptions.today?: string`, which defaults to `todayInSiteTz()`.

- [ ] **Step 1: Write the failing tests.** Each case calls `postFromRepoFile` with `today: '2026-12-02'`:
  - `date: 2026-12-10` gives `status 'future'` and `date_local '2026-12-10'`, and `date_gmt` is still `'2026-12-10 00:00:00'`;
  - `date: 2026-12-02` gives `'publish'`;
  - no date gives `'publish'` and `date_local ''`;
  - `date: "2026-12-10"` (quoted) gives `'future'`.

- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.

- [ ] **Step 5: Commit.** `feat(wp-feed): send date_local and publish/future status`

---

### Task 7: WordPress plugin 1.6.0 — explicit scheduling

**Files** (all under `wordpress-plugin/revaltus-blog-sync/`):
- Modify: `includes/class-rv-sync.php`:
  - hash fields, ~line 187;
  - `upsert_post`, lines 246–321;
  - `draft_removed` query, ~line 490.
- Modify: `revaltus-blog-sync.php` (header + `RV_BLOG_SYNC_VERSION` → `1.6.0`) and `readme.txt` (Stable tag + changelog).
- Test: `wordpress-plugin/tests/schedule-harness.php`, which mirrors `categories-harness.php`'s WP stubs.
- Rebuild: `wordpress-plugin/revaltus-blog-sync.zip`.

**Interfaces:**
- Consumes the feed fields from Task 6.
- Produces: `RV_Blog_Sync::post_dates( array $post ): array|null`, which returns `[ 'post_date' => ..., 'post_date_gmt' => ..., 'status' => 'publish'|'future' ]`.

- [ ] **Step 1: Write the failing harness cases** (stub `get_gmt_from_date` with a fixed −5h offset, and `current_time('timestamp', true)`):
  - with now = `2026-12-02 12:00 UTC`, `date_local '2026-12-10'` gives `post_date '2026-12-10 06:00:00'`, `post_date_gmt '2026-12-10 11:00:00'` and status `future`;
  - `'2026-12-01'` gives status `publish` and `post_date '2026-12-01 06:00:00'` (no off-by-one);
  - an absent `date_local` with `date_gmt` set falls back to the old behaviour;
  - both absent returns `null`;
  - the `draft_removed` query args include `post_status => array('publish','future')`.

- [ ] **Step 2: Run `docker run --rm -v "$PWD":/w -w /w php:8.2-cli php tests/schedule-harness.php`** from `wordpress-plugin/`. Expected: FAIL.

- [ ] **Step 3: Implement**
  - `upsert_post` uses `post_dates()`.
  - It sets `post_status` to the computed status and adds `'edit_date' => true`.
  - The two-step image flow still inserts as `draft`, then its final `wp_update_post` uses the computed status instead of the literal `'publish'`.
  - Add `date_local` and `status` to the change-hash fields.
  - `draft_removed` queries `array( 'publish', 'future' )`.

- [ ] **Step 4: Run both harnesses.** Expected: PASS. Run `categories-harness.php` too, to check for regressions.

- [ ] **Step 5: Rebuild the zip, the same way as the previous release.**
  1. Check `git log -1 --stat -- wordpress-plugin/revaltus-blog-sync.zip`.
  2. Run `cd wordpress-plugin && rm revaltus-blog-sync.zip && zip -r revaltus-blog-sync.zip revaltus-blog-sync -x '*.DS_Store'`.

- [ ] **Step 6: Commit.** `feat(wp-plugin): 1.6.0 explicit future/publish scheduling, local 06:00 dates`

---

### Task 8: App — daily release cron

**Files:**
- Create: `lib/content/scheduled-release.ts` (pure)
- Create: `lib/content/scheduled-release.test.ts`
- Create: `lib/content/scheduled-release-repo.ts` (GitHub I/O)
- Create: `app/api/cron/release-scheduled-posts/route.ts`
- Modify: `vercel.json`. Add the cron `{ "path": "/api/cron/release-scheduled-posts", "schedule": "0 10 * * *" }` and `functions` `maxDuration: 300`.

**Interfaces:**
- Consumes:
  - `parseLastmodFile`, `serializeLastmodFile`, `LASTMOD_PATH` (`lib/content/lastmod-manifest.ts`);
  - `listTree`, `readTextBlobs`, `readFile`, `writeFile`, `syncMainIntoDraft`, `MAIN_BRANCH` (`lib/github/repo-files.ts`);
  - `pingIndexNowForChanges` (`lib/content/lastmod-repo.ts`);
  - `todayInSiteTz`, `isValidPostDate`.
- Produces:
  - `findDuePosts(posts: { path: string; date: string }[], lastmod: LastmodFile, today: string, windowDays = 7): string[]`
  - `releaseDuePosts(githubRepo: string, liveSiteUrl: string | null, now: Date): Promise<{ released: string[] }>`

- [ ] **Step 1: Write the failing tests for `findDuePosts`.** All use `today '2026-12-02'`.
  - Due:
    - dated `2026-12-02`, lastmod `2026-11-20T15:00:00Z`;
    - dated `2026-11-30` with the same lastmod (missed run, inside the window).
  - Not due:
    - dated `2026-12-02` with lastmod `2026-12-02T10:00:00Z` (already released);
    - dated `2026-12-03` (future);
    - a backdated `2025-01-01` with lastmod `2026-11-20…` (lastmod after the date);
    - no lastmod entry (legacy);
    - dated `2026-11-20` with lastmod `2026-11-01` (outside the 7-day window);
    - an invalid date.
  - Rule: due ⇔ valid ∧ `date <= today` ∧ `date > today − windowDays` ∧ entry exists ∧ `entry.slice(0,10) < date`.

- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement `findDuePosts`.** **Step 4: Run.** Expected: PASS.

- [ ] **Step 5: Implement `releaseDuePosts`**
  1. List `content/posts/` on `main` and read the blobs with `readTextBlobs`. Parse `date` with `splitFile`.
  2. Read `main`'s lastmod.
  3. If anything is due, set each due path to `now.toISOString()`. `writeFile(..., MAIN_BRANCH, 'chore: release scheduled posts', { expectedSha })` is the commit that starts the Vercel build.
  4. Call `syncMainIntoDraft(githubRepo)`, so the draft carries the same lastmod and a later publish can't conflict.
  5. Call `pingIndexNowForChanges` with `{ path, status: 'modified' }` entries.

- [ ] **Step 6: Implement the route**
  1. `requireCronBearer` first, `runtime = 'nodejs'`.
  2. Select sessions whose content job has a `github_repo`. Use the same join the `wp-feed` route uses to resolve `github_repo`, and `live_site_url`.
  3. Process each site in its own try/catch, logging failures with `console.warn`.
  4. Return `{ sites, released: [{ sessionId, paths }] }`. Any top-level failure goes through `internalError`.

- [ ] **Step 7: Verify.** Run `npx tsc --noEmit` and `npx vitest run lib/content/scheduled-release.test.ts`. Then hit the route locally with `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3001/api/cron/release-scheduled-posts` against a test repo, and expect `released: []` when nothing is due.

- [ ] **Step 8: Commit.** `feat(cron): daily release of scheduled posts (stamps lastmod → rebuild)`

---

### Task 9: App — post-dates route (list + bulk change)

**Files:**
- Create: `app/api/edit/[id]/post-dates/route.ts`
- Create: `app/api/edit/[id]/post-dates/route.test.ts`
- Create: `lib/content/post-dates-bulk.ts` (pure rewrite)
- Create: `lib/content/post-dates-bulk.test.ts`

**Interfaces:**
- Consumes: Task 2 helpers; `splitFile`/`serializeFile`; `pushEntriesToBranch` (one commit) or `writeFiles` (`lib/github/repo-files.ts`); `fenceQaForPages`; `resolveEditContext`; the `_path.ts` normaliser.
- Produces:
  - `GET /api/edit/[id]/post-dates` returns `{ posts: { path: string; title: string; date: string; scheduled: boolean }[]; templateSupportsScheduling: boolean; today: string }`, read from the DRAFT branch.
  - `POST` with body `PostDatesRequest { paths: string[]; mode: 'set' | 'spread'; start: string; everyNDays?: number }` returns `{ updated: { path: string; date: string }[] }`. Status codes:
    - 400 for a bad body, a path outside `content/posts/`, or more than 200 paths;
    - 422 for a future date on an old template;
    - 409 for a stale sha.
  - `setPostDate(content: string, date: string): string`: replaces or inserts `date:` and leaves every other frontmatter line untouched.

- [ ] **Step 1: Write the failing `setPostDate` tests**
  - It replaces an existing `date: 2026-01-01`.
  - It inserts `date` when missing.
  - The output passes `validateFrontmatterYaml`.
  - A body containing `date:` is unaffected.

- [ ] **Step 2: Write the failing route tests** (mock `resolveEditContext` and the repo helpers, in the style of existing `app/api/edit/[id]/page/route.test.ts`):
  - `spread` over 3 paths with `everyNDays 7` writes three dates in request order;
  - a `../` path returns 400;
  - a future date with draft template `2026.09.16` returns 422;
  - unauthenticated returns 401.

- [ ] **Step 3: Run.** Expected: FAIL. **Step 4: Implement.** **Step 5: Run.** Expected: PASS. Then run `npx tsc --noEmit`.

- [ ] **Step 6: Commit.** `feat(editor): post-dates list + bulk set/spread route`

---

### Task 10: App — Scheduled badges and the bulk dates dialog

**Files:**
- Create: `components/editor/PostDatesDialog.tsx`
- Modify: `components/editor/FileTree.tsx` (posts section, ~line 538)
- Modify: `components/editor/EditorShell.tsx` (fetch `GET post-dates` once, refresh after a save or bulk change, and pass the data down)

**Interfaces:**
- Consumes: Task 9's GET/POST shapes and `spreadDates` (for the client-side preview).

- [ ] **Step 1: Badges.**
  - FileTree post rows show `Scheduled · Dec 15`: a pill in `bg-info-light text-info` or the nearest `info` token in `app/globals.css`. Check the token names there.
  - Add a "Scheduled (n)" filter toggle in the posts section header.

- [ ] **Step 2: Dialog.**
  - A "Change dates…" button in the posts section header (pill, `brand-cyan`) opens `PostDatesDialog`.
  - The dialog shows:
    - a checkbox list of posts with their current date and badge, with select-all;
    - a mode radio: "Set all to" (date input) / "Spread out" (start date + every N, with a days|weeks select);
    - a live preview column, "new date", computed with `spreadDates` in list order.
  - Submitting calls POST, shows the server error inline on 422/409, then closes and refreshes.
  - Future dates are disabled when `templateSupportsScheduling` is false, using the same helper text as Task 4.

- [ ] **Step 3: Verify in the browser** (dev server on :3001, test client):
  - a spread of 3 posts writes the expected dates on the draft;
  - the badges appear;
  - "Review changes" shows only those three files.
  - Run `npx tsc --noEmit`, then the design checklist at the bottom of `raw-docs/design.md`.

- [ ] **Step 4: Commit.** `feat(editor): scheduled badges + bulk change-dates dialog`

---

### Task 11: Docs, full verification, rollout

**Files:**
- Modify: `CLAUDE.md` (add a "Post dates & scheduling" section after "Blog Categories")
- Commit: the spec + this plan

- [ ] **Step 1: Add the CLAUDE.md section.** Keep it to about 8 lines:
  - `SITE_TZ`, day precision, and `SCHEDULING_MIN_TEMPLATE`;
  - the template's `isPostLive` is the only date filter;
  - an invalid date counts as live;
  - the cron rule (lastmod-stamp commit = rebuild; legacy no-entry posts are never due; 7-day catch-up);
  - the feed's `date_local`/`status`; plugin 1.6.0 06:00 local + `future` cleanup.

- [ ] **Step 2: Full checks.**
  - Run `npx tsc --noEmit && npm test` in both repos.
  - Run the CLAUDE.md pre-commit greps:
    - `SUPABASE_SERVICE_ROLE_KEY`, `GITHUB_APP_PRIVATE_KEY` and `GOOGLE_SA_PRIVATE_KEY|BING_WEBMASTER_API_KEY` in `./app`;
    - `console.log` in `./app ./lib`.
  - Expected: zero matches.

- [ ] **Step 3: Request a code review** (superpowers:requesting-code-review) over both branches, then fix what it finds.

- [ ] **Step 4: Template rollout.**
  1. Merge the template branch.
  2. Show the user the client roster (standing rule) and get an OK.
  3. Run `scripts/fleet-sync.ts` to 2026.09.17.
  4. Confirm that every site's `main` `c5-template.json` reads `2026.09.17`.

- [ ] **Step 5: End-to-end check on one site** (with the user's OK).
  1. Schedule a post for tomorrow and publish. It's absent from the site, sitemap and feed, and WP (plugin 1.6.0) shows it as Scheduled at 06:00.
  2. Backdate a post. Its date is correct on the site and in WP, with no off-by-one.
  3. Set the scheduled post's date to today and publish. It appears after the build, and WP publishes it.
  4. Invoke the cron with the bearer on a day a post is due. A `chore: release scheduled posts` commit lands on `main`, Vercel builds, and the post is visible. "Review changes" in the editor shows nothing stray.

- [ ] **Step 6: Merge and deploy.** Merge `feat/post-scheduling` into master, then run `vercel --prod` (with the user's OK). Remind the user to upload plugin 1.6.0 to each WP site.
