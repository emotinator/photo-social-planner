import { describe, it, expect } from 'vitest'
import { pickTitleLanguages, TITLE_LANGUAGES, TITLE_LANGUAGE_SHARE } from './titleLanguage'

/** Deterministic rng: mulberry32 */
function seeded(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('pickTitleLanguages', () => {
  it('picks about one title in six', () => {
    const rng = seeded(42)
    let picked = 0
    const total = 6000
    for (let i = 0; i < total; i++) picked += Object.keys(pickTitleLanguages([''], rng)).length
    expect(picked / total).toBeGreaterThan(TITLE_LANGUAGE_SHARE - 0.02)
    expect(picked / total).toBeLessThan(TITLE_LANGUAGE_SHARE + 0.02)
  })

  it('only uses the supported languages, and only the keys given', () => {
    const keys = ['warm', 'poetic', 'minimal']
    const out = pickTitleLanguages(keys, () => 0)
    expect(Object.keys(out)).toEqual(keys)
    for (const l of Object.values(out)) expect(TITLE_LANGUAGES).toContain(l)
  })

  it('spreads the languages within one run', () => {
    const out = pickTitleLanguages(['a', 'b', 'c'], () => 0)
    expect(new Set(Object.values(out)).size).toBe(3)
  })

  it('picks nothing when every roll misses', () => {
    expect(pickTitleLanguages(['a', 'b'], () => 0.99)).toEqual({})
  })
})
