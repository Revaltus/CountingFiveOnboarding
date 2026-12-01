import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { createServerClient } from '@/lib/supabase/server'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { readJsonBody } from '@/app/api/_json'
import sharp from 'sharp'
import { buildLogoPalette, NEUTRAL_PALETTE, pickLogoBrandColors, pickRasterBrandColors } from '@/lib/content/derive-palette'
import { extractSvgColorWeights } from '@/lib/content/svg-colors'
import { UUID_RE } from '@/lib/validation/uuid'

export const runtime = 'nodejs'

export type { PaletteData, PaletteSwatch } from '@/types/palette'

export async function POST(req: Request) {
  const body = await readJsonBody<{ sessionId?: string }>(req)
  if (body instanceof NextResponse) return body
  const sessionId = body?.sessionId

  if (!sessionId || !UUID_RE.test(sessionId)) {
    return NextResponse.json({ error: 'Missing or invalid sessionId' }, { status: 400 })
  }

  const auth = await requireOnboardingSessionAccess(sessionId)
  if (auth instanceof NextResponse) return auth

  const supabase = createServerClient()

  const { data: logoAsset } = await supabase
    .from('assets')
    .select('storage_path, file_name, mime_type')
    .eq('session_id', sessionId)
    .eq('asset_category', 'logo')
    .order('uploaded_at', { ascending: false })
    .limit(1)
    .single()

  if (!logoAsset) {
    return NextResponse.json({ palette: NEUTRAL_PALETTE, fromLogo: false })
  }

  const { data: fileData, error: downloadError } = await supabase.storage
    .from('session-assets')
    .download(logoAsset.storage_path)

  if (downloadError || !fileData) {
    return internalError('palette/generate', downloadError ?? 'logo download returned no data', 'Failed to download logo')
  }

  const buffer = Buffer.from(await fileData.arrayBuffer())

  // SVG: derive from the vector's own colors (no rasterizer needed).
  if (logoAsset.mime_type === 'image/svg+xml') {
    const picked = pickLogoBrandColors(extractSvgColorWeights(buffer.toString('utf-8')))
    if (!picked) {
      return NextResponse.json({ palette: NEUTRAL_PALETTE, fromLogo: false })
    }
    return NextResponse.json({ palette: buildLogoPalette(picked), fromLogo: true, lightLogo: picked.lightLogo })
  }

  // Raster: sample the dominant colors. Decode failure degrades to defaults
  // rather than erroring out the step.
  try {
    // Downscale first — color ranking needs a sample, not every pixel.
    const { data, info } = await sharp(buffer, { limitInputPixels: 50_000_000 })
      .resize(128, 128, { fit: 'inside', withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    // Background plates (a logo on a white box) and white/grey pixels are
    // excluded inside the picker — see lib/content/derive-palette.ts.
    const picked = pickRasterBrandColors(data, info.channels, info.width, info.height)
    if (!picked) {
      return NextResponse.json({ palette: NEUTRAL_PALETTE, fromLogo: false })
    }
    return NextResponse.json({ palette: buildLogoPalette(picked), fromLogo: true, lightLogo: picked.lightLogo })
  } catch (err) {
    console.warn('[palette] raster extraction failed, using defaults:', err)
    return NextResponse.json({ palette: NEUTRAL_PALETTE, fromLogo: false })
  }
}
