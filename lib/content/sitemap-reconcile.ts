// Keeps the proposed sitemap in step with onboarding decisions made AFTER it was
// proposed. The proposal is computed once at audit→draft time; later the
// operator drops or blocks services/industries (Audit Review, Phase-3 review
// cards), skips pages in the chat (_meta.sitemap_decisions.skip_new_pages) or
// removes pages in the content Sitemap step (_meta.removed_pages). Without this
// those pages reappear at the Sitemap/outline step.
//
// Subtractive and deterministic: it never adds a page except a required
// block-parent hub, and re-running it is a no-op.
import type { SessionSchema } from '@/types/session-schema'
import { partitionNiches, partitionServices, partitionSubCategories, resolveBlockParent } from './page-treatment'
import { slugify } from './sitemap-utils'
import { operatorExclusions } from './exclusion-match'
import { ensureBlockParents } from './sitemap-proposer'
import { normalizeSitemapHierarchy, sitemapKey, subtreeKeys } from './sitemap-hierarchy'

type ProposedSitemap = NonNullable<SessionSchema['proposed_sitemap']>
type SitemapPage = ProposedSitemap[number]

const lastSegment = (url: string): string => sitemapKey(url).split('/').filter(Boolean).pop() ?? ''
// "Estates & Trusts | Firm CPAs" and "Estates and Trusts" compare equal.
const itemSlug = (text: string): string => slugify(text.split('|')[0].replace(/&/g, ' and '))
const nameSlugs = (items: Array<{ name?: string } | null | undefined>): string[] =>
  items.map((i) => (typeof i?.name === 'string' ? itemSlug(i.name) : '')).filter(Boolean)

interface Stripped {
  /** Service/industry slugs that must not have their own page. */
  top: Set<string>
  /** Sub-service slugs, scoped to their industry's slug. */
  subs: Array<{ niche: string; sub: string }>
  /** Kept industry pages; pages nested under one are sub-service pages, not top-level items. */
  keptNiches: Set<string>
  /** Operator content exclusions (e.g. "remove the Estates & Trusts page" in chat). These win over kept items. */
  excluded: Set<string>
}

function strippedItems(schema: SessionSchema): Stripped {
  const all = <T,>(v: T[] | undefined | null): T[] => (Array.isArray(v) ? v : [])
  const dropped = [
    ...all(schema.services).filter((s) => s?.status === 'dropped'),
    ...all(schema.niches).filter((n) => n?.status === 'dropped'),
  ]
  const { pageServices, blockServices } = partitionServices(schema)
  const { pageNiches, blockNiches } = partitionNiches(schema)

  const top = new Set([...nameSlugs(dropped), ...nameSlugs(blockServices), ...nameSlugs(blockNiches)])
  for (const slug of [...nameSlugs(pageServices), ...nameSlugs(pageNiches)]) top.delete(slug)

  const subs: Stripped['subs'] = []
  for (const n of pageNiches) {
    const niche = slugify(n.name)
    const pageSubSlugs = new Set(nameSlugs(partitionSubCategories(n).pageSubs))
    const allSubs = Array.isArray(n.subCategories) ? n.subCategories : []
    for (const sub of nameSlugs(allSubs)) if (!pageSubSlugs.has(sub)) subs.push({ niche, sub })
  }
  const excluded = new Set(operatorExclusions(schema).map(itemSlug).filter(Boolean))
  return { top, subs, keptNiches: new Set(nameSlugs(pageNiches)), excluded }
}

function requiredParentKeys(schema: SessionSchema): Set<string> {
  const out = new Set<string>(['/'])
  for (const s of partitionServices(schema).blockServices) out.add(sitemapKey(resolveBlockParent(s, 'service')))
  for (const n of partitionNiches(schema).blockNiches) out.add(sitemapKey(resolveBlockParent(n, 'niche')))
  return out
}

export function reconcileSitemapWithReviews(
  schema: SessionSchema,
  pages: SitemapPage[] = Array.isArray(schema.proposed_sitemap) ? schema.proposed_sitemap : [],
  // Pages the operator added by hand (e.g. in a saved draft): only their own
  // removals apply, never the dropped/block-item rules.
  operatorAdded: Set<string> = new Set(),
): ProposedSitemap {
  const strip = strippedItems(schema)
  const protectedKeys = requiredParentKeys(schema)
  const keysOf = (list: unknown[] | undefined) =>
    (list ?? []).filter((u): u is string => typeof u === 'string' && !!u.trim()).map(sitemapKey)
  const removedKeys = new Set(keysOf(schema._meta?.removed_pages))
  // Chat skips are never released, so a page the operator re-adds by hand wins.
  const skippedKeys = new Set(keysOf(schema._meta?.sitemap_decisions?.skip_new_pages))

  const roots: string[] = []
  for (const p of pages) {
    if (!p || typeof p.url !== 'string') continue
    const k = sitemapKey(p.url)
    if (protectedKeys.has(k)) continue
    // An operator instruction (bring/merge page) explicitly wants this page.
    if (p.directiveId && !removedKeys.has(k)) continue
    const seg = lastSegment(p.url)
    const segs = k.split('/').filter(Boolean)
    const matchesStripped =
      (!segs.slice(0, -1).some((s) => strip.keptNiches.has(s)) &&
        (strip.top.has(seg) || (typeof p.title === 'string' && strip.top.has(itemSlug(p.title))))) ||
      strip.excluded.has(seg) ||
      (typeof p.title === 'string' && strip.excluded.has(itemSlug(p.title))) ||
      strip.subs.some((s) => s.sub === seg && segs.slice(0, -1).includes(s.niche))
    const skipped = skippedKeys.has(k) && !operatorAdded.has(k)
    if (removedKeys.has(k) || skipped || (matchesStripped && !operatorAdded.has(k))) roots.push(p.url)
  }

  const gone = new Set<string>()
  for (const r of roots) for (const k of subtreeKeys(pages, r)) if (!protectedKeys.has(k)) gone.add(k)

  const kept = pages.filter((p) => p && typeof p.url === 'string' && !gone.has(sitemapKey(p.url)))
  return normalizeSitemapHierarchy(ensureBlockParents(schema, kept, []))
}

/**
 * The next `_meta.removed_pages` after the operator turns `base` into `next`:
 * pages that disappeared are added, pages present again are released. A page
 * whose URL changed but whose title survives is a rename, not a removal.
 */
export function nextRemovedPages(prev: string[] | undefined, base: SitemapPage[], next: SitemapPage[]): string[] {
  const nextKeys = new Set(next.map((p) => sitemapKey(p.url)))
  const baseKeys = new Set(base.map((p) => sitemapKey(p.url)))
  // Only a page at a NEW url can be the renamed version of a vanished one.
  const nextTitles = new Set(
    next.filter((p) => !baseKeys.has(sitemapKey(p.url))).map((p) => (p.title ?? '').trim().toLowerCase()),
  )
  const out = new Map<string, string>()
  for (const u of prev ?? []) if (typeof u === 'string' && u.trim()) out.set(sitemapKey(u), sitemapKey(u))
  for (const p of base) {
    const k = sitemapKey(p.url)
    if (nextKeys.has(k) || nextTitles.has((p.title ?? '').trim().toLowerCase())) continue
    out.set(k, k)
  }
  for (const k of nextKeys) out.delete(k)
  return [...out.values()]
}
