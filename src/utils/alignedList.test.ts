import { describe, it, expect } from 'vitest'
import { moveAligned, removeAligned } from './alignedList'

describe('alt text alignment', () => {
  it('moves an entry with its image', () => {
    expect(moveAligned(['a', 'b', 'c'], 0, 2, 3)).toEqual(['b', 'c', 'a'])
    expect(moveAligned(['a', 'b', 'c'], 2, 0, 3)).toEqual(['c', 'a', 'b'])
  })

  it('pads a short list before moving', () => {
    // two alt texts, four images: the image without one moves as an empty slot
    expect(moveAligned(['a', 'b'], 3, 0, 4)).toEqual(['', 'a', 'b', ''])
  })

  it('drops the entry of a removed image', () => {
    expect(removeAligned(['a', 'b', 'c'], 1)).toEqual(['a', 'c'])
  })
})
