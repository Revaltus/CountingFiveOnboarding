import type { SessionSchema } from '@/types/session-schema'
import type { GapItem } from '@/types/gap-item'
import { syncReviewExclusions } from './review-exclusions'
import { defaultMeta } from '@/lib/session/default-meta'

// A per-service page-vs-block decision + audit source from the Audit Review step.
// Mirrors NicheTreatment: 'exclude' folds into the drop set; 'page'/'block' are
// stamped onto the kept service; `parent` records the block attachment; `origin`
// records the two-batch source.
export type ServiceTreatment = {
  name: string
  pageTreatment: 'page' | 'block' | 'exclude'
  parent?: string
  origin?: 'site' | 'audit'
}

// The operator's service keep/drop review. `drop` = detected-service names to
// mark dropped; `add` = new service names to append. `keep` is informational
// (the card sends it for completeness); status is derived from `drop` (+ any
// 'exclude' treatments) so they can never disagree. `treatments` is the richer
// Audit Review payload; the legacy in-chat card omits it. Mirrors NicheReviewInput.
export type ServiceReviewInput = {
  keep?: string[]
  drop?: string[]
  add?: string[]
  treatments?: ServiceTreatment[]
}

const norm = (s: string): string => s.trim().toLowerCase()

// Pure transform: apply a service review to the schema + gap list. Does NOT mutate
// its inputs. Marks each existing service kept/dropped, appends net-new services,
// mirrors dropped names into business.contentExclusions (belt-and-suspenders on
// top of the activeServices status filter), prunes the dropped services' Phase-4
// gaps, and records the decision in _meta.services_review. Idempotent: status is
// membership-based and adds/exclusions dedup, so re-applying the same review is a
// no-op beyond a refreshed timestamp. Sibling of applyNicheReview.
export function applyServiceReview(
  schema: SessionSchema,
  gaps: GapItem[],
  input: ServiceReviewInput,
  reviewedAt: string,
  reviewedBy?: string,
): { schema: SessionSchema; gaps: GapItem[] } {
  const next = structuredClone(schema)
  const treatmentMap = new Map((input.treatments ?? []).map((t) => [norm(t.name), t]))
  const dropSet = new Set((input.drop ?? []).map(norm).filter(Boolean))
  const keepSet = new Set((input.keep ?? []).map(norm).filter(Boolean))
  for (const t of input.treatments ?? []) {
    if (t.pageTreatment === 'exclude') dropSet.add(norm(t.name))
  }

  const services = Array.isArray(next.services) ? next.services : []
  next.services = services

  const droppedNames: string[] = []
  const droppedIndexes = new Set<number>()
  services.forEach((s, i) => {
    if (!s?.name) return
    const k = norm(s.name)
    const t = treatmentMap.get(k)
    if (t?.origin) s.origin = t.origin
    // An item the review doesn't mention (not dropped, not kept, no treatment)
    // keeps its existing decision — a partial resubmit must not silently re-keep
    // something dropped earlier. A never-reviewed item defaults to kept.
    const explicitKeep = keepSet.has(k) || (!!t && t.pageTreatment !== 'exclude')
    if (dropSet.has(k)) {
      s.status = 'dropped'
    } else if (explicitKeep || s.status !== 'dropped') {
      s.status = 'kept'
      // Stamp the page-vs-block decision on kept items. 'page' clears any prior
      // block parent; 'block' records the operator-picked parent.
      if (t && t.pageTreatment !== 'exclude') {
        s.pageTreatment = t.pageTreatment
        if (t.pageTreatment === 'block' && t.parent) s.parent = t.parent
        else delete s.parent
      }
    }
    if (s.status === 'dropped') {
      droppedNames.push(s.name)
      droppedIndexes.add(i)
    }
  })

  // Append net-new services the operator added, skipping any already present
  // (by name, case-insensitive) — a dropped service of the same name stays dropped.
  const present = new Set(services.map((s) => norm(s?.name ?? '')).filter(Boolean))
  const addedNames: string[] = []
  for (const raw of input.add ?? []) {
    const name = raw.trim()
    if (!name || present.has(norm(name))) continue
    const t = treatmentMap.get(norm(name))
    services.push({
      name, description: '', offerings: [], status: 'kept',
      ...(t?.origin ? { origin: t.origin } : {}),
      ...(t && t.pageTreatment !== 'exclude' ? { pageTreatment: t.pageTreatment } : {}),
      ...(t && t.pageTreatment === 'block' && t.parent ? { parent: t.parent } : {}),
    })
    present.add(norm(name))
    addedNames.push(name)
  }

  // Mirror dropped niche/service names into contentExclusions, recomputed from
  // the current statuses so a re-kept item's review-added exclusion is removed
  // (see syncReviewExclusions). The status filter is the primary mechanism.
  syncReviewExclusions(next)

  // Prune Phase-4 gaps belonging to a dropped service (services[i].*). Index stays
  // stable because dropped services remain in the array.
  const prunedGaps =
    droppedIndexes.size === 0
      ? gaps.map((g) => ({ ...g }))
      : gaps.filter((g) => {
          const m = /^services\[(\d+)\]/.exec(g.field)
          return !(m && droppedIndexes.has(Number(m[1])))
        })

  const keptNames = services.filter((s) => s?.status !== 'dropped' && s?.name).map((s) => s.name)

  next._meta = {
    ...(next._meta ?? defaultMeta()),
    services_review: {
      reviewedAt,
      kept: keptNames,
      dropped: droppedNames,
      added: addedNames,
      ...(reviewedBy ? { reviewedBy } : {}),
    },
  }

  return { schema: next, gaps: prunedGaps }
}
