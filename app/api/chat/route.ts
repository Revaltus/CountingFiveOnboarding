import { streamText, convertToModelMessages, stepCountIs, type UIMessage, type TextUIPart } from 'ai'
import { after } from 'next/server'
import { anthropic } from '@ai-sdk/anthropic'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { createServerClient } from '@/lib/supabase/server'
import { buildSystemPromptParts } from '@/lib/agent/system-prompt'
import { validatePhaseAdvance } from '@/lib/agent/phase-validators'
import { trimMessages } from '@/lib/agent/trim-messages'
import { applyChatUpdates, resolveGapsAfterUpdate, sanitizeChatUpdates } from '@/lib/agent/chat-updates'
import { readJsonBody } from '@/app/api/_json'
import { stampProvenance } from '@/lib/mbp/provenance'
import type { SessionSchema } from '@/types/session-schema'
import { recordTokenUsage } from '@/lib/content/token-usage'
import { CACHE_EPHEMERAL, extractCacheUsage } from '@/lib/content/cache-control'
import { INTERACTIVE_CHAT_MODEL, FAST_MODEL, FAST_CHAT_PROVIDER_OPTIONS, chatProviderOptions } from '@/lib/content/generation-tuning'
import { logAndFormatAiStreamError } from '@/lib/ai/ai-error'
import { runWhoisLookup } from '@/lib/whois/lookup'
import { asJson } from '@/lib/supabase/json-typed'
import { z } from 'zod'
import { NextResponse } from 'next/server'
import type { Database } from '@/types/database'
import type { GapItem } from '@/types/gap-item'
import { updateSessionWithCas } from '@/lib/session/schema-cas'
import { UUID_RE } from '@/lib/validation/uuid'

type Session = Database['public']['Tables']['sessions']['Row']
type Supabase = ReturnType<typeof createServerClient>

// Per-phase input-token targets from CLAUDE.md, checked against ACTUAL usage in
// onFinish (the request-time chars/4 estimate only catches the 5k hard ceiling).
const PHASE_INPUT_BUDGET: Record<number, number> = { 1: 1000, 2: 1000, 3: 3500, 4: 3000, 5: 1500, 6: 1500 }

// Per-session abuse cap: the processing flag serializes concurrent calls, but
// nothing bounded sequential volume — a leaked session URL could drain the
// Anthropic budget. 60 user messages/hour is far above any real conversation.
const MAX_MESSAGES_PER_HOUR = 60

interface ChatRequestBody {
  messages: UIMessage[]
  sessionId: string
}

// Shape check for the chat body. Runs BEFORE the processing lock is taken so a
// malformed request can never strand the lock.
function isChatRequestBody(body: unknown): body is ChatRequestBody {
  if (!body || typeof body !== 'object') return false
  const b = body as { messages?: unknown; sessionId?: unknown }
  if (typeof b.sessionId !== 'string' || !UUID_RE.test(b.sessionId)) return false
  if (!Array.isArray(b.messages)) return false
  return b.messages.every(
    (m: unknown) =>
      !!m && typeof m === 'object' &&
      typeof (m as { role?: unknown }).role === 'string' &&
      Array.isArray((m as { parts?: unknown }).parts)
  )
}

export async function POST(req: Request) {
  const body = await readJsonBody<unknown>(req)
  if (body instanceof NextResponse) return body
  if (!isChatRequestBody(body)) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const { messages, sessionId } = body

  // Onboarding is rep-driven and internal-only — the client self-serve chat is
  // retired. Every chat turn must come from an authenticated rep with access to
  // this session (admins pass; managers only for an assigned client — editors
  // and Site Owners are content-only and never reach onboarding).
  const access = await requireOnboardingSessionAccess(sessionId)
  if (access instanceof NextResponse) return access

  const supabase = createServerClient()

  // Explicit columns: this runs on every chat turn, and '*' dragged the large
  // mbp_content text + unused fields across the wire each time.
  const { data: session, error } = await supabase
    .from('sessions')
    .select('id, current_phase, schema_data, gap_list, website_url, processing, status, call_notes')
    .eq('id', sessionId)
    .single()

  if (error || !session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 })
  }

  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count: recentCount } = await supabase
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('session_id', sessionId)
    .eq('role', 'user')
    .gte('created_at', hourAgo)

  if ((recentCount ?? 0) >= MAX_MESSAGES_PER_HOUR) {
    return NextResponse.json(
      { error: 'Message limit reached — please wait a bit before continuing.' },
      { status: 429 }
    )
  }

  // Atomic lock: only set processing=true if it's currently false. We stamp
  // last_activity_at on acquire so a lock can be aged out — a run that died
  // mid-stream never reaches onFinish to clear the flag.
  const nowIso = new Date().toISOString()
  const { data: lockResult } = await supabase
    .from('sessions')
    .update({ processing: true, last_activity_at: nowIso })
    .eq('id', sessionId)
    .eq('processing', false)
    .select('id')

  let acquired = !!lockResult?.length
  if (!acquired) {
    // Self-heal a stuck lock: reclaim only if it's been "processing" with no
    // activity for >3 min (a real in-flight run updates within maxDuration).
    // The .lt guard makes this atomic — concurrent reclaims can't both win.
    const staleBefore = new Date(Date.now() - 3 * 60 * 1000).toISOString()
    const { data: reclaimed } = await supabase
      .from('sessions')
      .update({ processing: true, last_activity_at: nowIso })
      .eq('id', sessionId)
      .eq('processing', true)
      .lt('last_activity_at', staleBefore)
      .select('id')
    acquired = !!reclaimed?.length
  }
  if (!acquired) {
    return NextResponse.json({ error: 'Already processing' }, { status: 429 })
  }

  try {
    // Save incoming user message — skip the __init__ trigger. Inside the try so
    // a failure here still releases the lock (catch below).
    const lastMsg = messages[messages.length - 1]
    if (lastMsg?.role === 'user') {
      const textPart = lastMsg.parts.find((p): p is TextUIPart => p.type === 'text')
      const userText = textPart?.text ?? ''
      if (userText && userText !== '__init__') {
        const { error: insertErr } = await supabase.from('messages').insert({
          session_id: sessionId,
          role: 'user',
          content: userText,
        })
        if (insertErr) console.error('[chat] user message insert failed:', insertErr)
      }
    }

    // Stable rules first (cache breakpoint), then the per-turn phase/schema
    // block — a schema write between turns never invalidates the cached prefix.
    const systemParts = buildSystemPromptParts(session)
    const systemPrompt = `${systemParts.stable}\n\n${systemParts.dynamic}`
    const trimmed = trimMessages(messages)
    const modelMessages = await convertToModelMessages(trimmed)

    const modelName = [3, 4].includes(session.current_phase) ? 'sonnet' : 'haiku'
    const modelId = modelName === 'sonnet' ? INTERACTIVE_CHAT_MODEL : FAST_MODEL
    const model = anthropic(modelId)
    // effort/thinking options error on Haiku — the Haiku branch gets caching only.
    const providerOptions = modelName === 'sonnet' ? chatProviderOptions('low') : FAST_CHAT_PROVIDER_OPTIONS

    console.warn(
      `[model] phase=${session.current_phase} model=${modelName}`,
      `[messages] raw=${messages.length} trimmed=${trimmed.length}`,
      `[system-prompt] chars=${systemPrompt.length}`
    )

    // Soft guard: CLAUDE.md targets ~1k–3.5k input tokens depending on
    // phase, with 5k as the "stop and investigate" threshold. We can't
    // count Anthropic-correct tokens without the tokenizer, so a chars/4
    // estimate is good enough for an alert.
    const messageChars = trimmed.reduce(
      (acc, m) =>
        acc +
        m.parts.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0),
      0
    )
    const estimatedTokens = Math.ceil((systemPrompt.length + messageChars) / 4)
    if (estimatedTokens > 5000) {
      console.error(
        `[token-budget] EXCEEDED phase=${session.current_phase} ` +
          `estimated=${estimatedTokens} chars=${systemPrompt.length}`
      )
    }

    const result = streamText({
      model,
      providerOptions,
      system: [
        { role: 'system', content: systemParts.stable, providerOptions: CACHE_EPHEMERAL },
        { role: 'system', content: systemParts.dynamic },
      ],
      messages: modelMessages,
      tools: {
        update_session_data: {
          description: 'Update collected session fields and advance phase state.',
          inputSchema: z.object({
            updates: z
              .record(z.string(), z.unknown())
              .describe('Dotted/bracket field path → value pairs to merge into schema_data (e.g. "business.tagline", "niches[0].painPoints", or a nested object like "_meta")'),
            resolvedGaps: z
              .array(z.string())
              .optional()
              .describe('Gap field paths now resolved'),
            advancePhase: z
              .boolean()
              .optional()
              .describe('Set true only when current phase goals are fully complete'),
          }),
          execute: async ({ updates, resolvedGaps, advancePhase }) => {
            const result = await updateSessionSchema(
              supabase, sessionId, session, updates, resolvedGaps, advancePhase
            )
            return result
          },
        },
      },
      stopWhen: stepCountIs(5),
      // Client disconnect mid-stream fires onAbort, not onFinish — without this
      // the session stays locked until the 3-minute stale-lock reclaim.
      onAbort: async () => {
        try {
          await supabase.from('sessions').update({ processing: false }).eq('id', sessionId)
        } catch (err) {
          console.error('[chat] onAbort unlock failed:', err)
        }
      },
      // A mid-stream failure (Anthropic error, tool throw, timeout) fires neither
      // onFinish nor onAbort — without this the lock strands for up to 3 minutes
      // and every retry gets a 429 "Already processing". Release it here too.
      // Logging/classification happens once, in the response onError below.
      onError: async () => {
        try {
          await supabase.from('sessions').update({ processing: false }).eq('id', sessionId)
        } catch (err) {
          console.error('[chat] onError unlock failed:', err)
        }
      },
      onFinish: async ({ text, totalUsage, steps }) => {
        try {
          console.warn(
            `[tokens] session=${sessionId} input=${totalUsage.inputTokens} output=${totalUsage.outputTokens}`
          )
          // The budget is per request to the model: totalUsage sums every tool
          // step (each re-sends the full prompt), so compare the largest single
          // step's input instead.
          const budget = PHASE_INPUT_BUDGET[session.current_phase]
          const maxStepInput = maxStepInputTokens(steps)
          if (budget && maxStepInput !== null && maxStepInput > budget) {
            console.error(
              `[token-budget] phase=${session.current_phase} input=${maxStepInput} exceeds target=${budget}`
            )
          }
          await recordTokenUsage({
            task: 'onboarding',
            sessionId,
            createdBy: access.user.id,
            stage: 'onboarding',
            model: modelId,
            inputTokens: totalUsage.inputTokens,
            outputTokens: totalUsage.outputTokens,
            ...extractCacheUsage(totalUsage),
          })
          if (text) {
            await supabase.from('messages').insert({
              session_id: sessionId,
              role: 'assistant',
              content: text,
            })
          }
          await supabase
            .from('sessions')
            .update({ last_activity_at: new Date().toISOString(), processing: false })
            .eq('id', sessionId)
        } catch (err) {
          console.error('[chat] onFinish failed:', err)
          try {
            await supabase.from('sessions').update({ processing: false }).eq('id', sessionId)
          } catch { /* best effort */ }
        }
      },
    })

    // Surface a real, safe message to the client instead of the SDK default
    // (which masks stream errors as an empty string → a bare "— please try
    // again." banner with no explanation). logAndFormatAiStreamError logs the
    // real error under the [ai-error] tag, raises the credit-exhausted admin
    // banner when that's the cause, and classifies provider outages for the
    // client's error banner.
    return result.toUIMessageStreamResponse({
      onError: (error) => logAndFormatAiStreamError('onboarding-chat', error),
    })
  } catch (err) {
    await supabase.from('sessions').update({ processing: false }).eq('id', sessionId)
    throw err
  }
}

async function updateSessionSchema(
  supabase: Supabase,
  sessionId: string,
  originalSession: Pick<Session, 'website_url'>,
  rawUpdates: Record<string, unknown>,
  resolvedGaps?: string[],
  advancePhase?: boolean
): Promise<{ success: boolean; phaseAdvanced: boolean; blocked?: string }> {
  // The diff is applied inside a compare-and-swap: if anything else writes the
  // session between our read and our write (another tool step, an operator's
  // inline edit), the row is re-read and the same updates re-applied onto it.
  type Computed = {
    blocked?: string
    frozen?: boolean
    currentPhase: number
    newPhase: number
    websiteUrl: string | null
    columnUrl: string | null
  }
  let outcome: Computed
  try {
    outcome = await updateSessionWithCas<Computed>(supabase, sessionId, current => {
      // An approved session is frozen: the chat must never rewrite its data or
      // demote its status. Report it back so the model stops calling the tool.
      if (current.status === 'approved') {
        return {
          skip: true,
          result: { frozen: true, currentPhase: current.current_phase, newPhase: current.current_phase, websiteUrl: null, columnUrl: current.website_url },
        }
      }

      const currentSchema = (current.schema_data as Record<string, unknown>) ?? {}
      // The model sends `updates` as a field-path→value map — a MIX of dotted/bracket
      // paths ("business.tagline", "niches[0].painPoints") and whole nested objects
      // ("_meta": { phase3_completed_chunks: [...] }). sanitizeChatUpdates drops
      // server-owned `_meta` keys (review markers, mode); applyChatUpdates writes
      // each path directly onto the current schema so array siblings survive, and
      // re-unions the append-only Phase 3 step markers.
      const updates = sanitizeChatUpdates(rawUpdates)
      const mergedSchema = applyChatUpdates(currentSchema, updates)

      // The authoritative website URL lives in the `website_url` column, not in
      // schema_data. The phase-1 client agent collects contact info but never sets
      // schema.websiteUrl, so backfill it from the column — otherwise the phase-1
      // advance is silently blocked (and WHOIS below has no domain to look up).
      if (!mergedSchema.websiteUrl) {
        const columnUrl = current.website_url ?? originalSession.website_url
        if (columnUrl) mergedSchema.websiteUrl = columnUrl
      }

      const currentGaps = (current.gap_list as GapItem[]) ?? []
      // A gap resolves only when its field is actually filled in the merged schema
      // (robust to the model not echoing the exact path — positional niche paths
      // drift if niches are reordered). An explicit resolvedGaps entry for an
      // still-empty field is tagged model_skip and does NOT satisfy the gate.
      const updatedGaps = resolveGapsAfterUpdate(currentGaps, mergedSchema, resolvedGaps)

      const currentPhase = current.current_phase ?? 0
      let newPhase = currentPhase
      let blocked: string | undefined

      if (advancePhase) {
        const validationError = validatePhaseAdvance(currentPhase, mergedSchema, updatedGaps)
        if (validationError) {
          console.warn(`[phase-advance] Blocked phase ${currentPhase}→${currentPhase + 1}: ${validationError}`)
          // Don't advance — return the reason so the model knows it did NOT advance
          // and what to do next. This is an INTERNAL diagnostic: the framing tells
          // the model to act on it silently, never to echo the wording (or the step
          // marker tokens inside it) back to the user.
          blocked = `[INTERNAL diagnostic — do NOT repeat or paraphrase to the user] The phase did NOT advance: ${validationError}. Resolve it silently, then retry.`
        } else {
          newPhase = Math.min(currentPhase + 1, 7)
        }
      }

      // Staff onboarding has no separate wrap-up/thank-you phase — the rep reviews
      // and approves on the session page, and the chat surfaces a completion card.
      // Collapse Phase 6 so finishing assets (Phase 5) completes the session in one
      // step instead of stranding it at 6 waiting for turns that never come.
      const isStaffMode = (mergedSchema._meta as { mode?: string } | undefined)?.mode === 'staff'
      if (isStaffMode && newPhase === 6) newPhase = 7

      // Tag the fields the agent confirmed this turn as 'confirmed' provenance
      // (thin answers downgrade to 'thin'). resolvedGaps carries the dotted/bracket
      // paths; stamping is advisory metadata and never affects the phase gate above.
      const finalSchema = resolvedGaps?.length
        ? (stampProvenance(mergedSchema as unknown as SessionSchema, resolvedGaps, 'confirmed') as unknown as Record<string, unknown>)
        : mergedSchema

      // status / completed_at are only rewritten on an actual phase change — an
      // incidental field write must not reset them.
      const phaseChanged = newPhase !== currentPhase
      return {
        update: {
          schema_data: asJson(finalSchema),
          gap_list: asJson(updatedGaps),
          ...(phaseChanged
            ? {
                current_phase: newPhase,
                status: statusForPhase(newPhase),
                ...(newPhase === 7 ? { completed_at: new Date().toISOString() } : {}),
              }
            : {}),
        },
        result: {
          blocked,
          currentPhase,
          newPhase,
          websiteUrl: typeof mergedSchema.websiteUrl === 'string' ? mergedSchema.websiteUrl : null,
          columnUrl: current.website_url,
        },
      }
    })
  } catch (writeErr) {
    // A failed write must not throw out of the tool's execute (that crashes the
    // stream). Report it back as a blocked result so the model tells the rep to
    // resend rather than the session silently losing the answer.
    console.error('[chat] session update failed:', writeErr)
    return { success: false, phaseAdvanced: false, blocked: 'Could not save — please resend.' }
  }

  if (outcome.frozen) {
    return {
      success: false,
      phaseAdvanced: false,
      blocked: '[INTERNAL diagnostic — do NOT repeat to the user] This session is already approved; nothing was saved. Do not call update_session_data again.',
    }
  }
  const { currentPhase, newPhase, blocked } = outcome

  // Trigger WHOIS automatically when ADVANCING to Phase 2. Guarding on the
  // transition (not just newPhase === 2) prevents re-dispatching a lookup every
  // time the model writes incidental fields while the session sits at phase 2.
  if (newPhase === 2 && currentPhase < 2) {
    const domain = outcome.websiteUrl ?? outcome.columnUrl ?? originalSession.website_url

    if (domain) {
      // after() runs the lookup post-response but within maxDuration — a bare
      // fire-and-forget can be frozen/killed once the response returns on
      // serverless, stranding the session at Phase 2. The cron sweep is the
      // backstop for any that still don't complete.
      after(() =>
        runWhoisLookup(sessionId, domain).catch(err =>
          console.error('[WHOIS trigger] Failed:', err)
        )
      )
    } else {
      // No domain — skip WHOIS and advance directly to Phase 3
      const { error: skipErr } = await supabase
        .from('sessions')
        .update({ current_phase: 3, status: 'in_progress' })
        .eq('id', sessionId)
        .eq('current_phase', 2)
      if (skipErr) console.error('[chat] phase-2→3 skip update failed:', skipErr)
    }
  }

  return { success: true, phaseAdvanced: newPhase > currentPhase, blocked }
}

function statusForPhase(phase: number): string {
  if (phase === 0) return 'pending'
  if (phase === 7) return 'completed'
  return 'in_progress'
}

// Largest single-step input token count, or null when no step reported one.
function maxStepInputTokens(steps: ReadonlyArray<{ usage: { inputTokens?: number } }>): number | null {
  let max: number | null = null
  for (const step of steps) {
    const n = step.usage.inputTokens
    if (typeof n === 'number' && (max === null || n > max)) max = n
  }
  return max
}
