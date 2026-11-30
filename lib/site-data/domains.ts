// Which hostnames belong to a client: the old site (website_url) and the
// rebuilt one (live_site_url), each with and without www. Staging hosts
// (*.vercel.app) never match a Search Console / Analytics / Bing property.

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function apex(host: string): string {
  return host.replace(/^www\./, '')
}

/** Apex hostnames for the client, most specific source first, de-duplicated. */
export function clientApexes(urls: Array<string | null | undefined>): string[] {
  const out: string[] = []
  for (const u of urls) {
    const h = hostOf(u)
    if (!h || h.endsWith('.vercel.app') || h === 'localhost') continue
    const a = apex(h)
    if (!out.includes(a)) out.push(a)
  }
  return out
}

/**
 * The domains a client's data may be matched on. One service account reads
 * every client's properties, so this is the cross-client boundary: only the
 * client's own website_url domain counts. live_site_url is NOT used — managers
 * can set it from the Visibility dialog, and a rebuilt site launches on the same
 * domain anyway (an admin updates website_url for a real domain change).
 */
export function matchableApexes(websiteUrl: string | null | undefined): string[] {
  return clientApexes([websiteUrl])
}
