import { z } from 'zod'
import type { VisualEnvironment } from '../visual/types.js'

export const mapMoods = ['neutral', 'daylight', 'overcast', 'warm-lit', 'damp', 'abandoned'] as const
export const mapMoodSchema = z.enum(mapMoods)
export type MapMood = z.infer<typeof mapMoodSchema>

const colors = {
  neutral: ['#FFFFFF', 0, 1, 135, 0, 0],
  daylight: ['#FFF1D8', .035, 1.02, 135, 100, .12],
  overcast: ['#C2D2D8', .11, .98, 135, 75, .12],
  'warm-lit': ['#DDC4A0', .13, .99, 55, 125, .14],
  damp: ['#6D8783', .12, .99, 135, 105, .17],
  abandoned: ['#929587', .09, .97, 135, 100, .17],
} as const

export function mapMoodEnvironment(mood: MapMood): VisualEnvironment {
  const [ambientColor, ambientOpacity, exposure, lightDirectionDeg, contactShadowMm, contactShadowOpacity] = colors[mood]
  return { ambientColor, ambientOpacity, exposure, lightDirectionDeg, contactShadowMm, contactShadowOpacity }
}
