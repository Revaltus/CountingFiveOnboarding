// Backfills the About gallery + child bio pages onto a site that is already
// built. Everything lands on the DRAFT branch in one commit; an operator
// reviews it in the editor and publishes. Server-only (scripts).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import type { SessionSchema } from '@/types/session-schema'
import type { NavJson } from '@/types/nav-json'
import { DRAFT_BRANCH, FileNotFoundError, listTree, pushEntriesToBranch, readFile, type PushEntry } from '@/lib/github/repo-files'
import { DEFAULT_COMMIT_AUTHOR } from '@/lib/github/commit-identity'
import { readDraftTemplateVersion } from '@/lib/design/capabilities-read'
import { navUrlToPagePath, pagePathToUrl } from '@/lib/editor/sidebar-nav-tree'
import { serializeFile, splitFile } from '@/lib/editor/frontmatter'
import { compareTemplateVersions, TEAM_GALLERY_SINCE } from '@/lib/content/block-catalog'
import { buildPageMarkdown, injectTeamPhotos } from '@/lib/content/deliverable-builder'
import { toPageMarkdownInput } from '@/lib/content/new-page-generator'
import { generateVerbatimPage } from '@/lib/content/verbatim-page-generator'
import { generateInitialsAvatar } from '@/lib/content/initials-avatar-generator'
import { applyTeamGallery, bioMarkdownFor, bioMembers, buildTeamGallerySection, galleryMembers, resolveAboutUrl, withTeamBioNav } from '@/lib/content/team-pages'
import { captureTeamDirectory, discoverDirectory } from './capture'

const NAV_PATH = 'content/nav.json'
const DESIGN_PATH = 'content/design.json'
const AVATAR_FALLBACK_COLOR = '#4A5568'
const CONTENT_ASSET_RE = /\/content-assets\/([^)\s"']+)/g

export interface BackfillReport {
  slug: string
  status: 'applied' | 'dry-run' | 'skipped'
  reason?: string
  templateVersion: string | null
  aboutUrl: string | null
  members: number
  bioPagesCreated: string[]
  bioPagesExisting: string[]
  roster: { found: number; withBio: number; withPhoto: number; isNewSite: boolean } | null
  warnings: string[]
  commitSha?: string
}

async function readOptional(slug: string, path: string): Promise<{ content: string; sha: string } | null> {
  try {
    const f = await readFile(slug, path, DRAFT_BRANCH)
    return { content: f.content, sha: f.sha }
  } catch (err) {
    if (err instanceof FileNotFoundError) return null
    throw err
  }
}

export async function backfillTeamPages(args: {
  supabase: SupabaseClient<Database>
  slug: string
  sessionId: string
  apply: boolean
}): Promise<BackfillReport> {
  const { supabase, slug, sessionId, apply } = args
  const report: BackfillReport = {
    slug,
    status: apply ? 'applied' : 'dry-run',
    templateVersion: null,
    aboutUrl: null,
    members: 0,
    bioPagesCreated: [],
    bioPagesExisting: [],
    roster: null,
    warnings: [],
  }
  const skip = (reason: string): BackfillReport => ({ ...report, status: 'skipped', reason })

  report.templateVersion = await readDraftTemplateVersion(slug)
  if (!report.templateVersion || compareTemplateVersions(report.templateVersion, TEAM_GALLERY_SINCE) < 0) {
    const msg = `draft template ${report.templateVersion ?? 'unknown'} < ${TEAM_GALLERY_SINCE} — roll the template first`
    if (apply) return skip(msg)
    report.warnings.push(msg)
  }

  const loadSession = async () => {
    const { data } = await supabase.from('sessions').select('website_url, schema_data').eq('id', sessionId).single()
    return data
  }
  let session = await loadSession()
  if (!session) return skip('session not found')
  const knownUrls = ((session.schema_data as SessionSchema | null)?.current_sitemap ?? [])
    .map((r) => r?.url)
    .filter((u): u is string => !!u)

  // 1. Roster. A dry run only looks; an applied run captures into the session.
  const discovered = await discoverDirectory(session.website_url, { knownUrls, sessionId })
  report.roster = {
    found: discovered.cards.length,
    withBio: discovered.cards.filter((c) => c.bioUrl || c.inlineBio).length,
    withPhoto: discovered.cards.filter((c) => c.photoUrl).length,
    isNewSite: discovered.isNewSite,
  }
  report.warnings.push(...discovered.warnings)
  if (apply && discovered.cards.length) {
    const summary = await captureTeamDirectory(supabase, sessionId, session.website_url, { knownUrls })
    if (summary) report.warnings.push(...summary.warnings.filter((w) => !report.warnings.includes(w)))
    session = (await loadSession()) ?? session
  }
  const schema = (session.schema_data as SessionSchema | null) ?? {}
  const members = galleryMembers(schema)
  report.members = members.length
  if (members.length < 2) return skip(`only ${members.length} active team member(s) — no gallery`)

  // 2. Site structure on the draft branch.
  const tree = await listTree(slug, DRAFT_BRANCH, 'content/pages/')
  const pagePaths = tree.filter((e) => e.type === 'blob' && e.path.endsWith('.md')).map((e) => e.path)
  const pageUrls = pagePaths.map(pagePathToUrl)
  const aboutUrl = resolveAboutUrl(pageUrls)
  report.aboutUrl = aboutUrl
  if (!aboutUrl) return skip('no About page on the draft branch')

  // A page already at <about>/<slug> is this member's bio only if it names
  // them; otherwise it's an unrelated operator page and the bio goes to -bio.
  const bios: Array<{ member: (typeof members)[number]; url: string; path: string }> = []
  for (const m of bioMembers(schema)) {
    const base = `${aboutUrl === '/' ? '' : aboutUrl}/${m.slug}`
    let url = base
    if (pagePaths.includes(navUrlToPagePath(base)!)) {
      const existing = await readOptional(slug, navUrlToPagePath(base)!)
      const firstName = m.name.split(/[\s,]+/)[0]
      const lastName = m.name.split(',')[0].trim().split(/\s+/).pop() ?? ''
      if (!existing || !existing.content.includes(lastName) || !existing.content.includes(firstName)) url = `${base}-bio`
    }
    const path = navUrlToPagePath(url)!
    if (url !== base && pagePaths.includes(path)) {
      report.warnings.push(`${m.name}: ${base} and ${url} are both taken by other pages — no bio page`)
      continue
    }
    bios.push({ member: m, url, path })
  }
  for (const b of bios) (pagePaths.includes(b.path) ? report.bioPagesExisting : report.bioPagesCreated).push(b.url)
  const sitemapUrls = [...new Set([...pageUrls, ...bios.map((b) => b.url)])]

  if (!apply) {
    if (discovered.isNewSite) report.warnings.push('Applying will use the stored roster (no fresh capture)')
    return report
  }

  // 3. Files.
  const { data: job } = await supabase
    .from('content_jobs')
    .select('id, palette')
    .eq('github_repo', slug)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!job) return skip('no content job for this repo')
  const entries: PushEntry[] = []
  const firmName = schema.business?.name ?? ''
  const referencedAssets = new Set<string>()

  for (const b of bios) {
    if (pagePaths.includes(b.path)) continue
    const result = await generateVerbatimPage({
      supabase,
      sessionId,
      contentJobId: job.id,
      pageUrl: b.url,
      pageTitle: b.member.name,
      snapshotPath: b.member.bioSnapshot?.path ?? null,
      sourceMarkdown: bioMarkdownFor(b.member),
      websiteUrl: session.website_url,
      schema,
      sitemapUrls,
      targetKeyword: b.member.name,
      secondaryKeywords: [],
    })
    if (!result.content.trim()) {
      report.warnings.push(`${b.member.name}: bio came out empty — page not created`)
      report.bioPagesCreated = report.bioPagesCreated.filter((u) => u !== b.url)
      continue
    }
    for (const m of result.content.matchAll(CONTENT_ASSET_RE)) referencedAssets.add(m[1])
    const markdown = buildPageMarkdown(toPageMarkdownInput(b.member.name, b.url, result.metadata, result.content), firmName, {
      websiteUrl: session.website_url,
      cta: null,
    })
    entries.push({ path: b.path, content: markdown, expectedBlobSha: null })
  }
  const linkedUrls = [...pageUrls, ...report.bioPagesCreated]

  // About page: the gallery replaces the old team section, with photos/avatars.
  const aboutPath = navUrlToPagePath(aboutUrl)!
  const about = await readOptional(slug, aboutPath)
  if (!about) return skip(`could not read ${aboutPath}`)
  const gallery = buildTeamGallerySection(schema, linkedUrls, report.templateVersion)!
  const photoMap = await teamPhotoMap(supabase, sessionId)
  const design = await readOptional(slug, DESIGN_PATH)
  const headingFont = design ? (JSON.parse(design.content) as { typography?: { headingFont?: string } }).typography?.headingFont : undefined
  const primary = (job?.palette as { primary?: { hex?: string } } | null)?.primary?.hex ?? AVATAR_FALLBACK_COLOR
  for (const m of members) {
    if (photoMap[m.name]) continue
    const avatar = generateInitialsAvatar({ memberName: m.name, primaryColor: primary, headingFont: headingFont || 'sans-serif' })
    photoMap[m.name] = avatar.filename
    entries.push({ path: `public/content-assets/${avatar.filename}`, content: avatar.svg })
  }
  const file = splitFile(about.content)
  const body = injectTeamPhotos(applyTeamGallery(file.body, gallery), photoMap)
  entries.push({ path: aboutPath, content: serializeFile({ ...file, body }), expectedBlobSha: about.sha })
  for (const name of Object.values(photoMap)) if (!name.endsWith('-avatar.svg')) referencedAssets.add(name)

  // Nav: bio pages as side-nav-only children of About.
  const nav = await readOptional(slug, NAV_PATH)
  if (nav) {
    const next = withTeamBioNav(
      JSON.parse(nav.content) as NavJson,
      bios.filter((b) => linkedUrls.includes(b.url)).map((b) => ({ url: b.url, label: b.member.name })),
    )
    entries.push({ path: NAV_PATH, content: `${JSON.stringify(next, null, 2)}\n`, expectedBlobSha: nav.sha })
  } else {
    report.warnings.push('no content/nav.json — bio pages are not in the side nav')
  }

  // Photos and re-hosted bio images not yet in the repo.
  entries.push(...(await missingAssetEntries(supabase, slug, sessionId, referencedAssets)))

  const { commitSha } = await pushEntriesToBranch(
    slug,
    DRAFT_BRANCH,
    entries,
    `Team gallery on ${aboutUrl} + ${report.bioPagesCreated.length} bio page(s)`,
    { authorName: DEFAULT_COMMIT_AUTHOR.name, authorEmail: DEFAULT_COMMIT_AUTHOR.email },
  )
  report.commitSha = commitSha
  return report
}

async function teamPhotoMap(supabase: SupabaseClient<Database>, sessionId: string): Promise<Record<string, string>> {
  const { data } = await supabase
    .from('assets')
    .select('file_name, metadata, uploaded_at')
    .eq('session_id', sessionId)
    .eq('asset_category', 'team-photo')
    .order('uploaded_at', { ascending: true })
  const map: Record<string, string> = {}
  for (const row of data ?? []) {
    const name = (row.metadata as { team_member_name?: string } | null)?.team_member_name
    if (name) map[name] = row.file_name
  }
  return map
}

async function missingAssetEntries(
  supabase: SupabaseClient<Database>,
  slug: string,
  sessionId: string,
  fileNames: Set<string>,
): Promise<PushEntry[]> {
  if (!fileNames.size) return []
  const inRepo = new Set(
    (await listTree(slug, DRAFT_BRANCH, 'public/content-assets/')).filter((e) => e.type === 'blob').map((e) => e.path.split('/').pop() ?? ''),
  )
  const wanted = [...fileNames].filter((f) => !inRepo.has(f))
  if (!wanted.length) return []
  const { data: rows } = await supabase.from('assets').select('file_name, storage_path').eq('session_id', sessionId).in('file_name', wanted)
  const out: PushEntry[] = []
  for (const row of rows ?? []) {
    const { data, error } = await supabase.storage.from('session-assets').download(row.storage_path)
    if (error || !data) continue
    out.push({ path: `public/content-assets/${row.file_name}`, content: Buffer.from(await data.arrayBuffer()) })
  }
  return out
}
