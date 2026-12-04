// The About page's staff gallery and each member's child bio page. Pure.
//
// - Every active member appears in the gallery (photo, name, title), in the
//   order they had on the old site. Only members with a captured bio get a
//   link, to `<about>/<slug>`.
// - Bio pages are verbatim pages (the snapshot of the member's old bio),
//   children of About, shown in About's side nav but not the header dropdown.
import type { SessionSchema } from '@/types/session-schema'
import { activeTeam } from './active-team'
import { normalizePersonName } from '@/lib/team-roster/person-name'
import { toSitePath } from './url-path'
import { serializeBlockComment } from '@/lib/editor/block-annotation'
import type { NavItem, NavJson } from '@/types/nav-json'
import { compareTemplateVersions, TEAM_GALLERY_SINCE } from './block-catalog'

type TeamMember = NonNullable<SessionSchema['team']>[number]
type ProposedSitemap = NonNullable<SessionSchema['proposed_sitemap']>


// Top-level About-page addresses, most preferred first.
const ABOUT_PATHS = [
  '/about',
  '/about-us',
  '/who-we-are',
  '/our-firm',
  '/the-firm',
  '/firm',
  '/our-team',
  '/team',
  '/meet-the-team',
  '/meet-our-team',
  '/our-people',
  '/people',
]

const norm = (u: string): string => (toSitePath(u) ?? u).replace(/\/+$/, '').toLowerCase() || '/'

/** The site's About page among `urls`, or null. */
export function resolveAboutUrl(urls: readonly string[]): string | null {
  const byKey = new Map(urls.map((u) => [norm(u), u]))
  for (const p of ABOUT_PATHS) {
    const hit = byKey.get(p)
    if (hit) return toSitePath(hit) ?? hit
  }
  return null
}

/** True when `pageUrl` is the site's About page. */
export function isAboutPage(pageUrl: string, urls: readonly string[]): boolean {
  const about = resolveAboutUrl(urls)
  return !!about && norm(about) === norm(pageUrl)
}

const bySiteOrder = (a: TeamMember, b: TeamMember): number =>
  (a.siteOrder ?? Number.MAX_SAFE_INTEGER) - (b.siteOrder ?? Number.MAX_SAFE_INTEGER)

// Richest record first when one person is stored under several spellings.
const richness = (m: TeamMember): number =>
  (m.bioSnapshot ? 4 : 0) + (m.photoUrl ? 2 : 0) + (m.siteOrder !== undefined ? 1 : 0)

/** Active members, one per person (name variants like "Stephen P. Pryor, CPA"
 * and "Stephen Pryor" collapse), old-site order first, stable for the rest. */
export function galleryMembers(schema: Pick<SessionSchema, 'team'>): TeamMember[] {
  const active = activeTeam(schema)
  // Once the old team page has been captured, the gallery is exactly the people
  // on it (they carry `siteOrder`) plus anyone a rep added by hand or whose bio
  // a rep locked word for word. Without a
  // capture (page not found), every active member is shown.
  const captured = active.some((m) => m.siteOrder !== undefined)
  const shown = captured ? active.filter((m) => m.siteOrder !== undefined || m.addedByOperator || m.bioVerbatim) : active
  const best = new Map<string, { m: TeamMember; i: number }>()
  shown.forEach((m, i) => {
    const key = normalizePersonName(m.name) || m.name
    const prev = best.get(key)
    if (!prev || richness(m) > richness(prev.m)) best.set(key, { m, i: prev ? Math.min(prev.i, i) : i })
  })
  return [...best.values()].sort((a, b) => bySiteOrder(a.m, b.m) || a.i - b.i).map(({ m }) => m)
}

/** Active members who get a bio page. */
export type BioSource = 'operator' | 'snapshot' | 'roster'

/** Where a member's bio page text comes from: a rep's word-for-word bio wins,
 * then the bio captured from the old site, then any bio text on file. */
export function bioSourceFor(m: TeamMember): BioSource | null {
  const text = typeof m.bio === 'string' && m.bio.trim().length > 0
  if (m.bioVerbatim && text) return 'operator'
  if (m.bioSnapshot?.path) return 'snapshot'
  return text ? 'roster' : null
}

/** The bio page body when it comes from the member's `bio` text (not a snapshot). */
export function bioMarkdownFor(m: TeamMember): string | null {
  const source = bioSourceFor(m)
  return source === 'operator' || source === 'roster' ? m.bio.trim() : null
}

export function bioMembers(schema: Pick<SessionSchema, 'team'>): TeamMember[] {
  return galleryMembers(schema).filter((m) => !!m.slug && bioSourceFor(m) !== null)
}

const parentOf = (url: string): string => {
  const segs = norm(url).split('/').filter(Boolean)
  return segs.length > 1 ? `/${segs.slice(0, -1).join('/')}` : '/'
}
const lastSeg = (url: string): string => norm(url).split('/').filter(Boolean).pop() ?? ''

/** The member whose bio page is at `pageUrl` (a child of an About page whose
 * last segment is the member's slug), or null. */
export function bioMemberForPage(schema: Pick<SessionSchema, 'team'>, pageUrl: string): TeamMember | null {
  if (!resolveAboutUrl([parentOf(pageUrl)])) return null
  const seg = lastSeg(pageUrl)
  return bioMembers(schema).find((m) => m.slug === seg || `${m.slug}-bio` === seg) ?? null
}

/** A bio page's body when it comes from the member's bio text, else null. */
export function bioPageMarkdown(schema: Pick<SessionSchema, 'team'>, pageUrl: string): string | null {
  const m = bioMemberForPage(schema, pageUrl)
  return m ? bioMarkdownFor(m) : null
}

/** Bio-page URLs present in a sitemap (for nav: side-nav only). */
export function bioPageUrls(schema: Pick<SessionSchema, 'team'>, urls: readonly string[]): Set<string> {
  return new Set(urls.filter((u) => !!bioMemberForPage(schema, u)))
}

/**
 * Adds an About page when the sitemap has none, and one child page per member
 * with a bio. Old-site bio pages are replaced by the new child (301'd through
 * `movedFrom`). A full recompute: earlier team pages are stripped first, so
 * re-running is a no-op and a member removed in review loses their page.
 */
export function applyTeamPagesToSitemap(
  schema: Pick<SessionSchema, 'team'>,
  proposed: ProposedSitemap,
): ProposedSitemap {
  let out: ProposedSitemap = proposed.filter((p) => !p.teamMember).map((p) => ({ ...p }))
  const gallery = galleryMembers(schema)
  if (!gallery.length) return out

  let aboutUrl = resolveAboutUrl(out.map((p) => p.url))
  if (!aboutUrl) {
    aboutUrl = '/about'
    out.push({ url: aboutUrl, title: 'About', status: 'new', parent: '/' })
  }

  // An old bio page leaves the sitemap only when its member gets a new child
  // page (301'd via movedFrom) or was removed in review (they left the firm).
  // A member whose bio couldn't be captured keeps their old page.
  const replaced = new Set(bioMembers(schema).map((m) => m.name))
  const oldBioPaths = new Map<string, string>()
  for (const m of Array.isArray(schema.team) ? schema.team : []) {
    const path = m?.bioUrl ? toSitePath(m.bioUrl) : undefined
    if (path && m && (replaced.has(m.name) || m.teamDecision === 'remove')) oldBioPaths.set(norm(path), m.name)
  }
  const oldPathOf = new Map<string, string>()
  out = out.filter((p) => {
    const key = norm(p.url)
    const owner = oldBioPaths.get(key)
    if (!owner || p.directiveId || key === norm(aboutUrl!)) return true
    oldPathOf.set(owner, toSitePath(p.url) ?? p.url)
    return false
  })

  const taken = new Set(out.map((p) => norm(p.url)))
  for (const m of bioMembers(schema)) {
    let url = `${aboutUrl === '/' ? '' : aboutUrl}/${m.slug}`
    if (taken.has(norm(url))) url = `${url}-bio`
    if (taken.has(norm(url))) continue
    taken.add(norm(url))
    const oldPath = oldPathOf.get(m.name) ?? (m.bioUrl ? toSitePath(m.bioUrl) : undefined)
    const same = !!oldPath && norm(oldPath) === norm(url)
    out.push({
      url,
      title: m.name,
      status: same ? 'update' : 'new',
      parent: aboutUrl,
      mode: 'verbatim',
      teamMember: m.slug,
      ...(oldPath && !same ? { movedFrom: oldPath } : {}),
    })
  }
  return out
}

const SHORT_CREDENTIAL_RE = /^[A-Z][A-Za-z.]{1,7}$/

/** The About page's `team-grid | variant: gallery` section, or null when the
 * team is too small for a grid (the template needs two people). */
export function buildTeamGallerySection(
  schema: Pick<SessionSchema, 'team'>,
  sitemapUrls: readonly string[],
  templateVersion?: string | null,
): string | null {
  // Templates before the gallery release read `link:` lines as text: give them
  // a plain grid with no links. null = a repo with no template marker (the
  // baseline, like the annotation validator); undefined = no repo yet (a new
  // site, built from the current template).
  const legacy =
    templateVersion === null ||
    (templateVersion !== undefined && compareTemplateVersions(templateVersion, TEAM_GALLERY_SINCE) < 0)
  const members = galleryMembers(schema)
  if (members.length < 2) return null
  const aboutUrl = resolveAboutUrl(sitemapUrls)
  const present = new Set(sitemapUrls.map(norm))
  const items = members.map((m) => {
    const [base, ...nameCreds] = m.name.split(',').map((p) => p.trim())
    const creds = [...new Set([...nameCreds, ...(m.certifications ?? []).map((c) => c.trim())])].filter((c) =>
      SHORT_CREDENTIAL_RE.test(c),
    )
    const lines = [`### ${[base, ...creds].join(', ')}`]
    const bioUrl = aboutUrl && m.slug && bioSourceFor(m) ? `${aboutUrl === '/' ? '' : aboutUrl}/${m.slug}` : null
    const link = bioUrl && (present.has(norm(bioUrl)) || present.has(norm(`${bioUrl}-bio`)))
      ? (present.has(norm(bioUrl)) ? bioUrl : `${bioUrl}-bio`)
      : null
    if (link && !legacy) lines.push(`link: ${link}`)
    if (m.title?.trim()) lines.push(m.title.trim().replace(/[.!?]+$/, ''))
    return lines.join('\n')
  })
  const annotation = serializeBlockComment({ blockId: 'team-grid', ...(legacy ? {} : { variant: 'gallery' }) })
  return `${annotation}\n## Meet our team\n\n${items.join('\n\n')}`
}

/** Puts the gallery on the About page: replaces every team-grid section the
 * writer produced (the first becomes the gallery), else inserts it before a
 * closing CTA / form section, else appends it. Pure. */
export function applyTeamGallery(content: string, gallery: string): string {
  const parts = content.split(/(?=<!-- block:)/g)
  let placed = false
  const kept: string[] = []
  for (const part of parts) {
    if (/^<!-- block: team-grid\b/.test(part)) {
      if (!placed) {
        kept.push(`${gallery}\n\n`)
        placed = true
      }
      continue
    }
    kept.push(part)
  }
  if (placed) return kept.join('').trimEnd()
  const last = kept.length - 1
  if (last > 0 && /^<!-- block: (cta-banner|form)\b/.test(kept[last])) {
    return [...kept.slice(0, last), `${gallery}\n\n`, kept[last]].join('').trimEnd()
  }
  return `${content.trimEnd()}\n\n${gallery}`
}

/**
 * Bio pages sit under About in the nav as side-nav-only children: flags any
 * bio page already in the tree and adds missing ones under the About item
 * (a curated nav never lists them). Pure.
 */
export function withTeamBioNav(nav: NavJson, bios: ReadonlyArray<{ url: string; label: string }>): NavJson {
  if (!bios.length) return nav
  const bioKeys = new Set(bios.map((b) => norm(b.url)))
  const mark = (item: NavItem): NavItem => ({
    ...item,
    ...(bioKeys.has(norm(item.url)) ? { sideNavOnly: true } : {}),
    ...(item.children ? { children: item.children.map(mark) } : {}),
  })
  const primary = nav.primary.map(mark)
  // About may sit at the top level or under another item (e.g. "Firm" → "About").
  const all: NavItem[] = []
  const walk = (items: NavItem[]) => items.forEach((i) => (all.push(i), i.children && walk(i.children)))
  walk(primary)
  const aboutUrl = resolveAboutUrl(all.map((i) => i.url))
  const about = aboutUrl ? all.find((i) => norm(i.url) === norm(aboutUrl)) : undefined
  if (about) {
    const present = new Set(all.map((i) => norm(i.url)))
    const missing = bios.filter((b) => !present.has(norm(b.url)))
    if (missing.length) {
      about.children = [...(about.children ?? []), ...missing.map((b) => ({ label: b.label, url: b.url, sideNavOnly: true }))]
    }
  }
  return { ...nav, primary }
}
