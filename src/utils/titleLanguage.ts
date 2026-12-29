/**
 * An occasional title in another language, for variety across the grid.
 *
 * The choice is made here, by roll, rather than left to the model: told it "may"
 * use another language, a model either never does or does it every time. Rolling
 * per title keeps the share predictable — about one posted title in six, whichever
 * voice ends up being picked.
 */

export const TITLE_LANGUAGES = ['French', 'Italian', 'Spanish'] as const
export type TitleLanguage = (typeof TITLE_LANGUAGES)[number]

/** Share of titles written in another language */
export const TITLE_LANGUAGE_SHARE = 1 / 6

/**
 * Decide which titles in this run are written in another language.
 *
 * @param keys One key per title being written: the voice keys of a multi-voice
 *   run, or a single "" for a single-voice run.
 * @param rng Injected for tests; returns a number in [0, 1).
 * @returns key → language, only for the titles that rolled one.
 */
export function pickTitleLanguages(keys: string[], rng: () => number = Math.random): Record<string, TitleLanguage> {
  const picked: Record<string, TitleLanguage> = {}
  // Within one run, spread the languages rather than doubling up on one
  const pool = [...TITLE_LANGUAGES]
  for (const key of keys) {
    if (rng() >= TITLE_LANGUAGE_SHARE) continue
    if (!pool.length) pool.push(...TITLE_LANGUAGES)
    const [language] = pool.splice(Math.floor(rng() * pool.length), 1)
    picked[key] = language
  }
  return picked
}
