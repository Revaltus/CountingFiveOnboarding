// Pure merge of a captured team directory into schema.team. Old-site facts
// (photo, bio link, bio snapshot, page order) are refreshed on every capture;
// everything the operator or the AI already wrote (name, bio, keep/remove
// decision, certifications) is left alone. New people are appended.
import type { DirectiveSnapshot, SessionSchema } from '@/types/session-schema'
import { slugify } from '@/lib/content/sitemap-utils'
import { normalizePersonName, type DirectoryCard } from './extract-directory'

export type TeamMember = NonNullable<SessionSchema['team']>[number]

export interface CapturedCard extends DirectoryCard {
  snapshot: DirectiveSnapshot | null
}

export function mergeDirectoryIntoTeam(
  team: ReadonlyArray<TeamMember | null | undefined>,
  cards: CapturedCard[],
): { team: TeamMember[]; added: number } {
  const next: TeamMember[] = team.filter((m): m is TeamMember => !!m && typeof m === 'object').map((m) => ({ ...m }))
  const byKey = new Map<string, TeamMember>()
  for (const m of next) {
    const key = typeof m.name === 'string' ? normalizePersonName(m.name) : ''
    if (key && !byKey.has(key)) byKey.set(key, m)
  }
  let added = 0
  // Whoever isn't on the team page this time is no longer listed there.
  if (cards.length) for (const m of next) delete m.siteOrder
  for (const card of cards) {
    const key = normalizePersonName(card.name)
    if (!key) continue
    let member = byKey.get(key)
    if (!member) {
      member = { name: card.name, title: card.title, certifications: card.credentials, bio: '', specializations: [] }
      next.push(member)
      byKey.set(key, member)
      added++
    }
    if (!member.title?.trim() && card.title) member.title = card.title
    if (!member.certifications?.length && card.credentials.length) member.certifications = card.credentials
    member.siteOrder = card.order
    if (card.photoUrl) member.photoUrl = card.photoUrl
    else delete member.photoUrl
    if (card.bioUrl) member.bioUrl = card.bioUrl
    else delete member.bioUrl
    if (card.snapshot) member.bioSnapshot = card.snapshot
    else if (!card.bioUrl && !card.inlineBio) delete member.bioSnapshot
  }
  return { team: assignTeamSlugs(next), added }
}

/** Gives every named member a unique bio-page slug, keeping slugs already
 * assigned (so a published bio URL never moves on a re-capture). Pure. */
function lastSegment(url: string): string {
  try {
    const seg = new URL(url).pathname.replace(/\/+$/, '').split('/').pop() ?? ''
    return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(seg) ? seg : ''
  } catch {
    return ''
  }
}

export function assignTeamSlugs(team: TeamMember[]): TeamMember[] {
  const taken = new Set<string>()
  const out = team.map((m) => ({ ...m }))
  for (const m of out) {
    if (m.slug && !taken.has(m.slug)) taken.add(m.slug)
    else delete m.slug
  }
  for (const m of out) {
    if (m.slug || typeof m.name !== 'string' || !m.name.trim()) continue
    // Keep the old bio page's address when there is one, so the new page sits
    // where the old one did (and matches a page already carried over).
    const oldSeg = m.bioUrl ? lastSegment(m.bioUrl) : ''
    const base = oldSeg || slugify(m.name.split(',')[0]) || 'team-member'
    let slug = base
    for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`
    taken.add(slug)
    m.slug = slug
  }
  return out
}
