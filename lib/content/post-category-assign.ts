// Category assignment for the two post writers (LLM resource drafts and
// verbatim article imports). A re-draft keeps the post's current categories;
// otherwise categories.json is seeded if needed and the post is classified.
import type { SessionSchema } from '@/types/session-schema'
import { DRAFT_BRANCH, FileNotFoundError, readFile } from '@/lib/github/repo-files'
import { CATEGORY_ID_RE, readCategoryIdsFromFrontmatter } from './blog-categories'
import { splitFile, type Frontmatter } from '@/lib/editor/frontmatter'
import { MAX_POST_CATEGORIES } from './category-slug'
import { ensureSeeded, type Actor } from './blog-categories-repo'
import { classifyPostCategories } from './post-category-classifier'
import { HELPER_CALL_CAP_MS, msUntil } from './generation-budget'

// Commit identity for a categories.json seed made by a background generator.
const GENERATOR_ACTOR: Actor = { name: 'Revaltus', email: null }

// Where a re-drafted idea's current post lives (null on a first draft).
export function existingPostPath(idea: { slug: string | null; draft_path: string | null }): string | null {
  if (!idea.slug) return null
  return idea.draft_path ?? `content/posts/${idea.slug}.md`
}

// Frontmatter of the existing draft-branch post: null when the file is missing
// or has none. Any other read failure propagates (callers decide how to cope).
export async function readExistingPostFrontmatter(githubRepo: string, path: string): Promise<Frontmatter | null> {
  try {
    const blob = await readFile(githubRepo, path, DRAFT_BRANCH)
    return splitFile(blob.content).frontmatter
  } catch (err) {
    if (err instanceof FileNotFoundError) return null
    throw err
  }
}

export async function resolvePostCategories(args: {
  githubRepo: string
  schema: SessionSchema
  existingPath: string | null
  // The existing post's frontmatter when the caller already read it (undefined
  // = read it here). Saves a second GitHub read on a re-draft.
  existingFrontmatter?: Frontmatter | null
  post: { title: string; excerpt: string; body: string }
  sessionId: string
  contentJobId: string | null
  // Epoch ms model work must finish by. Too close → skip seed + classify (the
  // re-draft read above still runs, so existing categories are never dropped).
  deadlineAt?: number
}): Promise<string[]> {
  if (args.existingPath) {
    // Any read failure propagates: classifying here could overwrite
    // categories an operator set on the existing post.
    const fm = args.existingFrontmatter !== undefined
      ? args.existingFrontmatter
      : await readExistingPostFrontmatter(args.githubRepo, args.existingPath)
    // Hand-edited frontmatter can carry malformed or too many ids.
    const ids = [...new Set(readCategoryIdsFromFrontmatter(fm).filter((id) => CATEGORY_ID_RE.test(id)))].slice(0, MAX_POST_CATEGORIES)
    if (ids.length > 0) return ids
  }

  if (msUntil(args.deadlineAt) < HELPER_CALL_CAP_MS) {
    console.warn(`[post-categories] No time left to classify "${args.post.title}" — saving without categories`)
    return []
  }

  try {
    const file = await ensureSeeded(args.githubRepo, args.schema, GENERATOR_ACTOR)
    return await classifyPostCategories({
      title: args.post.title,
      excerpt: args.post.excerpt,
      body: args.post.body,
      categories: file.categories,
      sessionId: args.sessionId,
      contentJobId: args.contentJobId,
      deadlineAt: args.deadlineAt,
    })
  } catch (err) {
    console.warn(`[post-categories] Category assignment skipped for "${args.post.title}":`, err)
    return []
  }
}
