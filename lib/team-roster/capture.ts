// Captures the firm's full team roster from its current site: finds the team
// listing page(s), extracts every person card, snapshots each bio word for word,
// merges the result into schema.team, and pulls each card's own headshot.
// Server-only. Never throws: a failed capture leaves the session untouched.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import type { SessionSchema } from '@/types/session-schema'
import { normalizeUrl, sameDomain } from '@/lib/audit/crawl'
import { asJson } from '@/lib/supabase/json-typed'
import { updateSessionWithCas } from '@/lib/session/schema-cas'
import { fetchLiveHtml, storeSnapshotMarkdown } from '@/lib/onboarding/page-snapshot'
import { extractArticleMarkdown } from '@/lib/content/html-to-markdown'
import { findTeamPages } from '@/lib/team-photos/scrape-headshots'
import { looksLikeTeamPageUrl } from '@/lib/team-photos/match'
import { pullHeadshotForMember } from '@/lib/team-photos/pull-headshot'
import { extractDirectory, normalizePersonName, pageTokens, stripSiteChrome, type DirectoryCard } from './extract-directory'
import { mergeDirectoryIntoTeam, type CapturedCard } from './merge'

type TeamDirectorySummary = NonNullable<NonNullable<SessionSchema['_meta']>['teamDirectory']>

const MAX_LISTING_PAGES = 5
const SNAPSHOT_CONCURRENCY = 4
// Words that name a people listing, as whole slug tokens.
const PEOPLE_TOKENS = new Set(['team', 'people', 'staff', 'professionals', 'leadership', 'partners', 'bios', 'principals', 'shareholders', 'attorneys', 'advisors', 'directory'])
const ABOUT_TOKENS = new Set(['about', 'who', 'firm', 'us'])
// Sections that hold services, industries or articles, never the roster.
const NOT_LISTING_SEG_RE = /^(services?|what-we-do|industries|who-we-serve|resources|blog|news|insights|articles|events?|careers|category|tag)$/i

function pathOf(url: string): string {
  try {
    return new URL(url).pathname.replace(/\/+$/, '') || '/'
  } catch {
    return url
  }
}

/** Lower is better; null = not a team listing candidate. Pure. */
export function listingScore(url: string): number | null {
  const segs = pathOf(url).toLowerCase().split('/').filter(Boolean)
  if (!segs.length || segs.length > 3) return null
  if (segs.some((s) => NOT_LISTING_SEG_RE.test(s))) return null
  const tokens = segs[segs.length - 1].split('-')
  if (tokens.length > 4) return null // an article slug, not a section
  const depth = segs.length - 1
  if (tokens.some((t) => PEOPLE_TOKENS.has(t))) return depth
  if (tokens.some((t) => ABOUT_TOKENS.has(t))) return 10 + depth
  return null
}

/** Candidate team listing URLs, best first (first spelling of a path wins). Pure. */
export function rankListingCandidates(urls: string[]): string[] {
  const byPath = new Map<string, string>()
  for (const u of urls) {
    const key = pathOf(u).toLowerCase()
    if (!byPath.has(key)) byPath.set(key, u)
  }
  return [...byPath.values()]
    .map((u) => ({ u, score: listingScore(u) }))
    .filter((c): c is { u: string; score: number } => c.score !== null)
    .sort((a, b) => a.score - b.score)
    .map((c) => c.u)
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

export interface DiscoveredDirectory {
  listingUrls: string[]
  cards: DirectoryCard[]
  warnings: string[]
  /** The site at this address is already a Revaltus template site. */
  isNewSite: boolean
  /** Homepage text, to strip site-wide banners out of captured bios. */
  homeText: string
}

// A site built from our template: its team grid is ours, not the old roster.
const NEW_SITE_RE = /<meta[^>]+name=["']c5-(?:template-version|capabilities)["']|data-c5-layout-/i

/** Finds the team listing page(s) and extracts every person card. Read-only. */
export async function discoverDirectory(
  websiteUrl: string,
  opts: { knownUrls?: string[]; sessionId?: string } = {},
): Promise<DiscoveredDirectory> {
  const home = websiteUrl.replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://')
  const warnings: string[] = []
  const empty = (isNewSite = false): DiscoveredDirectory => ({ listingUrls: [], cards: [], warnings, isNewSite, homeText: '' })
  let host = ''
  try {
    host = new URL(home).host
  } catch {
    warnings.push(`Invalid website URL ${websiteUrl}`)
    return empty()
  }
  const homeHtml = await fetchLiveHtml(home)
  if (!homeHtml) warnings.push(`Could not fetch ${home}`)
  if (homeHtml && NEW_SITE_RE.test(homeHtml)) {
    warnings.push(`${home} is already the new site — the old team page is gone`)
    return empty(true)
  }
  const known = (opts.knownUrls ?? [])
    .map((u) => normalizeUrl(u, home))
    .filter((u): u is string => !!u && sameDomain(u, host) && looksLikeTeamPageUrl(u))
  const candidates = rankListingCandidates([...(homeHtml ? findTeamPages(homeHtml, home) : []), ...known]).slice(
    0,
    MAX_LISTING_PAGES,
  )

  const listingUrls: string[] = []
  const cards: DirectoryCard[] = []
  const seen = new Set<string>()
  for (const url of candidates) {
    const html = await fetchLiveHtml(url)
    if (!html) {
      warnings.push(`Could not fetch ${url}`)
      continue
    }
    const found = await extractDirectory(html, url, { sessionId: opts.sessionId })
    if (found.length < 2) continue
    listingUrls.push(url)
    for (const c of found) {
      const key = normalizePersonName(c.name)
      if (seen.has(key)) continue
      seen.add(key)
      cards.push({ ...c, order: cards.length })
    }
  }
  if (!cards.length) warnings.push('No team listing page found')
  return { listingUrls, cards, warnings, isNewSite: false, homeText: homeHtml ? pageTokens(homeHtml, home).text : '' }
}

export async function captureTeamDirectory(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  websiteUrl: string,
  opts: { knownUrls?: string[]; nowIso?: string } = {},
): Promise<TeamDirectorySummary | null> {
  try {
    const { listingUrls, cards, warnings, homeText } = await discoverDirectory(websiteUrl, { knownUrls: opts.knownUrls, sessionId })
    if (!cards.length) {
      await writeSummary(supabase, sessionId, {
        listingUrls,
        found: 0,
        added: 0,
        withBio: 0,
        withPhoto: 0,
        warnings,
        at: opts.nowIso ?? new Date().toISOString(),
      })
      return null
    }

    // Snapshot every bio before the CAS write (slow work stays outside it).
    const captured: CapturedCard[] = await mapLimit(cards, SNAPSHOT_CONCURRENCY, async (c) => {
      let snapshot = null
      if (c.bioUrl) {
        const html = await fetchLiveHtml(c.bioUrl)
        const markdown = html ? stripSiteChrome(extractArticleMarkdown(html, { baseUrl: c.bioUrl }).markdown, homeText) : ''
        const snap = markdown.trim() ? await storeSnapshotMarkdown(supabase, sessionId, markdown) : null
        if (!snap) warnings.push(`Could not capture ${c.name}'s bio (${c.bioUrl})`)
        else snapshot = { path: snap.path, capturedAt: snap.capturedAt, words: snap.words, links: snap.links }
      } else if (c.inlineBio) {
        const snap = await storeSnapshotMarkdown(supabase, sessionId, c.inlineBio)
        if (snap) snapshot = { path: snap.path, capturedAt: snap.capturedAt, words: snap.words, links: snap.links }
      }
      return { ...c, snapshot }
    })

    let added = 0
    let mergedNames = new Map<string, string>()

    await updateSessionWithCas(supabase, sessionId, (fresh) => {
      const current = (fresh.schema_data as SessionSchema | null) ?? {}
      const merged = mergeDirectoryIntoTeam(Array.isArray(current.team) ? current.team : [], captured)
      added = merged.added
      mergedNames = new Map(merged.team.map((m) => [normalizePersonName(m.name), m.name]))
      const next: SessionSchema = { ...current, team: merged.team }
      return { update: { schema_data: asJson(next) }, result: null }
    })

    // Each card's own photo: no name-matching guesswork. An existing team-photo
    // (rep upload or earlier pull) is never replaced.
    for (const c of captured) {
      if (!c.photoUrl) continue
      const res = await pullHeadshotForMember({
        supabase,
        sessionId,
        memberName: mergedNames.get(normalizePersonName(c.name)) ?? c.name,
        imageUrl: c.photoUrl,
        skipIfExists: true,
      })
      if (res.status === 'error') warnings.push(`Photo for ${c.name}: ${res.error}`)
    }

    const summary: TeamDirectorySummary = {
      listingUrls,
      found: captured.length,
      added,
      withBio: captured.filter((c) => c.snapshot).length,
      withPhoto: captured.filter((c) => c.photoUrl).length,
      warnings,
      at: opts.nowIso ?? new Date().toISOString(),
    }
    await writeSummary(supabase, sessionId, summary)
    return summary
  } catch (err) {
    console.error('[team-roster/capture] failed:', err)
    return null
  }
}

async function writeSummary(supabase: SupabaseClient<Database>, sessionId: string, teamDirectory: TeamDirectorySummary) {
  try {
    await updateSessionWithCas(supabase, sessionId, (fresh) => {
      const current = (fresh.schema_data as SessionSchema | null) ?? {}
      const meta = (current._meta as Record<string, unknown>) ?? {}
      const next = { ...current, _meta: { ...meta, teamDirectory } } as SessionSchema
      return { update: { schema_data: asJson(next) }, result: null }
    })
  } catch (err) {
    console.warn('[team-roster/capture] summary write failed:', err)
  }
}
