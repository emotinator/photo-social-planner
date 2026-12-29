import { describe, it, expect } from 'vitest'
import type { Draft } from '../types'
import { buildRepetitionContext, findTitleClash, TITLE_MEMORY } from './repetition'
import { buildUserPrompt } from './prompts'

let n = 0
const draft = (o: Partial<Draft>): Draft => ({
  id: `d${n++}`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  status: 'planned', platform: 'instagram', images: [], title: '', caption: '', hashtags: [],
  templateFields: {}, notes: '', ...o,
})

const TEMPLATE = '[LLM Title]\n◾◾◾\n[LLM Caption] Swipe to see more of the set.\nShot by @elmererana.portraits\nShot with a Sony #A7R5 using a [User Lens Used] lens in studio with a Godox Flash Trigger'
const post = (title: string, caption: string, o: Partial<Draft> = {}) => draft({
  title,
  assembledPost: TEMPLATE.replace('[LLM Title]', title).replace('[LLM Caption]', caption).replace('[User Lens Used]', '85mm GM'),
  ...o,
})

const drafts = [
  post('Amber Glow', 'Silky light meeting skin, a quiet glow.', { plannedDate: '2027-01-05' }),
  post('Midnight Sheer', 'Glowing silk under a deep palette.', { plannedDate: '2027-01-03' }),
  post('Quiet Gaze', 'A look held.', { status: 'posted', plannedDate: '2026-12-20' }),
  post('Quiet Gaze', 'Again.', { status: 'posted', plannedDate: '2026-12-10' }),
  draft({ title: 'This is the first line of a caption that got cut...', status: 'draft' }),
  draft({ title: 'Untitled Draft', status: 'draft' }),
]
const boilerplate = `${TEMPLATE} 85mm GM 50mm`

describe('buildRepetitionContext — titles', () => {
  const ctx = buildRepetitionContext(drafts, boilerplate)

  it('remembers titles of every status, newest first, once each', () => {
    expect(ctx.usedTitles).toEqual(['Amber Glow', 'Midnight Sheer', 'Quiet Gaze'])
  })

  it('skips derived non-titles', () => {
    expect(ctx.usedTitles.some((t) => t.endsWith('...') || t === 'Untitled Draft')).toBe(false)
  })

  it('lists the words those titles used', () => {
    expect(ctx.usedTitleWords).toEqual(['amber', 'glow', 'midnight', 'sheer', 'quiet', 'gaze'])
  })

  it('caps the memory', () => {
    const many = Array.from({ length: TITLE_MEMORY + 20 }, (_, i) =>
      draft({ title: `Title ${i}`, plannedDate: `2027-01-${String(i % 28 + 1).padStart(2, '0')}` }))
    expect(buildRepetitionContext(many).usedTitles).toHaveLength(TITLE_MEMORY)
  })
})

describe('buildRepetitionContext — overused words', () => {
  it('reads template posts and groups word families', () => {
    const over = Object.fromEntries(buildRepetitionContext(drafts, boilerplate).overusedTerms.map((t) => [t.word, t.count]))
    expect(over.glow).toBe(2)
    expect(over.silk ?? over.silky).toBe(2)
  })

  it('counts planned posts only', () => {
    const over = buildRepetitionContext(drafts, boilerplate).overusedTerms.map((t) => t.word)
    expect(over).not.toContain('quiet')
  })

  it('ignores the template text and snippets, which recur by design', () => {
    const over = buildRepetitionContext(drafts, boilerplate).overusedTerms.map((t) => t.word)
    for (const w of ['swipe', 'godox', 'flash', 'studio', 'sony', 'lens', 'trigger']) expect(over).not.toContain(w)
    // …and would have been flagged without it
    expect(buildRepetitionContext(drafts).overusedTerms.map((t) => t.word)).toContain('godox')
  })

  it('ignores @handles and #tags', () => {
    const over = buildRepetitionContext(drafts).overusedTerms.map((t) => t.word)
    expect(over).not.toContain('elmererana')
    expect(over).not.toContain('portraits')
  })
})

describe('findTitleClash', () => {
  const used = ['Amber Glow', 'Midnight Sheer', 'Quiet Gaze']

  it('catches an exact repeat in any case', () => {
    expect(findTitleClash('amber glow', used)?.kind).toBe('exact')
  })

  it('catches a shared word in another form', () => {
    expect(findTitleClash('Glowing Ember', used)).toEqual({ kind: 'word', with: 'Amber Glow', words: ['glowing'] })
    expect(findTitleClash('Quietly Fierce', used)?.with).toBe('Quiet Gaze')
  })

  it('ignores function words', () => {
    expect(findTitleClash('The Sheer', used)?.words).toEqual(['sheer'])
  })

  it('passes a fresh title, accented ones included', () => {
    expect(findTitleClash('Clair-Obscur', used)).toBeNull()
    expect(findTitleClash('Mirada Perdida', used)).toBeNull()
    expect(findTitleClash('', used)).toBeNull()
  })

  it('compares accented words', () => {
    expect(findTitleClash('Éclat Doré', ['Éclat Noir'])?.words).toEqual(['éclat'])
  })
})

describe('buildUserPrompt', () => {
  it('carries the used titles and their words', () => {
    const prompt = buildUserPrompt('', 2, undefined, buildRepetitionContext(drafts, boilerplate))
    expect(prompt).toContain('"Amber Glow", "Midnight Sheer", "Quiet Gaze"')
    expect(prompt).toContain('amber, glow, midnight, sheer, quiet, gaze')
  })

  it('names the titles to write in another language', () => {
    expect(buildUserPrompt('', 1, undefined, undefined, { poetic: 'French' })).toContain('the "poetic" title in French')
    expect(buildUserPrompt('', 1, undefined, undefined, { '': 'Italian' })).toContain('the title in Italian')
    expect(buildUserPrompt('', 1)).not.toContain('For variety across my grid')
  })
})
