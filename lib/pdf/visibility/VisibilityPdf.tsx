import { Document, Page, StyleSheet, Text, View } from '@react-pdf/renderer'
import { AUDIENCES } from '@/lib/visibility/audiences'
import type { CheckStatus, VisibilityNarrative, VisibilityResult } from '@/lib/visibility/types'
import type { ResultMetric, ResultsLayer } from '@/lib/visibility/results-types'
import { baselineDelta, formatValue, monthYear, priorDelta } from '@/lib/visibility/results-format'
import { PDF_AUDIENCE_COLORS, PDF_COLORS } from './palette'

const s = StyleSheet.create({
  page: { padding: 48, backgroundColor: PDF_COLORS.page, fontSize: 11, color: PDF_COLORS.body },
  eyebrow: { fontSize: 9, color: PDF_COLORS.teal, letterSpacing: 1, marginBottom: 6 },
  title: { fontSize: 26, fontWeight: 'bold', color: PDF_COLORS.ink, marginBottom: 6 },
  subtitle: { fontSize: 12, color: PDF_COLORS.muted, marginBottom: 28 },
  overallRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 24 },
  overallScore: { fontSize: 40, fontWeight: 'bold', color: PDF_COLORS.core, marginRight: 12 },
  overallLabel: { fontSize: 11, color: PDF_COLORS.muted },
  audRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, paddingHorizontal: 8, marginBottom: 4, borderRadius: 4, borderLeftWidth: 4 },
  badge: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  badgeText: { fontSize: 10, color: PDF_COLORS.page, fontWeight: 'bold' },
  audName: { flexGrow: 1 },
  audLabel: { fontSize: 12, fontWeight: 'bold', color: PDF_COLORS.ink },
  audSummary: { fontSize: 9, color: PDF_COLORS.muted },
  audScore: { fontSize: 14, fontWeight: 'bold', color: PDF_COLORS.ink },
  band: { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 4, borderLeftWidth: 6, marginBottom: 14 },
  h2: { fontSize: 18, fontWeight: 'bold', color: PDF_COLORS.ink, marginBottom: 2 },
  summary: { fontSize: 11, color: PDF_COLORS.body },
  focus: { fontSize: 9, color: PDF_COLORS.muted, marginTop: 2 },
  bandScore: { fontSize: 22, fontWeight: 'bold', color: PDF_COLORS.ink, marginLeft: 'auto' },
  h3: { fontSize: 11, fontWeight: 'bold', color: PDF_COLORS.teal, marginTop: 12, marginBottom: 6 },
  para: { lineHeight: 1.5 },
  bullet: { flexDirection: 'row', marginBottom: 4 },
  bulletDot: { width: 14, fontSize: 14, fontWeight: 'bold', marginTop: -3 },
  bulletText: { flex: 1, lineHeight: 1.4 },
  checkRow: { flexDirection: 'row', paddingVertical: 3, borderBottom: `0.5pt solid ${PDF_COLORS.rule}` },
  checkStatus: { width: 64, fontSize: 9, fontWeight: 'bold' },
  checkLabel: { flex: 1, fontSize: 9 },
  checkDetail: { fontSize: 8, color: PDF_COLORS.muted },
  resultsHead: { fontSize: 11, fontWeight: 'bold', color: PDF_COLORS.teal, marginTop: 4, marginBottom: 6 },
  cards: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -3 },
  card: { width: '33.33%', paddingHorizontal: 3, marginBottom: 6 },
  cardInner: { borderWidth: 0.75, borderColor: PDF_COLORS.rule, borderRadius: 4, padding: 7 },
  cardLabel: { fontSize: 8, color: PDF_COLORS.muted },
  cardValue: { fontSize: 16, fontWeight: 'bold', color: PDF_COLORS.ink, marginTop: 2 },
  cardDelta: { fontSize: 8, marginTop: 2, color: PDF_COLORS.body },
  cardSource: { fontSize: 7, color: PDF_COLORS.faint, marginTop: 2 },
  note: { fontSize: 8, color: PDF_COLORS.muted, marginTop: 2, marginBottom: 4 },
  audResult: { fontSize: 8, color: PDF_COLORS.muted, textAlign: 'right' },
  footer: { position: 'absolute', bottom: 28, left: 48, right: 48, fontSize: 8, color: PDF_COLORS.faint, textAlign: 'center' },
})

const STATUS_LABEL: Record<CheckStatus, string> = { pass: 'Strong', partial: 'Partial', fail: 'Opportunity', na: 'Not measured' }
const STATUS_COLOR: Record<CheckStatus, string> = { pass: PDF_COLORS.teal, partial: PDF_COLORS.muted, fail: PDF_COLORS.ink, na: PDF_COLORS.faint }

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })

function Bullets({ items, color }: { items: string[]; color: string }) {
  return (
    <>
      {items.map((t, i) => (
        <View key={i} style={s.bullet}>
          <Text style={[s.bulletDot, { color }]}>•</Text>
          <Text style={s.bulletText}>{t}</Text>
        </View>
      ))}
    </>
  )
}

// The built-in PDF fonts have no arrow or ≤ glyphs: spell them out.
const pdfText = (t: string) => t.replace(/▲ ?/g, 'up ').replace(/▼ ?/g, 'down ').replace(/≤/g, '<=').replace(/≥/g, '>=')

function shiftMonth(month: string, n: number): string {
  const d = new Date(`${month}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 7)
}

function headlineText(m: ResultMetric | null): string {
  if (!m) return ''
  const v = formatValue(m, m.value)
  if (m.changePct == null) return `${v} ${m.label.toLowerCase()} · no baseline`
  const c = Math.round(m.changePct)
  return `${v} ${m.label.toLowerCase()} · ${c > 0 ? '+' : ''}${c}% vs baseline`
}

function ResultsStrip({ results, audience, color }: { results: ResultsLayer; audience: keyof ResultsLayer['audiences']; color: string }) {
  const a = results.audiences[audience]
  if (!a?.metrics.length) return null
  return (
    <View wrap={false}>
      <Text style={[s.resultsHead, { borderBottom: `2pt solid ${color}`, paddingBottom: 3 }]}>Results · {monthYear(results.month)}</Text>
      <View style={s.cards}>
        {a.metrics.map((m) => {
          const prior = priorDelta(m, shiftMonth(results.month, -1))
          const base = baselineDelta(m)
          return (
            <View key={m.id} style={s.card}>
              <View style={s.cardInner}>
                <Text style={s.cardLabel}>{m.label}</Text>
                <Text style={s.cardValue}>{formatValue(m, m.value)}</Text>
                <Text style={s.cardDelta}>
                  {[prior ? pdfText(prior.text) : null, m.format === 'ratio' ? null : pdfText(base.text)].filter(Boolean).join(' · ')}
                </Text>
                <Text style={s.cardSource}>{pdfText(m.detail ? `${m.detail} · ${m.source}` : m.source)}</Text>
              </View>
            </View>
          )
        })}
      </View>
      {a.note && <Text style={s.note}>{pdfText(a.note)}</Text>}
    </View>
  )
}

function Footer({ firmName }: { firmName: string }) {
  return (
    <Text style={s.footer} fixed render={({ pageNumber, totalPages }) => `${firmName} · Visibility Report · ${pageNumber} / ${totalPages}`} />
  )
}

export function VisibilityPdf({
  result,
  narrative,
  firmName,
  results = null,
}: {
  result: VisibilityResult
  narrative: VisibilityNarrative
  firmName: string
  results?: ResultsLayer | null
}) {
  return (
    <Document title={`Visibility Report — ${firmName}`}>
      <Page size="LETTER" style={s.page}>
        <Text style={s.eyebrow}>REVALTUS · VISIBILITY REPORT</Text>
        <Text style={s.title}>{firmName}</Text>
        <Text style={s.subtitle}>{result.domain} · {fmtDate(result.auditedAt)}</Text>
        <View style={s.overallRow}>
          <Text style={s.overallScore}>{result.overallScore ?? '—'}</Text>
          <Text style={s.overallLabel}>Overall visibility{result.overallGrade ? ` · Grade ${result.overallGrade}` : ''}</Text>
        </View>
        {AUDIENCES.map((a) => {
          const sc = result.audienceScores[a.key]
          return (
            <View key={a.key} style={[s.audRow, { backgroundColor: PDF_AUDIENCE_COLORS[a.key].tint, borderLeftColor: PDF_AUDIENCE_COLORS[a.key].base }]}>
              <View style={[s.badge, { backgroundColor: PDF_AUDIENCE_COLORS[a.key].base }]}>
                <Text style={s.badgeText}>{a.n}</Text>
              </View>
              <View style={s.audName}>
                <Text style={s.audLabel}>{a.label}</Text>
                <Text style={s.audSummary}>{a.summary}</Text>
              </View>
              <View>
                <Text style={s.audScore}>{sc.score ?? '—'}{sc.grade ? ` ${sc.grade}` : ''}</Text>
                {results && <Text style={s.audResult}>{pdfText(headlineText(results.audiences[a.key]?.headline ?? null))}</Text>}
              </View>
            </View>
          )
        })}
        {results && (
          <Text style={s.note}>
            {results.measurable
              ? `${results.ahead} of ${results.measurable} audiences ahead of the pre-launch baseline in ${monthYear(results.month)}.`
              : `Results for ${monthYear(results.month)}; no pre-launch baseline to compare with yet.`}
          </Text>
        )}
        <Text style={s.h3}>Overview</Text>
        <Text style={s.para}>{narrative.overview}</Text>
        <Footer firmName={firmName} />
      </Page>
      {AUDIENCES.map((a) => {
        const sc = result.audienceScores[a.key]
        const sec = narrative.audiences[a.key]
        const checks = result.checks.filter((x) => x.audience === a.key)
        const c = PDF_AUDIENCE_COLORS[a.key]
        return (
          <Page key={a.key} size="LETTER" style={s.page}>
            <View style={[s.band, { backgroundColor: c.tint, borderLeftColor: c.base }]}>
              <View style={[s.badge, { backgroundColor: c.base }]}>
                <Text style={s.badgeText}>{a.n}</Text>
              </View>
              <View>
                <Text style={s.h2}>{a.label}</Text>
                <Text style={s.summary}>{a.summary}</Text>
                <Text style={s.focus}>Content focus: {a.focus}</Text>
              </View>
              <Text style={s.bandScore}>{sc.score ?? '—'}{sc.grade ? ` ${sc.grade}` : ''}</Text>
            </View>
            {results && <ResultsStrip results={results} audience={a.key} color={c.base} />}
            {sec.wins.length > 0 && (
              <>
                <Text style={[s.h3, { borderBottom: `2pt solid ${c.base}`, paddingBottom: 3 }]}>What&apos;s working</Text>
                <Bullets items={sec.wins} color={c.base} />
              </>
            )}
            {sec.opportunities.length > 0 && (
              <>
                <Text style={[s.h3, { borderBottom: `2pt solid ${c.base}`, paddingBottom: 3 }]}>Next opportunities</Text>
                <Bullets items={sec.opportunities} color={c.base} />
              </>
            )}
            <Text style={[s.h3, { borderBottom: `2pt solid ${c.base}`, paddingBottom: 3 }]}>What we checked</Text>
            {checks.map((ck) => (
              <View key={ck.id} style={s.checkRow} wrap={false}>
                <Text style={[s.checkStatus, { color: STATUS_COLOR[ck.status] }]}>{STATUS_LABEL[ck.status]}</Text>
                <View style={s.checkLabel}>
                  <Text>{ck.label}</Text>
                  <Text style={s.checkDetail}>{ck.detail}</Text>
                </View>
              </View>
            ))}
            <Footer firmName={firmName} />
          </Page>
        )
      })}
    </Document>
  )
}
