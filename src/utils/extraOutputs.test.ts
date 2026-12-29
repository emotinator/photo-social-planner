import { describe, it, expect } from 'vitest'
import { normalizeExtras, buildOutputSchema } from './extraOutputs'

describe('normalizeExtras — alt text', () => {
  const want = { altText: true }

  it('pads a short array to one entry per image', () => {
    expect(normalizeExtras({ altText: ['a', 'b'] }, want, 3).altText).toEqual(['a', 'b', ''])
  })

  it('truncates a long array', () => {
    expect(normalizeExtras({ altText: ['a', 'b', 'c'] }, want, 2).altText).toEqual(['a', 'b'])
  })

  it('accepts a bare string as the first entry', () => {
    expect(normalizeExtras({ altText: ' a ' }, want, 2).altText).toEqual(['a', ''])
  })

  it('returns nothing when every entry is empty', () => {
    expect(normalizeExtras({ altText: ['', ''] }, want, 2).altText).toBeUndefined()
  })
})

describe('buildOutputSchema — alt text', () => {
  it('pins the alt text count to the image count', () => {
    const schema = buildOutputSchema({ wantCaption: false, extraOutputs: { altText: true }, imageCount: 5 })
    expect(schema.properties.altText).toMatchObject({ minItems: 5, maxItems: 5 })
  })

  it('keeps alt text at the top level of a multi-voice response', () => {
    const schema = buildOutputSchema({
      extraOutputs: { altText: true }, imageCount: 2,
      voices: [{ key: 'warm', description: 'w' }, { key: 'poetic', description: 'p' }],
    })
    expect(Object.keys(schema.properties)).toEqual(['altText', 'warm', 'poetic'])
    expect(schema.properties.warm.properties.altText).toBeUndefined()
  })
})
