import { terrainRandomUnit } from '../terrain-generation/field.js'
import type { VersionRef } from '../model/scene.js'
import type { VisualSampleArt } from './sample-art.js'

export const CANYON_MATERIAL_IDS = {
  trail: 'canyon-material-v1-trail', stone: 'canyon-material-v1-stone',
  gravel: 'canyon-material-v1-gravel', water: 'canyon-material-v1-water',
} as const
export const CANYON_PLANT_DEFINITION_IDS = {
  oak: 'canyon-prop-v1-oak', oakSpur: 'canyon-prop-v1-oak-spur',
  pine: 'canyon-prop-v1-pine', brush: 'canyon-prop-v1-brush',
} as const

export const compactCanyonId = (id: string) => `${id}-compact`
const canyonCanopies = new Set([CANYON_PLANT_DEFINITION_IDS.oak, CANYON_PLANT_DEFINITION_IDS.oakSpur, CANYON_PLANT_DEFINITION_IDS.pine]
  .flatMap(id => [id, compactCanyonId(id)]))
export const isCanyonCanopy = (ref?: VersionRef | null) => ref?.version === 1 && canyonCanopies.has(ref.id)

type MaterialKey = keyof typeof CANYON_MATERIAL_IDS
type PlantKey = keyof typeof CANYON_PLANT_DEFINITION_IDS
export const canyonArtAssetId = (key: string) => `canyon-art-v1-${key}`
const authoredAssets = new Set([...Object.keys(CANYON_MATERIAL_IDS), ...Object.keys(CANYON_PLANT_DEFINITION_IDS)]
  .flatMap(key => [canyonArtAssetId(key), compactCanyonId(canyonArtAssetId(key))]))
export const usesCanyonOriginalPaint = (assetId: string) => authoredAssets.has(assetId)
export const isCanyonMaterial = (id: string | undefined, key: MaterialKey) =>
  id === CANYON_MATERIAL_IDS[key] || id === compactCanyonId(CANYON_MATERIAL_IDS[key])

const size = 512
const n = (value: number) => Math.round(value * 10) / 10
const point = (x: number, y: number) => `${n(x)} ${n(y)}`
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${body}</svg>`
function stream(seed: string) {
  let i = 0
  return () => terrainRandomUnit(seed, String(i++))
}

const surfaces = {
  trail: { name: '石粉砾面小路', tileMm: 2860, tags: ['soil', 'path', 'gravel'], base: '#DFCAB0',
    fine: ['#9A836A', '#B69D82', '#F0DCC0', '#FFF0D5'], coarse: ['#6F6152', '#9A846C', '#CAB49A', '#EEDCC3'], stones: 120 },
  stone: { name: '细砂风化岩', tileMm: 3640, tags: ['stone', 'rock'], base: '#A99889',
    fine: ['#76655D', '#988172', '#B6A28E', '#D1BCA4'], coarse: ['#74635B', '#89776C', '#C0AB97', '#D1BDA8'], stones: 43 },
  gravel: { name: '岩脚碎砾与泥沙', tileMm: 2480, tags: ['gravel', 'stone', 'sand'], base: '#9D8B76',
    fine: ['#736558', '#85735F', '#B6A087', '#CAAE8D'], coarse: ['#574D43', '#7F6C60', '#B1A094', '#C6B198'], stones: 125 },
  water: { name: '山溪青灰水底', tileMm: 4400, tags: ['water'], base: '#446A74',
    fine: ['#355763', '#416473', '#597F89', '#6E9295'], coarse: ['#365761', '#406673', '#589095', '#79A4A6'], stones: 39 },
} satisfies Record<MaterialKey, { name: string; tileMm: number; tags: string[]; base: string; fine: string[]; coarse: string[]; stones: number }>

/** Wrap the few brush marks crossing a tile boundary at their true scale. */
function tiled(x: number, y: number, radius: number, draw: (x: number, y: number) => string) {
  const xs = [x], ys = [y]
  if (x < radius) xs.push(x + size)
  if (x > size - radius) xs.push(x - size)
  if (y < radius) ys.push(y + size)
  if (y > size - radius) ys.push(y - size)
  return xs.flatMap(x => ys.map(y => draw(x, y))).join('')
}

function groundTile(key: MaterialKey) {
  const spec = surfaces[key], next = stream(`canyon/v1/material/${key}`)
  const paths = spec.coarse.map(() => ''), glints = ['', ''], trail = key === 'trail'
  let pigment = '', grains = ''
  const gradients = spec.fine.map((color, i) =>
    `<radialGradient id="pigment${i}"><stop offset="0" stop-color="${color}" stop-opacity=".32"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`).join('')
  for (let i = 0; i < 34; i++) {
    const x = next() * size, y = next() * size, rx = 21 + next() * 69, ry = rx * (.36 + next() * .50)
    pigment += tiled(x, y, rx, (x, y) =>
      `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="url(#pigment${i % spec.fine.length})"/>`)
  }
  for (let i = 0; i < 790; i++) {
    const x = next() * size, y = next() * size, rx = .48 + next() ** 1.6 * 2.65, ry = rx * (.39 + next() * .55)
    grains += tiled(x, y, rx, (x, y) =>
      `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="${spec.fine[i % spec.fine.length]}" opacity="${n(.20 + i % 5 * .10)}"/>`)
  }
  const gravelSites = trail ? Array.from({ length: 10 }, () => ({ x: next() * size, y: next() * size, spread: 18 + next() * 36 })) : []
  if (trail) for (let i = 0; i < 63; i++) {
    const x = next() * size, y = next() * size, length = 4 + next() ** 2 * 39, angle = next() * Math.PI * 2
    const dx = length * Math.cos(angle), dy = length * Math.sin(angle), width = 1.3 + next() * 2.3
    grains += tiled(x, y, length, (x, y) =>
      `<path d="M${point(x, y)}q${point(dx * .56 + dy * .12, dy * .56 - dx * .12)} ${point(dx, dy)}" fill="none" stroke="${spec.fine[i % spec.fine.length]}" stroke-width="${n(width)}" opacity=".32"/>`)
  }
  for (let i = 0; i < spec.stones; i++) {
    let x = next() * size, y = next() * size
    const r = 1.75 + next() ** 1.55 * (key === 'gravel' ? 9.9 : trail ? 6.1 : 6.5)
    if (trail && i % 3 !== 0) {
      const site = gravelSites[i % gravelSites.length], angle = next() * Math.PI * 2, offset = Math.sqrt(next()) * site.spread
      x = (site.x + Math.cos(angle) * offset + size) % size
      y = (site.y + Math.sin(angle) * offset * .62 + size) % size
    }
    const angle = next() * Math.PI * 2, aspect = .48 + next() * .39
    const cs = Math.cos(angle), sn = Math.sin(angle)
    const chip = [-1, -.42, .47, 1, .33, -.73].map((u, j) => {
      const v = [-.07, -.72, -.57, -.11, .62, .36][j] * (.80 + next() * .39) * aspect
      return [(u * cs - v * sn) * r, (u * sn + v * cs) * r]
    })
    paths[i % paths.length] += tiled(x, y, r * 1.2, (x, y) => `M${chip.map(([u, v]) => point(x + u, y + v)).join('L')}Z`)
    if (r > 3.1 && i % 3 !== 0) glints[i % 2] += tiled(x, y, r * 1.2, (x, y) =>
      `M${point(x + chip[1][0], y + chip[1][1])}L${point(x + chip[2][0] * .81, y + chip[2][1] * .72)}L${point(x, y)}Z`)
  }
  return svg(`<defs>${gradients}</defs><rect x="0" y="0" width="${size}" height="${size}" fill="${spec.base}"/>${pigment}${grains}`
    + paths.map((path, i) => `<path d="${path}" fill="${spec.coarse[i]}" opacity="${trail && i < 2 ? '.53' : '.68'}"/>`).join('')
    + glints.map((path, i) => `<path d="${path}" fill="${spec.fine[2 + i]}" opacity=".76"/>`).join(''))
}

type Crown = [x: number, y: number, radius: number]
const oak: Crown[] = [[164, 211, 73], [230, 153, 83], [312, 137, 72], [347, 211, 91], [390, 278, 65],
  [357, 351, 85], [282, 380, 76], [216, 321, 84], [146, 310, 77], [116, 250, 57], [247, 240, 97], [307, 271, 79]]
const spur: Crown[] = [[126, 196, 79], [207, 140, 83], [297, 124, 62], [373, 178, 57], [408, 229, 49],
  [333, 273, 68], [289, 358, 73], [214, 390, 61], [151, 339, 78], [107, 263, 62], [209, 247, 97], [278, 234, 82]]
const hazel: Crown[] = [[161, 147, 63], [229, 113, 56], [287, 170, 77], [351, 195, 82], [407, 260, 60],
  [337, 317, 77], [287, 371, 67], [215, 357, 76], [172, 300, 79], [118, 239, 62], [221, 223, 85], [269, 270, 69]]
const oakColors = ['#192B26', '#264237', '#375642', '#537446', '#7C955A', '#A5B969', '#D1D990']
const spurColors = ['#152B28', '#23443B', '#335949', '#4A7350', '#76975D', '#91AE6C', '#C0CF82']
const brushColors = ['#223326', '#344735', '#4A5F3A', '#5E7444', '#789156', '#9DA466', '#C1C181']

/** A lobe has a dark serrated hanging edge, a lit crown and broken leaf sprays. */
function broadleaf(key: PlantKey, crowns: Crown[], colors: string[]) {
  const next = stream(`canyon/v1/crown/${key}`)
  const pigments = colors.map(() => '')
  const highlights = [1, 2, 3, 4].map(i => `<radialGradient id="crown${i}" cx=".29" cy=".25" r=".82">`
    + `<stop offset="0" stop-color="${colors[i + 1]}"/><stop offset=".38" stop-color="${colors[i]}"/><stop offset=".72" stop-color="${colors[Math.max(0, i - 1)]}"/><stop offset="1" stop-color="${colors[0]}"/></radialGradient>`).join('')
  let body = `<defs>${highlights}</defs><path d="M253 270Q238 199 209 150M255 267Q314 267 348 209M250 277Q206 310 154 321M257 278Q277 338 312 373" fill="none" stroke="#5A4E36" stroke-width="16" stroke-linecap="round"/>`
  const lobe = (x: number, y: number, rx: number, ry: number, rotation: number) => {
    const values = Array.from({ length: 29 }, (_, i) => {
      const angle = i * Math.PI * 2 / 29 + rotation, bite = .80 + .21 * next() + (i % 2) * .091
      return point(x + Math.cos(angle) * rx * bite, y + Math.sin(angle) * ry * bite)
    })
    return `M${values.join('L')}Z`
  }
  for (const [x, y, radius] of [...crowns].sort((a, b) => b[0] * .63 + b[1] - a[0] * .63 - a[1])) {
    const angle = next() * Math.PI * 2, squash = .70 + next() * .23
    const path = lobe(x, y, radius, radius * squash, angle)
    const bright = Math.max(1, Math.min(4, Math.round(5.9 - (x + y) / 148 + next() * .83)))
    body += `<path d="${path}" fill="url(#crown${bright})"/>`
    const marks = colors.map(() => '')
    for (let i = 0; i < 32; i++) {
      const angle = next() * Math.PI * 2, distance = Math.sqrt(next()) * .83
      const dx = Math.cos(angle) * distance, dy = Math.sin(angle) * distance, turn = next() * Math.PI
      const exposure = dx * .67 + dy * .88
      const base = bright - exposure * 3.75 + (next() - .51) * 2.2
      const ox = x + dx * radius, oy = y + dy * radius * squash
      const pointAt = (u: number, v: number, r: number, cx: number, cy: number) =>
        point(cx + r * (u * Math.cos(turn) - v * Math.sin(turn)), cy + r * (u * Math.sin(turn) + v * Math.cos(turn)))
      for (let leaf = 0; leaf < 7; leaf++) {
        const a = turn + leaf * 2.399, distance = (2 + leaf) * radius * .018
        const cx = ox + Math.cos(a) * distance, cy = oy + Math.sin(a) * distance
        const r = radius * (.018 + next() * .044), tone = Math.max(0, Math.min(6, Math.round(base + (next() - .4) * 3.45)))
        const at = (u: number, v: number) => pointAt(u, v, r, cx, cy)
        marks[tone] += `M${at(-1, -.14)}Q${at(-.25, -.8)} ${at(.43, -.48)}L${at(1, -.36)}Q${at(.52, .65)} ${at(-.18, .62)}Z`
      }
    }
    body += marks.map((path, i) => path && `<path d="${path}" fill="${colors[i]}" opacity="${i < 5 ? '.76' : '.94'}"/>`).join('')
  }
  // Small exposed outer twigs interrupt the comparatively large crown lobes.
  for (const [x, y, radius] of crowns) {
    const t = Math.atan2(y - 263, x - 256)
    for (let i = 0; i < 8; i++) {
      const a = t + (next() - .5) * 1.7, reach = radius * (.77 + next() * .21)
      const cx = x + Math.cos(a) * reach, cy = y + Math.sin(a) * reach * .78
      const r = 3 + next() * 7
      pigments[2 + i % 3] += `M${point(cx - r, cy + r * .2)}q${point(r * .25, -r * 1.02)} ${point(r * 1.88, -r * .40)}q${point(-r * .2, r * 1.05)} ${point(-r * 1.88, r * .40)}Z`
    }
  }
  return svg(body + pigments.map((path, i) => path && `<path d="${path}" fill="${colors[i]}" opacity=".8"/>`).join(''))
}

function pineCrown() {
  const next = stream('canyon/v1/pine')
  const colors = ['#263C31', '#344C38', '#435C41', '#58764C', '#6D8755', '#8B9A65']
  let body = ''
  for (const whorl of [0, 1, 2]) {
    const count = [13, 11, 8][whorl]
    for (let i = 0; i < count; i++) {
      const angle = (i + whorl * .42 + next() * .46) * 360 / count
      const length = [223, 167, 109][whorl] * (.56 + next() * .40)
      const width = length * (.18 + next() * .13)
      const bough = colors.map(() => '')
      for (let pin = 1; pin <= 21; pin++) {
        const t = pin / 22, breadth = (1 - t) ** .47 * width
        for (const side of [-1, 1]) {
          const w = breadth * side * (.45 + next() * .58), y = -t * length, slide = (-.29 + next() * .24) * length
          const shade = Math.min(colors.length - 1, Math.floor(2 * next() + whorl + (side < 0 ? 1 : 0) + .65 * t))
          bough[shade] += `M${point(0, y + 13)}Q${point(w * .69, y + slide * .17)} ${point(w, y + slide)}L${point(w * .78, y + slide * .60)}L${point(w * 1.13, y + slide * .61)}Q${point(w * .68, y + 5)} ${point(0, y + 5)}Z`
        }
      }
      const solidity = width * (.63 + next() * .24), bend = (next() - .5) * width * .32
      const edge = `M0 5Q${point(-solidity, -.38 * length)} ${point(-.69 * solidity, -.64 * length)}Q${point(bend, -.87 * length)} ${point(bend, -.97 * length)}`
        + `Q${point(.76 * solidity, -.77 * length)} ${point(solidity, -.43 * length)}Q${point(.68 * solidity, -.28 * length)} 0 5Z`
      body += `<g transform="translate(256 259) rotate(${n(angle)})"><path d="${edge}" fill="${colors[Math.min(3, whorl + i % 2)]}" opacity=".78"/>`
        + `<path d="M0 5Q-5 ${n(length * -.48)} ${point(bend, -length)}" fill="none" stroke="#6D6650" stroke-width="${n([5, 4, 3][whorl])}"/>`
        + bough.map((path, i) => path && `<path d="${path}" fill="${colors[i]}"/>`).join('') + '</g>'
    }
  }
  return svg(body)
}

const sourcePlants = { oak: 'oak-spreading', oakSpur: 'oak-spreading', pine: 'pine-branched', brush: 'hazel-bush' } as const
const names = { oak: '河谷阔冠栎', oakSpur: '河谷斜冠栎', pine: '河谷展枝松', brush: '河谷榛叶灌丛' } as const
export const canyonPlantSources = sourcePlants

/** Construct when a blank canyon needs this fixed batch. */
export function canyonDetailArt(): readonly [materials: (VisualSampleArt & { key: MaterialKey })[], plants: { key: PlantKey; name: string; sourceSvg: string }[]] {
  const materials = Object.entries(surfaces).map(([key, spec]) => ({
    key: key as MaterialKey, name: spec.name, kind: 'material' as const, tags: spec.tags,
    widthMm: spec.tileMm, heightMm: spec.tileMm, sourceSvg: groundTile(key as MaterialKey),
  }))
  const plants = [
    { key: 'oak' as const, sourceSvg: broadleaf('oak', oak, oakColors) },
    { key: 'oakSpur' as const, sourceSvg: broadleaf('oakSpur', spur, spurColors) },
    { key: 'pine' as const, sourceSvg: pineCrown() },
    { key: 'brush' as const, sourceSvg: broadleaf('brush', hazel, brushColors) },
  ].map(art => ({ ...art, name: names[art.key] }))
  return [materials, plants]
}
