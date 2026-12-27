import type { WorldDocumentV2 } from './world.js'

/** Internal provenance for trusted rows. A shallow Object.freeze on a
 * caller's object does not make it a validated, immutable WorldStore row. */
export const storeSnapshots = new WeakSet<WorldDocumentV2>()
