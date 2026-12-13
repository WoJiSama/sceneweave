import type { CoreExtensionDescriptor } from '@sceneweave/core'
import { z } from 'zod'

export const walkthroughSchema = z.object({
  cameraMode: z.enum(['free', 'third', 'first']).default('free'),
  headBob: z.boolean().default(true),
  fowEnabled: z.boolean().default(false),
  fowMode: z.enum(['warcraft', 'shroud']).default('warcraft'),
  visionRadiusM: z.number().min(4).max(60).default(14),
  blockSight: z.boolean().default(true),
  previewAsPlayer: z.boolean().default(true),
})

export type WalkthroughState = z.infer<typeof walkthroughSchema>
export const walkthroughCore: CoreExtensionDescriptor<WalkthroughState> = {
  id: 'walkthrough', version: 1,
  parse: raw => walkthroughSchema.parse(raw),
  filterForAudience(state, { audience }) {
    if (audience === 'gm') return state
    const { fowEnabled, fowMode, visionRadiusM, blockSight } = state
    return { fowEnabled, fowMode, visionRadiusM, blockSight }
  },
}
