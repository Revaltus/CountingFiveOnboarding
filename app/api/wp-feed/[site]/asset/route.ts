import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { resolveSite, verifyBearer } from '@/lib/wordpress/sites'
import { AssetTooLargeError, isAllowedAssetPath, readRepoAsset } from '@/lib/wordpress/assets'
import { FileNotFoundError } from '@/lib/github/repo-files'

// Reads binary blobs from the private repo through the GitHub App and streams
// them to the WP plugin (which sends the same bearer). Node.js runtime required.
export const runtime = 'nodejs'
export const maxDuration = 60

const CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
}

function contentTypeFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return CONTENT_TYPES[ext] ?? 'application/octet-stream'
}

export async function GET(req: Request, { params }: { params: Promise<{ site: string }> }) {
  const { site: siteKey } = await params
  const site = await resolveSite(siteKey)
  if (!site) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!verifyBearer(req.headers.get('authorization'), site)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rawPath = new URL(req.url).searchParams.get('path')
  if (!rawPath) return NextResponse.json({ error: 'Missing path' }, { status: 400 })
  const safePath = isAllowedAssetPath(rawPath)
  if (!safePath) return NextResponse.json({ error: 'Invalid path' }, { status: 400 })

  try {
    // readRepoAsset refuses an oversized blob from its tree size, before
    // downloading it (AssetTooLargeError -> 413).
    const blob = await readRepoAsset(site.github_repo, safePath)
    return new Response(new Uint8Array(blob.content), {
      status: 200,
      headers: {
        'Content-Type': contentTypeFor(safePath),
        'Content-Length': String(blob.size),
        // Content-addressed by filename; safe for the plugin/edge to cache.
        'Cache-Control': 'public, max-age=3600',
      },
    })
  } catch (err) {
    if (err instanceof FileNotFoundError) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    if (err instanceof AssetTooLargeError) {
      return NextResponse.json({ error: 'Asset too large' }, { status: 413 })
    }
    // Log the real cause; return a generic message (this endpoint is called by
    // external WordPress hosts — never echo internal/GitHub error detail).
    return internalError('wp-feed/asset', err, 'Internal error')
  }
}
