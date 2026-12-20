import { Group, MeshStandardMaterial, Vector3 } from 'three'
import type { RelationStyle3D } from '@sceneweave/core'
import { BuildingPieces, buildDetailFinishes } from './building-detail-meshes.js'
import type { ResourceTracker } from './resource-tracker.js'

const indicators = new WeakMap<ResourceTracker, Map<string, MeshStandardMaterial>>()

function indicator(tracker: ResourceTracker, color: string) {
  let palette = indicators.get(tracker)
  if (!palette) indicators.set(tracker, palette = new Map())
  let material = palette.get(color)
  if (!material) {
    material = tracker.trackMaterial(new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: .92, roughness: .43 }))
    palette.set(color, material)
  }
  return material
}

interface GateContext {
  style: RelationStyle3D
  tracker: ResourceTracker
  width: number
  height: number
  thickness: number
  center: number
  sill: number
  wallLength: number
  wallHeight: number
  outward: number
}

/** Stonework, ribs and indicators sit beside or above the clear opening. The wall owns the game aperture. */
export function mountRelationGate(parent: Group, { style, tracker, width, height, thickness,
  center, sill, wallLength, wallHeight, outward }: GateContext): Vector3[] {
  const { gate } = style
  const lamps: Vector3[] = []
  const face = buildDetailFinishes(tracker)
  const frame = face.tint(gate === 'wrought' || gate === 'airlock' || gate === 'portal' ? face.iron : face.stone, style.frame)
  const panel = face.tint(gate === 'airlock' || gate === 'portal' ? face.iron : face.stone, style.panel)
  const trim = face.tint(face.iron, style.trim)
  const accent = face.tint(gate === 'carved' ? face.timber : face.stone, style.accent)
  const half = width / 2
  const head = sill + height
  const widthOutside = Math.min(.26, width * .25, center - half, wallLength - center - half)
  const above = Math.min(.41, wallHeight - head + .23)
  if (widthOutside < .018 || above < .025) return lamps
  for (const side of outward ? [outward] : [1, -1]) {
    const leaf = new Group()
    leaf.name = `relation-gate-${gate}`
    leaf.position.set(center, sill, side * thickness / 2)
    if (side < 0) leaf.rotation.y = Math.PI
    parent.add(leaf)
    const p = new BuildingPieces(tracker)
    const jamb = widthOutside * (gate === 'portal' ? .65 : .89)
    const xJamb = half + jamb * .5
    const depth = gate === 'airlock' ? .17 : .12
    for (const direction of [-1, 1]) {
      const x = direction * xJamb
      p.box('gate-pier', frame, [jamb, height, depth], [x, height * .5, depth * .36])
      if (gate === 'voussoir' || gate === 'wrought') {
        const layers = Math.max(3, Math.min(9, Math.ceil(height / .28)))
        for (let step = 0; step < layers; step++) {
          const y = height * (step + .5) / layers
          p.box(gate === 'wrought' ? 'gate-brick-course' : 'gate-stone-course', step % 2 ? panel : accent,
            [jamb * (step % 2 ? .94 : 1.02), height / layers - .013, depth * .53], [x, y, depth * .83])
        }
      }
      if (gate === 'airlock') {
        const rail = direction * (half + jamb * .74)
        p.beam('gate-hydraulic-rod', panel, [rail, height * .13, .17], [rail, height * .83, .17], jamb * .17)
        p.beam('gate-hydraulic-cylinder', trim, [rail, height * .28, .17], [rail, height * .57, .17], jamb * .39)
        for (let index = 0; index < 4; index++) {
          p.box('gate-hazard-marker', accent, [jamb * .28, .036, .028], [x, height * .60 + index * .063, .149], false, -.27)
        }
      }
      if (gate === 'portal') p.box('gate-steel-reveal', panel, [jamb * .27, height, .19], [x, height / 2, .117])
      if (gate === 'carved') for (let step = 0; step < 5; step++) {
        const y = height * (.2 + step * .15)
        p.prism('gate-carved-diamond', accent, [[x, y + .054], [x - jamb * .28, y], [x, y - .054], [x + jamb * .28, y]], .086, .027)
      }
    }

    if (gate === 'voussoir' || gate === 'carved') {
      const segments = 9, border = Math.min(.18, above * .48)
      const lift = Math.min(above - border, width * .2)
      const ring = (angle: number, outside: boolean): [number, number] => [
        Math.cos(angle) * (half + Number(outside) * jamb),
        height + Math.sin(angle) * (lift + Number(outside) * border),
      ]
      for (let i = 0; i < segments; i++) {
        const from = Math.PI * i / segments + .011, to = Math.PI * (i + 1) / segments - .011
        const wedge = [ring(from, false), ring(to, false), ring(to, true), ring(from, true)]
        p.prism('gate-voussoir', i === 4 ? accent : i % 2 ? frame : panel, wedge, .016, i === 4 ? .16 : .12)
      }
    } else if (gate === 'wrought') {
      const y = height + above * .42
      for (const sign of [-1, 1]) for (let i = 0; i < 9; i++) {
        const point = (t: number): [number, number, number] => {
          const radius = Math.min(half * .52, above * .40) * (1 - .76 * t)
          const angle = t * Math.PI * 1.68
          return [sign * (half * .44 + Math.cos(angle) * radius), y + Math.sin(angle) * radius, .14]
        }
        p.beam('gate-iron-scroll', trim, point(i / 9), point((i + 1) / 9), .032)
      }
      p.box('gate-iron-lintel', trim, [width + jamb, above * .19, .14], [0, height + above * .11, .087])
    } else {
      p.box('gate-steel-header', frame, [width + jamb * 2, above * .64, depth], [0, height + above * .32, .077])
      p.box('gate-header-panel', panel, [width * .74, above * .29, .044], [0, height + above * .35, .159])
    }
    if (gate === 'airlock' || gate === 'portal') {
      const y = height + above * .36
      p.box('gate-indicator', indicator(tracker, style.light), [Math.min(.36, width * .23), Math.min(.055, above * .25), .027], [0, y, .193])
      lamps.push(leaf.localToWorld(new Vector3(0, y, .208)))
    }
    p.mount(leaf)
  }
  return lamps
}
