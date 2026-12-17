import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { fileTypeFromBuffer } from 'file-type'
import { internalError } from '@/lib/api/errors'
import { requireLibraryEditor } from '@/lib/auth/access'
import { docxToMarkdown, MAX_DOCX_BYTES } from '@/lib/approved-content/docx-import'
import { createServerClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'

const BUCKET = 'session-assets'

// POST (multipart, field "file") — convert a Word document to markdown for the
// import form. The upload is stored privately under library/imports/, its
// bytes are checked (rule 3: never trust the client's type), then the file is
// deleted (only its text is kept). Nothing is saved to the library here; the
// operator reviews the text and imports it through POST /api/approved-content.
export async function POST(req: Request) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return NextResponse.json({ error: 'Expected a file upload' }, { status: 400 })
  }
  const file = form.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a .docx file' }, { status: 400 })
  if (file.size === 0 || file.size > MAX_DOCX_BYTES) {
    return NextResponse.json({ error: 'The file must be a .docx under 10 MB' }, { status: 400 })
  }

  const buffer = Buffer.from(await file.arrayBuffer())
  const supabase = createServerClient()
  const path = `library/imports/${randomUUID()}.docx`
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, buffer, {
    contentType: 'application/octet-stream',
    upsert: false,
  })
  if (upErr) return internalError('approved-content:docx-upload', upErr, 'Could not store the upload')

  const { data: stored, error: dlErr } = await supabase.storage.from(BUCKET).download(path)
  const bytes = stored && !dlErr ? Buffer.from(await stored.arrayBuffer()) : null
  const detected = bytes ? await fileTypeFromBuffer(bytes) : undefined
  if (!bytes || detected?.ext !== 'docx') {
    await supabase.storage.from(BUCKET).remove([path])
    return NextResponse.json({ error: 'That file is not a Word (.docx) document' }, { status: 400 })
  }

  try {
    const converted = await docxToMarkdown(bytes)
    if (converted.body.length < 200) {
      return NextResponse.json({ error: 'The document has too little text to import' }, { status: 400 })
    }
    return NextResponse.json(converted)
  } catch (err) {
    return internalError('approved-content:docx-convert', err, 'Could not read that Word document')
  } finally {
    await supabase.storage.from(BUCKET).remove([path])
  }
}
