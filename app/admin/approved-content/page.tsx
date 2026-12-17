import Link from 'next/link'
import { requirePageAccess } from '@/lib/auth/page-guards'
import { hasCapability } from '@/lib/auth/access'
import { listArticles, type ArticleListItem } from '@/lib/approved-content/detail'
import { ARTICLE_STATUSES, isArticleStatus, isTagKind, type ArticleStatus, type TagKind } from '@/lib/approved-content/types'

type StatusFilter = ArticleStatus | 'needs_review'

const STATUS_LABEL: Record<ArticleStatus, string> = {
  draft: 'Draft',
  in_review: 'In review',
  approved: 'Approved',
  retired: 'Retired',
}

const STATUS_BADGE: Record<ArticleStatus, string> = {
  draft: 'bg-surface-subtle text-text-secondary',
  in_review: 'bg-warning/15 text-warning-strong',
  approved: 'bg-success/10 text-success',
  retired: 'bg-surface-subtle text-text-muted',
}

const SOURCE_LABEL: Record<string, string> = {
  import: 'Imported',
  promoted: 'Promoted',
  generated: 'Generated',
}

function first(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v
  return s && s.trim() ? s.trim() : null
}

function parseTag(raw: string | null): { kind: TagKind; value: string } | null {
  if (!raw || !raw.includes(':')) return null
  const [kind, ...rest] = raw.split(':')
  const value = rest.join(':').trim()
  return isTagKind(kind) && value ? { kind, value } : null
}

function hrefWith(base: { status: StatusFilter | null; tag: string | null; q: string | null }, patch: Partial<typeof base>): string {
  const next = { ...base, ...patch }
  const params = new URLSearchParams()
  if (next.status) params.set('status', next.status)
  if (next.tag) params.set('tag', next.tag)
  if (next.q) params.set('q', next.q)
  const qs = params.toString()
  return qs ? `/admin/approved-content?${qs}` : '/admin/approved-content'
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function pillClass(active: boolean): string {
  return `inline-flex items-center gap-1.5 rounded-pill border font-heading font-semibold text-xs px-3 py-1 transition-all ${
    active
      ? 'border-brand-cyan bg-brand-cyan/10 text-brand-cyan-dark'
      : 'border-border-default text-text-secondary hover:bg-surface-subtle'
  }`
}

const BADGE = 'inline-flex items-center rounded-badge px-2.5 py-1 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em]'

export default async function ApprovedContentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await requirePageAccess(['manager', 'content_reviewer'])
  const canEdit = hasCapability(user, 'manager')
  const sp = await searchParams

  const statusRaw = first(sp.status)
  const status: StatusFilter | null =
    statusRaw === 'needs_review' || isArticleStatus(statusRaw) ? (statusRaw as StatusFilter) : null
  const tagRaw = first(sp.tag)
  const tag = parseTag(tagRaw)
  const q = first(sp.q)?.slice(0, 120) ?? null
  const base = { status, tag: tag ? `${tag.kind}:${tag.value}` : null, q }

  let all: ArticleListItem[] = []
  let items: ArticleListItem[] = []
  let loadError: string | null = null
  try {
    // The unfiltered list feeds the counts and tag chips (the library is small).
    const filtered = status !== null || tag !== null || q !== null
    const [everything, matching] = await Promise.all([
      listArticles({}),
      filtered ? listArticles({ status, tag, q }) : Promise.resolve(null),
    ])
    all = everything
    items = matching ?? everything
  } catch (err) {
    console.error('[approved-content] list failed:', err)
    loadError = 'Could not load Approved content. Refresh to try again.'
  }

  const counts = new Map<StatusFilter, number>()
  for (const a of all) {
    counts.set(a.status, (counts.get(a.status) ?? 0) + 1)
    if (a.needsReview && a.status !== 'retired') counts.set('needs_review', (counts.get('needs_review') ?? 0) + 1)
  }

  const tagOptions = new Map<string, { kind: TagKind; value: string; n: number }>()
  for (const a of all) {
    for (const t of a.tags) {
      const key = `${t.kind}:${t.value.toLowerCase()}`
      const cur = tagOptions.get(key)
      if (cur) cur.n += 1
      else tagOptions.set(key, { kind: t.kind, value: t.value, n: 1 })
    }
  }
  const sortedTags = [...tagOptions.values()].sort((a, b) => b.n - a.n || a.value.localeCompare(b.value)).slice(0, 40)

  return (
    <main className="p-8">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-8">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-heading font-bold text-brand-navy">Approved content</h1>
          <p className="text-text-secondary font-body text-sm mt-1">
            Expert-written articles, approved once and then rewritten in each client&rsquo;s voice. Locked facts
            (figures, dates, citations) are carried into every client copy unchanged.
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/admin/content/promote"
              className="rounded-pill border border-brand-cyan text-brand-cyan-dark font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-brand-cyan/10"
            >
              Promote client posts
            </Link>
            <Link
              href="/admin/approved-content/new"
              className="rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 shadow-cyan-base transition-all hover:-translate-y-px hover:bg-brand-cyan-dark hover:shadow-cyan-glow"
            >
              Import article
            </Link>
          </div>
        )}
      </div>

      {loadError ? (
        <p className="rounded-card bg-error/10 px-3 py-2 font-body text-sm text-error">{loadError}</p>
      ) : all.length === 0 ? (
        <EmptyLibrary canEdit={canEdit} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <Link href={hrefWith(base, { status: null })} className={pillClass(status === null)}>
              All <span className="text-text-muted">{all.length}</span>
            </Link>
            {ARTICLE_STATUSES.map((s) => (
              <Link key={s} href={hrefWith(base, { status: s })} className={pillClass(status === s)}>
                {STATUS_LABEL[s]} <span className="text-text-muted">{counts.get(s) ?? 0}</span>
              </Link>
            ))}
            <Link href={hrefWith(base, { status: 'needs_review' })} className={pillClass(status === 'needs_review')}>
              Needs review <span className="text-text-muted">{counts.get('needs_review') ?? 0}</span>
            </Link>

            <form action="/admin/approved-content" method="get" className="ml-auto flex items-center gap-2">
              {status && <input type="hidden" name="status" value={status} />}
              {base.tag && <input type="hidden" name="tag" value={base.tag} />}
              <input
                type="search"
                name="q"
                defaultValue={q ?? ''}
                placeholder="Search titles"
                aria-label="Search titles"
                className="w-56 border border-border-default rounded-card px-3 py-1.5 text-sm font-body text-text-primary focus:outline-none focus:border-brand-cyan"
              />
              <button
                type="submit"
                className="rounded-pill border border-border-default text-text-secondary font-heading font-semibold text-xs px-3 py-1.5 hover:bg-surface-subtle"
              >
                Search
              </button>
            </form>
          </div>

          {sortedTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mb-5">
              <span className="font-heading text-xs font-semibold text-text-secondary mr-1">Tags:</span>
              {base.tag && (
                <Link href={hrefWith(base, { tag: null })} className="font-body text-xs text-brand-cyan-dark hover:underline mr-1">
                  Clear tag
                </Link>
              )}
              {sortedTags.map((t) => {
                const key = `${t.kind}:${t.value}`
                const active = !!tag && tag.kind === t.kind && tag.value.toLowerCase() === t.value.toLowerCase()
                return (
                  <Link
                    key={key}
                    href={hrefWith(base, { tag: active ? null : key })}
                    className={`rounded-badge border px-2 py-0.5 font-heading text-[11px] font-semibold transition-all ${
                      active
                        ? 'border-brand-cyan bg-brand-cyan/10 text-brand-cyan-dark'
                        : 'border-border-default text-text-secondary hover:bg-surface-subtle'
                    }`}
                  >
                    <span className="text-text-muted">{t.kind}:</span> {t.value}
                  </Link>
                )
              })}
            </div>
          )}

          <ArticleTable items={items} />
        </>
      )}
    </main>
  )
}

function ArticleTable({ items }: { items: ArticleListItem[] }) {
  const th = 'text-left px-4 py-3 text-text-secondary font-heading font-semibold text-xs uppercase tracking-wide'
  return (
    <div className="bg-surface-card border border-border-default rounded-xl shadow-subtle overflow-x-auto">
      <table className="w-full text-sm font-body">
        <thead>
          <tr className="border-b border-border-default bg-surface-header">
            <th className={th}>Article</th>
            <th className={th}>Status</th>
            <th className={th}>Source</th>
            <th className={th}>Author</th>
            <th className={th}>Version</th>
            <th className={th}>Updated</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={6} className="px-4 py-10 text-center text-text-muted">
                No articles match these filters.
              </td>
            </tr>
          ) : (
            items.map((a) => (
              <tr key={a.id} className="border-b border-border-default last:border-b-0 align-top hover:bg-surface-subtle/60">
                <td className="px-4 py-3 max-w-md">
                  <Link
                    href={`/admin/approved-content/${a.id}`}
                    className="font-heading font-semibold text-brand-navy hover:text-brand-cyan-dark"
                  >
                    {a.title}
                  </Link>
                  {a.tags.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {a.tags.map((t) => (
                        <span
                          key={`${t.kind}:${t.value}`}
                          className="inline-flex items-center rounded-full bg-brand-navy/10 px-2 py-0.5 text-[10px] font-heading font-semibold text-brand-navy"
                        >
                          {t.value}
                        </span>
                      ))}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-col items-start gap-1">
                    <span className={`${BADGE} ${STATUS_BADGE[a.status]}`}>{STATUS_LABEL[a.status]}</span>
                    {a.needsReview && a.status !== 'retired' && (
                      <span className={`${BADGE} bg-warning/15 text-warning-strong`} title={a.reviewBy ? `Review by ${a.reviewBy}` : undefined}>
                        Needs review
                      </span>
                    )}
                    {a.leakCount > 0 && (
                      <span
                        className={`${BADGE} bg-error/10 text-error`}
                        title={`${a.leakCount} detail${a.leakCount === 1 ? '' : 's'} from the source client still in the text`}
                      >
                        Names its source client
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 text-text-secondary">{SOURCE_LABEL[a.source] ?? a.source}</td>
                <td className="px-4 py-3 text-text-secondary">{a.authorName ?? <span className="text-text-muted">—</span>}</td>
                <td className="px-4 py-3 text-text-secondary whitespace-nowrap">
                  v{a.currentVersion}
                  <div className="text-xs text-text-muted">
                    {a.approvedVersion ? `Approved: v${a.approvedVersion}` : 'Not approved yet'}
                  </div>
                </td>
                <td className="px-4 py-3 text-text-secondary whitespace-nowrap">{formatDate(a.updatedAt)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

function EmptyLibrary({ canEdit }: { canEdit: boolean }) {
  return (
    <div className="bg-surface-card border border-border-default rounded-xl p-8 shadow-subtle max-w-3xl">
      <h2 className="font-heading font-semibold text-lg text-brand-navy">No approved content yet</h2>
      <p className="font-body text-sm text-text-secondary mt-1">Articles come into the library in three ways:</p>
      <ul className="mt-4 space-y-3 font-body text-sm text-text-primary">
        <li>
          <span className="font-heading font-semibold">Import an article.</span> Paste text or upload a Word document
          written by an expert. It starts as a draft, the AI suggests facts to lock, and a reviewer approves it.
        </li>
        <li>
          <span className="font-heading font-semibold">Promote a client post.</span> Take a post already written for a
          client, strip out that client&rsquo;s details, and turn it into a neutral library draft.
        </li>
        <li className="text-text-muted">
          <span className="font-heading font-semibold">Brainstorm and generate.</span> Coming later.
        </li>
      </ul>
      {canEdit ? (
        <div className="mt-6 flex flex-wrap gap-2">
          <Link
            href="/admin/approved-content/new"
            className="rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 shadow-cyan-base transition-all hover:-translate-y-px hover:bg-brand-cyan-dark hover:shadow-cyan-glow"
          >
            Import article
          </Link>
          <Link
            href="/admin/content/promote"
            className="rounded-pill border border-brand-cyan text-brand-cyan-dark font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-brand-cyan/10"
          >
            Promote client posts
          </Link>
        </div>
      ) : (
        <p className="mt-6 font-body text-sm text-text-muted">A manager adds articles; you&rsquo;ll review them here.</p>
      )}
    </div>
  )
}
