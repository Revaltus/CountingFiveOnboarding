// Pure rule for the daily scheduled-post release (see scheduled-release-repo.ts).
import { isValidPostDate, todayInSiteTz } from '@/lib/content/post-dates'
import type { LastmodFile } from '@/lib/content/lastmod-manifest'

export const RELEASE_WINDOW_DAYS = 7

function shiftDay(day: string, deltaDays: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

// A post is due when its day has arrived (inside the catch-up window, so a
// missed run is healed) and its lastmod stamp still predates that day, meaning
// the site was last built before the post became visible. A post with no
// lastmod entry is due too (the window bounds it), so a failed non-fatal
// stamp at publish time never strands a post.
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
    if (!entry) {
      due.push(p.path)
      continue
    }
    const stamp = new Date(entry)
    if (Number.isNaN(stamp.getTime())) continue
    // Compare in site time: a stamp at 21:00 ET the evening before is already
    // the next UTC day, but that build still hid the post.
    if (todayInSiteTz(stamp) < p.date) due.push(p.path)
  }
  return due
}
