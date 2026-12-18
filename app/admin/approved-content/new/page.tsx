import Link from 'next/link'
import { requirePageAccess } from '@/lib/auth/page-guards'
import { todayInSiteTz } from '@/lib/content/post-dates'
import ImportForm from './ImportForm'

// Importing is a manager action (admins included); reviewers only read and approve.
export default async function ImportArticlePage() {
  await requirePageAccess('manager')
  return (
    <main className="p-8 max-w-4xl">
      <Link href="/admin/approved-content" className="font-body text-sm text-brand-cyan-dark hover:underline">
        &larr; Approved content
      </Link>
      <h1 className="mt-3 text-2xl font-heading font-bold text-brand-navy">Import article</h1>
      <p className="text-text-secondary font-body text-sm mt-1 mb-6">
        Paste an expert-written article or upload a Word document. It is saved as a draft (version 1). The AI then
        suggests facts to lock, which you confirm on the next screen before sending it for review.
      </p>
      {/* "Facts as of" defaults to today (site timezone, like post dates). */}
      <ImportForm defaultFactsAsOf={todayInSiteTz()} />
    </main>
  )
}
