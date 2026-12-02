import { unquoteScalar } from '@/lib/editor/page-images'
import {
  isScheduled,
  isValidPostDate,
  templateSupportsScheduling,
  todayInSiteTz,
} from '@/lib/content/post-dates'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-03-05" -> "Mar 5, 2026". Caller guarantees a valid YYYY-MM-DD. */
export function formatPostDate(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

/** Strip double or single quotes from a stored frontmatter scalar. */
function bareDateScalar(raw: string): string {
  const t = raw.trim()
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).trim()
  return unquoteScalar(t).trim()
}

/** An empty picker removes the key (a blank `date:` parses as null and the template drops the post). */
export function postDateEdit(picked: string): { action: 'set'; value: string } | { action: 'remove' } {
  return picked ? { action: 'set', value: picked } : { action: 'remove' }
}

export interface PostDateFieldState {
  /** Bare YYYY-MM-DD for the date input, or '' when the stored value isn't a valid day. */
  inputValue: string
  /** Raw stored value to show as a helper when it can't populate the picker. */
  legacyRaw: string | null
  /** Max for the picker (today) when the template can't hide future posts. */
  max: string | undefined
  showFutureHelper: boolean
  scheduledNote: string | null
}

export function postDateFieldState(
  rawValue: string,
  templateVersion: string | null,
  today: string = todayInSiteTz(),
): PostDateFieldState {
  const bare = bareDateScalar(rawValue)
  const valid = isValidPostDate(bare)
  const supports = templateSupportsScheduling(templateVersion)
  return {
    inputValue: valid ? bare : '',
    legacyRaw: bare && !valid ? bare : null,
    max: supports ? undefined : today,
    showFutureHelper: !supports,
    scheduledNote: isScheduled(bare, today)
      ? `Scheduled — goes live ${formatPostDate(bare)} (Eastern). Publishing now ships it hidden.`
      : null,
  }
}
