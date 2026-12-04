// Backfill the full-team About gallery + child bio pages onto live client sites
// (template 2026.09.18+). Writes ONLY to each repo's draft branch — an operator
// reviews the draft in the editor and publishes.
//
// Dry-run by default (reads the old site's team page, reports what would change,
// writes nothing):
//   npx tsx scripts/backfill-team-pages.ts --all
//   npx tsx scripts/backfill-team-pages.ts --slugs Revaltus/bblcpa
// Apply:
//   npx tsx scripts/backfill-team-pages.ts --slugs Revaltus/bblcpa --apply
import { config } from 'dotenv'
config({ path: '.env.local' })
import { createServerClient } from '@/lib/supabase/server'
import { loadClients, resolveTargets } from '@/lib/fleet/registry'
import { backfillTeamPages, type BackfillReport } from '@/lib/team-roster/site-backfill'

const APPLY = process.argv.includes('--apply')

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function print(r: BackfillReport): void {
  const head = `${r.slug} [${r.status}${r.reason ? `: ${r.reason}` : ''}]`
  console.warn(head)
  if (r.roster) {
    console.warn(
      `  old-site roster: ${r.roster.found} found, ${r.roster.withBio} with a bio, ${r.roster.withPhoto} with a photo${r.roster.isNewSite ? ' (site already replaced — stored roster used)' : ''}`,
    )
  }
  if (r.aboutUrl) console.warn(`  about page: ${r.aboutUrl} · ${r.members} member(s) in the gallery`)
  if (r.bioPagesCreated.length) console.warn(`  bio pages to create: ${r.bioPagesCreated.join(', ')}`)
  if (r.bioPagesExisting.length) console.warn(`  bio pages already present (left as-is): ${r.bioPagesExisting.join(', ')}`)
  for (const w of r.warnings) console.warn(`  ! ${w}`)
  if (r.commitSha) console.warn(`  draft commit ${r.commitSha.slice(0, 7)}`)
}

async function main(): Promise<void> {
  const slugs = arg('--slugs')?.split(',').map((s) => s.trim()).filter(Boolean)
  const all = process.argv.includes('--all')
  if (!slugs?.length && !all) {
    console.error('Pass --all or --slugs owner/repo[,owner/repo]')
    process.exit(1)
  }
  const { targets } = resolveTargets(loadClients(), { slugs, all })

  const supabase = createServerClient()
  console.warn(`${APPLY ? 'APPLYING' : 'DRY RUN'} — ${targets.length} site(s)\n`)
  for (const t of targets) {
    const { data: job } = await supabase
      .from('content_jobs')
      .select('session_id')
      .eq('github_repo', t.slug)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!job?.session_id) {
      console.warn(`${t.slug} [skipped: no session linked to this repo]\n`)
      continue
    }
    try {
      print(await backfillTeamPages({ supabase, slug: t.slug, sessionId: job.session_id, apply: APPLY }))
    } catch (err) {
      console.error(`${t.slug} [failed] ${err instanceof Error ? err.message : String(err)}`)
    }
    console.warn('')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
