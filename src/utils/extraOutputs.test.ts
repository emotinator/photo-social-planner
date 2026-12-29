import { describe, it, expect } from 'vitest'
import { normalizeExtras, buildOutputSchema, clampAltText, toStrictSchema } from './extraOutputs'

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

describe('clampAltText', () => {
  it('leaves text within the limit alone', () => {
    expect(clampAltText('Short.', 20)).toBe('Short.')
  })

  it('cuts at the last full sentence within the limit', () => {
    const text = 'First sentence here. Second sentence here. Third one runs well past the limit.'
    expect(clampAltText(text, 50)).toBe('First sentence here. Second sentence here.')
  })

  it('keeps a sentence that ends exactly at the limit', () => {
    expect(clampAltText('Exactly ten. More', 12)).toBe('Exactly ten.')
  })

  it('falls back to the last word, with an ellipsis, inside the limit', () => {
    const out = clampAltText('one two three four five six seven eight nine ten', 20)
    expect(out).toBe('one two three four…')
    expect(out.length).toBeLessThanOrEqual(20)
  })

  it('applies to model output', () => {
    const long = 'A sentence. '.repeat(120)
    const [alt] = normalizeExtras({ altText: [long] }, { altText: true }, 1).altText!
    expect(alt.length).toBeLessThanOrEqual(1000)
    expect(alt.endsWith('.')).toBe(true)
  })
})

describe('toStrictSchema', () => {
  it('drops item counts Claude rejects and closes every object', () => {
    const schema = buildOutputSchema({
      wantCaption: true,
      extraOutputs: { altText: true, threadsPost: true },
      imageCount: 5,
      voices: [{ key: 'poetic', description: 'lyrical' }, { key: 'dry', description: 'deadpan' }],
    })
    const strict = toStrictSchema(schema)
    const text = JSON.stringify(strict)
    expect(text).not.toContain('maxItems')
    expect(strict.properties.altText.minItems).toBe(1)
    expect(strict.properties.altText.description).toContain('5 total')
    expect(strict.additionalProperties).toBe(false)
    expect(strict.properties.poetic.additionalProperties).toBe(false)
    expect(strict.properties.poetic.required).toContain('threadsPost')
    // the original is left alone — Ollama still gets the exact count
    expect(schema.properties.altText.maxItems).toBe(5)
  })
})
