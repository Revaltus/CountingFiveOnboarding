import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireLibraryEditor } from '@/lib/auth/access'
import { suggestLocks } from '@/lib/approved-content/ai'
import { loadLocks } from '@/lib/approved-content/store'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'
export const maxDuration = 180

// POST — ask the AI for lock candidates on the current version. Returns them
// for the author to tick; nothing is saved until the locks PUT.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const supabase = createServerClient()
  const { data: article } = await supabase.from('approved_articles').select('current_version').eq('id', id).maybeSingle()
  if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: v } = await supabase
    .from('approved_article_versions')
    .select('body_md')
    .eq('article_id', id)
    .eq('version', article.current_version)
    .single()

  try {
    const existing = await loadLocks(supabase, id, article.current_version)
    const have = new Set(existing.map((l) => `${l.lockType}|${l.exactText}`))
    const suggestions = (await suggestLocks(v?.body_md ?? '', { createdBy: auth.user.id })).filter(
      (l) => !have.has(`${l.lockType}|${l.exactText}`),
    )
    return NextResponse.json({ version: article.current_version, suggestions })
  } catch (err) {
    return internalError('approved-content:suggest-locks', err, 'Could not suggest locks')
  }
}
