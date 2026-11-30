// Client-safe Measurement setup constants (no node: imports — the admin editor
// imports these). Server logic lives in measurement-file.ts.
export const SOCIAL_PLATFORMS = [
  'linkedin_company',
  'linkedin_founder',
  'facebook',
  'instagram',
  'youtube',
  'x',
  'tiktok',
  'pinterest',
  'google_business',
  'other',
] as const
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]

export const CHECKLIST_ITEMS = [
  { key: 'ga4_retention', label: 'GA4 data retention set to 14 months' },
  { key: 'ga4_key_events', label: 'GA4 key events marked: generate_lead, phone_click, email_click, newsletter_signup' },
  { key: 'ga4_internal_filter', label: 'GA4 internal-traffic filter set to Active (not Testing)' },
  { key: 'ga4_ai_channel', label: 'GA4 custom channel group "AI assistants" (source matches the AI regex)' },
  { key: 'gsc_property', label: 'Search Console domain property verified and sitemap submitted' },
  { key: 'bing_verified', label: 'Bing Webmaster Tools verified and sitemap submitted' },
  { key: 'security_scan', label: 'Domain checked on security reputation scanners (VirusTotal etc.)' },
] as const
export type ChecklistKey = (typeof CHECKLIST_ITEMS)[number]['key']
export const AI_CHANNEL_REGEX = 'chatgpt|openai|perplexity|gemini|copilot|claude|meta\\.ai|deepseek|grok|you\\.com|phind'

export type ChecklistState = Partial<Record<ChecklistKey, { at: string; by: string | null }>>
