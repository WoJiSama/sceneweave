import { cloneSafeJson, isSafeJsonKey } from './safe-json.js'
import type { Audience, Id, PointMm, WorldDocumentV2 } from './world.js'

export function isSafeExtensionId(id: string): boolean {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) && isSafeJsonKey(id)
}

export interface ExtensionFilterContext {
  readonly audience: Audience
  readonly floorId: Id
  /** Detached and deeply frozen. Player hooks only see the audience projection. */
  readonly doc: WorldDocumentV2
  /** Resolve an explicitly published image without handing filters the private asset catalog. */
  readonly imageDataUrl?: (id: Id) => string | undefined
  readonly hasRestrictedSpaces?: boolean
  readonly isVisiblePosition?: (point: PointMm) => boolean
}

export interface CoreExtensionDescriptor<TState = unknown> {
  readonly id: string
  readonly version: number
  /** Validate detached wire data. The runtime state can differ from the JSON kept in the document. */
  parse?(raw: unknown): TState
  /** Only images explicitly referenced by this namespace are available to its publication filter. */
  publishedImageIds?(state: TState): readonly Id[]
  /** Receives parsed state for a player view. Returning undefined omits this namespace. */
  filterForAudience?(state: TState, ctx: ExtensionFilterContext): unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneExtensionMap(input: unknown): Record<string, unknown> {
  const extensions = cloneSafeJson(input)
  if (!isRecord(extensions)) throw new Error('Expected an object of extension payloads')
  for (const id of Object.keys(extensions)) {
    if (!isSafeExtensionId(id)) throw new Error(`Invalid extension ID: ${id}`)
  }
  return extensions
}

export class ExtensionRegistry {
  // Each registration owns its cleanup, even when the same descriptor is installed twice.
  private readonly entries = new Map<string, { descriptor: CoreExtensionDescriptor }>()

  register<TState>(descriptor: CoreExtensionDescriptor<TState>, options: { override?: boolean } = {}): () => void {
    const { id, version } = descriptor
    if (!isSafeExtensionId(id)) throw new Error(`Invalid extension ID: ${id}`)
    if (!Number.isFinite(version)) throw new Error(`Invalid extension version: ${version}`)
    if (this.has(id) && !options.override) throw new Error(`Extension already registered: ${id}`)
    const entry = { descriptor }
    this.entries.set(id, entry)
    return () => {
      if (this.entries.get(id) === entry) this.entries.delete(id)
    }
  }

  get(id: string): CoreExtensionDescriptor | undefined {
    return this.entries.get(id)?.descriptor
  }

  has(id: string): boolean {
    return this.entries.has(id)
  }

  list(): CoreExtensionDescriptor[] {
    return Array.from(this.entries.values(), entry => entry.descriptor)
  }

  validateDocumentExtensions(input: Record<string, unknown>): Record<string, unknown>
  validateDocumentExtensions(input: unknown): Record<string, unknown> | undefined
  validateDocumentExtensions(input: unknown): Record<string, unknown> | undefined {
    if (input === undefined) return undefined
    const extensions = cloneExtensionMap(input)
    for (const [id, raw] of Object.entries(extensions)) {
      const descriptor = this.get(id)
      if (descriptor?.parse) descriptor.parse(cloneSafeJson(raw))
    }
    return extensions
  }

  filterDocumentExtensions(doc: WorldDocumentV2, audience: Audience, floorId: Id,
    playerContext?: (floorId: Id) => Pick<ExtensionFilterContext, 'doc' | 'hasRestrictedSpaces' | 'isVisiblePosition'>): Record<string, unknown> | undefined {
    const property = Object.getOwnPropertyDescriptor(doc, 'extensions')
    if (!property) return undefined
    if (!('value' in property)) {
      if (audience === 'gm') throw new Error('Expected extension data')
      return undefined
    }
    const raw: unknown = property.value
    if (raw === undefined) return undefined
    if (audience === 'gm') return cloneExtensionMap(raw)
    // Only the audience projector knows all the visible floors, spaces and
    // attachments. Never supply a raw world as the fallback for a player hook.
    if (!isRecord(raw) || !playerContext) return undefined

    const published: Record<string, unknown> = {}
    let context: Pick<ExtensionFilterContext, 'doc' | 'hasRestrictedSpaces' | 'isVisiblePosition'> | undefined
    function imageDataUrl(id: Id) {
      const asset = Object.hasOwn(doc.assets, id) ? doc.assets[id] : undefined
      return asset?.mimeType !== 'model/gltf-binary' ? asset?.dataUrl : undefined
    }
    for (const [id, { descriptor }] of this.entries) {
      try {
        if (!descriptor.filterForAudience) continue
        const entry = Object.getOwnPropertyDescriptor(raw, id)
        if (!entry?.enumerable || !('value' in entry)) continue
        const wire = cloneSafeJson(entry.value)
        const state = descriptor.parse ? descriptor.parse(wire) : wire
        context ??= playerContext(floorId)
        const images = descriptor.publishedImageIds?.(state)
        const result = descriptor.filterForAudience(state, { audience, floorId, ...context,
          ...(images?.length && { imageDataUrl: (id: Id) => images.includes(id) ? imageDataUrl(id) : undefined }),
        })
        if (result !== undefined) published[id] = cloneSafeJson(result)
      } catch {
        // A broken parser or filter can suppress only its own publication.
      }
    }
    return Object.keys(published).length ? published : undefined
  }
}

export const coreExtensions = new ExtensionRegistry()
export type ExtensionOptions = { readonly extensions?: ExtensionRegistry } | ExtensionRegistry

export function resolveExtensionRegistry(options?: ExtensionOptions): ExtensionRegistry {
  return options instanceof ExtensionRegistry ? options : options?.extensions ?? coreExtensions
}
