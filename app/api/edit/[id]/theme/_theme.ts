import type { BrandJson } from '@/types/brand-json'
import type { DesignJson } from '@/types/design-json'
import type { ChatAttachmentDto } from '@/lib/design/chat-types'
import { CURATED_FONTS, typographyGfUrl } from '@/lib/content/type-pairing-catalog'
import { styleAxisHtmlAttributes, type StyleAxes } from '@/lib/design/style-axes'
import { logoSizeHtmlAttribute, type LogoSize } from '@/lib/design/logo-size'
import { layoutPresetHtmlAttributes, type LayoutPresets } from '@/lib/design/layout-presets'
import { LOGO_TONE_ATTRIBUTE } from '@/lib/design/logo-size'

// The four files the theme editor owns in a client site repo. brand.json +
// design.json are the source of truth; theme.css is regenerated from them (never
// hand-edited); design-overrides.css holds per-block polish.
export const BRAND_PATH = 'content/brand.json'
export const DESIGN_PATH = 'content/design.json'
export const OVERRIDES_PATH = 'content/design-overrides.css'
export const THEME_CSS_PATH = 'src/styles/theme.css'

export type ThemeSources = {
  palette: BrandJson['palette']
  typography: DesignJson['typography']
  roundness: DesignJson['roundness']
  density: DesignJson['density']
  visualFeel: DesignJson['visualFeel']
  /** Opt-in treatment flags (absent in design.json => default look). */
  headlineStyle: NonNullable<DesignJson['headlineStyle']>
  eyebrowStyle: NonNullable<DesignJson['eyebrowStyle']>
  darkSections: boolean
  /** design.json logo.size (template 2026.09.8); 'standard' when absent. */
  logoSize: LogoSize
  spacing: DesignJson['spacing']
  radius: DesignJson['radius']
  /** Design Studio style axes (normalized, non-default only; absent = all default). */
  style?: StyleAxes
  /** design.json layout presets (template 2026.09.9; normalized, non-default
   * only; absent = all default). */
  layout?: LayoutPresets
  /** GET /theme only: why the Controls' Layout presets are disabled (the
   * EFFECTIVE tier — draft marker ∩ deployed shell — lacks `layout-presets`),
   * or null when they are available. Absent ⇒ treat as unavailable. */
  layoutLock?: string | null
  /** The client's committed theme.css on draft — the real artifact the preview renders. */
  themeCss: string
  /** Per-client design-overrides.css on draft. */
  overridesCss: string
  /** brand.json logo as repo paths (null = unset / not a content asset). */
  logo?: ThemeLogo
  /** brand.json blob sha on draft — the guard for a logo upload. */
  brandSha?: string
}

/** POST /api/edit/[id]/theme/logo response (Controls + the Revise-with-AI chat). */
export interface LogoUploadResponse {
  ok: true
  path: string
  notices: string[]
  warning?: string
  /** With `attach`: the new logo as a Revise-with-AI chat attachment. */
  attachment?: ChatAttachmentDto
}

export type ThemeLogo = {
  primary: string | null
  footer: string | null
  tone: 'light' | 'dark' | null
}

// design.json files packaged before the Ink & Clay `accentFont` slot existed
// (and, defensively, any with a partial typography object) are missing font
// fields. Fill them with the template defaults so every consumer — the Theme
// Studio preview (compose-srcdoc), the font selectors, and generateThemeCss —
// always receives a complete typography and never calls a string method on
// undefined. Defaults mirror lib/content/design-json-builder.ts.
export function normalizeTypography(
  t: Partial<DesignJson['typography']> | undefined,
): DesignJson['typography'] {
  const headingFont = t?.headingFont || 'Public Sans'
  const bodyFont = t?.bodyFont || 'Public Sans'
  const accentFont = t?.accentFont || 'Fraunces'
  const pinnedFonts = Array.isArray(t?.pinnedFonts) ? t.pinnedFonts.filter((f) => CURATED_FONTS.includes(f)) : []
  const googleFontsUrl = t?.googleFontsUrl || typographyGfUrl({ headingFont, bodyFont, accentFont, pinnedFonts })
  return { headingFont, bodyFont, accentFont, googleFontsUrl, ...(pinnedFonts.length > 0 ? { pinnedFonts } : {}) }
}

// The <html> attributes a draft-theme preview sets on the live shell: the
// treatment flags, every style-axis attribute (null removes a live axis the
// draft no longer sets), the logo size and every layout-preset attribute (null
// removes a live preset). Mirrors lib/design/composed-theme.ts
// so the Controls preview and the design render route match every other
// composition site.
export function themeSourcesHtmlAttributes(
  sources: Pick<ThemeSources, 'headlineStyle' | 'eyebrowStyle' | 'style'> & Partial<Pick<ThemeSources, 'logoSize' | 'layout' | 'logo'>>,
): Record<string, string | null> {
  return {
    'data-headline': sources.headlineStyle,
    'data-eyebrow': sources.eyebrowStyle,
    ...styleAxisHtmlAttributes(sources.style),
    ...logoSizeHtmlAttribute(sources.logoSize),
    ...layoutPresetHtmlAttributes(sources.layout),
    // Mirrors the template's logoToneAttributes (only a light tone WITH a logo).
    ...(sources.logo
      ? { [LOGO_TONE_ATTRIBUTE]: sources.logo.tone === 'light' && sources.logo.primary ? 'light' : null }
      : {}),
  }
}

export type PreviewUrlInfo = {
  /** content_jobs.preview_url: an operator override, or the auto-derived Vercel address cached there. */
  previewUrl: string | null
  /**
   * Where effectiveUrl came from: 'override' = the operator typed it;
   * 'vercel' = the site's verified Vercel address (auto-derived, whether or
   * not it is cached in preview_url); 'siteUrl' = site.config siteUrl.
   */
  source: 'override' | 'vercel' | 'siteUrl'
  /** Canonical site.config.ts siteUrl on main — the fallback when no override. */
  configUrl: string | null
  /** What the preview will actually fetch: previewUrl ?? (verified Vercel address) ?? configUrl. */
  effectiveUrl: string | null
  /** Why the Vercel address couldn't be auto-detected, when the preview fell back to configUrl and the reason is known. */
  autoDetectError: string | null
}
