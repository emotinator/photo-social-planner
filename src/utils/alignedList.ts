/**
 * Helpers for lists kept index-aligned with the image carousel (alt text).
 *
 * The list can be shorter than the carousel — images added after a run have no
 * entry yet — so it is padded to the carousel length before anything moves.
 */

export function moveAligned(list: string[], from: number, to: number, length: number): string[] {
  const padded = Array.from({ length: Math.max(length, list.length) }, (_, i) => list[i] ?? '')
  const [item] = padded.splice(from, 1)
  padded.splice(to, 0, item)
  return padded
}

export function removeAligned(list: string[], index: number): string[] {
  return list.filter((_, i) => i !== index)
}
