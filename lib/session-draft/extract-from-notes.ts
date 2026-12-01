// Extracts a structured onboarding profile from the rep's freeform call notes
// and merges it NON-DESTRUCTIVELY into the existing schema: only blank fields
// are filled, so audit-derived and human-edited values are never overwritten.
// Pure with respect to the DB; the route owns persistence and token recording.
import { generateMbpJson } from '@/lib/mbp/generate-json'
import { PUBLISHED_CONTENT_MODEL, OUTLINE_PROVIDER_OPTIONS } from '@/lib/content/generation-tuning'
import { deepSetPath, getByPath, isPathFilled } from '@/lib/mbp/schema-write'
import { stampProvenance } from '@/lib/mbp/provenance'
import type { GapItem } from '@/types/gap-item'
import type { SessionSchema } from '@/types/session-schema'
import type { TokenContext } from '@/lib/content/token-usage'

const asStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const asStrArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean) : []
const asObjArr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []

// The shape the model returns — every field optional, defensively coerced.
export interface NotesModel {
  contact?: { firstName?: string; lastName?: string; email?: string; phone?: string }
  business?: {
    name?: string; tagline?: string; customerDescription?: string; differentiators?: string
    foundingYear?: string; firmHistory?: string; idealClients?: string[]; geographicScope?: string
    customerNeeds?: string; howClientsFind?: string; pricing?: string; growthGoals?: string
    serviceAreas?: Array<{ city?: string; county?: string; state?: string }>; targetKeywords?: string[]
    contentEmphasis?: string[]; contentExclusions?: string[]; clientSuccessStories?: string[]
  }
  services?: Array<{ name?: string; description?: string; offerings?: string[]; keywords?: string[] }>
  niches?: Array<{ name?: string; description?: string; valueProp?: string; customerTrigger?: string; keywords?: string[]; revenueBand?: string; businessStage?: string; decisionMaker?: string }>
  locations?: Array<{ name?: string; street?: string; city?: string; state?: string; zip?: string; phone?: string; fax?: string; email?: string; hours?: Array<{ days: string; hours: string }> }>
  team?: Array<{ name?: string; title?: string; bio?: string }>
  clientPortals?: Array<{ label?: string; url?: string; description?: string; category?: string }>
  culture?: { missionVisionValues?: string; teamDescription?: string; socialMediaChannels?: string[] }
  brand?: {
    currentTone?: string; aspirationalTone?: string; toneAdjectives?: string[]; toneToAvoid?: string[]
    primaryColors?: string; voiceExample?: string; brandPersonality?: string
  }
  // Any material fact the rep noted that maps to no structured field above.
  // Appended (never blank-only) to additional.otherDetails so it's never lost.
  additionalNotes?: string
}

export function validateNotesModel(parsed: unknown): NotesModel | null {
  if (!parsed || typeof parsed !== 'object') return null
  const p = parsed as Record<string, unknown>
  const c = (p.contact ?? {}) as Record<string, unknown>
  const b = (p.business ?? {}) as Record<string, unknown>
  const cu = (p.culture ?? {}) as Record<string, unknown>
  const br = (p.brand ?? {}) as Record<string, unknown>
  return {
    contact: { firstName: asStr(c.firstName), lastName: asStr(c.lastName), email: asStr(c.email), phone: asStr(c.phone) },
    business: {
      name: asStr(b.name), tagline: asStr(b.tagline), customerDescription: asStr(b.customerDescription),
      differentiators: asStr(b.differentiators), foundingYear: asStr(b.foundingYear), firmHistory: asStr(b.firmHistory),
      idealClients: asStrArr(b.idealClients), geographicScope: asStr(b.geographicScope), customerNeeds: asStr(b.customerNeeds),
      howClientsFind: asStr(b.howClientsFind), pricing: asStr(b.pricing), growthGoals: asStr(b.growthGoals),
      serviceAreas: asObjArr(b.serviceAreas).map((a) => ({ city: asStr(a.city), county: asStr(a.county), state: asStr(a.state) })),
      targetKeywords: asStrArr(b.targetKeywords),
      contentEmphasis: asStrArr(b.contentEmphasis),
      contentExclusions: asStrArr(b.contentExclusions),
      clientSuccessStories: asStrArr(b.clientSuccessStories),
    },
    services: asObjArr(p.services).map((s) => ({ name: asStr(s.name), description: asStr(s.description), offerings: asStrArr(s.offerings), keywords: asStrArr(s.keywords) })),
    niches: asObjArr(p.niches).map((n) => ({ name: asStr(n.name), description: asStr(n.description), valueProp: asStr(n.valueProp), customerTrigger: asStr(n.customerTrigger), keywords: asStrArr(n.keywords), revenueBand: asStr(n.revenueBand), businessStage: asStr(n.businessStage), decisionMaker: asStr(n.decisionMaker) })),
    locations: asObjArr(p.locations).map((l) => ({
      name: asStr(l.name), street: asStr(l.street), city: asStr(l.city), state: asStr(l.state),
      zip: asStr(l.zip), phone: asStr(l.phone), fax: asStr(l.fax), email: asStr(l.email),
      hours: asObjArr(l.hours).map((h) => ({ days: asStr(h.days), hours: asStr(h.hours) })).filter((h) => h.days && h.hours),
    })),
    team: asObjArr(p.team).map((t) => ({ name: asStr(t.name), title: asStr(t.title), bio: asStr(t.bio) })),
    clientPortals: asObjArr(p.clientPortals).map((cp) => ({ label: asStr(cp.label), url: asStr(cp.url), description: asStr(cp.description), category: asStr(cp.category) })),
    culture: {
      missionVisionValues: asStr(cu.missionVisionValues), teamDescription: asStr(cu.teamDescription),
      socialMediaChannels: asStrArr(cu.socialMediaChannels),
    },
    brand: {
      currentTone: asStr(br.currentTone), aspirationalTone: asStr(br.aspirationalTone), toneAdjectives: asStrArr(br.toneAdjectives),
      toneToAvoid: asStrArr(br.toneToAvoid), primaryColors: asStr(br.primaryColors), voiceExample: asStr(br.voiceExample),
      brandPersonality: asStr(br.brandPersonality),
    },
    additionalNotes: asStr(p.additionalNotes),
  }
}

// A single field the extraction wants to write, with a human label for the diff.
interface Candidate { path: string; label: string; value: unknown }

// Flattens the model into scalar/array write candidates. Arrays of objects
// (services/niches/team/locations) are all-or-nothing: only offered when the
// current array is empty (merging object arrays element-wise is ambiguous and
// risks clobbering audit-derived entries).
function candidates(model: NotesModel): Candidate[] {
  const out: Candidate[] = []
  const scalar = (path: string, label: string, value: string | undefined) => {
    if (value && value.trim()) out.push({ path, label, value: value.trim() })
  }
  const arr = (path: string, label: string, value: string[] | undefined) => {
    if (value && value.length) out.push({ path, label, value })
  }

  const c = model.contact ?? {}
  scalar('contact.firstName', 'First name', c.firstName)
  scalar('contact.lastName', 'Last name', c.lastName)
  scalar('contact.email', 'Email', c.email)
  scalar('contact.phone', 'Phone', c.phone)

  const b = model.business ?? {}
  scalar('business.name', 'Business name', b.name)
  scalar('business.tagline', 'Tagline', b.tagline)
  scalar('business.customerDescription', 'Customer description', b.customerDescription)
  scalar('business.differentiators', 'Differentiators', b.differentiators)
  scalar('business.foundingYear', 'Founding year', b.foundingYear)
  scalar('business.firmHistory', 'Firm history', b.firmHistory)
  scalar('business.geographicScope', 'Geographic scope', b.geographicScope)
  scalar('business.customerNeeds', 'Customer needs', b.customerNeeds)
  scalar('business.howClientsFind', 'How clients find the firm', b.howClientsFind)
  scalar('business.pricing', 'Pricing', b.pricing)
  scalar('business.growthGoals', 'Growth goals', b.growthGoals)
  arr('business.idealClients', 'Ideal clients', b.idealClients)
  arr('business.targetKeywords', 'Target keywords', b.targetKeywords)
  arr('business.contentEmphasis', 'Content to emphasize', b.contentEmphasis)
  arr('business.contentExclusions', 'Content to exclude', b.contentExclusions)
  arr('business.clientSuccessStories', 'Client success stories', b.clientSuccessStories)

  const serviceAreas = (b.serviceAreas ?? []).filter((a) => a.city || a.county)
  if (serviceAreas.length) {
    out.push({
      path: 'business.serviceAreas',
      label: `Service areas (${serviceAreas.length})`,
      value: serviceAreas.map((a) => {
        const o: { city: string; county?: string; state?: string } = { city: a.city ?? '' }
        if (a.county) o.county = a.county
        if (a.state) o.state = a.state
        return o
      }),
    })
  }

  const cu = model.culture ?? {}
  scalar('culture.missionVisionValues', 'Mission / vision / values', cu.missionVisionValues)
  scalar('culture.teamDescription', 'Team description', cu.teamDescription)
  arr('culture.socialMediaChannels', 'Social media channels', cu.socialMediaChannels)

  const br = model.brand ?? {}
  scalar('brand.currentTone', 'Current tone', br.currentTone)
  scalar('brand.aspirationalTone', 'Aspirational tone', br.aspirationalTone)
  scalar('brand.primaryColors', 'Brand colors', br.primaryColors)
  scalar('brand.voiceExample', 'Voice example', br.voiceExample)
  scalar('brand.brandPersonality', 'Brand personality', br.brandPersonality)
  arr('brand.toneAdjectives', 'Tone adjectives', br.toneAdjectives)
  arr('brand.toneToAvoid', 'Tone to avoid', br.toneToAvoid)

  const services = (model.services ?? []).filter((s) => s.name)
  if (services.length) out.push({ path: 'services', label: `Services (${services.length})`, value: services.map((s) => {
    const base: Record<string, unknown> = { name: s.name!, description: s.description ?? '', offerings: s.offerings ?? [] }
    if (s.keywords?.length) base.keywords = s.keywords
    return base
  }) })
  const niches = (model.niches ?? []).filter((n) => n.name)
  if (niches.length) out.push({ path: 'niches', label: `Niches (${niches.length})`, value: niches.map((n) => {
    const base: Record<string, unknown> = { name: n.name!, description: n.description ?? '', icp: '', painPoints: '', valueProp: n.valueProp ?? '' }
    if (n.customerTrigger) base.customerTrigger = n.customerTrigger
    if (n.keywords?.length) base.keywords = n.keywords
    if (n.revenueBand) base.revenueBand = n.revenueBand
    if (n.businessStage) base.businessStage = n.businessStage
    if (n.decisionMaker) base.decisionMaker = n.decisionMaker
    return base
  }) })
  const team = (model.team ?? []).filter((t) => t.name)
  if (team.length) out.push({ path: 'team', label: `Team (${team.length})`, value: team.map((t) => ({ name: t.name!, title: t.title ?? '', certifications: [], bio: t.bio ?? '', specializations: [] })) })
  const locations = (model.locations ?? []).filter((l) => l.name || l.street || l.city)
  if (locations.length) out.push({ path: 'locations', label: `Locations (${locations.length})`, value: locations.map((l) => ({ name: l.name ?? '', street: l.street ?? '', line2: '', city: l.city ?? '', state: l.state ?? '', zip: l.zip ?? '', phone: l.phone ?? '', fax: l.fax ?? '', email: l.email ?? '', hours: Object.fromEntries((l.hours ?? []).map((h) => [h.days, h.hours])) })) })
  const clientPortals = (model.clientPortals ?? []).filter((p) => p.label && p.url)
  if (clientPortals.length) out.push({ path: 'clientPortals', label: `Client portals (${clientPortals.length})`, value: clientPortals.map((p) => {
    const base: Record<string, unknown> = { label: p.label!, url: p.url! }
    if (p.description) base.description = p.description
    if (p.category) base.category = p.category
    return base
  }) })

  return out
}

export interface AppliedField { path: string; label: string }

export interface ExtractionResult {
  schema: SessionSchema
  gaps: GapItem[]
  applied: AppliedField[]
}

const normName = (s: unknown): string => (typeof s === 'string' ? s.trim().toLowerCase() : '')

// Blank-fill the content-critical audience-depth fields on niches that ALREADY
// exist in the schema, matched by name. Scalars use asStr; keywords is an array.
// Returns a possibly-new schema; records each write to `applied` with its
// bracketed niches[i] path so the caller resolves the matching gap.
function mergeNicheDepth(
  schema: Record<string, unknown>,
  model: NotesModel,
  applied: AppliedField[],
): Record<string, unknown> {
  const schemaNiches = schema.niches
  if (!Array.isArray(schemaNiches) || !schemaNiches.length) return schema
  const modelNiches = (model.niches ?? []).filter((n) => n.name)
  if (!modelNiches.length) return schema

  let next = schema
  for (const mn of modelNiches) {
    const i = schemaNiches.findIndex((sn) => normName((sn as Record<string, unknown>)?.name) === normName(mn.name))
    if (i < 0) continue
    const scalars: Array<[string, string | undefined]> = [
      ['valueProp', mn.valueProp],
      ['customerTrigger', mn.customerTrigger],
      ['revenueBand', mn.revenueBand],
      ['businessStage', mn.businessStage],
      ['decisionMaker', mn.decisionMaker],
    ]
    for (const [field, value] of scalars) {
      const v = asStr(value)
      if (!v) continue
      const path = `niches.${i}.${field}`
      if (isPathFilled(next, path)) continue
      next = deepSetPath(next, path, v)
      applied.push({ path: `niches[${i}].${field}`, label: `${mn.name} — ${field}` })
    }
    const kw = asStrArr(mn.keywords)
    if (kw.length && !isPathFilled(next, `niches.${i}.keywords`)) {
      next = deepSetPath(next, `niches.${i}.keywords`, kw)
      applied.push({ path: `niches[${i}].keywords`, label: `${mn.name} — keywords` })
    }
  }
  return next
}

// Blank-fill service depth (description / keywords) on services that ALREADY
// exist in the schema, matched by name. Mirrors mergeNicheDepth: the
// all-or-nothing `services` candidate only fires when the array is empty, so an
// audit-seeded services list would otherwise never receive the depth the notes
// cover. Never overwrites a set value, never touches an unmentioned service.
function mergeServiceDepth(
  schema: Record<string, unknown>,
  model: NotesModel,
  applied: AppliedField[],
): Record<string, unknown> {
  const schemaServices = schema.services
  if (!Array.isArray(schemaServices) || !schemaServices.length) return schema
  const modelServices = (model.services ?? []).filter((s) => s.name)
  if (!modelServices.length) return schema

  let next = schema
  for (const ms of modelServices) {
    const i = schemaServices.findIndex((ss) => normName((ss as Record<string, unknown>)?.name) === normName(ms.name))
    if (i < 0) continue
    const desc = asStr(ms.description)
    if (desc && !isPathFilled(next, `services.${i}.description`)) {
      next = deepSetPath(next, `services.${i}.description`, desc)
      applied.push({ path: `services[${i}].description`, label: `${ms.name} — description` })
    }
    const kw = asStrArr(ms.keywords)
    if (kw.length && !isPathFilled(next, `services.${i}.keywords`)) {
      next = deepSetPath(next, `services.${i}.keywords`, kw)
      applied.push({ path: `services[${i}].keywords`, label: `${ms.name} — keywords` })
    }
    const off = asStrArr(ms.offerings)
    if (off.length && !isPathFilled(next, `services.${i}.offerings`)) {
      next = deepSetPath(next, `services.${i}.offerings`, off)
      applied.push({ path: `services[${i}].offerings`, label: `${ms.name} — offerings` })
    }
  }
  return next
}

// Merge the model into the schema, writing only where the current value is
// blank, then resolve any gap whose field is now filled.
export function mergeNotesExtraction(
  currentSchema: SessionSchema,
  currentGaps: GapItem[],
  model: NotesModel,
): ExtractionResult {
  let schema = currentSchema as Record<string, unknown>
  const applied: AppliedField[] = []

  for (const cand of candidates(model)) {
    if (isPathFilled(schema, cand.path)) continue
    schema = deepSetPath(schema, cand.path, cand.value)
    applied.push({ path: cand.path, label: cand.label })
  }

  // Element-wise per-niche depth blank-fill. The all-or-nothing `niches`
  // candidate above only fires when the array is empty; once niches exist (from
  // an audit draft), it's skipped and the audience-depth fields the notes cover
  // would never reach them. Match by niche name and blank-fill only the empty
  // content-critical fields — never overwrite an existing value, never touch a
  // niche the notes don't mention.
  schema = mergeNicheDepth(schema, model, applied)
  schema = mergeServiceDepth(schema, model, applied)

  // additional.otherDetails is the freeform sink for facts that fit no
  // structured field. Unlike every other candidate it is APPENDED, not
  // blank-only-filled, so repeated extractions accumulate rather than clobber.
  // The dedup guard skips text already present verbatim (re-running extraction
  // on unchanged notes must not duplicate the paragraph).
  const extra = asStr(model.additionalNotes)
  if (extra) {
    const existing = asStr(getByPath(schema, 'additional.otherDetails'))
    if (!existing.includes(extra)) {
      schema = deepSetPath(schema, 'additional.otherDetails', existing ? `${existing}\n\n${extra}` : extra)
      applied.push({ path: 'additional.otherDetails', label: 'Additional details' })
    }
  }

  const merged = schema as SessionSchema
  const gaps = currentGaps.map((g) =>
    g.resolved || isPathFilled(merged, g.field) ? { ...g, resolved: true } : g,
  )

  // Tag every field this extraction filled as 'notes' (thin values downgrade to
  // 'thin') so content-gen and the admin UI can tell call-derived data apart.
  const stamped = stampProvenance(merged, applied.map((a) => a.path), 'notes')

  return { schema: stamped, gaps, applied }
}

function knownSummary(schema: SessionSchema): string {
  const filled: string[] = []
  const check = (path: string, label: string) => { if (isPathFilled(schema as Record<string, unknown>, path)) filled.push(label) }
  check('business.name', 'business name'); check('business.tagline', 'tagline')
  check('business.differentiators', 'differentiators'); check('business.foundingYear', 'founding year')
  check('services', 'services'); check('niches', 'niches'); check('team', 'team'); check('locations', 'locations')
  check('clientPortals', 'client portals')
  check('brand.currentTone', 'brand tone'); check('culture.missionVisionValues', 'mission/values')
  check('contact.email', 'contact email')
  return filled.length ? filled.join(', ') : '(nothing yet)'
}

function buildPrompt(notes: string, schema: SessionSchema, gaps: GapItem[]): string {
  const openGaps = gaps.filter((g) => !g.resolved).map((g) => g.label).slice(0, 40)
  return `You are extracting a CPA-firm onboarding profile from a Revaltus rep's notes taken during a live client call. Extract ONLY facts stated or clearly implied in the notes. Do NOT invent. Omit anything the notes don't support.

ALREADY ON FILE (from an earlier audit — do not restate; focus on what the notes add): ${knownSummary(schema)}

QUESTIONS THIS CALL WAS MEANT TO ANSWER (fill these where the notes cover them): ${openGaps.length ? openGaps.join('; ') : '(none flagged)'}

Return a JSON object with this exact shape (omit any field/array you can't fill from the notes):
{
  "contact": { "firstName": string, "lastName": string, "email": string, "phone": string },
  "business": { "name": string, "tagline": string, "customerDescription": string, "differentiators": string, "foundingYear": string, "firmHistory": string, "idealClients": string[], "geographicScope": string, "customerNeeds": string, "howClientsFind": string, "pricing": string, "growthGoals": string, "serviceAreas": [ { "city": string, "county": string, "state": string } ], "targetKeywords": string[], "contentEmphasis": string[], "contentExclusions": string[], "clientSuccessStories": string[] },
  "services": [ { "name": string, "description": string, "offerings": string[], "keywords": string[] } ],
  "niches": [ { "name": string, "description": string, "valueProp": string, "customerTrigger": string, "keywords": string[], "revenueBand": string, "businessStage": string, "decisionMaker": string } ],
  "locations": [ { "name": string, "street": string, "city": string, "state": string, "zip": string, "phone": string, "fax": string, "email": string, "hours": [ { "days": string, "hours": string } ] } ],
  "team": [ { "name": string, "title": string, "bio": string } ],
  "clientPortals": [ { "label": string, "url": string, "description": string, "category": string } ],
  "culture": { "missionVisionValues": string, "teamDescription": string, "socialMediaChannels": string[] },
  "brand": { "currentTone": string, "aspirationalTone": string, "toneAdjectives": string[], "toneToAvoid": string[], "primaryColors": string, "voiceExample": string, "brandPersonality": string },
  "additionalNotes": string
}
- "niches" = the industries / client types the firm serves. Per niche, capture only what the notes state: "valueProp" (why this niche picks the firm), "customerTrigger" (the event that makes them start looking — e.g. "opening a second location", "got a IRS notice"), "keywords" (search terms for this niche), and "revenueBand"/"businessStage"/"decisionMaker" describing the typical client (e.g. "$1–5M revenue", "growth-stage", "owner/founder").
- "services" = what the firm offers. Per service, capture "offerings" (specific deliverables/line items) and "keywords" (search terms for that service) only when the notes state them.
- "serviceAreas" = the specific cities/counties the firm serves or targets (local-SEO geography); "targetKeywords" = search terms the firm wants to rank for, if mentioned.
- "clientSuccessStories" = concrete client wins the notes mention, each as one self-contained sentence carrying the client type, what the firm did, and the quantified outcome (e.g. "saved a 3-location dental group ~$40k via entity restructuring"). Anonymized is fine. Only what the notes state — never invent an outcome or number.
- "contentEmphasis" = industries, services, or topics the notes say to FEATURE, prioritize, or lean into on the new site. "contentExclusions" = anything the notes say to AVOID, NOT include, drop, de-emphasize, or "don't cover" (industries, services, or topics). Capture each as a short phrase (e.g. "real estate", "cryptocurrency", "audit services"). Only include what the notes explicitly direct — do not infer exclusions from mere absence.
- "clientPortals" = external tools/portals the firm's CLIENTS log into (e.g. QuickBooks Online, ShareFile/secure file upload, payroll, online bill-pay, remote support). Give each a short "category" (e.g. Documents, Payments, Support) when clear. NEVER capture passwords or credentials — links only.
- "additionalNotes" = any material fact about the firm the notes state that does NOT fit a field above — history quirks, notable relationships, personal/operational context, stated preferences, anything useful for writing the site later. Capture it as concise prose. Omit entirely if the notes hold nothing beyond the structured fields. Never invent.
- Keep descriptions concise (1–2 sentences).

CALL NOTES:
${notes}`
}

// Generates the extraction model from notes. Sonnet 5 (structured generation
// tier) at LOW effort — this is mapping, not creative writing, so it doesn't
// need the high-effort thinking budget the page-body/draft generators use.
export async function extractNotesModel(
  notes: string,
  schema: SessionSchema,
  gaps: GapItem[],
  ctx: TokenContext,
): Promise<NotesModel | null> {
  return generateMbpJson<NotesModel>(
    buildPrompt(notes, schema, gaps),
    validateNotesModel,
    // Headroom for the thinking budget + a long notes dump: 4000 truncated the
    // JSON on dense notes (finishReason 'length' → unparseable).
    12000,
    ctx,
    { model: PUBLISHED_CONTENT_MODEL, providerOptions: OUTLINE_PROVIDER_OPTIONS },
  )
}
