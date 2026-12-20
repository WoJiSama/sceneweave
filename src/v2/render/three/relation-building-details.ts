import { BoxGeometry, CylinderGeometry, MeshStandardMaterial, RingGeometry } from 'three'
import type { RelationStyle3D } from '@sceneweave/core'
import { addWindow, type BuildingPieces, type DetailFinishes } from './building-detail-meshes.js'
import type { ResourceTracker } from './resource-tracker.js'

type RelationBuildingStyle = Exclude<NonNullable<RelationStyle3D['architecture']>, 'hearth'>
const balconyGlass = new WeakMap<ResourceTracker, MeshStandardMaterial>()

export function relationGlassFor(tracker: ResourceTracker) {
  let glass = balconyGlass.get(tracker)
  if (!glass) {
    glass = tracker.trackMaterial(new MeshStandardMaterial({ color: '#a4cfdb', roughness: .18,
      metalness: .18, opacity: .47, transparent: true, depthWrite: false }))
    balconyGlass.set(tracker, glass)
  }
  return glass
}

export function relationBuildingStyle(style?: RelationStyle3D): RelationBuildingStyle | undefined {
  return style?.architecture && style.architecture !== 'hearth' ? style.architecture : undefined
}

export function addRelationChimney(pieces: BuildingPieces, f: DetailFinishes, style: RelationStyle3D,
  bottom: number, surface: number, color?: string): [number, number, number] {
  const variant = relationBuildingStyle(style)
  const base = f.tint(variant === 'weathered' || variant === 'tropical' ? f.stone : f.iron, color ?? style.frame)
  const side = f.tint(variant === 'weathered' ? f.stone : f.iron, style.panel)
  const top = surface + (variant === 'utility' ? .84 : variant === 'modern' ? .56 : .77)
  if (variant === 'utility') {
    pieces.box('roof-exhaust-flashing', base, [.63, Math.max(.03, surface - bottom + .12), .52],
      [0, (surface + bottom + .12) / 2, 0])
    const y = top - .17
    pieces.add('roof-exhaust-stack', side, new CylinderGeometry(.145, .164, y - bottom, 10).translate(0, (y + bottom) / 2, 0))
    pieces.add('roof-exhaust-bend', side, new CylinderGeometry(.135, .145, .38, 10)
      .rotateX(Math.PI / 2).translate(0, y, .137))
    pieces.add('roof-exhaust-mouth', base, new RingGeometry(.112, .153, 12).translate(0, y, .33))
    for (const yBand of [surface + .15, surface + .39]) {
      pieces.add('roof-exhaust-collar', base, new CylinderGeometry(.173, .173, .065, 10).translate(0, yBand, 0))
    }
    return [0, y, .337]
  }
  if (variant === 'modern') {
    pieces.box('roof-hvac-curb', base, [.62, surface - bottom + .13, .57], [0, (bottom + surface + .13) / 2, 0])
    pieces.box('roof-hvac-housing', side, [.56, .40, .49], [0, top - .23, 0])
    pieces.box('roof-hvac-cover', base, [.61, .085, .58], [0, top - .023, 0])
    for (let i = 0; i < 5; i++) {
      pieces.box('roof-hvac-louvre', base, [.445, .025, .07], [0, top - .33 + i * .049, .255], true, -.3)
    }
    return [0, top + .05, 0]
  }
  if (variant === 'weathered') {
    pieces.box('roof-aged-stack', base, [.55, top - bottom, .54], [0, (top + bottom) / 2, 0])
    const courses = Math.max(2, Math.min(12, Math.ceil((top - bottom) / .128)))
    for (let i = 0; i < courses; i++) {
      const y = bottom + (top - bottom) * (i + .5) / courses
      const finish = i % 2 ? base : side
      for (const sign of [-1, 1]) {
        pieces.box('roof-aged-brick', finish, [.247, (top - bottom) / courses - .014, .037], [sign * .138, y, (i % 2 ? -.274 : .274)])
        pieces.box('roof-aged-brick', finish, [.037, (top - bottom) / courses - .014, .237], [(i % 2 ? .28 : -.28), y, sign * .136])
      }
    }
    pieces.box('roof-aged-pocket-cap', side, [.68, .083, .65], [0, top, 0])
    pieces.add('roof-aged-clay-pot', f.tint(f.roof, style.accent), new CylinderGeometry(.12, .139, .24, 10).translate(0, top + .14, 0))
    return [0, top + .26, 0]
  }
  const pot = f.tint(f.roof, color ?? style.accent)
  pieces.box('roof-coastal-vent-base', side, [.54, surface - bottom + .14, .48], [0, (bottom + surface + .14) / 2, 0])
  pieces.add('roof-coastal-vent-neck', pot, new CylinderGeometry(.157, .203, .5, 9).translate(0, top - .29, 0))
  pieces.add('roof-coastal-vent-cap', base, new CylinderGeometry(.06, .28, .15, 9).translate(0, top, 0))
  return [0, top + .09, 0]
}

export function addRelationDormer(p: BuildingPieces, f: DetailFinishes, style: RelationStyle3D,
  bottom: number, frontRoof: number, rearRoof: number, color?: string) {
  const variant = relationBuildingStyle(style)
  const head = Math.max(frontRoof + .56, rearRoof + .25)
  const back = -.49, front = .34
  const frame = f.tint(f.trim, color ?? style.frame), panels = f.tint(f.wall, style.panel)
  const cap = f.tint(f.roof, style.accent)
  const bevel = variant === 'tropical' ? .2 : variant === 'weathered' ? .1 : .052
  p.prism('roof-relation-dormer', panels, [[-.415, bottom], [.415, bottom], [.415, head - bevel],
    [.27, head], [-.27, head], [-.415, head - bevel]], back, front - back)
  if (variant === 'utility') {
    const iron = f.tint(f.iron, style.trim)
    p.box('roof-dormer-vent-frame', frame, [.677, .40, .074], [0, head - .27, front])
    for (let i = 0; i < 6; i++) p.box('roof-dormer-vent-fin', iron, [.60, .033, .077], [0, head - .41 + i * .052, front + .056],
      true, -.28)
  } else {
    addWindow(p, f, 0, head - .49, front, variant === 'modern' ? .66 : .54, .39)
    if (variant !== 'modern') for (const sign of [-1, 1]) {
      for (let i = 0; i < 5; i++) p.box('roof-dormer-shutter-louvre', frame, [.115, .041, .055],
        [sign * .345, head - .45 + i * .06, front + .069], true, -.29)
    }
  }
  p.box('roof-dormer-canopy', cap, [variant === 'tropical' ? 1.04 : .965, .067, 1.04],
    [0, head + .027, -.04], false, variant === 'tropical' ? .18 : .033)
  if (variant === 'tropical') for (let i = 0; i < 7; i++) {
    p.box('roof-dormer-palm-frond', i % 2 ? cap : frame, [.12, .034, 1.06], [(i - 3) * .142, head + .065, -.01], true, .18)
  }
}

export function addRelationAwning(p: BuildingPieces, f: DetailFinishes, style: RelationStyle3D, width: number, color?: string) {
  const variant = relationBuildingStyle(style)
  const frame = f.tint(f.iron, style.frame), panel = f.tint(variant === 'tropical' ? f.roof : f.iron, color ?? style.panel)
  const accent = f.tint(f.trim, style.accent)
  const depth = variant === 'tropical' ? .85 : .70
  const count = Math.max(3, Math.ceil(width / (variant === 'tropical' ? .145 : .30)))
  const strips = width / count
  const tilt = variant === 'tropical' ? .35 : .074
  p.box('facade-canopy-ledger', frame, [width + .06, .102, .078], [0, 0, .033])
  for (let i = 0; i < count; i++) {
    const x = (i + .5) * strips - width / 2
    p.box('facade-canopy-panel', i % 4 === 1 ? accent : panel, [strips - .004, .052, depth],
      [x, -depth * Math.sin(tilt) * .52, depth / 2 + .04], false, tilt)
  }
  const fore = depth + .014, noseY = -depth * Math.sin(tilt)
  p.box('facade-canopy-fascia', frame, [width + .055, .078, .052], [0, noseY, fore])
  for (const side of [-1, 1]) {
    const x = side * (width / 2 - .082)
    p.beam('facade-canopy-brace', frame, [x, -.42, .02], [x, noseY, fore - .08], .053)
    if (variant === 'utility') {
      p.beam('facade-canopy-conduit', accent, [x, -.41, .07], [x, -.067, .075], .026)
      p.box('facade-canopy-service-box', panel, [.16, .17, .115], [x, -.42, .088])
    }
  }
  if (variant === 'tropical') for (let i = 0; i < 5; i++) {
    const x = width * (.21 + i * .047)
    const hang = .13 + i % 3 * .053
    p.beam('facade-shell-chime-cord', frame, [x, noseY, fore - .068], [x, noseY - hang, fore - .068], .012, .012, true)
    p.add('facade-shell-chime', accent, new CylinderGeometry(.044, .018, .058, 6).translate(x, noseY - hang, fore - .068), true)
  }
}

export function addRelationBalcony(p: BuildingPieces, f: DetailFinishes, style: RelationStyle3D,
  width: number, tracker: ResourceTracker, color?: string) {
  const variant = relationBuildingStyle(style)
  const edge = width / 2 - .055, depth = .75, height = .80
  const frame = f.tint(variant === 'tropical' ? f.timber : f.iron, color ?? style.frame)
  const cap = f.tint(variant === 'tropical' ? f.timber : f.stone, style.panel)
  p.box('facade-relation-balcony-deck', cap, [width, .13, depth], [0, -.07, depth * .5])
  p.box('facade-relation-balcony-rail', frame, [width, .054, .061], [0, height, depth - .033])
  for (const sign of [-1, 1]) {
    const x = sign * edge
    p.box('facade-relation-balcony-post', frame, [.065, height, .068], [x, height * .5, depth - .028])
    p.box('facade-relation-balcony-rail', frame, [.053, .064, depth], [x, height - .006, depth * .5])
    p.beam('facade-relation-balcony-brace', frame, [x, -.52, .036], [x, -.11, depth - .04], .065)
  }
  if (variant === 'modern') {
    const glass = relationGlassFor(tracker)
    p.box('facade-balcony-glass', glass, [width - .14, .61, .024], [0, .432, depth - .039])
    for (const sign of [-1, 1]) p.box('facade-balcony-glass', glass, [.024, .61, depth - .085], [sign * edge, .432, depth * .5])
  } else for (const y of [.25, .47]) {
    p.box('facade-relation-balcony-rail', frame, [width, .045, .046], [0, y, depth - .033])
  }
}

export function addRelationLantern(p: BuildingPieces, f: DetailFinishes, style: RelationStyle3D,
  glow: MeshStandardMaterial, color?: string): readonly [number, number, number] {
  const variant = relationBuildingStyle(style)
  const metal = f.tint(variant === 'tropical' ? f.timber : f.iron, color ?? style.frame)
  const lampZ = variant === 'utility' || variant === 'modern' ? .133 : .232
  const y = -.044
  p.box('facade-relation-lamp-backplate', metal, [.145, .275, .048], [0, 0, .036])
  p.beam('facade-relation-lamp-arm', metal, [0, .095, .04], [0, .095, lampZ], .044)
  if (variant === 'utility' || variant === 'modern') {
    p.box('facade-relation-lamp-shield', metal, [.22, .165, .108], [0, y, lampZ - .041])
    p.box('facade-relation-lamp-diffuser', glow, [.175, .091, .034], [0, y, lampZ])
  } else {
    const sides = variant === 'tropical' ? 8 : 6
    p.add('facade-relation-lamp-diffuser', glow, new CylinderGeometry(.091, .067, .14, sides).translate(0, y, lampZ))
    p.add('facade-relation-lamp-hood', metal, new CylinderGeometry(.043, .106, .08, sides).translate(0, y + .11, lampZ))
    for (let i = 0; i < sides; i++) {
      const a = i / sides * Math.PI * 2, x = Math.cos(a) * .085, z = Math.sin(a) * .085
      p.beam('facade-relation-lamp-cage', metal, [x, y + .075, lampZ + z], [x * .75, y - .073, lampZ + z * .75], .015, .015, true)
    }
  }
  return [0, y, lampZ]
}
