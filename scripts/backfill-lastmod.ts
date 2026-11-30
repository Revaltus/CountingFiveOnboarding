// One-time backfill of content/lastmod.json (template 2026.09.16+) from git
// history: each page/post gets the date of the last commit that touched it on
// main. After this, the publish route keeps the file current.
//
// Writes to main (so the live sitemap gets honest dates on the next deploy),
// then merges main into draft. Never overwrites an existing entry: publish-time
// stamps are more precise than history.
//
// Dry-run by default:
//   npx tsx scripts/backfill-lastmod.ts --all
//   npx tsx scripts/backfill-lastmod.ts --slugs bblcpa,BussCPA
// Apply:
//   npx tsx scripts/backfill-lastmod.ts --all --apply
import { config } from 'dotenv'
config({ path: '.env.local' })
import { getOctokit, resolveRepo } from '@/lib/github/app-client'
import {
  DRAFT_BRANCH,
  MAIN_BRANCH,
  FileNotFoundError,
  listTree,
  readFile,
  syncMainIntoDraft,
  writeFile,
} from '@/lib/github/repo-files'
import { loadClients, resolveTargets } from '@/lib/fleet/registry'
import { compareTemplateVersions } from '@/lib/content/block-catalog'
import {
  LASTMOD_PATH,
  isTrackedContentPath,
  parseLastmodFile,
  serializeLastmodFile,
} from '@/lib/content/lastmod-manifest'

const APPLY = process.argv.includes('--apply')
const failedSyncs: string[] = []

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function lastCommitDate(slug: string, path: string): Promise<string | null> {
  const { owner, repo } = resolveRepo(slug)
  const res = await getOctokit().repos.listCommits({ owner, repo, sha: MAIN_BRANCH, path, per_page: 1 })
  const c = res.data[0]?.commit
  const raw = c?.committer?.date ?? c?.author?.date
  return raw ? new Date(raw).toISOString() : null
}

async function backfill(slug: string): Promise<void> {
  let template: { templateVersion?: string } = {}
  try {
    template = JSON.parse((await readFile(slug, 'c5-template.json', MAIN_BRANCH)).content)
  } catch {
    // no marker → treated as too old below
  }
  if (!template.templateVersion || compareTemplateVersions(template.templateVersion, '2026.09.16') < 0) {
    console.warn(`  ${slug}: template ${template.templateVersion ?? 'unknown'} < 2026.09.16 — skipped (roll the template first)`)
    return
  }

  const tree = await listTree(slug, MAIN_BRANCH, 'content/')
  const paths = tree.filter((e) => e.type === 'blob' && isTrackedContentPath(e.path)).map((e) => e.path)

  let existing: { content: string; sha: string } | null = null
  try {
    const f = await readFile(slug, LASTMOD_PATH, MAIN_BRANCH)
    existing = { content: f.content, sha: f.sha }
  } catch (err) {
    if (!(err instanceof FileNotFoundError)) throw err
  }
  const manifest = parseLastmodFile(existing?.content ?? null)

  let added = 0
  for (const p of paths) {
    if (manifest.files[p]) continue
    const date = await lastCommitDate(slug, p)
    if (date) {
      manifest.files[p] = date
      added++
    }
  }
  // Drop entries for files that no longer exist on main.
  const live = new Set(paths)
  let dropped = 0
  for (const p of Object.keys(manifest.files)) {
    if (!live.has(p)) {
      delete manifest.files[p]
      dropped++
    }
  }

  console.warn(`  ${slug}: ${paths.length} content files, +${added} dated, -${dropped} stale`)
  if (!APPLY || (added === 0 && dropped === 0)) return

  await writeFile(slug, LASTMOD_PATH, serializeLastmodFile(manifest), MAIN_BRANCH, 'chore: backfill page modified dates', {
    ...(existing ? { expectedSha: existing.sha } : {}),
  })
  const sync = await syncMainIntoDraft(slug)
  if (sync.synced) {
    console.warn(`  ${slug}: written to main; draft synced`)
    return
  }
  // Draft couldn't take main (e.g. a content conflict). Write the SAME bytes to
  // draft so the next publish doesn't meet an add/add conflict on this file.
  let draftSha: string | undefined
  try {
    draftSha = (await readFile(slug, LASTMOD_PATH, DRAFT_BRANCH)).sha
  } catch (err) {
    if (!(err instanceof FileNotFoundError)) throw err
  }
  await writeFile(slug, LASTMOD_PATH, serializeLastmodFile(manifest), DRAFT_BRANCH, 'chore: backfill page modified dates', {
    ...(draftSha ? { expectedSha: draftSha } : {}),
  })
  failedSyncs.push(slug)
  console.error(`  ${slug}: written to main AND draft; draft NOT synced with main (${sync.reason}) — check it`)
}

async function main(): Promise<void> {
  const slugs = arg('--slugs')?.split(',').filter(Boolean)
  const { targets } = resolveTargets(loadClients(), { slugs, all: process.argv.includes('--all') })
  console.warn(`${APPLY ? 'APPLY' : 'DRY RUN'} — ${targets.length} repo(s)`)
  for (const t of targets) {
    try {
      await backfill(t.slug)
    } catch (err) {
      console.error(`  ${t.slug}: failed —`, err instanceof Error ? err.message : err)
      failedSyncs.push(t.slug)
    }
  }
  if (failedSyncs.length > 0) {
    console.error(`Needs attention: ${failedSyncs.join(', ')}`)
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
