/** Mulberry32 advances a 32-bit state once per sample, including singleton picks. */
export function createSeededRng(seed: number) {
  if (!Number.isFinite(seed)) throw new RangeError('Expected a finite seed')
  let state = seed >>> 0
  function next(): number {
    state = (state + 0x6d2b79f5) >>> 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
  function int(min: number, max: number): number {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || !Number.isSafeInteger(max - min + 1)) {
      throw new RangeError('Expected an ordered integer range')
    }
    return min + Math.floor(next() * (max - min + 1))
  }
  function pick<T>(items: readonly T[]): T {
    if (!items.length) throw new RangeError('Cannot pick from an empty list')
    return items[int(0, items.length - 1)]
  }
  function snap(value: number, step = 100): number {
    if (!Number.isFinite(value) || !Number.isSafeInteger(step) || step < 1) throw new RangeError('Invalid grid')
    const result = Math.round(value / step) * step
    if (!Number.isSafeInteger(result)) throw new RangeError('Grid coordinate exceeds integer range')
    return result || 0
  }
  return { next, int, pick, chance: (probability: number) => next() < probability, snap }
}
