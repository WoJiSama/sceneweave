type JsonMode = 'keys' | 'copy' | 'copyDocument'

export function isSafeJsonKey(key: string): boolean {
  // Avoid hashing every decimal index of large terrain arrays.
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

/** Inspect descriptors before reading values, so validating or copying input never invokes its accessors. */
function visitJson(input: unknown, mode: JsonMode, previous?: ReadonlySet<object>): unknown {
  const copying = mode !== 'keys'
  const ancestors = new Set<object>()
  const checked = new Map<object, unknown>()

  function visit(value: unknown): unknown {
    if (value === null || typeof value !== 'object') {
      if (!copying || value === null || typeof value === 'string' || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value))) return value
      throw new Error('Expected a finite JSON value')
    }
    if (previous?.has(value)) return
    if (checked.has(value)) return checked.get(value)
    if (ancestors.has(value)) throw new Error('Blueprint input contains a circular reference')
    const array = Array.isArray(value)
    const prototype: unknown = Object.getPrototypeOf(value)
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
      throw new Error('Blueprint input must contain plain JSON objects and arrays')
    }
    const keys = Object.getOwnPropertyNames(value)
    if (copying && (Object.getOwnPropertySymbols(value).length || (array && keys.length !== value.length + 1))) {
      throw new Error('Expected JSON properties and dense arrays')
    }
    const copy: unknown[] | Record<string, unknown> | undefined = copying ? (array ? [] : {}) : undefined
    ancestors.add(value)
    for (const key of keys) {
      if (!isSafeJsonKey(key)) throw new Error(`Unsafe JSON key: ${key}`)
      const property = Object.getOwnPropertyDescriptor(value, key)!
      if (!('value' in property)) throw new Error(`JSON property must contain data: ${key}`)
      if (array && key === 'length') continue
      if (copying && !property.enumerable) throw new Error(`Non-enumerable JSON property: ${key}`)
      if (copying && array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) {
        throw new Error(`Invalid JSON array index: ${key}`)
      }
      const optional = mode === 'copyDocument' && !array && property.value === undefined
      const child = optional ? undefined : visit(property.value)
      if (Array.isArray(copy)) copy[Number(key)] = child
      else if (copy) copy[key] = child
    }
    ancestors.delete(value)
    checked.set(value, copy)
    return copy
  }
  return visit(input)
}

/** Check raw input before a schema can strip unknown keys or traverse extras. */
export function assertSafeJsonKeys(input: unknown): void {
  visitJson(input, 'keys')
}

/** Internal command path. Skip only objects from the previous validated
 * snapshot, never new data merely carrying the same IDs or field values. */
export function assertEditKeys(input: unknown, previous: ReadonlySet<object>) {
  visitJson(input, 'keys', previous)
}

/** An owned copy of a JSON value. Reject anything which would be lost or coerced by a JSON round trip. */
export function cloneSafeJson(input: unknown): unknown {
  return visitJson(input, 'copy')
}

/** World model objects can have explicitly undefined optional properties. */
export function cloneJsonDocument<T extends object>(input: T): T {
  return visitJson(input, 'copyDocument') as T
}

export function freezeSnapshot<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSnapshot(child)
    Object.freeze(value)
  }
  return value
}

/** Compare validated snapshots without serializing their media. Missing optional fields and undefined are equivalent. */
export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJsonValue(item, b[i]))
  if (Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left).filter(key => left[key] !== undefined)
  return keys.length === Object.keys(right).filter(key => right[key] !== undefined).length
    && keys.every(key => Object.hasOwn(right, key) && sameJsonValue(left[key], right[key]))
}
