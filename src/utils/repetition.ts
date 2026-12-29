import type { Draft } from '../types'

/**
 * Repetition-awareness context fed into the generation prompt so the LLM can
 * avoid making a run of posts feel same-y. Two memories with different lifetimes:
 *
 * - Titles: a rolling window of the most recent saved posts, whatever their status.
 *   A title is the most visible thing on the grid, so one that went out last week
 *   still counts as used — it only ages out once enough newer posts push it off.
 * - Descriptive words: currently-`planned` posts only. Deliberately NOT a cumulative
 *   blocklist: as posts move to `posted` they drop out and their words come back.
 */
export interface RepetitionContext {
  /** Recent titles, newest first — never reuse or rebuild one of these. */
  usedTitles: string[]
  /** The distinct words those titles are made of — off-limits for a new title. */
  usedTitleWords: string[]
  /** Descriptive words appearing in 2+ planned posts — ease off, favor fresh ones. */
  overusedTerms: { word: string; count: number }[]
}

/** How many recent posts' titles are remembered. */
export const TITLE_MEMORY = 60
/** Keep the prompt compact when titles run long — cap the banned-word list. */
const MAX_TITLE_WORDS = 150
/** Only words shared by at least this many planned posts count as "repetitive". */
const REPEAT_THRESHOLD = 2
/** Keep the prompt compact — surface only the worst offenders. */
const MAX_TERMS = 10
/** Ignore short words; descriptive terms of interest (glow, silk, golden) are 4+. */
const MIN_WORD_LEN = 4
/** Titles are a few words long, so short ones (ink, fit, hue) carry real weight. */
const MIN_TITLE_WORD_LEN = 3

/**
 * Common function words plus a few photography-generic nouns we never want to
 * flag as "repetitive" — these are expected to recur and aren't the descriptive
 * flourishes the feature targets. Tunable.
 */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'but', 'not', 'are', 'was', 'its', 'our', 'out', 'off', 'all', 'you', 'her', 'his', 'she', 'him', 'who', 'how', 'too',
  'this', 'that', 'these', 'those', 'with', 'from', 'your', 'yours', 'have', 'they',
  'them', 'their', 'there', 'here', 'what', 'when', 'where', 'which', 'while', 'would',
  'could', 'should', 'about', 'into', 'over', 'under', 'were', 'been', 'being', 'also',
  'just', 'like', 'then', 'than', 'some', 'such', 'very', 'much', 'more', 'most',
  'only', 'even', 'because', 'other', 'another', 'every', 'both', 'each', 'many',
  'will', 'shall', 'upon', 'onto', 'through', 'during', 'after', 'before', 'between',
  'photo', 'photos', 'photograph', 'photography', 'image', 'images', 'picture', 'pictures',
  'shot', 'capture', 'captured', 'post', 'today',
])

/**
 * Light suffix-normalization so a family of words (silk/silky, glow/glowing/glows)
 * collapses to one stem and counts together. Deliberately conservative: never
 * reduces a word below MIN_WORD_LEN, so it groups obvious variants without
 * aggressively mangling unrelated words.
 */
export function stem(word: string): string {
  for (const suffix of ['ing', 'ly', 'ed', 'es', 's', 'y']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= MIN_WORD_LEN) {
      return word.slice(0, word.length - suffix.length)
    }
  }
  return word
}

function tokenize(text: string, minLen: number = MIN_WORD_LEN): string[] {
  return (
    text
      .toLowerCase()
      // Handles and hashtags are credits and tags, not prose
      .replace(/[@#][\w.]+/g, ' ')
      // Accented letters included — a French title is still made of words
      .match(/[a-zà-öø-ÿ']+/g) || []
  )
    .map((w) => w.replace(/'/g, ''))
    .filter((w) => w.length >= minLen && !STOPWORDS.has(w))
}

/** The significant words of a title, as stems — the unit titles are compared by. */
export function titleWordStems(title: string): string[] {
  return tokenize(title, MIN_TITLE_WORD_LEN).map(stem)
}

/**
 * A saved draft's title is whatever the Plan tab derived at save time. With no
 * explicit title that is the first line of the post, cut off with an ellipsis —
 * a snippet of caption, not a title, and not worth remembering as one.
 */
function isRealTitle(title: string): boolean {
  return !!title && title !== 'Untitled Draft' && !title.endsWith('...') && title.length <= 60
}

/** Newest first: by planned date where there is one, otherwise by last edit. */
function recency(draft: Draft): string {
  return draft.plannedDate || (draft.updatedAt || '').slice(0, 10)
}

/**
 * @param boilerplate Text that recurs by design rather than by habit — template
 *   bodies, snippet options. A template's fixed lines ("Swipe to see more", the
 *   gear credit) sit in every assembled post, and without this they would top the
 *   overused list and crowd out the descriptive words it exists to catch.
 */
export function buildRepetitionContext(drafts: Draft[], boilerplate: string = ''): RepetitionContext {
  // ── Titles: rolling window over every saved post ──
  const usedTitles: string[] = []
  const usedTitleWords: string[] = []
  const seenTitles = new Set<string>()
  const seenTitleStems = new Set<string>()

  const byRecency = [...drafts].sort((a, b) => recency(b).localeCompare(recency(a)))
  for (const draft of byRecency) {
    if (usedTitles.length >= TITLE_MEMORY) break
    const title = draft.title?.trim()
    if (!title || !isRealTitle(title)) continue
    const key = title.toLowerCase()
    if (seenTitles.has(key)) continue
    seenTitles.add(key)
    usedTitles.push(title)

    for (const word of tokenize(title, MIN_TITLE_WORD_LEN)) {
      const s = stem(word)
      if (seenTitleStems.has(s)) continue
      seenTitleStems.add(s)
      if (usedTitleWords.length < MAX_TITLE_WORDS) usedTitleWords.push(word)
    }
  }

  // ── Descriptive words: planned posts only ──
  const planned = drafts.filter((d) => d.status === 'planned')
  const boilerplateStems = new Set(tokenize(boilerplate).map(stem))

  // For each stem: how many distinct posts used it, and which surface forms.
  const postsForStem = new Map<string, Set<number>>()
  const surfaceCounts = new Map<string, Map<string, number>>()

  planned.forEach((draft, postIdx) => {
    // Template-mode drafts keep their text in `assembledPost` and leave `caption` empty
    const words = tokenize(`${draft.title || ''} ${draft.caption || ''} ${draft.assembledPost || ''}`)
    for (const word of words) {
      const s = stem(word)
      if (boilerplateStems.has(s)) continue
      if (!postsForStem.has(s)) {
        postsForStem.set(s, new Set())
        surfaceCounts.set(s, new Map())
      }
      postsForStem.get(s)!.add(postIdx)
      const forms = surfaceCounts.get(s)!
      forms.set(word, (forms.get(word) || 0) + 1)
    }
  })

  const overusedTerms = [...postsForStem.entries()]
    .map(([s, posts]) => ({ word: pickSurfaceForm(surfaceCounts.get(s)!), count: posts.size }))
    .filter((t) => t.count >= REPEAT_THRESHOLD)
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, MAX_TERMS)

  return { usedTitles, usedTitleWords, overusedTerms }
}

/** How a candidate title collides with the remembered ones. */
export interface TitleClash {
  kind: 'exact' | 'word'
  /** The remembered title it collides with */
  with: string
  /** The shared words (surface form from the candidate), empty for an exact match */
  words: string[]
}

/**
 * Check a freshly generated title against the remembered ones. The prompt asks the
 * model to stay clear of them, but asking is not the same as getting — small models
 * in particular echo a word from the very list they were told to avoid.
 */
export function findTitleClash(title: string, usedTitles: string[]): TitleClash | null {
  const candidate = title.trim().toLowerCase()
  if (!candidate) return null

  const exact = usedTitles.find((t) => t.trim().toLowerCase() === candidate)
  if (exact) return { kind: 'exact', with: exact, words: [] }

  const words = tokenize(title, MIN_TITLE_WORD_LEN)
  for (const used of usedTitles) {
    const usedStems = new Set(titleWordStems(used))
    const shared = words.filter((w) => usedStems.has(stem(w)))
    if (shared.length) return { kind: 'word', with: used, words: shared }
  }
  return null
}

/** Display the most-used surface form of a stem (tie-break: shortest, then alpha). */
function pickSurfaceForm(forms: Map<string, number>): string {
  return [...forms.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]),
  )[0][0]
}
