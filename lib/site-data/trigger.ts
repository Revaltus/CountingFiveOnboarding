// Fire an internal POST with the cron bearer (each call gets its own function
// invocation and time budget). Fails soft: the daily cron retries tomorrow.
export async function triggerInternal(path: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const base = process.env.NEXT_PUBLIC_APP_URL ?? process.env.VERCEL_URL
  const secret = process.env.CRON_SECRET
  if (!base || !secret) {
    console.warn('[site-data] trigger skipped — NEXT_PUBLIC_APP_URL or CRON_SECRET missing')
    return false
  }
  try {
    const res = await fetchImpl(`${base.startsWith('http') ? base : `https://${base}`}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: '{}',
    })
    return res.ok
  } catch (err) {
    console.error(`[site-data] trigger ${path} failed:`, err instanceof Error ? err.message : err)
    return false
  }
}
