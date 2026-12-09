'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { packageErrorMessage } from '@/lib/content/package-error-message'

const POLL_MS = 8000
const POLL_GIVE_UP_MS = 6 * 60 * 1000

type PushState = 'idle' | 'assembling' | 'pushing' | 'error'

// Shown when the linked repo has never received a content package: it holds
// only the template seed (and any library posts), so the generated pages are
// not in the editor yet. Pushing goes to the draft branch only — nothing live.
export default function UndeployedPagesBanner({
  sessionId,
  jobId,
  approvedPages,
  canPush,
}: {
  sessionId: string
  jobId: string
  approvedPages: number
  canPush: boolean
}) {
  const [state, setState] = useState<PushState>('idle')
  const [error, setError] = useState<string | null>(null)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (pollTimer.current) clearTimeout(pollTimer.current)
  }, [])

  const pollUntilLanded = (startedAt: number) => {
    pollTimer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/content-jobs/${jobId}/deploy-status`)
        if (res.ok) {
          const data = (await res.json()) as { isDeployCommit?: boolean }
          if (data.isDeployCommit) {
            window.location.reload()
            return
          }
        }
      } catch {
        // Transient; keep polling until the give-up deadline.
      }
      if (Date.now() - startedAt > POLL_GIVE_UP_MS) {
        setState('error')
        setError('The pages are still not on the draft branch. Check the Deliverables step for the push result.')
        return
      }
      pollUntilLanded(startedAt)
    }, POLL_MS)
  }

  const push = async () => {
    if (
      !window.confirm(
        `Push the ${approvedPages} generated page(s) to this site's draft branch? Nothing goes live until you Publish. Files the package writes (pages, navigation, site settings) replace what is on draft now.`
      )
    ) {
      return
    }
    setError(null)
    setState('assembling')
    try {
      const res = await fetch(`/api/content-jobs/${jobId}/package`, { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { error?: unknown; pushScheduled?: boolean }
      if (!res.ok) throw new Error(packageErrorMessage(res.status, data))
      if (!data.pushScheduled) throw new Error('No push was scheduled. Check the GitHub repo in the Deliverables step.')
      setState('pushing')
      pollUntilLanded(Date.now())
    } catch (err) {
      setState('error')
      setError(err instanceof Error ? err.message : 'Push failed')
    }
  }

  const busy = state === 'assembling' || state === 'pushing'

  return (
    <div role="alert" className="px-6 py-3 border-b border-warning/30 bg-warning/10 text-sm font-body text-warning-strong">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 min-w-[16rem]">
          <span className="font-heading font-semibold">The generated pages aren&apos;t on this site yet.</span>{' '}
          {approvedPages > 0 ? `${approvedPages} approved page(s) are` : 'The generated pages are'} waiting in the content
          workflow. This repo only has the starter template, so the editor shows template pages until they&apos;re pushed.
        </p>
        {canPush ? (
          <>
            <button
              type="button"
              onClick={() => void push()}
              disabled={busy}
              className="shrink-0 bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-all hover:bg-brand-cyan-dark disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {state === 'assembling' ? 'Assembling…' : state === 'pushing' ? 'Pushing to draft…' : 'Push pages to draft'}
            </button>
            <Link
              href={`/admin/content/${sessionId}`}
              className="shrink-0 text-xs font-heading font-semibold underline hover:text-brand-navy"
            >
              Open Deliverables
            </Link>
          </>
        ) : (
          <span className="shrink-0 text-xs">Ask an admin or manager to push them from the Deliverables step.</span>
        )}
      </div>
      {state === 'pushing' && (
        <p className="mt-1 text-xs">Package assembled. Waiting for the push to land on draft; the editor reloads when it does.</p>
      )}
      {error && <p className="mt-1 text-xs text-error">{error}</p>}
    </div>
  )
}
