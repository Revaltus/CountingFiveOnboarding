import type { OperatorDirectiveKind, SessionSchema } from '@/types/session-schema'
import type {
  MbpDocument,
  MbpDocumentField,
  MbpDocumentItem,
  MbpDocumentSection,
} from '@/types/mbp'
import { OBJECT_SECTION_TEMPLATES } from '@/lib/mbp/section-templates'

// Builds a complete, human-readable projection of the MBP (schema_data) for
// the admin/manager MBP page and export. Unlike serializeSchema (which trims
// for the onboarding token budget) this covers EVERY field, including the
// sections SchemaViewer omits today: reputation, content_gaps, sitemaps, and
// the deep niche/team/service subfields. Empty fields are KEPT and flagged so
// the completeness panel can surface them.

// Clearer labels than humanize() would produce for a few fields where the raw
// key name doesn't read well in the Review UI / export.
const LABEL_OVERRIDES: Record<string, string> = {
  contentEmphasis: 'Content to emphasize',
  contentExclusions: 'Content to exclude',
  serviceScope: 'Service scope (local / regional / national)',
  generalDirection: 'General direction',
  preferredPhrases: 'Use these phrases',
  avoidPhrases: 'Do not use these phrases',
}

function humanize(key: string): string {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]/g, ' ')
    .replace(/^./, s => s.toUpperCase())
    .trim()
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true
  if (Array.isArray(v)) return v.length === 0 || v.every(isEmpty)
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(isEmpty)
  return false
}

// Render a leaf value for display. Arrays of primitives join; nested
// objects/arrays render as compact JSON. Exported so the read-only view and
// the markdown export format values identically. (Fields carry the RAW value
// so the inline editor can edit structured values; display happens here.)
export function formatFieldValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return ''
  if (Array.isArray(v) && v.every(x => typeof x === 'string' || typeof x === 'number')) {
    return v.join(', ')
  }
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

// Invariant: buildMbpDocument must NEVER throw, whatever shape schema_data is in
// (mirrors the "MBP parser must never throw" rule and the arr() helper in
// lib/agent/brand-voice.ts). Every array read goes through this: it drops null /
// undefined / primitive elements so the downstream .filter/.map callbacks only
// ever see real objects. Bracket-path writes (niches[10].x) to a shorter array
// leave undefined slots that serialize to null in JSONB — a present array with
// null holes, which `?? []` does not guard against.
function objectRows<T>(v: readonly T[] | null | undefined): T[]
function objectRows<T>(v: unknown): T[]
function objectRows<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v.filter(r => !!r && typeof r === 'object') as T[]) : []
}

type ProvenanceMap = Record<string, 'audit' | 'notes' | 'confirmed' | 'thin'>

function fieldsFromObject(
  obj: Record<string, unknown> | undefined,
  basePath: string,
  provenance?: ProvenanceMap
): MbpDocumentField[] {
  if (!obj) return []
  return Object.entries(obj).map(([key, value]) => {
    const fieldPath = `${basePath}.${key}`
    return {
      label: LABEL_OVERRIDES[key] ?? humanize(key),
      fieldPath,
      value,
      empty: isEmpty(value),
      ...(provenance?.[fieldPath] ? { provenance: provenance[fieldPath] } : {}),
    }
  })
}

// The content-scope directives are optional and often absent from the raw
// schema, but the Review UI needs them ALWAYS editable — so an operator can add
// "don't cover real estate" even when the call notes never mentioned scope.
// Defaulting to [] (a primitive array) makes MbpEditableField edit them as a
// comma list that saves back as an array. Existing values are preserved.
function withContentScopeDefaults(
  business: Record<string, unknown> | undefined
): Record<string, unknown> {
  const out = { ...(business ?? {}) }
  if (!('contentEmphasis' in out)) out.contentEmphasis = []
  if (!('contentExclusions' in out)) out.contentExclusions = []
  return out
}

function objectSection(
  key: string,
  title: string,
  data: Record<string, unknown> | undefined,
  provenance?: ProvenanceMap
): MbpDocumentSection {
  return { key, title, fields: fieldsFromObject(data, key, provenance) }
}

function arraySection<T extends Record<string, unknown>>(
  key: string,
  title: string,
  rows: T[] | undefined,
  heading: (row: T, i: number) => string,
  provenance?: ProvenanceMap
): MbpDocumentSection {
  // fieldPath MUST carry the STORED array index, not the post-filter position —
  // every downstream consumer (inline edit → deepSetPath, provenance lookup, gap
  // matching, enrichment) keys off it as the real slot. Drop null/primitive holes
  // from display but keep each survivor's original index; a separate 1-based
  // counter drives only the cosmetic fallback heading.
  let display = 0
  const items: MbpDocumentItem[] = (Array.isArray(rows) ? rows : [])
    .map((row, i) => ({ row, i }))
    .filter((e): e is { row: T; i: number } => !!e.row && typeof e.row === 'object')
    .map(({ row, i }) => {
      display += 1
      return {
        heading: heading(row, i) || `${title} ${display}`,
        fields: fieldsFromObject(row, `${key}.${i}`, provenance),
      }
    })
  return { key, title, items, nextIndex: Array.isArray(rows) ? rows.length : 0 }
}

// The live site structure comes from the content job's confirmed_sitemap (what
// the generated content was actually built from) — NOT schema.current_sitemap /
// proposed_sitemap, which are stale onboarding-audit artifacts.
type SitemapEntry = NonNullable<SessionSchema['proposed_sitemap']>[number]

// When `scaffold` is on (the admin MBP page only), merge the section's canonical
// template UNDER the real data so every known field renders as an editable blank
// even when schema_data omits it. Off everywhere else (export, completeness,
// enrichment, backfill) so those paths keep seeing only real data.
function withSectionDefaults(
  key: string,
  data: Record<string, unknown> | undefined,
  scaffold: boolean
): Record<string, unknown> | undefined {
  const template = OBJECT_SECTION_TEMPLATES[key]
  if (!scaffold || !template) return data
  return { ...template, ...(data ?? {}) }
}

// Retired 2026-12-01: older sessions still carry these in schema_data.technical.
const RETIRED_TECHNICAL_KEYS = ['adminContact', 'hostingProvider', 'hostingContact', 'hostingPhone', 'hostingEmail']

function withoutRetiredTechnical(data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!data) return data
  return Object.fromEntries(Object.entries(data).filter(([k]) => !RETIRED_TECHNICAL_KEYS.includes(k)))
}

export function buildMbpDocument(
  schema: SessionSchema,
  confirmedSitemap?: SitemapEntry[] | null,
  options: { scaffold?: boolean } = {}
): MbpDocument {
  const scaffold = options.scaffold ?? false
  // Read-back of the Phase-3 industry review: annotate the section title with a
  // kept/dropped count so the operator can see the decision at a glance.
  const nicheRows = objectRows(schema.niches)
  const droppedNicheCount = nicheRows.filter(n => n.status === 'dropped').length
  const nicheTitle =
    droppedNicheCount > 0
      ? `Niches (${nicheRows.length - droppedNicheCount} kept · ${droppedNicheCount} dropped)`
      : 'Niches'

  // Same read-back for the Phase-3 services review.
  const serviceRows = objectRows(schema.services)
  const droppedServiceCount = serviceRows.filter(s => s.status === 'dropped').length
  const serviceTitle =
    droppedServiceCount > 0
      ? `Services (${serviceRows.length - droppedServiceCount} kept · ${droppedServiceCount} dropped)`
      : 'Services'

  const prov = schema._meta?.field_provenance as ProvenanceMap | undefined

  // business keeps its content-scope defaults in every mode; scaffolding adds
  // the remaining known fields on top when enabled.
  const obj = (key: string, title: string, data: Record<string, unknown> | undefined) =>
    objectSection(key, title, withSectionDefaults(key, data, scaffold), prov)

  const sections: MbpDocumentSection[] = [
    obj('contact', 'Contact', schema.contact as Record<string, unknown> | undefined),
    obj('business', 'Business', withContentScopeDefaults(schema.business as Record<string, unknown> | undefined)),
    obj('brand', 'Brand & Tone', schema.brand as Record<string, unknown> | undefined),
    obj('content_direction', 'Content Direction', schema.content_direction as Record<string, unknown> | undefined),
    obj('culture', 'Culture', schema.culture as Record<string, unknown> | undefined),
    obj('technical', 'Technical', withoutRetiredTechnical(schema.technical as Record<string, unknown> | undefined)),
    arraySection('locations', 'Locations', schema.locations, l => l.name || l.city || '', prov),
    arraySection('team', 'Team', schema.team, t => t.name || '', prov),
    arraySection('services', serviceTitle, schema.services, s => (s.status === 'dropped' ? `${s.name || ''} (DROPPED)` : s.name || ''), prov),
    arraySection('niches', nicheTitle, schema.niches, n => {
      const base = n.status === 'dropped' ? `${n.name || ''} (DROPPED)` : n.name || ''
      // Read-back of the Phase-3 sub-service review: annotate with a kept/dropped
      // count so the operator sees the decision without expanding the JSON field.
      const subs = objectRows(n.subCategories)
      const droppedSubs = subs.filter(s => s.status === 'dropped').length
      return droppedSubs > 0 ? `${base} · ${subs.length - droppedSubs}/${subs.length} sub-services kept` : base
    }, prov),
    arraySection('clientPortals', 'Client Portals', schema.clientPortals, p => p.label || p.url || '', prov),
    obj('reputation', 'Reputation', schema.reputation as Record<string, unknown> | undefined),
    obj('content_gaps', 'Content Gaps', schema.content_gaps as Record<string, unknown> | undefined),
    obj('assets', 'Assets', schema.assets as Record<string, unknown> | undefined),
    obj('additional', 'Additional', schema.additional as Record<string, unknown> | undefined),
  ]

  // The admin MBP accordions (scaffold = true) must show EVERYTHING in
  // schema_data. The sections above read a fixed set of top-level keys, so any
  // other populated key would be invisible. Promote the two common ones
  // (websiteUrl, the audit-derived socialPresence) to their own sections, then a
  // catch-all for any remaining stray/legacy key so nothing is ever silently
  // hidden. Gated on scaffold so the completeness/enrichment/backfill/export
  // callers (which call without it) keep seeing only the mapped sections. Internal
  // state (_meta) and the raw onboarding sitemaps (superseded by confirmedSitemap)
  // stay hidden by design.
  if (scaffold) {
    sections.push({
      key: 'websiteUrl',
      title: 'Website',
      fields: [
        {
          label: 'Website URL',
          fieldPath: 'websiteUrl',
          value: schema.websiteUrl,
          empty: isEmpty(schema.websiteUrl),
        },
      ],
    })

    const socialProfiles =
      ((schema.socialPresence as { profiles?: Record<string, unknown>[] } | undefined)?.profiles) ?? []
    sections.push(
      arraySection(
        'socialPresence.profiles',
        'Social Presence',
        socialProfiles,
        p => (p.platform as string) || (p.url as string) || '',
        prov
      )
    )

    const RENDERED_KEYS = new Set([
      'contact', 'business', 'brand', 'content_direction', 'culture', 'technical',
      'locations', 'team', 'services', 'niches', 'clientPortals', 'reputation',
      'content_gaps', 'assets', 'additional', 'websiteUrl', 'socialPresence',
      // rendered read-only below (edited via the Audit Review cards):
      'operator_directives',
      // internal state / superseded by confirmedSitemap — intentionally hidden:
      '_meta', 'proposed_sitemap', 'current_sitemap',
    ])
    const otherFields: MbpDocumentField[] = Object.keys(schema)
      // Skip orphan-form keys (dotted/bracket names). Those are stale data the
      // repair script reconciles; making them editable here would let a save
      // clobber the correct nested field via the (now bracket-aware) writer.
      .filter(k => !RENDERED_KEYS.has(k) && !/[.[]/.test(k))
      .map(k => {
        const value = (schema as Record<string, unknown>)[k]
        return { label: humanize(k), fieldPath: k, value, empty: isEmpty(value) }
      })
    if (otherFields.length > 0) {
      sections.push({ key: '_other', title: 'Other information', fields: otherFields })
    }
  }

  const directives = operatorDirectivesSection(schema)
  if (directives) sections.push(directives)

  if (confirmedSitemap && confirmedSitemap.length > 0) {
    sections.push(arraySection('site_map', 'Site Map', confirmedSitemap, p => p.title || p.url || ''))
  }
  return { sections }
}

const DIRECTIVE_KIND_LABEL: Record<OperatorDirectiveKind, string> = {
  bring_page: 'Bring page over',
  verbatim_content: 'Keep verbatim',
  add_offering: 'Add new offering',
  merge_page: 'Merge page',
  drop_page: 'Drop page',
  other: 'Instruction',
}

// The rep's Audit Review instructions, read-only (MbpDocument links back to the
// Audit Review cards to change them, so every edit re-runs the full apply).
// Only non-empty fields are listed, so completeness never counts them as gaps.
function operatorDirectivesSection(schema: SessionSchema): MbpDocumentSection | null {
  const rows = Array.isArray(schema.operator_directives) ? schema.operator_directives : []
  if (!rows.length) return null
  const items: MbpDocumentItem[] = rows.flatMap((d, i) => {
    if (!d || typeof d !== 'object') return []
    const base = `operator_directives.${i}`
    const target =
      d.kind === 'merge_page' ? `${d.sourceUrl ?? '?'} → ${d.targetUrl ?? '?'}`
      : d.kind === 'add_offering' ? `${d.offering?.name ?? '?'} (${d.offering?.type === 'niche' ? 'industry' : 'service'}, ${d.offering?.treatment === 'block' ? 'section' : 'own page'})`
      : d.kind === 'verbatim_content' && d.teamMember ? `Bio: ${d.teamMember}`
      : d.sourceUrl ?? ''
    const flags = [d.verbatim ? 'verbatim' : '', d.keepLinks ? 'keep all links' : ''].filter(Boolean).join(', ')
    const raw: Array<[string, string, unknown]> = [
      ['Instruction', 'sourceText', d.sourceText],
      ['Applies to', 'target', target],
      ['Options', 'options', flags],
      ['Status', 'status', d.status === 'resolved' ? 'Applied' : 'Needs clarification (asked in Q&A)'],
      ['Clarification', 'clarification', d.clarification],
      ['Exact text', 'verbatimText', d.verbatimText],
    ]
    return [{
      heading: `${DIRECTIVE_KIND_LABEL[d.kind] ?? 'Instruction'}${target ? `: ${target}` : ''}`,
      fields: raw
        .filter(([, , v]) => !isEmpty(v))
        .map(([label, key, value]) => ({ label, fieldPath: `${base}.${key}`, value, empty: false })),
    }]
  })
  return { key: 'operator_directives', title: 'Operator instructions', items, nextIndex: rows.length }
}

// Flat markdown rendering for export / repo records.
export function mbpDocumentToMarkdown(doc: MbpDocument): string {
  const lines: string[] = ['# Master Business Profile', '']
  for (const section of doc.sections) {
    lines.push(`## ${section.title}`, '')
    if (section.fields) {
      for (const f of section.fields) {
        lines.push(`- **${f.label}:** ${f.empty ? '_(empty)_' : formatFieldValue(f.value)}`)
      }
      lines.push('')
    }
    if (section.items) {
      if (section.items.length === 0) lines.push('_(none)_', '')
      for (const item of section.items) {
        lines.push(`### ${item.heading}`)
        for (const f of item.fields) {
          lines.push(`- **${f.label}:** ${f.empty ? '_(empty)_' : formatFieldValue(f.value)}`)
        }
        lines.push('')
      }
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
