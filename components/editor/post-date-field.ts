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
  const bare = unquoteScalar(rawValue).trim()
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
