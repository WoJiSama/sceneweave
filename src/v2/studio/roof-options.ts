import type { RoofStyle } from '@sceneweave/core'

export const roofStyles: Record<RoofStyle, string> = {
  gable: '双坡', hip: '四坡', gambrel: '折线顶', saltbox: '偏脊顶', battlement: '垛口平顶',
  spire: '尖顶', flat: '平顶', terrace: '天台', none: '无顶',
}

export const roofNames = { ...roofStyles, gable: '双坡顶', hip: '四坡顶' }
export const townRoofStyles = { ...roofStyles, flat: '栏杆天台', hip: '四坡尖顶' }

export function defaultPitchDeg(style: RoofStyle): number {
  switch (style) {
    case 'spire': return 56
    case 'hip': return 60
    case 'gambrel': return 45
    case 'gable':
    case 'saltbox': return 35
    default: return 0
  }
}
