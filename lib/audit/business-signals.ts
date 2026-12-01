// Harvests business/contact data from crawled pages — JSON-LD
// Organization/LocalBusiness entities, tel:/mailto: + inline phone/email, and
// social profile links — aggregated into one BusinessSignals object that seeds
// the AI-drafted session profile (lib/session-draft). Never feeds scoring.
import * as cheerio from 'cheerio'
import { isSocialUrl } from './social-hosts'
import {
  dedupeOpeningHours,
  extractFaxes,
  extractHoursLines,
  parseOpeningHoursSpecification,
  parseOpeningHoursText,
  phoneKey,
  type OpeningHoursSpec,
} from './contact-hours'
import type { BusinessSignals, CrawledPage } from './types'

const PHONE_RE = /(\+?1?\s?[(\-.]?\d{3}[)\-.\s]\s?\d{3}[-.\s]\d{4})/g
const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g

const MAX_PER_FIELD = 15

function uniqTrim(values: Iterable<string>, cap = MAX_PER_FIELD): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    const v = raw.trim()
    if (!v) continue
    const key = v.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(v)
    if (out.length >= cap) break
  }
  return out
}

function formatAddress(addr: unknown): string | null {
  if (typeof addr === 'string') return addr.trim() || null
  if (addr && typeof addr === 'object') {
    const a = addr as Record<string, unknown>
    const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode]
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      .map((p) => p.trim())
    return parts.length ? parts.join(', ') : null
  }
  return null
}

interface Harvest {
  orgNames: string[]
  phones: string[]
  emails: string[]
  addresses: string[]
  socials: string[]
  faxes: string[]
  sharedPhoneFax: string[]
  hours: string[]
  openingHours: OpeningHoursSpec[]
}

const ORG_TYPE_RE = /(organization|localbusiness|business|professionalservice|corporation|store)/i

// Walk a parsed JSON-LD value, pulling org-like entities' name/phone/email/
// address/sameAs into the harvest.
function walkJsonLd(node: unknown, h: Harvest): void {
  if (Array.isArray(node)) {
    for (const item of node) walkJsonLd(item, h)
    return
  }
  if (!node || typeof node !== 'object') return
  const obj = node as Record<string, unknown>
  if ('@graph' in obj) walkJsonLd(obj['@graph'], h)

  const type = obj['@type']
  const typeStr = Array.isArray(type) ? type.join(' ') : typeof type === 'string' ? type : ''
  const isOrgLike =
    ORG_TYPE_RE.test(typeStr) ||
    'telephone' in obj ||
    'faxNumber' in obj ||
    'openingHours' in obj ||
    'openingHoursSpecification' in obj ||
    'address' in obj ||
    'sameAs' in obj

  if (isOrgLike) {
    if (typeof obj.name === 'string') h.orgNames.push(obj.name)
    if (typeof obj.telephone === 'string') h.phones.push(obj.telephone)
    if (typeof obj.email === 'string') h.emails.push(obj.email)
    if (typeof obj.faxNumber === 'string') h.faxes.push(obj.faxNumber)
    const oh = obj.openingHours
    for (const v of Array.isArray(oh) ? oh : [oh]) {
      if (typeof v !== 'string') continue
      for (const part of v.split(/\s*;\s*/)) {
        const spec = parseOpeningHoursText(part)
        if (spec) h.openingHours.push(spec)
      }
    }
    const ohs = obj.openingHoursSpecification
    for (const v of Array.isArray(ohs) ? ohs : [ohs]) {
      const spec = parseOpeningHoursSpecification(v)
      if (spec) h.openingHours.push(spec)
    }
    const addr = formatAddress(obj.address)
    if (addr) h.addresses.push(addr)
    const sameAs = obj.sameAs
    if (typeof sameAs === 'string') h.socials.push(sameAs)
    else if (Array.isArray(sameAs)) {
      for (const s of sameAs) if (typeof s === 'string') h.socials.push(s)
    }
  }

  // Recurse into nested objects (e.g. department, parentOrganization).
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') walkJsonLd(v, h)
  }
}

export function extractBusinessSignals(pages: CrawledPage[]): BusinessSignals {
  const h: Harvest = { orgNames: [], phones: [], emails: [], addresses: [], socials: [], faxes: [], sharedPhoneFax: [], hours: [], openingHours: [] }

  for (const page of pages) {
    const html = page.html
    if (!html) continue

    // JSON-LD entities
    let $: cheerio.CheerioAPI
    try {
      $ = cheerio.load(html)
    } catch {
      continue
    }
    $('script[type="application/ld+json"]').each((_, el) => {
      const raw = $(el).text().trim()
      if (!raw) return
      try {
        walkJsonLd(JSON.parse(raw), h)
      } catch {
        // ignore invalid JSON-LD
      }
    })

    // tel:/mailto: + social anchors
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href')
      if (!href) return
      if (href.startsWith('tel:') || href.startsWith('fax:')) {
        let num = href.slice(4)
        try {
          num = decodeURIComponent(num)
        } catch {
          // malformed escape on the client's site — keep the raw value
        }
        // "Fax: <a href="tel:…">" — the label sits in the link or just before it.
        const before = $(el).parent().text().split($(el).text())[0] ?? ''
        const isFax = href.startsWith('fax:') || /\bfax\b/i.test($(el).text()) || /\bfax\b[^0-9]{0,12}$/i.test(before)
        ;(isFax ? h.faxes : h.phones).push(num)
      }
      else if (href.startsWith('mailto:')) h.emails.push(href.slice(7).split('?')[0])
      else if (isSocialUrl(href)) h.socials.push(href.split('?')[0])
    })

    // Labelled fax numbers + hours lines from the visible text, footer included.
    $('script, style, noscript, template').remove()
    // .text() glues "5 pm<br>Saturday" into "5 pmSaturday"; keep block breaks.
    $('br').replaceWith(' ')
    $('p, div, li, td, th, dd, dt, address, h1, h2, h3, h4, h5, h6').append(' ')
    const flat = (s: string) => s.replace(/\s+/g, ' ')
    const visible = flat($('body').length ? $('body').text() : $.root().text())
    const fax = extractFaxes(visible)
    h.faxes.push(...fax.dedicated)
    h.sharedPhoneFax.push(...fax.shared)
    h.phones.push(...fax.shared)
    // Hours only from where firms publish them (footer, address blocks, hours
    // widgets, contact/home pages) — blog and event copy is full of "Tuesday 9–10 am".
    const hoursText = isContactLikePage(page.url)
      ? visible
      : flat($('footer, address, [class*="hours" i], [id*="hours" i]').map((_, el) => $(el).text()).get().join(' '))
    h.hours.push(...extractHoursLines(hoursText))

    // Inline phone/email in raw HTML
    for (const m of html.matchAll(PHONE_RE)) h.phones.push(m[1])
    for (const m of html.matchAll(EMAIL_RE)) h.emails.push(m[0])
  }

  const orgNames = uniqTrim(h.orgNames)
  // A "Phone/Fax: …" number is the main line, not a dedicated fax.
  const sharedKeys = new Set(h.sharedPhoneFax.map(phoneKey))
  const faxes = uniqByPhone(h.faxes.filter((f) => !sharedKeys.has(phoneKey(f))))
  const faxKeys = new Set(faxes.map(phoneKey))
  return {
    organizationName: orgNames[0] ?? null,
    phones: uniqByPhone(h.phones.filter((p) => !faxKeys.has(phoneKey(p)))),
    faxes,
    hours: uniqTrim(h.hours, 7),
    openingHours: dedupeOpeningHours(h.openingHours).slice(0, 7),
    emails: uniqTrim(h.emails.filter(isRealEmail)),
    addresses: uniqTrim(h.addresses),
    socialLinks: uniqTrim(h.socials),
  }
}

const CONTACT_PAGE_RE = /contact|location|office|visit|hours|directions/i
function isContactLikePage(url: string): boolean {
  try {
    const path = new URL(url).pathname
    return path === '/' || path === '' || CONTACT_PAGE_RE.test(path)
  } catch {
    return CONTACT_PAGE_RE.test(url)
  }
}

function uniqByPhone(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const v = raw.trim()
    const k = phoneKey(v)
    if (k.length < 7 || seen.has(k)) continue
    seen.add(k)
    out.push(v)
    if (out.length >= MAX_PER_FIELD) break
  }
  return out
}

// The raw-HTML email sweep can match responsive-image filenames
// (logo@2x.png, hero@mobile.webp). Drop anything ending in an asset extension.
const ASSET_EXT_RE = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|woff2?)$/i
function isRealEmail(email: string): boolean {
  return !ASSET_EXT_RE.test(email) && !/@\d+x/i.test(email)
}
