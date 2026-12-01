import { AUDIENCES } from '@/lib/visibility/audiences'
import type { ResultsLayer } from '@/lib/visibility/results-types'
import { formatValue, monthLabel } from '@/lib/visibility/results-format'
import { AudienceBadge } from './AudienceBadge'

// Headline result per audience: the pre-launch baseline, then each month since launch.
export function ResultsTrendTable({ results }: { results: ResultsLayer }) {
  const rows = AUDIENCES.map((a) => ({ a, h: results.audiences[a.key]?.headline ?? null })).filter((r) => r.h)
  if (!rows.length) return null
  const months = rows[0].h!.series.map((s) => s.month)
  return (
    <div className="overflow-x-auto rounded-xl border border-border-default bg-surface-card shadow-subtle">
      <table className="w-full min-w-[560px] text-sm font-body tabular-nums">
        <thead className="bg-surface-header">
          <tr>
            <th className="px-4 py-2 text-left font-heading text-xs font-semibold text-text-secondary">Headline result</th>
            <th className="px-4 py-2 text-right font-heading text-xs font-semibold text-text-secondary">Baseline (avg/mo)</th>
            {months.map((m) => (
              <th key={m} className="px-4 py-2 text-right font-heading text-xs font-semibold text-text-secondary">{monthLabel(m, 'short')}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-default">
          {rows.map(({ a, h }) => (
            <tr key={a.key}>
              <td className="px-4 py-2 text-text-primary">
                <span className="flex items-center gap-2">
                  <AudienceBadge audience={a.key} size="sm" />
                  {h!.label}
                </span>
              </td>
              <td className="px-4 py-2 text-right text-text-secondary">{h!.baselineAvg == null ? '—' : formatValue(h!, h!.baselineAvg)}</td>
              {h!.series.map((s) => (
                <td key={s.month} className="px-4 py-2 text-right text-text-primary">{formatValue(h!, s.value)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
