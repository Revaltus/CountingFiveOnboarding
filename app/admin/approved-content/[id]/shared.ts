import type { Json } from '@/types/database'

// Shared types, class strings and fetch helper for the article workspace.

export interface SendClientOption {
  id: string
  firmName: string | null
  websiteUrl: string
  niches: string[]
}

export const inputCls =
  'w-full border border-border-default rounded-card px-3 py-2 text-sm font-body text-text-primary bg-surface-card focus:outline-none focus:border-brand-cyan disabled:bg-surface-subtle disabled:text-text-secondary'

export const selectCls =
  'rounded-pill border border-border-default bg-surface-card px-3 py-1 text-xs font-heading font-semibold text-brand-navy focus:outline-none focus:border-brand-cyan disabled:opacity-50'

export const primaryBtn =
  'rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 shadow-cyan-base transition-all hover:-translate-y-px hover:bg-brand-cyan-dark hover:shadow-cyan-glow disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0'

export const secondaryBtn =
  'rounded-pill border border-border-default text-text-secondary font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-surface-subtle disabled:opacity-50 disabled:cursor-not-allowed'

export const outlineCyanBtn =
  'rounded-pill border border-brand-cyan/40 text-brand-cyan-dark font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-brand-cyan/10 disabled:opacity-50 disabled:cursor-not-allowed'

export const dangerBtn =
  'rounded-pill border border-error/40 text-error font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-error/10 disabled:opacity-50 disabled:cursor-not-allowed'

export const cardCls = 'bg-surface-card border border-border-default rounded-xl p-5 shadow-subtle'

export const sectionTitleCls = 'font-heading text-sm font-semibold text-brand-navy'

export const errorBoxCls = 'rounded-card bg-error/10 px-3 py-2 font-body text-sm text-error'
export const warningBoxCls = 'rounded-card bg-warning/10 px-3 py-2 font-body text-sm text-warning-strong'
export const successBoxCls = 'rounded-card bg-success/10 px-3 py-2 font-body text-sm text-success'

export interface ApiResult<T> {
  ok: boolean
  status: number
  data: T | null
  error: string | null
}

// JSON fetch that always resolves; `error` carries the server's message verbatim.
export async function callApi<T>(url: string, method: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    let json: unknown = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    if (!res.ok) {
      const msg =
        json && typeof json === 'object' && 'error' in json && typeof (json as { error: unknown }).error === 'string'
          ? (json as { error: string }).error
          : `Request failed (${res.status})`
      return { ok: false, status: res.status, data: null, error: msg }
    }
    return { ok: true, status: res.status, data: json as T, error: null }
  } catch {
    return { ok: false, status: 0, data: null, error: 'Network error. Check your connection and try again.' }
  }
}

export function asRecord(v: Json | undefined | null): Record<string, Json | undefined> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Json | undefined>) : {}
}

export function asString(v: Json | undefined): string | null {
  return typeof v === 'string' ? v : null
}

export function asStringArray(v: Json | undefined): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function formatDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}
