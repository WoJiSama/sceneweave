import { attachTokenKit, editToken } from '@sceneweave/core'
import type { TokenDesign, TokenKit, TokenPart, TokenVector } from '@sceneweave/core'

export interface PlacementSite { id: string; local: TokenVector; world: TokenVector }
type Attach = (design: TokenDesign, kit: TokenKit, parent: TokenPart, at?: TokenVector) => string
type Socket = (id: string, world: TokenVector) => TokenVector | undefined

export function placeTokenKit(design: TokenDesign, kit: TokenKit, selection: string, site: PlacementSite | undefined,
    rotation: TokenVector, paired: boolean, socket: Socket, attach: Attach) {
  let id = ''
  const next = editToken(design, draft => {
    const root = kit.parts[0]
    if (root.role === 'scenery' && draft.base === 'none') throw new Error('请先选择一种底座形状。')
    const hit = site && draft.parts.find(p => p.id === site.id)
    const world = hit && site?.world
    let parent = hit ?? draft.parts.find(p => p.id === selection) ?? draft.parts[0]
    let at = hit ? site?.local : undefined
    if (root.role === 'neck' && hit) {
      // A shoulder click can hit the armour or upper arm before it hits the torso.
      while (parent.role === 'gear' && parent.parent) parent = draft.parts.find(p => p.id === parent.parent)!
      if (parent.role === 'upperArm' && parent.parent) parent = draft.parts.find(p => p.id === parent.parent)!
    }
    if (paired) {
      while (parent.parent && parent.role !== 'segment' && parent.role !== 'body') {
        parent = draft.parts.find(p => p.id === parent.parent)!
      }
    }
    if (hit && world && parent.id !== hit.id) at = socket(parent.id, world)
    if (root.role === 'scenery' && parent.role !== 'scenery') {
      parent = draft.parts[0]
      const radius = draft.footprintMm / 2
      at = [world?.[0] ?? Math.min(380, Math.round(radius * .54)), root.at[1], world?.[2] ?? Math.min(240, Math.round(radius * .34))]
    }
    if (paired) {
      const [x, y, z] = at ?? root.at
      const span = Math.abs(x) < Math.abs(root.at[0]) * .45 ? Math.abs(root.at[0]) : Math.abs(x)
      at = [Math.sign(root.at[0] || 1) * Math.max(1, span), y, z]
    }
    id = attach(draft, kit, parent, at)
    const part = draft.parts.find(p => p.id === id)!
    part.rotation = part.rotation.map((angle, axis) => ((angle + rotation[axis] + 540) % 360) - 180) as TokenVector
    if (paired && at) {
      const mirrored = attachTokenKit(draft, kit, parent.id, [-at[0], at[1], at[2]], true)
      draft.parts.find(p => p.id === mirrored)!.rotation = [part.rotation[0], -part.rotation[1], -part.rotation[2]]
    }
  })
  return { next, id, parent: next.parts.find(p => p.id === next.parts.find(p => p.id === id)!.parent)!,
    added: next.parts.filter(p => !design.parts.some(existing => existing.id === p.id)).map(p => p.id) }
}
