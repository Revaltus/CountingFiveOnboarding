// Defensive coercers for model JSON and other untrusted shapes. Strings are
// trimmed; anything of the wrong type becomes empty.
export const asStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export const asStrArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean) : []

export const asObjArr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []
