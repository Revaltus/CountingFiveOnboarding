# Post dates: backdate + schedule (site + WordPress)

## Context
Admins need to set the date on posts (blog, thought-leadership, article, case-study — all `content/posts/*.md`):
1. **Backdate**: any past date.
2. **Schedule**: a future date. The post is published to `main` (pushed to the site) but stays hidden everywhere until that date. It then appears on its own.
Both must flow through to the WordPress blog-sync plugin.

What exists today:
- Posts have `date: YYYY-MM-DD` frontmatter, always set to the generation day (`buildPostMarkdown`, `lib/content/post-markdown.ts:48`).
- The editor shows it as a free-text box (`components/editor/PageEditor.tsx:68-76, 268-280`) with no validation.
- Re-drafting resets it to today (`lib/content/resource-draft-generator.ts:777`), and so does article import (`lib/content/article-import-generator.ts:371`).
- The template pre-builds every page and caches it with `cacheLife('max')` (`src/lib/content/get-post.ts`). Nothing compares a post's date with today, and nothing triggers a rebuild on a date.
- The WP feed sends `date_gmt` as midnight GMT, which shows as the previous day in the US. Plugin 1.5.1 always saves posts as `publish`; WordPress schedules future posts implicitly. Its `draft_removed` cleanup only checks `publish` posts, so a scheduled post that is pulled from the feed would still go live.

## Decisions (from the user)
- **Go-live:** a daily job rebuilds only the sites that have a post reaching its date that day.
- **Precision:** day only. A post goes live early that morning.
- **Preview:** scheduled posts are hidden on both staging and live. They're only visible in the admin editor.
- **Extras:** Scheduled badges and list, bulk date change, keep the original dates on imported articles. Re-drafting keeps the existing date (bug fix).

## My calls (flagged for review)
- **Time zone:** one Revaltus-wide zone, `America/New_York`. There's no per-client timezone field today, and every client is US. It's a single constant in both the app and the template, so making it per-client later is cheap.
- **Rebuild trigger:** no new Vercel credentials. The daily cron commits to `main` through the existing GitHub App, which starts Vercel's normal git build. The commit stamps the newly visible posts into `content/lastmod.json`. That stamp is also correct for the sitemap, because the post's public life starts that day.
- **Old templates:** a site whose effective template is below the new release can't hide future posts. The app refuses a future date on those sites with a clear "update the site template first" message, and allows backdating.

## Design

### A. Client template — release 2026.09.17 (`../counting-five-client-template`)
- New `src/lib/content/post-visibility.ts`:
  - `SITE_TZ`, `todayInSiteTz()`, `isPostLive(date)`;
  - an empty date means live, and an invalid date means live, which is the safe legacy behaviour.
- `get-post.ts`:
  - `listPostSlugs`, `listPostsMeta` and `relatedPosts` filter out future posts.
  - `getPost` returns null for a future post, so the post page `notFound()`s, and `generateStaticParams` excludes it.
  - The cached functions are evaluated at build time, and the daily rebuild re-evaluates them.
- Every consumer already reads through these loaders: the blog index, category pages, RSS `feed.xml`, `sitemap.ts`, `llms.txt`, `/api/md` and search. Verify each one, and patch any that read files directly.
- Tests:
  - a future post is absent from the index, sitemap, RSS and related posts, and its page 404s;
  - today's post is present.
- Bump `c5-template.json`, add `docs/` and changelog notes, and roll out with `scripts/fleet-sync.ts`. Show the client roster before rollout, per the standing rule.

### B. Onboarding app
1. **Shared date helpers.** New `lib/content/post-dates.ts`:
   - `SITE_TZ`, `todayInSiteTz()`, `isValidPostDate()` (strict `YYYY-MM-DD`), `isScheduled(date)`, `spreadDates(start, count, everyNDays)`;
   - `SCHEDULING_MIN_TEMPLATE = '2026.09.17'`, compared with `compareTemplateVersions`.
2. **Editor date field.** In `PageEditor.tsx`, replace the post `date` text box with `<input type="date">` and add a "Scheduled — goes live {date}" note when the date is in the future. Disable future dates, with an explanation, when the effective template version is below the minimum. The editor reads the version through the existing `readEffectiveCapabilities` / template-version path.
3. **Server validation.** In the frontmatter/file save path under `app/api/edit/[id]/file`:
   - For a post with a `date` key, require `isValidPostDate`, and 422 a future date when the site is below the minimum template. Mirror this in the Site Assistant and AI-editor frontmatter writes, so the AI can't bypass it.
   - Gate with `resolveEditContext` (admins, managers, editors, owners). Editors can set dates on the draft; going live still requires Publish.
4. **Keep the date on re-draft.** `resource-draft-generator.ts:777` reads the existing post's `date` and keeps it, the same way it keeps categories (line 784).
5. **Keep imported dates.** `article-import-generator.ts:371`:
   - extract the original publish date from the source HTML, in this order: `article:published_time` meta, JSON-LD `datePublished`, `<time datetime>`;
   - fall back to today.
   - Caveat: memory notes the article import path has had problems. Verify that it actually runs before investing here, and write a unit test of the extractor either way.
6. **Scheduled badges and list.**
   - The editor Pages/Posts sidebar shows a "Scheduled · Jan 15" chip on future-dated posts.
   - The resources list (`app/api/edit/[id]/resources`) returns `date` and `scheduled`, and the UI adds a "Scheduled" filter or group.
   - Use the `info` token colours, not raw Tailwind colours.
7. **Bulk date change.**
   - New `POST /api/edit/[id]/post-dates`, gated by `resolveEditContext`. The body is `{ paths: string[], mode: 'set' | 'spread', start: 'YYYY-MM-DD', everyNDays?: number }`.
   - Normalise the paths with `_path.ts`, and accept only `content/posts/`.
   - Rewrite each post's `date` through the frontmatter helpers, in one draft-branch commit (or one commit per file using the existing `writeFile` with `expectedSha`), and fence QA for those pages with `fenceQaForPages`.
   - UI: multi-select in the resources list, then a "Change dates…" dialog. It offers "Set all to date" or "Spread out: start date + every N days/weeks, in list order", with a preview of the resulting dates before saving.
8. **Daily go-live cron.** New `app/api/cron/release-scheduled-posts`, which uses the fail-closed `CRON_SECRET` pattern and is added to `vercel.json` at `0 10 * * *` (5–6am ET).
   - For each session with a repo, read the posts on `main` (reuse the feed-builder's post reading) and `content/lastmod.json`.
   - A post is **due** when its `date <= today(SITE_TZ)` and its lastmod entry is missing or older than its date.
   - This check is idempotent and self-healing: a missed day is caught up on the next run, and backdated posts are never "due" because publish already stamped them.
   - If any posts are due, stamp them into `main`'s lastmod.json, then apply the same stamp to the draft branch, so publish/merge never conflicts on that file. Mirror how `stampLastmodOnDraft` + publish keep the branches aligned, and verify that "Review changes" stays clean afterwards.
   - The commit to `main` starts the Vercel build. Then call `pingIndexNowForChanges` for the newly live URLs.
   - Each site runs inside its own try/catch, so one failure doesn't stop the others. Log with `console.warn`, and keep 5xx bodies generic per `internalError`.
9. **WP feed.** In `lib/wordpress/feed-builder.ts`, keep `date_gmt` for old plugins, and add:
   - `date_local: 'YYYY-MM-DD'`, the raw day;
   - `status: 'publish' | 'future'`, computed with `isScheduled`.
   - Future posts stay in the feed, so WordPress schedules them.

### C. WordPress plugin 1.6.0 (`wordpress-plugin/revaltus-blog-sync`)
- In `upsert_post` (`class-rv-sync.php:246-321`):
  - when `date_local` is present, set `post_date = "{date_local} 06:00:00"` in the site's local time, and `post_date_gmt = get_gmt_from_date(...)`. This fixes the off-by-one day.
  - Set `post_status` explicitly: `future` when the date is after now, otherwise `publish`. Keep the draft→publish image flow, but switch to the computed status at the end.
  - Moving a scheduled post into the past publishes it now, and moving a published post into the future unschedules it to `future`.
- `draft_removed` cleanup (`:471-512`): include `future` posts, so a post that is pulled or deleted can't go live later.
- Change detection already hashes `date_gmt` (`:187`); add `date_local` and `status`.
- Bump to 1.6.0 (header + constant), rebuild `revaltus-blog-sync.zip`, and extend the PHP harness in `wordpress-plugin/tests`. Run it through `php:8.2-cli` Docker, as before.
- Old plugins with the new feed keep working, because `date_gmt` is still sent.

### D. Docs
- Write the spec to `docs/superpowers/specs/2026-12-02-post-dates-scheduling-design.md`.
- Add a CLAUDE.md section, "Post dates & scheduling": the SITE_TZ, the template minimum, the cron, and the rule "never filter by date anywhere except `isPostLive`".

## Build order
1. Template release 2026.09.17, with its tests.
2. App helpers and validation, the editor date picker, and the re-draft fix.
3. Feed fields and plugin 1.6.0.
4. The cron.
5. Badges, then bulk dates, then import dates.
6. Fleet rollout of the template, after the roster check.
7. Deploy the app.
8. The user uploads plugin 1.6.0 to the WP sites.

## Verification
- **Unit tests:**
  - post-dates helpers: timezone edges around midnight ET, DST;
  - due-detection logic: missed day, backdated post, no lastmod entry;
  - feed `status`/`date_local`;
  - bulk spread;
  - re-draft keeps the date;
  - the import date extractor.
- **Template:** `npm test`, plus a `next build` with one future-dated fixture post. Check that it's absent from the built index, sitemap and feed.xml, and that its page 404s.
- **Plugin:** a harness case for each of these: future → `future`; past → `publish`; future→past → `publish`; removed scheduled post → draft; the local date has no off-by-one.
- **App:** `npx tsc --noEmit`, `npm test`, and the CLAUDE.md pre-commit greps.
- **End to end on c5-test-client (or one live site):**
  1. Schedule a post for tomorrow and publish. It's absent on the site, and WP shows it as Scheduled.
  2. Backdate another post. The date is correct on both the site and WP.
  3. Call the cron with the bearer, using a date override in tests or by setting the post's date to today. A commit lands on `main`, Vercel builds, and the post appears.
  4. "Review changes" in the editor shows nothing stray.
