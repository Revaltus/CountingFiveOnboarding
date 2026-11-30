'use client'

import { useCallback, useEffect, useState } from 'react'
import type { BaselineSummary } from '@/lib/site-data/summary'
import type { ConnectionStatus } from '@/lib/site-data/types'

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
}

export interface SiteDataResponse {
  serviceAccountEmail: string | null
  connection: Connection | null
  baselines: BaselineSummary[]
}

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
  const [busy, setBusy] = useState<'check' | 'baseline' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/sessions/${sessionId}/site-data`)
    const body = await res.json()
    if (res.ok) setData(body as SiteDataResponse)
    else setMessage(body?.error ?? 'Could not load the data connection')
  }, [sessionId])

  const running = data?.connection?.baseline_status === 'running' || data?.connection?.baseline_status === 'queued'
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void load(), 4000)
    return () => clearInterval(t)
  }, [running, load])

  async function post(path: 'check' | 'baseline') {
    setBusy(path)
    setMessage(null)
    try {
      const res = await fetch(`/api/sessions/${sessionId}/site-data/${path}`, { method: 'POST' })
      const body = await res.json()
      if (!res.ok) setMessage(body?.error ?? 'Request failed')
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
              <span className="text-xs font-body text-text-muted">{c?.[`${src}_detail`] ?? ''}</span>
            </li>
          )
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={ghostBtn} disabled={busy !== null} onClick={() => void post('check')}>
          {busy === 'check' ? 'Checking…' : 'Check access'}
        </button>
        <button type="button" className={primaryBtn} disabled={busy !== null || running || !anyConnected} onClick={() => void post('baseline')}>
          {running ? 'Capturing…' : 'Capture baseline'}
        </button>
        {c?.last_checked_at && <span className={hintCls}>Checked {new Date(c.last_checked_at).toLocaleString()}</span>}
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
