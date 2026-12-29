import type { TitleLength } from '../store'
import { getTitleSpec } from './prompts'
import { findTitleClash, type RepetitionContext, type TitleClash } from './repetition'

/**
 * Second line of defence against repeated titles.
 *
 * The generation prompt lists the titles and title words already used, which stops
 * most echoes but not all — measured on gemma4:26b, roughly one title in twenty-five
 * still reuses a word from the list it was told to avoid. So every generated title
 * is checked in code, and the ones that collide get one text-only retry: no images
 * to re-encode, so it costs a couple of seconds rather than a second full run.
 */

export interface TitleCandidate {
  /** JSON key the replacement comes back under — a voice key, or "title" for a single post */
  id: string
  title: string
  /** The copy the title heads, so a replacement still fits it */
  caption: string
}

export interface RetitleOutcome {
  /** id → the new title, only for candidates that were successfully replaced */
  replacements: Record<string, string>
  /** Candidates that still collide after the retry — surfaced to the user, not hidden */
  unresolved: { title: string; clash: TitleClash }[]
}

/** Asks the model for values for `keys`; resolves to whatever came back, keyed the same way. */
export type RetitleCall = (systemPrompt: string, userPrompt: string, keys: string[]) => Promise<Record<string, string>>

function describeClash(clash: TitleClash): string {
  return clash.kind === 'exact'
    ? `already used as a title`
    : `repeats "${clash.words.join('", "')}" from the earlier title "${clash.with}"`
}

export function buildRetitleSystemPrompt(titleWords: TitleLength, usedTitleWords: string[]): string {
  return `You are retitling social media posts for a photographer. Each post below has a working title that repeats one the photographer has already used, or a word from one, so it needs a different title.

For each post, write ONE replacement title. ${getTitleSpec(titleWords).instruction}

Rules:
- The title must suit that post's caption and keep its tone.
- It must not contain any of these already-used words, in any form (plural, -ing, -y and so on): ${usedTitleWords.join(', ')}
- Do not swap a synonym into the same slot ("Amber Glow" → "Golden Glow"). Find a different angle on the picture: the gesture, the mood, the styling, the light.
- English is the default. When English has nothing fresh left, a title in French, Italian or Spanish is welcome — but only a real, idiomatic phrase a native speaker would use, correctly spelled and accented, never a word-for-word translation of the rejected title. Use this sparingly: at most one title in this response.
- The replacement titles must not share a word with each other.

Respond ONLY with a JSON object: one key per post, exactly as given, whose value is the new title and nothing else.`
}

export function buildRetitleUserPrompt(clashing: { candidate: TitleCandidate; clash: TitleClash }[]): string {
  const posts = clashing
    .map(({ candidate, clash }) =>
      `- key "${candidate.id}"\n  rejected title: "${candidate.title}" (${describeClash(clash)})\n  caption: ${candidate.caption.trim() || '(none)'}`
    )
    .join('\n\n')
  return `Posts to retitle:\n\n${posts}`
}

function wordCount(title: string): number {
  return title.trim().split(/\s+/).filter(Boolean).length
}

/**
 * Check every candidate title against the remembered ones and retry the colliding
 * ones once. A replacement is only accepted if it is itself clean and within the
 * title length setting — otherwise the original stays and is reported as unresolved.
 */
export async function resolveTitleClashes(
  candidates: TitleCandidate[],
  repetition: RepetitionContext,
  titleWords: TitleLength,
  call: RetitleCall
): Promise<RetitleOutcome> {
  const outcome: RetitleOutcome = { replacements: {}, unresolved: [] }
  if (!repetition.usedTitles.length) return outcome

  const clashing = candidates
    .map((candidate) => ({ candidate, clash: findTitleClash(candidate.title, repetition.usedTitles) }))
    .filter((c): c is { candidate: TitleCandidate; clash: TitleClash } => !!c.clash)
  if (!clashing.length) return outcome

  let answers: Record<string, string> = {}
  try {
    answers = await call(
      buildRetitleSystemPrompt(titleWords, repetition.usedTitleWords),
      buildRetitleUserPrompt(clashing),
      clashing.map((c) => c.candidate.id)
    )
  } catch {
    // The retry is a nicety — a failed one must not take the finished run down with it
  }

  for (const { candidate, clash } of clashing) {
    // Models sometimes wrap the value in quotes or trail a full stop
    const next = String(answers[candidate.id] ?? '').trim().replace(/^["'“”]+|["'“”.]+$/g, '').trim()
    const tooLong = titleWords > 0 ? wordCount(next) > titleWords : next.length > 60
    const stillClashes = next ? findTitleClash(next, repetition.usedTitles) : null

    if (next && !tooLong && !stillClashes) {
      outcome.replacements[candidate.id] = next
    } else {
      outcome.unresolved.push({ title: candidate.title, clash })
    }
  }

  return outcome
}
