import Link from 'next/link'
import { requirePageAccess } from '@/lib/auth/page-guards'
import { getAccessibleSessionIds } from '@/lib/auth/access'
import { listPromoteCandidates, type PromoteCandidate } from '@/lib/approved-content/promote'
import { MAX_PROMOTE_PER_REQUEST } from '@/lib/approved-content/api-types'
import PromoteFinder, { type FilterOption } from './PromoteFinder'

// Promote finished client posts into Approved content. Manager-only (admins
// included); managers see only their assigned clients' posts.
export default async function PromoteClientPostsPage() {
  const user = await requirePageAccess('manager')

  let candidates: PromoteCandidate[] = []
  let loadError: string | null = null
  try {
    candidates = await listPromoteCandidates({ allowedSessionIds: await getAccessibleSessionIds(user) })
  } catch (err) {
    console.error('[approved-content] promote candidates failed:', err)
    loadError = 'Could not load client posts. Refresh to try again.'
  }

  const clients = new Map<string, string>()
  const batches = new Map<string, string>()
  for (const c of candidates) {
    if (!clients.has(c.sessionId)) clients.set(c.sessionId, c.firmName)
    if (c.batchId && !batches.has(c.batchId)) batches.set(c.batchId, c.batchTitle ?? 'Untitled batch')
  }
  const byLabel = (a: FilterOption, b: FilterOption) => a.label.localeCompare(b.label)
  const clientOptions: FilterOption[] = [...clients].map(([id, label]) => ({ id, label })).sort(byLabel)
  const batchOptions: FilterOption[] = [...batches].map(([id, label]) => ({ id, label })).sort(byLabel)

  return (
    <main className="p-8">
      <Link href="/admin/approved-content" className="font-body text-sm text-brand-cyan-dark hover:underline">
        &larr; Approved content
      </Link>
      <h1 className="mt-3 text-2xl font-heading font-bold text-brand-navy">Promote client posts</h1>
      <p className="text-text-secondary font-body text-sm mt-1 mb-6 max-w-3xl">
        Turn finished posts written for a client into Approved content. The AI removes that client&rsquo;s details
        (firm name, people, city, phone, website), checks for anything left behind, and suggests facts to lock. Each
        post becomes its own draft, which then goes through normal review and approval.
      </p>
      {loadError ? (
        <p className="rounded-card bg-error/10 px-3 py-2 font-body text-sm text-error">{loadError}</p>
      ) : (
        <PromoteFinder
          initialCandidates={candidates}
          clients={clientOptions}
          batches={batchOptions}
          chunkSize={MAX_PROMOTE_PER_REQUEST}
        />
      )}
    </main>
  )
}
