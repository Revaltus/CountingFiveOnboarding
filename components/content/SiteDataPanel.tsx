'use client'

import { useCallback, useEffect, useState } from 'react'
import type { BaselineSummary } from '@/lib/site-data/summary'
import type { ConnectionStatus, SiteDataSource } from '@/lib/site-data/types'
import type { MonthlyCoverage } from '@/lib/site-data/store'

const cardCls = 'border border-border-default bg-surface-card rounded-xl p-4 space-y-3'
const hintCls = 'text-xs font-body text-text-muted mt-0.5'
const primaryBtn =
  'bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-all hover:bg-brand-cyan-dark disabled:opacity-50 disabled:cursor-not-allowed'
const ghostBtn =
  'border border-brand-cyan text-brand-cyan font-heading font-semibold text-xs px-3 py-1 rounded-pill transition-colors hover:bg-brand-cyan/10 disabled:opacity-50 disabled:cursor-not-allowed'

interface Connection {
  gsc_status: string
  gsc_detail: string | null
  ga4_status: string
  ga4_detail: string | null
  bing_status: string
  bing_detail: string | null
  last_checked_at: string | null
  baseline_status: string
  baseline_detail: string | null
  baseline_captured_at: string | null
  launch_date: string | null
}

export interface SiteDataResponse {
  serviceAccountEmail: string | null
  connection: Connection | null
  baselines: BaselineSummary[]
  months: Record<SiteDataSource, MonthlyCoverage>
}

const inputCls =
  'rounded-lg border border-border-default bg-surface-card px-3 py-1.5 font-body text-sm text-text-primary focus:border-brand-cyan focus:outline-none'

const monthText = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

const STATUS: Record<ConnectionStatus, { label: string; cls: string }> = {
  ok: { label: 'Connected', cls: 'bg-success/10 text-success border-success/30' },
  no_access: { label: 'No access', cls: 'bg-warning/10 text-text-primary border-warning/30' },
  not_found: { label: 'Not added', cls: 'bg-warning/10 text-text-primary border-warning/30' },
  error: { label: 'Error', cls: 'bg-error/10 text-error border-error/30' },
  unchecked: { label: 'Not checked', cls: 'bg-surface-default text-text-muted border-border-default' },
}

const SOURCE_LABEL = { gsc: 'Search Console', ga4: 'Google Analytics 4', bing: 'Bing Webmaster' } as const

export default function SiteDataPanel({ sessionId, initial }: { sessionId: string; initial: SiteDataResponse }) {
  const [data, setData] = useState<SiteDataResponse | null>(initial)
  const [busy, setBusy] = useState<'check' | 'baseline' | 'launch' | null>(null)
  const [launch, setLaunch] = useState(initial.connection?.launch_date ?? '')
  const [pollUntil, setPollUntil] = useState(0)
  const [message, setMessage] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/sessions/${sessionId}/site-data`)
    const body = await res.json()
    if (res.ok) setData(body as SiteDataResponse)
    else setMessage(body?.error ?? 'Could not load the data connection')
  }, [sessionId])

  const running = data?.connection?.baseline_status === 'running' || data?.connection?.baseline_status === 'queued'
  const polling = running || pollUntil > 0
  useEffect(() => {
    if (!polling) return
    const t = setInterval(() => {
      if (pollUntil && Date.now() > pollUntil) setPollUntil(0)
      void load()
    }, 5000)
    return () => clearInterval(t)
  }, [polling, pollUntil, load])

  async function check() {
    setBusy('check')
    setMessage(null)
    try {
      const res = await fetch(`/api/sessions/${sessionId}/site-data/check`, { method: 'POST' })
      const body = await res.json()
      if (!res.ok) setMessage(body?.error ?? 'Request failed')
      await load()
    } finally {
      setBusy(null)
    }
  }

  // Monthly history (the Results baseline) + the deep one-off baseline. A 409
  // from the baseline only means every source already has one.
  async function capture() {
    setBusy('baseline')
    setMessage(null)
    try {
      const [monthly, baseline] = await Promise.all([
        fetch(`/api/sessions/${sessionId}/site-data/monthly`, { method: 'POST' }),
        fetch(`/api/sessions/${sessionId}/site-data/baseline`, { method: 'POST' }),
      ])
      if (!monthly.ok) {
        const body = await monthly.json().catch(() => ({}))
        setMessage(body?.error ?? 'Could not start the capture')
      } else if (!baseline.ok && baseline.status !== 409) {
        const body = await baseline.json().catch(() => ({}))
        setMessage(body?.error ?? 'Could not start the baseline')
      }
      setPollUntil(Date.now() + 3 * 60_000)
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function saveLaunch() {
    setBusy('launch')
    setMessage(null)
    try {
      const res = await fetch(`/api/sessions/${sessionId}/site-data`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ launchDate: launch || null }),
      })
      const body = await res.json()
      if (!res.ok) setMessage(body?.error ?? 'Could not save the launch date')
      await load()
    } finally {
      setBusy(null)
    }
  }

  const sa = data?.serviceAccountEmail
  const c = data?.connection
  const anyConnected = !!c && [c.gsc_status, c.ga4_status, c.bing_status].includes('ok')

  return (
    <div className={cardCls}>
      <div>
        <h2 className="text-sm font-heading font-semibold text-brand-navy">Data connection</h2>
        <p className={hintCls}>
          Lets the platform read this client&rsquo;s Search Console, Google Analytics and Bing data, and freeze a pre-launch baseline
          (Search Console only keeps 16 months).
        </p>
      </div>

      {sa ? (
        <div className="rounded-lg border border-border-default bg-surface-default p-3 text-xs font-body text-text-secondary space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span>Share access with</span>
            <span className="font-mono text-text-primary break-all">{sa}</span>
            <button
              type="button"
              className={ghostBtn}
              onClick={() => {
                void navigator.clipboard.writeText(sa).then(() => {
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                })
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <ol className="list-decimal pl-4 space-y-0.5">
            <li>Search Console → Settings → Users and permissions → Add user → this email, permission Restricted.</li>
            <li>Google Analytics → Admin → Property access management → Add → this email, role Viewer.</li>
            <li>Bing: add the site in the Revaltus Bing Webmaster account and verify it with the Bing code above (publish first).</li>
          </ol>
        </div>
      ) : (
        <p className="text-xs font-body text-error">The Google service account isn&rsquo;t configured on the server yet (GOOGLE_SA_EMAIL).</p>
      )}

      <ul className="space-y-2">
        {(['gsc', 'ga4', 'bing'] as const).map((src) => {
          const status = ((c?.[`${src}_status`] as ConnectionStatus | undefined) ?? 'unchecked') as ConnectionStatus
          const s = STATUS[status] ?? STATUS.unchecked
          return (
            <li key={src} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
              <span className="w-44 shrink-0 text-sm font-heading font-semibold text-text-primary">{SOURCE_LABEL[src]}</span>
              <span className={`w-fit shrink-0 rounded-pill border px-2 py-0.5 text-xs font-heading font-semibold ${s.cls}`}>{s.label}</span>
              <span className="text-xs font-body text-text-muted">
                {c?.[`${src}_detail`] ?? ''}
                {data?.months?.[src]?.count ? (
                  <span className="block">
                    {data.months[src].count} months captured ({monthText(data.months[src].first!)} – {monthText(data.months[src].last!)})
                  </span>
                ) : null}
              </span>
            </li>
          )
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={ghostBtn} disabled={busy !== null} onClick={() => void check()}>
          {busy === 'check' ? 'Checking…' : 'Check access'}
        </button>
        <button type="button" className={primaryBtn} disabled={busy !== null || polling || !anyConnected} onClick={() => void capture()}>
          {polling ? 'Capturing…' : 'Capture history'}
        </button>
        {c?.last_checked_at && <span className={hintCls}>Checked {new Date(c.last_checked_at).toLocaleString()}</span>}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-t border-border-default pt-3">
        <div>
          <label htmlFor="launch-date" className="block text-xs font-heading font-semibold text-text-secondary mb-1">Launch date</label>
          <input id="launch-date" type="date" value={launch} onChange={(e) => setLaunch(e.target.value)} className={inputCls} />
        </div>
        <button type="button" className={ghostBtn} disabled={busy !== null || launch === (c?.launch_date ?? '')} onClick={() => void saveLaunch()}>
          {busy === 'launch' ? 'Saving…' : 'Save'}
        </button>
        <p className={`${hintCls} basis-full`}>
          The day the new site went live (DNS cutover). Monthly results compare each month with the old site&rsquo;s average over the 12 months before it.
        </p>
      </div>

      {c && c.baseline_status !== 'none' && (
        <p className={`text-xs font-body ${c.baseline_status === 'error' ? 'text-error' : 'text-text-secondary'}`}>
          Baseline: {c.baseline_detail ?? c.baseline_status}
        </p>
      )}
      {message && <p className="text-xs font-body text-error">{message}</p>}

      {data?.baselines.map((b) => (
        <div key={b.source} className="rounded-lg border border-border-default p-3 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-xs font-heading font-semibold text-brand-navy">{SOURCE_LABEL[b.source]} baseline</h3>
            <span className={hintCls}>
              {b.window.start} → {b.window.end} · captured {new Date(b.capturedAt).toLocaleDateString()}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {b.headline.map((h) => (
              <div key={h.label}>
                <dt className="text-xs font-body text-text-muted">{h.label}</dt>
                <dd className="text-sm font-heading font-semibold text-text-primary">{h.value}</dd>
              </div>
            ))}
          </dl>
          {b.topPages.length > 0 && (
            <ul className="text-xs font-body text-text-secondary space-y-0.5">
              {b.topPages.map((p) => (
                <li key={p.page} className="flex justify-between gap-3">
                  <span className="truncate font-mono">{p.page}</span>
                  <span className="shrink-0">{p.value}</span>
                </li>
              ))}
            </ul>
          )}
          {b.unavailable.length > 0 && (
            <p className={hintCls}>Not read: {b.unavailable.map((u) => `${u.section} (${u.reason})`).join('; ')}</p>
          )}
        </div>
      ))}
    </div>
  )
}
