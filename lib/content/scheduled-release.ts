// Pure rule for the daily scheduled-post release (see scheduled-release-repo.ts).
import { isValidPostDate } from '@/lib/content/post-dates'
import type { LastmodFile } from '@/lib/content/lastmod-manifest'

export const RELEASE_WINDOW_DAYS = 7

function shiftDay(day: string, deltaDays: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

// A post is due when its day has arrived (inside the catch-up window, so a
// missed run is healed) and its lastmod stamp still predates that day, meaning
// the site was last built before the post became visible. Posts with no
// lastmod entry are legacy and never re-stamped.
export function findDuePosts(
  posts: { path: string; date: string }[],
  lastmod: LastmodFile,
  today: string,
  windowDays = RELEASE_WINDOW_DAYS
): string[] {
  const floor = shiftDay(today, -windowDays)
  const due: string[] = []
  for (const p of posts) {
    if (!isValidPostDate(p.date)) continue
    if (p.date > today || p.date <= floor) continue
    const entry = lastmod.files[p.path]
    if (!entry) continue
    if (entry.slice(0, 10) < p.date) due.push(p.path)
  }
  return due
}
