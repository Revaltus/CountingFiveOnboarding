import type { createServerClient } from '@/lib/supabase/server'
import { DEFAULT_INDUSTRY } from '@/lib/content/industries'
import { asJson } from '@/lib/supabase/json-typed'

type ServerClient = ReturnType<typeof createServerClient>

// The batch an onboarding library selection points at for an approved article:
// the newest batch already pinned to its approved version, else a new empty
// one. content_job_library_selections keys on batches, so this is how an
// approved article joins the existing picker without a second selection table.
export async function libraryBatchForArticle(
  supabase: ServerClient,
  articleId: string,
  createdBy: string,
): Promise<string | null> {
  const { data: article } = await supabase
    .from('approved_articles')
    .select('status, approved_version')
    .eq('id', articleId)
    .maybeSingle()
  if (!article?.approved_version || article.status === 'retired') return null
  const version = article.approved_version

  const { data: existing } = await supabase
    .from('blog_batches')
    .select('id')
    .eq('approved_article_id', articleId)
    .eq('approved_version', version)
    .eq('approved_attribution', false)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (existing) return existing.id

  const { data: v } = await supabase
    .from('approved_article_versions')
    .select('title, summary')
    .eq('article_id', articleId)
    .eq('version', version)
    .maybeSingle()
  if (!v) return null
  const { data: batch, error } = await supabase
    .from('blog_batches')
    .insert({
      title: v.title,
      angle: null,
      target_keyword: null,
      secondary_keywords: asJson([]),
      rationale: v.summary,
      created_by: createdBy,
      status: 'complete',
      content_type: 'thought-leadership',
      industry: DEFAULT_INDUSTRY,
      approved_article_id: articleId,
      approved_version: version,
    })
    .select('id')
    .single()
  if (error || !batch) {
    console.error('[approved-content] library batch create failed:', error?.message)
    return null
  }
  return batch.id
}
