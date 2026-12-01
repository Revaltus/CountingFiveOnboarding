import { createServerClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { requireSessionAccess } from '@/lib/auth/access'
import { checkRateLimit } from '@/lib/auth/rate-limit'
import { readJsonBody } from '@/app/api/_json'
import { sanitizeUploadFileName } from '../_filename'
import { UUID_RE } from '@/lib/validation/uuid'

// image/svg+xml is allowed here so the admin logo flow can presign an SVG; the
// bytes are validated/sanitized at its own confirm step (the generic
// /api/upload/confirm still rejects SVG via magic-byte checks).
const ALLOWED_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/tiff', 'application/pdf', 'image/svg+xml']
const MAX_BYTES = 300 * 1024 * 1024

export async function POST(req: Request) {
  const body = await readJsonBody<{
    sessionId?: string; fileName?: string; mimeType?: string; fileSize?: number; assetCategory?: string
  }>(req)
  if (body instanceof NextResponse) return body
  const { sessionId, fileName, mimeType, fileSize, assetCategory } = body

  if (!sessionId || !fileName || !mimeType) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }
  if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) {
    return NextResponse.json({ error: 'Invalid sessionId' }, { status: 400 })
  }

  // Every upload requires an authenticated admin / assigned content user —
  // the private bucket is never writable by an anonymous session link.
  const auth = await requireSessionAccess(sessionId)
  if (auth instanceof NextResponse) return auth

  const supabase = createServerClient()

  const { data: session } = await supabase
    .from('sessions')
    .select('id')
    .eq('id', sessionId)
    .maybeSingle()

  if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 })

  // Bound presigns per session so a compromised account can't flood the bucket.
  if (!(await checkRateLimit(`presign:${sessionId}`, 200, 60 * 60 * 1000))) {
    return NextResponse.json({ error: 'Upload limit reached — please wait a bit' }, { status: 429 })
  }

  if (!ALLOWED_MIMES.includes(mimeType)) {
    return NextResponse.json({ error: 'File type not allowed' }, { status: 400 })
  }

  if (typeof fileSize === 'number' && fileSize > MAX_BYTES) {
    return NextResponse.json({ error: 'File too large (max 300MB)' }, { status: 400 })
  }

  const uuid = crypto.randomUUID()
  const safeName = sanitizeUploadFileName(String(fileName))
  const storagePath = `sessions/${sessionId}/${uuid}-${safeName}`

  const { data, error } = await supabase.storage
    .from('session-assets')
    .createSignedUploadUrl(storagePath)

  if (error) {
    console.error('[upload/presign]', error)
    return NextResponse.json({ error: 'Failed to create upload URL' }, { status: 500 })
  }

  void assetCategory

  return NextResponse.json({
    signedUrl: data.signedUrl,
    storagePath,
    token: data.token,
  })
}
