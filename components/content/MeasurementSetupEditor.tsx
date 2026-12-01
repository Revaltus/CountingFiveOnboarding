'use client'

import { useState } from 'react'
import {
  AI_CHANNEL_REGEX,
  CHECKLIST_ITEMS,
  SOCIAL_PLATFORMS,
  type ChecklistKey,
  type ChecklistState,
  type SocialPlatform,
} from '@/lib/content/measurement-constants'
import type { MeasurementSettings } from '@/lib/content/measurement-file'
import type { RepoSyncState } from '@/lib/content/measurement-settings'

const inputCls =
  'w-full rounded-lg border border-border-default bg-surface-default px-3 py-2 font-body text-sm text-text-primary focus:border-brand-cyan focus:outline-none'
const labelCls = 'block text-xs font-heading font-semibold text-text-secondary mb-1'
const cardCls = 'border border-border-default bg-surface-card rounded-xl p-4 space-y-3'
const hintCls = 'text-xs font-body text-text-muted mt-0.5'
const primaryBtn =
  'bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-all hover:bg-brand-cyan-dark disabled:opacity-50 disabled:cursor-not-allowed'
const ghostBtn =
  'border border-brand-cyan text-brand-cyan font-heading font-semibold text-xs px-3 py-1 rounded-pill transition-colors hover:bg-brand-cyan/10'

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  linkedin_company: 'LinkedIn company page',
  linkedin_founder: 'LinkedIn founder profile',
  facebook: 'Facebook',
  instagram: 'Instagram',
  youtube: 'YouTube',
  x: 'X',
  tiktok: 'TikTok',
  pinterest: 'Pinterest',
  google_business: 'Google Business Profile',
  other: 'Other',
}

const REPO_STATE_TEXT: Record<RepoSyncState, { text: string; tone: 'ok' | 'warn' | 'muted' }> = {
  'no-repo': { text: 'No site repo yet. Settings are saved here; save again once the repo is connected to push them to the site.', tone: 'muted' },
  'in-sync': { text: 'Live: the published site has these settings.', tone: 'ok' },
  'pending-publish': { text: 'On the draft. Click "Publish to live" in the content editor to deploy.', tone: 'warn' },
  'out-of-sync': { text: 'The site does not have these settings yet. Save to push them to the draft.', tone: 'warn' },
  unknown: { text: "Couldn't check the site's copy.", tone: 'muted' },
}

type Form = {
  ga4MeasurementId: string
  ga4PropertyId: string
  gtmId: string
  gscProperty: string
  googleVerification: string
  bingVerification: string
  sendibleAccount: string
  notes: string
  socialProfiles: { platform: SocialPlatform; url: string }[]
  shortLinks: { code: string; to: string; source: string; campaign: string }[]
}

function toForm(s: MeasurementSettings): Form {
  return {
    ga4MeasurementId: s.ga4MeasurementId ?? '',
    ga4PropertyId: s.ga4PropertyId ?? '',
    gtmId: s.gtmId ?? '',
    gscProperty: s.gscProperty ?? '',
    googleVerification: s.googleVerification ?? '',
    bingVerification: s.bingVerification ?? '',
    sendibleAccount: s.sendibleAccount ?? '',
    notes: s.notes ?? '',
    socialProfiles: s.socialProfiles,
    shortLinks: s.shortLinks.map((l) => ({ ...l, campaign: l.campaign ?? '' })),
  }
}

export default function MeasurementSetupEditor({
  sessionId,
  initialSettings,
  initialChecklist,
  initialRepoState,
  siteOrigin,
}: {
  sessionId: string
  initialSettings: MeasurementSettings
  initialChecklist: ChecklistState
  initialRepoState: RepoSyncState
  siteOrigin: string | null
}) {
  const [form, setForm] = useState<Form>(toForm(initialSettings))
  const [indexNowKey, setIndexNowKey] = useState(initialSettings.indexNowKey)
  const [checklist, setChecklist] = useState<ChecklistState>(initialChecklist)
  const [repoState, setRepoState] = useState<RepoSyncState>(initialRepoState)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))

  async function save() {
    setSaving(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/sessions/${sessionId}/measurement`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error ?? 'Save failed')
      setForm(toForm(data.settings as MeasurementSettings))
      setIndexNowKey((data.settings as MeasurementSettings).indexNowKey)
      setRepoState(data.repoState as RepoSyncState)
      setMessage(data.pushError ? { kind: 'err', text: data.pushError } : { kind: 'ok', text: data.pushed ? 'Saved & pushed to draft.' : 'Saved.' })
    } catch (err) {
      setMessage({ kind: 'err', text: err instanceof Error ? err.message : 'Save failed' })
    } finally {
      setSaving(false)
    }
  }

  async function toggle(key: ChecklistKey, done: boolean) {
    try {
      const res = await fetch(`/api/sessions/${sessionId}/measurement`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, done }),
      })
      const data = (await res.json().catch(() => ({}))) as { checklist?: ChecklistState; error?: string }
      if (res.ok && data.checklist) setChecklist(data.checklist)
      else setMessage({ kind: 'err', text: data.error ?? 'Checklist update failed' })
    } catch {
      setMessage({ kind: 'err', text: 'Checklist update failed' })
    }
  }

  const repo = REPO_STATE_TEXT[repoState]
  const field = (k: keyof Form & string, label: string, placeholder: string, hint?: string) => (
    <div>
      <label htmlFor={`ms-${k}`} className={labelCls}>{label}</label>
      <input
        id={`ms-${k}`}
        value={form[k] as string}
        onChange={(e) => set(k, e.target.value as Form[typeof k])}
        placeholder={placeholder}
        className={inputCls}
      />
      {hint && <p className={hintCls}>{hint}</p>}
    </div>
  )

  return (
    <div className="space-y-6">
      <div
        className={`rounded-xl border px-4 py-3 text-xs font-body ${
          repo.tone === 'ok'
            ? 'border-success/30 bg-success/5 text-text-secondary'
            : repo.tone === 'warn'
              ? 'border-warning/30 bg-warning/5 text-text-secondary'
              : 'border-info/30 bg-info/5 text-text-secondary'
        }`}
      >
        {repo.text}
      </div>

      <div className={cardCls}>
        <div>
          <h2 className="text-sm font-heading font-semibold text-brand-navy">Google Analytics &amp; Search Console</h2>
          <p className={hintCls}>The measurement ID loads GA4 on the site (after cookie consent). The property ID and Search Console property are for reporting.</p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field('ga4MeasurementId', 'GA4 measurement ID', 'G-XXXXXXXXXX')}
          {field('ga4PropertyId', 'GA4 property ID', '123456789', 'Admin → Property details')}
          {field('gtmId', 'Tag Manager container (optional)', 'GTM-XXXXXX', 'If set, GTM loads instead of GA4.')}
          {field('gscProperty', 'Search Console property', 'sc-domain:example.com')}
          {field('googleVerification', 'Google verification code', 'Paste the code or the meta tag')}
          {field('bingVerification', 'Bing verification code', 'Paste the msvalidate.01 code or tag')}
        </div>
        {indexNowKey && (
          <p className={hintCls}>
            IndexNow key <span className="font-mono">{indexNowKey}</span>
            {siteOrigin ? <> · served at <span className="font-mono">{siteOrigin}/indexnow-key.txt</span></> : null}. Changed pages are pinged to Bing on each publish once the site is on its live domain.
          </p>
        )}
      </div>

      <div className={cardCls}>
        <div>
          <h2 className="text-sm font-heading font-semibold text-brand-navy">Social profiles</h2>
          <p className={hintCls}>The firm&rsquo;s accounts, and the Sendible account that manages them.</p>
        </div>
        {field('sendibleAccount', 'Sendible account', 'Account or client name in Sendible')}
        {form.socialProfiles.map((p, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[200px_1fr_auto] sm:items-center">
            <select
              aria-label={`Social profile ${i + 1} platform`}
              value={p.platform}
              onChange={(e) =>
                set('socialProfiles', form.socialProfiles.map((x, j) => (j === i ? { ...x, platform: e.target.value as SocialPlatform } : x)))
              }
              className={inputCls}
            >
              {SOCIAL_PLATFORMS.map((s) => (
                <option key={s} value={s}>
                  {PLATFORM_LABELS[s]}
                </option>
              ))}
            </select>
            <input
              aria-label={`Social profile ${i + 1} URL`}
              value={p.url}
              onChange={(e) => set('socialProfiles', form.socialProfiles.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
              placeholder="https://www.linkedin.com/company/…"
              className={inputCls}
            />
            <button
              type="button"
              onClick={() => set('socialProfiles', form.socialProfiles.filter((_, j) => j !== i))}
              className="text-xs font-heading font-semibold text-text-muted hover:text-error"
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => set('socialProfiles', [...form.socialProfiles, { platform: 'linkedin_company', url: '' }])}
          className={ghostBtn}
        >
          Add profile
        </button>
      </div>

      <div className={cardCls}>
        <div>
          <h2 className="text-sm font-heading font-semibold text-brand-navy">Short links</h2>
          <p className={hintCls}>
            One per post: <span className="font-mono">/r/&lt;code&gt;</span> redirects to the page with UTM tags, so GA4 shows which post sent each visit. Use one lowercase spelling per platform (e.g. always <span className="font-mono">linkedin</span>).
          </p>
        </div>
        {form.shortLinks.map((l, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr_1fr_1fr_auto] sm:items-center">
            {(['code', 'to', 'source', 'campaign'] as const).map((k) => (
              <input
                key={k}
                value={l[k]}
                onChange={(e) => set('shortLinks', form.shortLinks.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))}
                placeholder={{ code: 'li-2026-12-a', to: '/services/tax', source: 'linkedin', campaign: 'campaign (optional)' }[k]}
                className={inputCls}
                aria-label={`Short link ${i + 1} ${{ code: 'code', to: 'destination', source: 'source', campaign: 'campaign' }[k]}`}
              />
            ))}
            <button
              type="button"
              onClick={() => set('shortLinks', form.shortLinks.filter((_, j) => j !== i))}
              className="text-xs font-heading font-semibold text-text-muted hover:text-error"
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => set('shortLinks', [...form.shortLinks, { code: '', to: '/', source: 'linkedin', campaign: '' }])}
          className={ghostBtn}
        >
          Add short link
        </button>
      </div>

      <div className={cardCls}>
        <label className={labelCls}>Notes</label>
        <textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={3} className={inputCls} />
      </div>

      <div className="flex items-center justify-end gap-3">
        {message && (
          <span className={`text-xs font-body ${message.kind === 'ok' ? 'text-success' : 'text-error'}`}>{message.text}</span>
        )}
        <button onClick={save} disabled={saving} className={primaryBtn}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      <div className={cardCls}>
        <div>
          <h2 className="text-sm font-heading font-semibold text-brand-navy">Day-zero checklist</h2>
          <p className={hintCls}>
            Account settings we can&rsquo;t change from here. Tick each one once it&rsquo;s done in GA4, Search Console or Bing. AI channel regex:{' '}
            <span className="font-mono break-all">{AI_CHANNEL_REGEX}</span>
          </p>
        </div>
        <ul className="space-y-2">
          {CHECKLIST_ITEMS.map((item) => {
            const done = checklist[item.key]
            return (
              <li key={item.key} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  id={`chk-${item.key}`}
                  checked={!!done}
                  onChange={(e) => toggle(item.key, e.target.checked)}
                  className="mt-0.5 accent-brand-cyan"
                />
                <label htmlFor={`chk-${item.key}`} className="text-sm font-body text-text-primary">
                  {item.label}
                  {done && (
                    <span className="block text-xs text-text-muted">
                      {done.by ?? 'Someone'} · {new Date(done.at).toLocaleDateString()}
                    </span>
                  )}
                </label>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
