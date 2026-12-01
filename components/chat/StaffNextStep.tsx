'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { approveSession } from '@/components/admin/approve-session'

// The rep's way forward once the onboarding chat is done: straight into content
// generation (approving first when needed — approval is admin-only).
export default function StaffNextStep({
  sessionId,
  status,
  isAdmin,
  onApproved,
}: {
  sessionId: string
  status: string | null
  isAdmin: boolean
  onApproved: () => void
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const contentHref = `/admin/content/${sessionId}`
  const primary =
    'bg-brand-cyan text-text-inverse font-heading font-semibold text-sm px-6 py-3 rounded-pill shadow-cyan-base transition-all duration-150 hover:-translate-y-px hover:bg-brand-cyan-dark hover:shadow-cyan-glow active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed'
  const secondary = 'text-text-secondary hover:text-brand-navy font-heading font-semibold text-xs'

  async function approveAndContinue() {
    if (busy) return
    setBusy(true)
    setError('')
    const outcome = await approveSession(sessionId)
    if (outcome.kind === 'approved') {
      onApproved()
      if (outcome.deliverableError) {
        // Approved, but the MBP PDF didn't generate; let them see why before moving on.
        setWarning(`Approved, but the MBP wasn't generated (${outcome.deliverableError}). You can retry from the session page.`)
        setBusy(false)
        return
      }
      router.push(contentHref)
      return
    }
    if (outcome.kind === 'error') setError(outcome.error)
    setBusy(false)
  }

  return (
    <div className="max-w-2xl mx-auto text-center py-2 flex flex-col items-center gap-3">
      <div>
        <p className="text-base font-heading font-semibold text-brand-navy">
          Onboarding complete — the profile is captured.
        </p>
        <p className="text-text-secondary text-sm font-body mt-1">
          {status === 'approved'
            ? 'The profile is approved. Next up: content generation.'
            : isAdmin
              ? 'Approve the profile to move on to content generation.'
              : 'An admin needs to approve the profile before content generation can start.'}
        </p>
      </div>
      {status === 'approved' && !warning ? (
        <Link href={contentHref} className={primary}>
          Continue to content generation →
        </Link>
      ) : isAdmin && status !== 'approved' ? (
        <button type="button" onClick={approveAndContinue} disabled={busy} className={primary}>
          {busy ? 'Approving…' : 'Approve & continue to content generation →'}
        </button>
      ) : null}
      {warning && (
        <div className="flex flex-col items-center gap-2">
          <p className="text-sm font-body text-warning-strong">{warning}</p>
          <Link href={contentHref} className={primary}>Continue to content generation →</Link>
        </div>
      )}
      {error && <p className="text-sm font-body text-error">{error}</p>}
      <Link href={`/admin/sessions/${sessionId}`} className={secondary}>
        Open session page
      </Link>
    </div>
  )
}
