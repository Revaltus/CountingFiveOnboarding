// Validation for the Audit Review payload, shared by the submit route and the
// in-progress draft autosave. Never trusts client shapes.
import type { NicheTreatment } from '@/lib/agent/niche-review'
import type { SubCategoryTreatment } from '@/lib/agent/subcategory-review'
import type { GeoAreaInput, GeoScope } from '@/lib/agent/geo-review'
import type { TeamAddition } from '@/lib/agent/team-review'
import type { AuditReviewDraft, OperatorDirective } from '@/types/session-schema'
import { MAX_DIRECTIVES, coerceDirective } from '@/lib/onboarding/directives'

export const MAX_NOTES = 20000

type TreatmentInput = {
  name?: unknown
  pageTreatment?: unknown
  parent?: unknown
  origin?: unknown
}
type SubTreatmentInput = TreatmentInput & { niche?: unknown }

export interface AuditReviewBody {
  callNotes?: unknown
  niches?: unknown
  services?: unknown
  subcategories?: unknown
  geo?: unknown
  team?: unknown
  directives?: unknown
}

// Caps keep an autosaved draft from bloating schema_data.
const MAX_ITEMS = 300
const MAX_TEXT = 300
const str = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : '')
const capped = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS) : [])
const isTreatment = (v: unknown): v is 'page' | 'block' | 'exclude' =>
  v === 'page' || v === 'block' || v === 'exclude'
const asOrigin = (v: unknown): 'site' | 'audit' | undefined =>
  v === 'site' || v === 'audit' ? v : undefined

export function coerceTreatments(raw: unknown): NicheTreatment[] {
  if (!Array.isArray(raw)) return []
  const out: NicheTreatment[] = []
  for (const r of capped(raw) as TreatmentInput[]) {
    const name = str(r?.name)
    if (!name || !isTreatment(r?.pageTreatment)) continue
    out.push({
      name,
      pageTreatment: r.pageTreatment,
      ...(str(r.parent) ? { parent: str(r.parent) } : {}),
      ...(asOrigin(r.origin) ? { origin: asOrigin(r.origin) } : {}),
    })
  }
  return out
}

export function coerceSubTreatments(raw: unknown): SubCategoryTreatment[] {
  if (!Array.isArray(raw)) return []
  const out: SubCategoryTreatment[] = []
  for (const r of capped(raw) as SubTreatmentInput[]) {
    const niche = str(r?.niche)
    const name = str(r?.name)
    if (!niche || !name || !isTreatment(r?.pageTreatment)) continue
    out.push({
      niche,
      name,
      pageTreatment: r.pageTreatment,
      ...(str(r.parent) ? { parent: str(r.parent) } : {}),
      ...(asOrigin(r.origin) ? { origin: asOrigin(r.origin) } : {}),
    })
  }
  return out
}

export function coerceGeo(raw: unknown): { scope: GeoScope; areas: GeoAreaInput[] } | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as { scope?: unknown; areas?: unknown }
  const scope = r.scope
  if (scope !== 'local' && scope !== 'regional' && scope !== 'national') return null
  const areas: GeoAreaInput[] = Array.isArray(r.areas)
    ? (capped(r.areas) as Record<string, unknown>[]).flatMap((a) => {
        const city = str(a?.city)
        if (!city) return []
        return [{
          city,
          ...(str(a?.county) ? { county: str(a.county) } : {}),
          ...(str(a?.state) ? { state: str(a.state) } : {}),
          ...(a?.primary === true ? { primary: true } : {}),
        }]
      })
    : []
  return { scope, areas }
}

export function coerceTeam(raw: unknown): { keep: string[]; remove: string[]; add: TeamAddition[] } {
  if (!raw || typeof raw !== 'object') return { keep: [], remove: [], add: [] }
  const r = raw as { keep?: unknown; remove?: unknown; add?: unknown }
  const strArr = (v: unknown): string[] =>
    capped(v).map(str).filter(Boolean)
  const add: TeamAddition[] = Array.isArray(r.add)
    ? (capped(r.add) as Record<string, unknown>[]).flatMap((m) => {
        const name = str(m?.name)
        return name ? [{ name, ...(str(m?.title) ? { title: str(m.title) } : {}) }] : []
      })
    : []
  return { keep: strArr(r.keep), remove: strArr(r.remove), add }
}

export function coerceDirectives(raw: unknown, sessionId: string): OperatorDirective[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: OperatorDirective[] = []
  for (const r of raw.slice(0, MAX_DIRECTIVES)) {
    const d = coerceDirective(r, sessionId)
    if (!d || seen.has(d.id)) continue
    seen.add(d.id)
    out.push(d)
  }
  return out
}

/** The operator's unsubmitted Audit Review decisions (`_meta.audit_review_draft`). */
export function coerceAuditReviewDraft(body: AuditReviewBody, sessionId: string, now: string): AuditReviewDraft {
  return {
    savedAt: now,
    niches: coerceTreatments(body.niches),
    services: coerceTreatments(body.services),
    subcategories: coerceSubTreatments(body.subcategories),
    geo: coerceGeo(body.geo),
    team: body.team === undefined ? null : coerceTeam(body.team),
    callNotes: typeof body.callNotes === 'string' ? body.callNotes.slice(0, MAX_NOTES) : null,
    directives: coerceDirectives(body.directives, sessionId),
  }
}
