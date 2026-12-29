import { describe, it, expect } from 'vitest'
import type { RepetitionContext } from './repetition'
import { resolveTitleClashes } from './retitle'

const ctx: RepetitionContext = {
  usedTitles: ['Amber Glow', 'Midnight Sheer', 'Quiet Gaze'],
  usedTitleWords: ['amber', 'glow', 'midnight', 'sheer', 'quiet', 'gaze'],
  overusedTerms: [],
}
const candidates = [
  { id: 'a', title: 'Amber Glow', caption: 'x' },
  { id: 'b', title: 'Fresh Start', caption: 'y' },
  { id: 'c', title: 'Sheer Will', caption: 'z' },
  { id: 'e', title: 'Quiet Storm', caption: 'q' },
]

describe('resolveTitleClashes', () => {
  it('sends only the clashing titles, and keeps clean replacements', async () => {
    let sent: string[] = []
    const out = await resolveTitleClashes(candidates, ctx, 2, async (_s, _u, keys) => {
      sent = keys
      return { a: '"Clair-Obscur."', c: 'Midnight Run', e: 'Three Word Title' }
    })
    expect(sent).toEqual(['a', 'c', 'e'])
    // quotes and a trailing full stop are stripped
    expect(out.replacements).toEqual({ a: 'Clair-Obscur' })
    // a replacement that still clashes, or runs over the word limit, is not used
    expect(out.unresolved.map((u) => u.title)).toEqual(['Sheer Will', 'Quiet Storm'])
  })

  it('does not throw when the retry call fails', async () => {
    const out = await resolveTitleClashes(candidates, ctx, 2, async () => { throw new Error('boom') })
    expect(out.replacements).toEqual({})
    expect(out.unresolved).toHaveLength(3)
  })

  it('makes no call when nothing clashes', async () => {
    let called = false
    await resolveTitleClashes([{ id: 'b', title: 'Fresh Start', caption: '' }], ctx, 2, async () => { called = true; return {} })
    expect(called).toBe(false)
  })

  it('makes no call with no memory', async () => {
    let called = false
    await resolveTitleClashes(candidates, { usedTitles: [], usedTitleWords: [], overusedTerms: [] }, 2, async () => { called = true; return {} })
    expect(called).toBe(false)
  })
})
