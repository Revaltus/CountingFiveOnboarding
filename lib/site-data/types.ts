// Typed shapes of site_analytics_snapshots.data per source (mig 089). Every
// list is size-capped at build time so the jsonb stays small.

export type SiteDataSource = 'gsc' | 'ga4' | 'bing'
export type ConnectionStatus = 'unchecked' | 'ok' | 'no_access' | 'not_found' | 'error'
export type BaselineStatus = 'none' | 'queued' | 'running' | 'done' | 'error'

/** A section that could not be read, and why. Never estimated (playbook rule 7). */
export interface UnavailableSection {
  section: string
  reason: string
}

export interface DateWindow {
  start: string // YYYY-MM-DD
  end: string
}

export interface SearchRow {
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export interface GscBaseline {
  property: string
  window: DateWindow
  totals: { clicks: number; impressions: number } | null
  daily: Array<{ date: string } & SearchRow>
  months: Array<{ month: string; pages: Array<{ page: string } & SearchRow> }>
  topQueries: Array<{ query: string } & SearchRow>
  pageQueries: Array<{ page: string; queries: Array<{ query: string } & SearchRow> }>
  brand: {
    terms: string[]
    clicks: number
    impressions: number
    /** Total minus brand — includes queries Google anonymizes. */
    otherClicks: number
    otherImpressions: number
  } | null
}

export interface TrafficRow {
  sessions: number
  engagedSessions: number
  keyEvents: number
}

export interface Ga4Baseline {
  propertyId: string
  window: DateWindow
  monthly: Array<{ month: string; users: number } & TrafficRow>
  sourceMedium: Array<{ sourceMedium: string } & TrafficRow>
  landingPages: Array<{ page: string; avgEngagementSeconds: number } & TrafficRow>
  ai: {
    regex: string
    byMonth: Array<{ month: string; source: string } & TrafficRow>
    landingPages: Array<{ source: string; page: string } & TrafficRow>
  }
  cities: Array<{ city: string; sessions: number }>
  devices: Array<{ device: string; sessions: number }>
}

export interface BingBaseline {
  siteUrl: string
  window: DateWindow
  totals: { clicks: number; impressions: number } | null
  daily: Array<{ date: string; clicks: number; impressions: number }>
  queries: Array<{ query: string; clicks: number; impressions: number; avgPosition: number }>
  pages: Array<{ page: string; clicks: number; impressions: number }>
}

export interface SourceSnapshot<T> {
  data: T
  window: DateWindow
  unavailable: UnavailableSection[]
}

// ---------------------------------------------------------------- monthly (mig 090)
// One full calendar month per source. Pre-launch months are the baseline.

/** GA4 events the template sends; inquiries are derived from these. */
export const INQUIRY_EVENTS = ['generate_lead', 'newsletter_signup', 'phone_click', 'email_click'] as const
export type InquiryEvent = (typeof INQUIRY_EVENTS)[number]
export type EventCounts = Record<InquiryEvent, number>

/** Inquiries = leads (minus newsletter sign-ups, which also fire generate_lead) + phone + email clicks. */
export function inquiriesOf(e: EventCounts): number {
  return Math.max(0, e.generate_lead - e.newsletter_signup) + e.phone_click + e.email_click
}

export interface GscMonth {
  property: string
  month: string // YYYY-MM
  totals: SearchRow
  /** Clicks/impressions on searches containing the firm's name; null when no brand terms. */
  brand: { terms: string[]; clicks: number; impressions: number } | null
  queries: Array<{ query: string } & SearchRow>
  pages: Array<{ page: string } & SearchRow>
}

export interface Ga4Month {
  propertyId: string
  month: string
  totals: { users: number; sessions: number; engagedSessions: number }
  events: EventCounts
  /** Per page path: inquiry-event counts on that page. */
  eventPages: Array<{ page: string } & EventCounts>
  pageViews: Array<{ page: string; views: number }>
  aiSources: Array<{ source: string; sessions: number } & EventCounts>
  linkedinSessions: number
}

export interface BingMonth {
  siteUrl: string
  month: string
  clicks: number
  impressions: number
}

export type MonthlyData = GscMonth | Ga4Month | BingMonth

export interface MonthlyRow<T = MonthlyData> {
  source: SiteDataSource
  month: string
  data: T
  unavailable: UnavailableSection[]
}
