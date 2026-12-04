import { NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { checkRateLimit } from '@/lib/auth/rate-limit'
import { captureTeamDirectory } from '@/lib/team-roster/capture'
import type { SessionSchema } from '@/types/session-schema'

export const runtime = 'nodejs'
export const maxDuration = 300

type TeamDirectorySummary = NonNullable<NonNullable<SessionSchema['_meta']>['teamDirectory']>

interface RescanResponse {
  summary: TeamDirectorySummary
}

// POST — re-scan the client's current team listing page: adds anyone missing
// from the roster, refreshes photo / bio links, re-snapshots bios word for word
// and pulls any photo not yet on file. Never removes a member.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth

  const supabase = createServerClient()
  const { data: session } = await supabase.from('sessions').select('website_url, schema_data').eq('id', id).single()
  if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 })

  const schema = (session.schema_data as SessionSchema | null) ?? {}
  const websiteUrl = session.website_url || schema.websiteUrl || ''
  if (!websiteUrl) return NextResponse.json({ error: 'No website URL on file for this session' }, { status: 400 })

  if (!(await checkRateLimit(`team-roster:${id}`, 6, 60 * 60 * 1000))) {
    return NextResponse.json({ error: 'Scan limit reached — please wait a bit' }, { status: 429 })
  }

  const knownUrls = (schema.current_sitemap ?? []).map((r) => r?.url).filter((u): u is string => !!u)
  const summary = await captureTeamDirectory(supabase, id, websiteUrl, { knownUrls })
  if (!summary) {
    const { data: fresh } = await supabase.from('sessions').select('schema_data').eq('id', id).single()
    const last = ((fresh?.schema_data as SessionSchema | null) ?? {})._meta?.teamDirectory
    return NextResponse.json({ error: last?.warnings[0] ?? 'No team listing page found on the current site' }, { status: 422 })
  }
  return NextResponse.json({ summary } satisfies RescanResponse)
}
