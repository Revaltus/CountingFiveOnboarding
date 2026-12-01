import type { SessionSchema } from '@/types/session-schema'

/** A fresh `_meta` with its required fields at their defaults (new arrays each call). */
export function defaultMeta(): NonNullable<SessionSchema['_meta']> {
  return {
    phase3_completed_chunks: [],
    phase4_resolved_tiers: { tier1_done: false, tier2_done: false },
    phase4_flagged_for_followup: [],
    admin_overrides: {},
  }
}
