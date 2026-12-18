import { NextResponse } from 'next/server'
import { requireLibraryEditor } from '@/lib/auth/access'
import { suggestDetails } from '@/lib/approved-content/ai'
import { MAX_ARTICLE_CHARS, type SuggestDetailsRequest } from '@/lib/approved-content/api-types'

export const runtime = 'nodejs'

// POST { title, body } → { title, summary } — suggestions for the import form.
// Nothing is saved; the operator edits the fields before importing.
export async function POST(req: Request) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth

  let input: Partial<SuggestDetailsRequest>
  try {
    input = (await req.json()) as Partial<SuggestDetailsRequest>
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const body = typeof input.body === 'string' ? input.body : ''
  const title = typeof input.title === 'string' ? input.title : ''
  if (body.trim().length < 200) return NextResponse.json({ error: 'The article text is too short' }, { status: 400 })
  if (body.length > MAX_ARTICLE_CHARS) return NextResponse.json({ error: 'The article is too long' }, { status: 400 })

  const suggested = await suggestDetails({ title, body }, { createdBy: auth.user.id })
  if (!suggested) return NextResponse.json({ error: 'Could not suggest a summary. Write one or try again.' }, { status: 502 })
  return NextResponse.json(suggested)
}
