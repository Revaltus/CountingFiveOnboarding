// Proposes the rebuild sitemap an admin reviews at the content Sitemap phase.
// Two layers: a deterministic skeleton (existing pages as updates + templated
// niche/service pages with a parent hierarchy) and an AI enrichment pass that
// reconciles them into a differentiated, hierarchical sitemap. The skeleton is
// also the fallback when the AI call fails, so the proposal never regresses to
// the old update-only flat list.
import { buildFirmContext } from './brand-voice'
import { partitionNiches, partitionServices, partitionSubCategories, resolveBlockParent } from './page-treatment'
import { generateMbpJson } from '@/lib/mbp/generate-json'
import { OUTLINE_PROVIDER_OPTIONS } from './generation-tuning'
import { slugify } from './sitemap-utils'
import { toSitePath } from './url-path'
import type { SessionSchema } from '@/types/session-schema'
import type { AuditResult } from '@/types/audit-result'
import type { TokenContext } from './token-pricing'
import { objArr } from './schema-coerce'
import { applyDirectivesToSitemap } from './directive-sitemap'
import { applyTeamPagesToSitemap } from './team-pages'
import { normalizeSitemapHierarchy } from './sitemap-hierarchy'

type ProposedSitemap = NonNullable<SessionSchema['proposed_sitemap']>
type ProposedPage = ProposedSitemap[number]

const MAX_PAGES = 60
// Canonical key for deduping sitemap URLs (shared with the confirm endpoint):
// trims, drops trailing slashes, lowercases. "/" and "" collapse to the same key.
export const normUrl = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase()

// Local-SEO caps. Geo landing pages help local intent but thin/duplicate geo
// pages are penalized as doorway pages, so we cap deterministically: at most
// LOCAL_HUB_CAP per-city location hubs, and (top LOCAL_SERVICE_CAP services) ×
// (up to LOCAL_AREA_CAP primary areas) service×geo pages. When serviceAreas
// carry `primary` flags those areas are preferred before the cap is applied.
const LOCAL_HUB_CAP = 6
const LOCAL_SERVICE_CAP = 3
const LOCAL_AREA_CAP = 4

type ServiceArea = NonNullable<
  NonNullable<SessionSchema['business']>['serviceAreas']
>[number]

// City label like "Nashua, NH" (or just the city when no state is set).
const areaLabel = (a: ServiceArea): string =>
  a.state?.trim() ? `${a.city.trim()}, ${a.state.trim()}` : a.city.trim()

// Order areas so `primary: true` ones come first, preserving input order within
// each group (stable), then truncate to `cap`.
function rankAreas(areas: ServiceArea[], cap: number): ServiceArea[] {
  const primary = areas.filter(a => a.primary)
  const rest = areas.filter(a => !a.primary)
  return [...primary, ...rest].slice(0, cap)
}

// ── Deterministic skeleton ───────────────────────────────────────────────────
export function buildSkeletonProposal(
  schema: SessionSchema,
  auditResult: AuditResult | null = null
): ProposedSitemap {
  const out: ProposedSitemap = []
  const seen = new Set<string>()
  const push = (p: ProposedPage) => {
    const key = normUrl(p.url)
    if (!p.url?.trim() || seen.has(key)) return
    seen.add(key)
    out.push(p)
  }

  // Existing live pages → updates. Prefer the planned current_sitemap; fall back
  // to the raw audit crawl when a session wasn't seeded from current_sitemap.
  // Normalize existing-page URLs to clean root-relative paths before they reach
  // the AI enrichment pass. Absolute URLs (from the crawl) make the model emit a
  // mangled pseudo-path (/https-//host.../page) that breaks the client build.
  const kept = (schema.current_sitemap ?? []).filter(c => c.action === 'keep' && c.live)
  for (const c of kept) {
    const url = toSitePath(c.url) ?? c.url
    push({ url, title: c.title || url, status: 'update' })
  }
  if (!kept.length && auditResult?.page_analysis_summary) {
    for (const p of auditResult.page_analysis_summary) {
      if (p.status_code !== 200) continue
      const url = toSitePath(p.url) ?? p.url
      push({ url, title: p.title || url, status: 'update' })
    }
  }

  // Templated differentiating pages from the firm's niches + services. Only
  // PAGE-treatment items get their own URL; 'block' items are folded into a
  // parent page's outline downstream (page-intent). The hub page is created when
  // there is EITHER a page item OR a block item in the category, so an all-block
  // category still has a hub for its sections to render on.
  const { pageNiches, blockNiches } = partitionNiches(schema)
  const niches = pageNiches.filter(n => n.name?.trim())
  if (niches.length || blockNiches.some(n => n.name?.trim())) {
    push({ url: '/industries', title: 'Industries we serve', status: 'new', parent: '/' })
    for (const n of niches) {
      const nicheUrl = `/industries/${slugify(n.name)}`
      push({
        url: nicheUrl,
        title: n.name,
        status: 'new',
        parent: '/industries',
        notes: n.valueProp || n.description || undefined,
      })
      // Promoted sub-services (pageTreatment 'page') get their own page nested
      // under the niche; block/legacy sub-services stay sections on the niche page.
      for (const sub of partitionSubCategories(n).pageSubs) {
        if (!sub.name?.trim()) continue
        push({
          url: `${nicheUrl}/${slugify(sub.name)}`,
          title: sub.name,
          status: 'new',
          parent: nicheUrl,
          notes: sub.notes || undefined,
        })
      }
    }
  }
  const { pageServices, blockServices } = partitionServices(schema)
  const services = pageServices.filter(s => s.name?.trim())
  if (services.length || blockServices.some(s => s.name?.trim())) {
    push({ url: '/services', title: 'Services', status: 'new', parent: '/' })
    for (const s of services) {
      push({
        url: `/services/${slugify(s.name)}`,
        title: s.name,
        status: 'new',
        parent: '/services',
        notes: s.description || undefined,
      })
    }
  }

  // Local-SEO pages. Only when the firm has structured service areas.
  const serviceAreas = objArr<ServiceArea>(schema.business?.serviceAreas).filter(a => a.city?.trim())
  if (serviceAreas.length) {
    // Cities that already have a physical-location page must not get a duplicate
    // hub (the location's own /locations/<slug> page already covers them).
    const existingCitySlugs = new Set(
      (schema.locations ?? [])
        .map(l => l.city?.trim())
        .filter((c): c is string => !!c)
        .map(slugify),
    )

    // Location hubs: one /locations/<city-slug> per unique service-area city,
    // capped. Using /locations/<slug> means any city that coincides with a real
    // office is bound to its LocalBusiness node by json-ld-builder for free.
    const hubSlugs = new Set<string>()
    const seenAreaSlugs = new Set<string>()
    const uniqueAreas = serviceAreas.filter(a => {
      const s = slugify(a.city)
      if (!s || seenAreaSlugs.has(s)) return false
      seenAreaSlugs.add(s)
      return true
    })
    const hubAreas = rankAreas(
      uniqueAreas.filter(a => !existingCitySlugs.has(slugify(a.city))),
      LOCAL_HUB_CAP,
    )

    if (hubAreas.length) {
      push({ url: '/locations', title: 'Locations we serve', status: 'new', parent: '/' })
      for (const a of hubAreas) {
        const citySlug = slugify(a.city)
        hubSlugs.add(citySlug)
        push({
          url: `/locations/${citySlug}`,
          title: `${a.city.trim()} CPA`,
          status: 'new',
          parent: '/locations',
          notes: `Accounting in ${areaLabel(a)}.`,
        })
      }
    }

    // Service×geo pages: top services × primary areas that HAVE a hub (never a
    // service×geo for a city without a location hub). Capped on both axes.
    const geoServices = services.slice(0, LOCAL_SERVICE_CAP)
    const geoAreas = rankAreas(
      uniqueAreas.filter(a => hubSlugs.has(slugify(a.city))),
      LOCAL_AREA_CAP,
    )
    for (const s of geoServices) {
      const serviceSlug = slugify(s.name)
      for (const a of geoAreas) {
        push({
          url: `/services/${serviceSlug}-${slugify(a.city)}`,
          title: `${s.name} in ${areaLabel(a)}`,
          status: 'new',
          parent: `/services/${serviceSlug}`,
          notes: `${s.name} for businesses in ${areaLabel(a)}.`,
        })
      }
    }
  }

  return out.slice(0, MAX_PAGES)
}

// ── Validation (defensive coercion of the AI's JSON) ─────────────────────────
function validateProposal(parsed: unknown): ProposedSitemap | null {
  if (!Array.isArray(parsed)) return null
  const out: ProposedSitemap = []
  const seen = new Set<string>()
  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const url = typeof r.url === 'string' ? r.url.trim() : ''
    const title = typeof r.title === 'string' ? r.title.trim() : ''
    if (!url || !title) continue
    const key = normUrl(url)
    if (seen.has(key)) continue
    seen.add(key)
    const status: ProposedPage['status'] =
      r.status === 'new' || r.status === 'existing' ? r.status : 'update'
    const parent =
      typeof r.parent === 'string' && r.parent.trim() ? r.parent.trim() : undefined
    const notes =
      typeof r.notes === 'string' && r.notes.trim() ? r.notes.trim() : undefined
    out.push({ url, title, status, ...(parent ? { parent } : {}), ...(notes ? { notes } : {}) })
    if (out.length >= MAX_PAGES) break
  }
  return out.length ? out : null
}

// ── AI enrichment ────────────────────────────────────────────────────────────
function buildPrompt(schema: SessionSchema, skeleton: ProposedSitemap): string {
  // Page-treatment split: only own-page items are offered to the model as page
  // candidates; block items are listed separately as "fold into a parent page,
  // do NOT give them their own URL."
  const { pageNiches, blockNiches } = partitionNiches(schema)
  const { pageServices, blockServices } = partitionServices(schema)
  const niches = pageNiches
    .filter(n => n.name?.trim())
    .map(n => `- ${n.name}: ${n.valueProp || n.painPoints || n.description || ''}`.trim())
    .join('\n')
  const services = pageServices
    .filter(s => s.name?.trim())
    .map(s => `- ${s.name}: ${s.description || ''}`.trim())
    .join('\n')
  const blockItems = [...blockNiches, ...blockServices]
    .filter(i => i.name?.trim())
    .map(i => `- ${i.name}`)
    .join('\n')
  const serviceAreas = objArr<ServiceArea>(schema.business?.serviceAreas)
    .filter(a => a.city?.trim())
    .map(a => `- ${areaLabel(a)}${a.primary ? ' (primary)' : ''}`)
    .join('\n')
  const cg = schema.content_gaps
  const gaps = cg
    ? [
        cg.nicheGaps?.length ? `Untapped niches (deserve their own pages): ${cg.nicheGaps.slice(0, 8).join('; ')}` : '',
        cg.teamExpertiseGaps?.length ? `Team expertise to leverage: ${cg.teamExpertiseGaps.slice(0, 8).join('; ')}` : '',
        cg.conversionGaps?.length ? `Conversion: ${cg.conversionGaps.slice(0, 6).join('; ')}` : '',
        cg.authorityGaps?.length ? `Authority: ${cg.authorityGaps.slice(0, 6).join('; ')}` : '',
      ].filter(Boolean).join('\n')
    : ''

  return `You are a website information architect for a CPA firm. Produce the rebuild SITEMAP for the new site as a hierarchical page list. Differentiate the firm with new niche/industry and service pages — do not just mirror the old site.

${buildFirmContext(schema)}

NICHES (each strong niche deserves its own landing page):
${niches || '(none specified)'}

SERVICES:
${services || '(none specified)'}

CONTENT-BLOCK ITEMS (the operator chose these as sections on a PARENT page — do NOT give them their own page/URL):
${blockItems || '(none)'}

SERVICE AREAS (local-SEO geography — the firm serves these cities):
${serviceAreas || '(none specified)'}

SITE AUDIT — CONTENT GAPS TO FILL WITH NEW PAGES:
${gaps || '(none)'}

STARTING POINT (existing pages to keep as updates + a templated skeleton — refine, merge duplicates, and extend this; keep each existing page's slug):
${JSON.stringify(skeleton, null, 2)}

OUTPUT FORMAT — JSON array only, no prose:
[
  { "url": "/services", "title": "Services", "status": "new", "parent": "/", "notes": "Optional one-line rationale (new pages only)." }
]

RULES:
- CONTENT SCOPE is absolute: NEVER propose a page (or nest one) for any industry, service, or topic listed under CONTENT SCOPE exclusions above — not even as an "update" to an existing page. If the live site already has such a page, drop it from the sitemap entirely.
- CONTENT-BLOCK ITEMS are absolute too: NEVER give any item listed under CONTENT-BLOCK ITEMS its own page or URL — the operator chose to cover it as a section within a parent page. Do not emit a page for it. But you MUST KEEP the /services and /industries hub pages from the skeleton whenever any CONTENT-BLOCK ITEMS exist — those sections render on the hub, so never drop a hub even if it looks childless.
- status: "update" for pages that already exist on the live site (keep their last URL segment — the slug); "new" for pages to create.
- Build a real hierarchy via "parent" (a parent page's url, or "/" for top-level). Group service pages under a /services hub and industry/niche pages under an /industries hub.
- A child page's URL is ALWAYS its parent's URL + "/" + its own slug (e.g. parent "/services" → "/services/tax-planning", never "/what-we-do/tax-planning"). An existing page that moves under a new parent keeps its slug; the old address is redirected automatically.
- Propose a dedicated NEW page for each meaningful niche and core service, INCLUDING the untapped niches and team-expertise areas listed above, plus pages that fill the conversion/authority gaps.
- HIGH-INTENT INTERSECTIONS: where a specific niche has a distinct, substantial need for a specific service (e.g. a service a niche buys differently than everyone else), propose a niche×service page for that pairing (e.g. "/industries/<niche>/<service>" or a "<service> for <niche>" page nested under the niche). Only for pairings with real differentiated demand — do NOT enumerate every niche×service combination, and never create a thin/duplicate page. A handful of the strongest pairings at most.
- LOCAL SEO: when service areas exist, KEEP the per-city location hubs (url "/locations/<city-slug>", parent "/locations") and the service×geo pages (url "/services/<service-slug>-<city-slug>", parent "/services/<service-slug>") from the skeleton. Do NOT invent extra geo pages beyond the skeleton's — thin/duplicate city pages are penalized as doorway pages. Never emit a service×geo page for a city that has no location hub.
- Every "new" page gets a one-line "notes" explaining why it differentiates the firm.
- URLs are lowercase slugs starting with "/". Titles are specific, benefit-driven, sentence case. No colons/parentheses/dashes in titles. No "Ultimate Guide", "Everything you need to know", "A Deep Dive", listicle titles.
- Keep the total under ${MAX_PAGES} pages. Return ONLY the JSON array.`
}

export async function proposeSitemap(
  schema: SessionSchema,
  auditResult: AuditResult | null = null,
  ctx?: Pick<TokenContext, 'sessionId' | 'contentJobId' | 'auditId'> & { timeoutMs?: number }
): Promise<ProposedSitemap> {
  const skeleton = buildSkeletonProposal(schema, auditResult)

  const enriched = await generateMbpJson<ProposedSitemap>(
    buildPrompt(schema, skeleton),
    validateProposal,
    6000,
    {
      task: 'content',
      stage: 'sitemap',
      sessionId: ctx?.sessionId,
      contentJobId: ctx?.contentJobId,
      auditId: ctx?.auditId,
    },
    { providerOptions: OUTLINE_PROVIDER_OPTIONS, timeoutMs: ctx?.timeoutMs },
  )

  // Fall back to the deterministic skeleton on any generation/parse failure so
  // the admin never sees an empty or update-only sitemap. Operator directives
  // (bring/merge/drop page) are re-applied last so the AI can't undo them.
  const proposal = ensureBlockParents(schema, enriched ? carryMovedFrom(enriched, skeleton) : skeleton, skeleton)
  const directed = applyDirectivesToSitemap({ ...schema, proposed_sitemap: proposal }).proposed_sitemap ?? proposal
  return normalizeSitemapHierarchy(applyTeamPagesToSitemap(schema, directed))
}

// The enrichment may already move an existing page under its new hub
// (/what-we-do/tax → /services/tax). Recover its old address from the skeleton
// — by unique slug — so the redirect builder still 301s it.
export function carryMovedFrom(enriched: ProposedSitemap, skeleton: ProposedSitemap): ProposedSitemap {
  const lastSeg = (u: string) => normUrl(toSitePath(u) ?? u).split('/').filter(Boolean).pop() ?? ''
  const enrichedKeys = new Set(enriched.map(p => normUrl(toSitePath(p.url) ?? p.url)))
  const orphansBySlug = new Map<string, string[]>()
  for (const p of skeleton) {
    if (p.status !== 'update') continue
    const url = toSitePath(p.url) ?? p.url
    if (enrichedKeys.has(normUrl(url))) continue
    const seg = lastSeg(url)
    if (seg) orphansBySlug.set(seg, [...(orphansBySlug.get(seg) ?? []), url])
  }
  return enriched.map(p => {
    if (p.movedFrom || (p.status !== 'update' && p.status !== 'existing')) return p
    const candidates = orphansBySlug.get(lastSeg(p.url)) ?? []
    return candidates.length === 1 ? { ...p, movedFrom: candidates[0] } : p
  })
}

// A content-block item renders as a section on its parent page and gets no URL of
// its own — so that parent page MUST exist in the final sitemap. AI enrichment can
// legitimately drop a childless hub (all-block category), which would strand those
// sections. Deterministically re-add any block-parent page the enrichment removed,
// reusing the skeleton's entry when present or synthesizing a minimal hub. Runs
// after enrichment so the guarantee holds regardless of what the model returns.
export function ensureBlockParents(
  schema: SessionSchema,
  sitemap: ProposedSitemap,
  skeleton: ProposedSitemap,
): ProposedSitemap {
  const required = new Map<string, string>() // normUrl -> raw url
  for (const s of partitionServices(schema).blockServices) {
    if (s.name?.trim()) { const u = resolveBlockParent(s, 'service'); required.set(normUrl(u), u) }
  }
  for (const n of partitionNiches(schema).blockNiches) {
    if (n.name?.trim()) { const u = resolveBlockParent(n, 'niche'); required.set(normUrl(u), u) }
  }
  if (!required.size) return sitemap

  const present = new Set(sitemap.map(p => normUrl(p.url)))
  const missing: ProposedPage[] = []
  for (const [key, rawUrl] of required) {
    if (present.has(key)) continue
    const fromSkeleton = skeleton.find(p => normUrl(p.url) === key)
    if (fromSkeleton) {
      missing.push(fromSkeleton)
    } else {
      const title = key === '/services' ? 'Services' : key === '/industries' ? 'Industries we serve' : rawUrl
      missing.push({ url: rawUrl, title, status: 'new', parent: '/' })
    }
  }
  if (!missing.length) return sitemap

  // The restored hubs are REQUIRED (block sections have nowhere else to render), so
  // they must survive the MAX_PAGES cap. Make room by dropping only NON-required
  // pages from the enriched tail — never a required parent, whether it's one we're
  // adding (missing) or one enrichment already kept near the tail. (A blind
  // slice/trim could cut a present required parent and re-strand its sections.)
  const requiredKeys = new Set(required.keys())
  const kept = [...sitemap]
  let overflow = kept.length + missing.length - MAX_PAGES
  for (let i = kept.length - 1; i >= 0 && overflow > 0; i--) {
    if (!requiredKeys.has(normUrl(kept[i].url))) {
      kept.splice(i, 1)
      overflow--
    }
  }
  return [...kept, ...missing]
}
