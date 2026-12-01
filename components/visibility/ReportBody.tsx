import { AUDIENCES } from '@/lib/visibility/audiences'
import type { VisibilityNarrative, VisibilityResult } from '@/lib/visibility/types'
import { AudienceOverview } from './AudienceOverview'
import { AudienceSection } from './AudienceSection'
import type { TrendPoint } from '@/lib/visibility/trend'
import { TrendTable } from './TrendTable'
import { ResultsTrendTable } from './ResultsTrendTable'
import type { ResultsLayer } from '@/lib/visibility/results-types'
import { monthYear } from '@/lib/visibility/results-format'

const UNAVAILABLE_COPY: Record<string, string> = {
  ranks: 'Google rankings',
  gbp: 'Google Business Profile',
  probe: 'AI answer check',
  ai_review: 'AI review',
  results: 'monthly search & traffic results',
}

// Shared by the public share page and the admin detail page (read-only view).
export function ReportBody({
  result,
  narrative,
  trend,
  results = null,
}: {
  result: VisibilityResult
  narrative: VisibilityNarrative
  trend: TrendPoint[]
  results?: ResultsLayer | null
}) {
  const skipped = result.unavailable.map((u) => UNAVAILABLE_COPY[u]).filter(Boolean)
  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xs font-heading font-semibold uppercase tracking-wide text-brand-cyan">Overview</h2>
        <p className="mt-2 whitespace-pre-line text-base font-body leading-relaxed text-text-primary">{narrative.overview}</p>
      </div>

      <AudienceOverview scores={result.audienceScores} overall={result.overallScore} results={results} />

      {AUDIENCES.map((a) => (
        <AudienceSection
          key={a.key}
          meta={a}
          score={result.audienceScores[a.key]}
          section={narrative.audiences[a.key]}
          checks={result.checks.filter((c) => c.audience === a.key)}
          results={results?.audiences[a.key] ?? null}
          month={results?.month ?? null}
        />
      ))}

      {results && (
        <div>
          <h2 className="mb-3 text-lg font-heading font-bold text-brand-navy">Results over time</h2>
          <ResultsTrendTable results={results} />
        </div>
      )}

      {trend.length >= 2 && (
        <div>
          <h2 className="mb-3 text-lg font-heading font-bold text-brand-navy">Progress over time</h2>
          <TrendTable points={trend} />
        </div>
      )}

      {results && (
        <div className="space-y-1 text-xs font-body text-text-muted">
          <p>
            Results for {monthYear(results.month)}
            {results.sources.length ? ` from ${results.sources.join(', ')}` : ''}, read through Revaltus&rsquo;s read-only access.
          </p>
          <p>
            {results.baselineRange
              ? `Baseline: the old site's monthly average, ${monthYear(results.baselineRange.from)} – ${monthYear(results.baselineRange.to)}.`
              : 'No baseline: there was no before-launch data to compare with.'}{' '}
            Google doesn&rsquo;t report AI Overview appearances and Bing doesn&rsquo;t report AI citations, so AI discovery uses visits and our own AI answer check.
          </p>
          {results.unavailable.length > 0 && <p>Not included: {results.unavailable.join('; ')}.</p>}
        </div>
      )}
      {!results && result.resultsReason && <p className="text-xs font-body text-text-muted">Monthly results not included: {result.resultsReason}</p>}

      <p className="text-xs font-body text-text-muted">
        {result.pagesCrawled} pages reviewed on {result.domain}.
        {skipped.length > 0 && ` Not included in this report: ${skipped.join(', ')}${result.isLiveDomain ? '' : ' (available once the site is on its live domain)'}.`}
      </p>
    </div>
  )
}
