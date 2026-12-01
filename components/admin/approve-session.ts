// Client-side approve flow shared by the session page's ApproveButton and the
// onboarding chat's completion card: POST approve, and on a 422 (open Tier-1
// gaps) ask the admin before re-submitting with override.
export type ApproveOutcome =
  | { kind: 'approved'; deliverableError: string | null }
  | { kind: 'cancelled' }
  | { kind: 'error'; error: string }

interface ApproveResponse {
  error?: string
  deliverableError?: string | null
  incompleteFields?: string[]
}

export async function approveSession(sessionId: string): Promise<ApproveOutcome> {
  const post = async (override: boolean) => {
    const res = await fetch(`/api/sessions/${sessionId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ override }),
    })
    return { status: res.status, data: (await res.json().catch(() => ({}))) as ApproveResponse }
  }
  try {
    let { status, data } = await post(false)
    if (status === 422 && data.incompleteFields?.length) {
      const list = data.incompleteFields.map((f) => `• ${f}`).join('\n')
      if (!confirm(`This profile is missing required (Tier 1) fields:\n\n${list}\n\nApprove anyway?`)) {
        return { kind: 'cancelled' }
      }
      ;({ status, data } = await post(true))
    }
    if (data.error) return { kind: 'error', error: data.error }
    if (status >= 400) return { kind: 'error', error: `Approval failed (HTTP ${status})` }
    return { kind: 'approved', deliverableError: data.deliverableError ?? null }
  } catch {
    return { kind: 'error', error: 'Request failed. Please try again.' }
  }
}
