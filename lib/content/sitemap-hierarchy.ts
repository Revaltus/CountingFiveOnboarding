// Parent pages dictate their children's URLs: a page whose `parent` is another
// page in the sitemap lives at `<parent url>/<its own last segment>`. Pure and
// client-safe (the Sitemap step runs it live as the operator edits).
//
// An existing page (status update/existing) that moves keeps its old address in
// `movedFrom`, which the redirect builder turns into a 301.
import { toSitePath } from './url-path'

export interface HierarchyPage {
  url: string
  title: string
  status?: string
  parent?: string
  movedFrom?: string
  directiveId?: string
}

const key = (u: string): string => u.trim().replace(/\/+$/, '').toLowerCase() || '/'
const clean = (u: string): string => toSitePath(u) ?? u.trim()
const lastSegment = (u: string): string => clean(u).split('/').filter(Boolean).pop() ?? ''
const isTopLevel = (parent: string | undefined): boolean => !parent?.trim() || key(clean(parent)) === '/'

export function normalizeSitemapHierarchy<T extends HierarchyPage>(pages: T[]): T[] {
  const byKey = new Map<string, number>()
  pages.forEach((p, i) => {
    const k = key(clean(p.url))
    if (!byKey.has(k)) byKey.set(k, i)
  })

  const resolved = new Map<number, string>()
  const resolving = new Set<number>()
  const taken = new Set<string>()

  const resolve = (i: number): string => {
    const done = resolved.get(i)
    if (done !== undefined) return done
    const page = pages[i]
    const own = clean(page.url)
    const parentIdx = isTopLevel(page.parent) ? undefined : byKey.get(key(clean(page.parent!)))
    let url = own
    // A missing parent or a parent cycle leaves the URL as entered. A page an
    // operator directive drives (bring/verbatim) is matched to that directive by
    // its source URL, so it never moves.
    if (!page.directiveId && parentIdx !== undefined && parentIdx !== i && !resolving.has(parentIdx)) {
      resolving.add(i)
      const parentUrl = resolve(parentIdx)
      resolving.delete(i)
      const seg = lastSegment(own)
      if (seg) url = `${parentUrl === '/' ? '' : parentUrl}/${seg}`
    }
    if (taken.has(key(url))) {
      const base = url
      for (let n = 2; taken.has(key(url)); n++) url = `${base}-${n}`
    }
    taken.add(key(url))
    resolved.set(i, url)
    return url
  }

  // Resolve in input order so the first page to claim a URL keeps it.
  pages.forEach((_, i) => resolve(i))

  return pages.map((p, i) => {
    const url = resolved.get(i)!
    const next: T = { ...p, url }
    const parentIdx = isTopLevel(p.parent) ? undefined : byKey.get(key(clean(p.parent!)))
    if (parentIdx !== undefined) next.parent = resolved.get(parentIdx)!

    const existing = p.status === 'update' || p.status === 'existing'
    const origin = p.movedFrom ?? clean(p.url)
    if (existing && key(origin) !== key(url)) next.movedFrom = origin
    else delete next.movedFrom
    return next
  })
}

/** Rename one page's URL, re-point its children at the new URL, then re-derive the hierarchy. */
export function renameSitemapPage<T extends HierarchyPage>(pages: T[], oldUrl: string, newUrl: string): T[] {
  const oldKey = key(clean(oldUrl))
  const renamed = pages.map((p) => {
    let next = p
    if (key(clean(p.url)) === oldKey) next = { ...next, url: newUrl, movedFrom: p.movedFrom ?? clean(p.url) }
    if (p.parent && key(clean(p.parent)) === oldKey) next = { ...next, parent: newUrl }
    return next
  })
  return normalizeSitemapHierarchy(renamed)
}

/** The page plus every page nested beneath it (by `parent`), as normalized keys. */
export function subtreeKeys(pages: HierarchyPage[], rootUrl: string): Set<string> {
  const out = new Set<string>([key(clean(rootUrl))])
  let grew = true
  while (grew) {
    grew = false
    for (const p of pages) {
      const k = key(clean(p.url))
      if (out.has(k) || !p.parent) continue
      if (out.has(key(clean(p.parent)))) {
        out.add(k)
        grew = true
      }
    }
  }
  return out
}

export const sitemapKey = (u: string): string => key(clean(u))
