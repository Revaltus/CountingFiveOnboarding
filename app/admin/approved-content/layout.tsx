import { requirePageAccess } from '@/lib/auth/page-guards'

// Approved content is reachable by admins, managers (import, promote, edit,
// send) and content reviewers (read and approve). Everyone else gets 403.
// The sidebar shell lives in app/admin/layout.tsx.
export default async function ApprovedContentLayout({
  children,
}: {
  children: React.ReactNode
}) {
  await requirePageAccess(['manager', 'content_reviewer'])
  return <>{children}</>
}
