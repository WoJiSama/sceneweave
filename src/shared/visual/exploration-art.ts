import type { VisualSampleArt } from './sample-art.js'

export type ExplorationFinish = 'ink' | 'lit'
export type ExplorationMaterial = 'bedrock' | 'flags' | 'worn' | 'wood' | 'cave' | 'mud' | 'water' | 'deck' | 'scree'
export const explorationAssetId = (key: string) => `exploration-art-${key.endsWith('-bedrock') ? 'v2' : 'v1'}-${key}`
export const explorationMaterialId = (finish: ExplorationFinish, key: ExplorationMaterial) => `exploration-material-${key === 'bedrock' ? 'v2' : 'v1'}-${finish}-${key}`
export const explorationPropId = (key: string) => `exploration-prop-v1-${key}`
export const explorationPalette = {
  ink: { paper: '#eee6d1', ink: '#322c28', edge: '#584d43', water: '#aaa995', metal: '#74685a' },
  lit: { paper: '#24292b', ink: '#171b1a', edge: '#c0a286', water: '#263d3c', metal: '#655a49' },
} as const
export function explorationBedrock(ref: { id: string; version: number }) {
  if (ref.version !== 1) return
  for (const finish of ['ink', 'lit'] as const) {
    if (ref.id === explorationMaterialId(finish, 'bedrock')) return { finish, edgeBrush: true }
    if (ref.id === `exploration-material-v1-${finish}-bedrock`) return { finish, edgeBrush: false }
  }
}
const view = (width: number, height: number, content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${content}</svg>`
const random = (i: number) => (Math.imul((i + 1) ^ 4153, 1597334677) >>> 0) / 4294967296
const n = (v: number) => Math.round(v * 10) / 10
function stipple(count: number, color: string, spread = 1) {
  return `<g fill="${color}">${Array.from({ length: count }, (_, i) =>
    `<circle cx="${n(512 * random(i * 71))}" cy="${n(512 * random(i * 19 + 133))}" r="${n((.65 + 1.85 * random(i * 17 + 2)) * spread)}"/>`).join('')}</g>`
}
const flags = '<path d="M0 129H512M0 257H512M0 384H512M128 0V129 M371 0V129M66 129V257 M295 129V257M166 257V384 M413 257V384M83 384V512 M350 384V512"/><path d="M11 123h44m339 141h81m-302 130 63 4m57-278 49 2M68 239l49 5M450 55l27 13" opacity=".44"/>'
const worn = '<path d="M0 170h95l22-4 58 4h97m15 0h225M0 343h193m15 0h31l38 4 53-4h182M154 0v42l-7 33m0 11 7 24v60M335 170v100l-5 42m0 9 5 22M142 343l-2 63 7 36-5 70 M434 343v80l4 35-4 54M260 0v31m-41 122 46 14m-240 69 38-13m321 151 46 16"/>'
const wood = '<path d="M0 77h512M0 153h512M0 230h512M0 307h512M0 384h512M0 461h512M95 0v77m222 76v77M237 307v77m129 77v51"/><path opacity=".38" d="M23 49q68-24 183-3m88 96q106-32 187-12m-422 64q156-21 200-5m44 72q105-17 170-4M39 360q61-16 162-6m233 77q-117-17-282 5"/>'
const water = '<path d="M20 45q45-7 103 0t101 0m153 0q52-7 98 0 M40 115q64 6 108 0m128-2q89-11 148 0 M3 184q38-5 82 0t78 0m94-1q59 7 151 0 M64 264q75-10 134 0t132 0m79 0h68M18 367q69 7 119 0m93-34q41-7 89 0t83 0M41 453q46-8 77-2m68-2q98 5 182-4m40 3h65"/><path d="M131 97h45m133 140h68m-227 64h32m207 80h55M55 413h26" opacity=".5"/>'
const cave = '<path d="M22 338l8-7 15 3 3 9-12 6Zm172-245 9-13 17 4 6 11-13 8Zm207 225 8-12 17 3 9 16-15 7Zm-93 107 17-7 6 9-6 6-17-1ZM64 165l25-12 19 3m167 58 11 5 25-2m92-167 12 8 23-10" opacity=".73"/>'
const deck = '<path d="M0 170h512M0 342h512M111 0v170m221 0v172M174 342v170m209-512v170" stroke-width="4"/><path d="M0 8h512M7 0v512m493 0V0M0 501h512" opacity=".35"/>'
function scree(fill: string, ink: string) {
  return `<g stroke="${ink}" fill="${fill}" stroke-width="3">${Array.from({ length: 49 }, (_, i) => {
    const x = 15 + i % 7 * 71, y = 13 + Math.floor(i / 7) * 72, d = Math.round(10 + random(i * 9) * 27)
    return `<path transform="translate(${x} ${y}) rotate(${Math.round(random(i * 19) * 161)})" opacity="${n(.52 + random(i * 87) * .48)}" d="M0 ${-d}l${d} ${Math.round(d * .7)} ${-Math.round(d * .35)} ${d} ${-d} ${Math.round(d * .2)}L${-d} 0Z"/>`
  }).join('')}</g>`
}
const artSpecs: Record<ExplorationMaterial, { label: string; tile: number; ink: [string, string]; lit: [string, string]; marks?: string }> = {
  bedrock: { label: '固岩', tile: 6600, ink: ['#eee7d8', '#a69b84'], lit: ['#2c3031', '#77786e'] },
  flags: { label: '完整石板', tile: 4400, ink: ['#faf4e3', '#b0a08a'], lit: ['#68645a', '#817868'], marks: flags },
  worn: { label: '风化石砖', tile: 5000, ink: ['#e9dcc2', '#9b8976'], lit: ['#5c5b53', '#777165'], marks: worn },
  wood: { label: '干燥木板', tile: 4300, ink: ['#e7d6b7', '#a58d72'], lit: ['#625344', '#8a7355'], marks: wood },
  cave: { label: '洞穴砾地', tile: 4300, ink: ['#f2e6cc', '#897663'], lit: ['#4d4b44', '#797265'], marks: cave },
  mud: { label: '潮湿淤泥', tile: 3600, ink: ['#c9bf9f', '#82785d'], lit: ['#444b44', '#686d5d'], marks: cave },
  water: { label: '地下水', tile: 5000, ink: ['#aaa995', '#686c62'], lit: ['#28413f', '#567670'], marks: water },
  deck: { label: '桥面石砌', tile: 2400, ink: ['#f2e8d3', '#8e7d65'], lit: ['#797464', '#a19981'], marks: deck },
  scree: { label: '塌方碎砾', tile: 2000, ink: ['#a49375', '#675744'], lit: ['#655e50', '#403b33'] },
}
export function explorationMaterialArt(finish: ExplorationFinish): VisualSampleArt[] {
  return (Object.entries(artSpecs) as [ExplorationMaterial, (typeof artSpecs)[ExplorationMaterial]][]).map(([key, spec]) => {
    const [base, mark] = spec[finish]
    const texture = key === 'bedrock' ? `<g opacity=".28">${stipple(300, mark, .62)}</g>` : key === 'scree' ? scree(base, mark)
      : `<g stroke="${mark}" fill="none" stroke-width="${key === 'water' ? 4 : 2.2}" stroke-linecap="round" stroke-linejoin="round">${spec.marks}</g>` + stipple(key === 'cave' || key === 'mud' ? 94 : 45, mark, .8)
    return { key: `${finish}-${key}`, name: spec.label, kind: 'material', widthMm: spec.tile, heightMm: spec.tile,
      sourceSvg: view(512, 512, `<rect x="0" y="0" width="512" height="512" fill="${base}"/>${texture}`) }
  })
}

const crate = '<path d="M9 9h71v58H9z" fill="#987350"/><path d="M13 18h63v11H13zM13 45h63v11H13z" fill="#d8b587"/><path d="M17 61 72 14M16 15l58 42"/>'
const lamp = '<path d="M29 8h22l9 14-5 31H25l-5-31z" fill="#c28b4a"/><path d="M25 25h30l-3 22H28z" fill="#f9d38b"/><path d="M29 14h22m-18 12 2 19m12-19-2 19M18 55h44"/>'
const rubble = '<path d="M4 49l12-18 18 2 12 18-19 12-18-6ZM29 21l9-13 17 1 2 15-19 7ZM48 43l14-10 15 7 3 16-20 6ZM4 18l8-7 9 4-3 12-10 2Z" fill="#9d8c75"/><path d="m16 34 7 11-5 11m20-45 7 7 8 3m7 17 5 10-3 9M31 62l4 4m48-43 7-1"/>'
const pump = '<path d="M18 55h104v22H18zM3 16h49v18H3zm83 0h51v18H86z" fill="#a7977a"/><circle cx="72" cy="37" r="31" fill="#706959"/><circle cx="72" cy="37" r="22" fill="#baad89"/><path d="M72 17v40M52 37h40m-34-14 28 28m0-28L58 51" stroke-width="5"/><circle cx="72" cy="37" r="6" fill="#6e5842"/><path d="M28 62h83m-73 6h8m51 0h8"/>'
const hatchCover = '<circle cx="50" cy="50" r="44" fill="#a49476"/><circle cx="50" cy="50" r="34" fill="#594f42"/><path d="M31 22v56m12-62v68m14-68v68m12-62v56M19 37h62M16 50h68M19 63h62" stroke="#d7c49d" stroke-width="3"/><circle cx="50" cy="50" r="41" fill="none" stroke="#e3d1ac"/>'
const basin = '<circle cx="85" cy="85" r="78" fill="#b3a589"/><circle cx="85" cy="85" r="64" fill="#726c57"/><circle cx="85" cy="85" r="48" fill="#aaa991"/><path d="M40 76q35-13 85 0m-80 14q38-12 80 2m-72 16q38-11 61 0" stroke="#e3ddc1"/><path d="M85 7v13m0 130v13M7 85h13m130 0h13M28 29l10 10m94 94 10 10m0-115-10 10m-94 94-10 10"/>'
const altar = '<path d="M9 22h82v47H9z" fill="#9d907d"/><path d="M6 11h88v46H6z" fill="#ded1b0"/><path d="M15 17h70v31H15z" fill="#c3af91"/><circle cx="50" cy="32" r="10"/><path d="M50 25v14m-7-7h14M17 60h66"/>'
const bench = '<path d="M10 8h120v48H10z" fill="#967452"/><path d="M17 11h106v38H17z" fill="#ba9a70"/><path d="M17 30h106m-95-10 34 2m20 20 32-5"/><path d="M39 17h20l3 16-22 3zm45 13 16-12 5 7-15 12z" fill="#dfc89b"/>'
const shelves = '<path d="M4 4h170v55H4z" fill="#705a46"/><path d="M10 10h158v40H10z" fill="#a48564"/><path d="M12 12h14v34H12zm19 4h8v30h-8zm15 2 16-5 8 32H47zm31-5h15v34H77zm20 13h24v21H97zm31-13h13v34h-13zm20 4h14v30h-14z" fill="#d0bd9a"/><path d="M15 35h9m53 2h14m57 0h13" stroke="#857054"/>'
const grate = '<path d="M6 9h126v47H6z" fill="#635a4d"/><path d="M10 13h118v39H10z" fill="#c0ab85"/><path d="M19 15v34m12-34v34m12-34v34m13-34v34m13-34v34m13-34v34m13-34v34m13-34v34m12-34v34M12 31h112" stroke-width="3"/>'
const bedroll = '<path d="M12 12h79v101H12z" fill="#b39b77"/><path d="M12 40h79v73H12z" fill="#8f805f"/><path d="M20 18h58v17H20z" fill="#d4c8a7"/><path d="M24 49h55m-56 8h56m-56 8h56m-56 38h56"/>'
const coffin = '<path d="M16 10 74 10 89 38 71 147H19L3 38Z" fill="#9b8466"/><path d="M24 20h42l12 21-15 95H27L14 41Z" fill="#c4ab83"/><path d="M46 46v58M33 66h26"/>'
const chair = '<path d="M11 18h54v48H11zM8 8h60v12H8z" fill="#a38662"/><path d="M15 67v8m46-8v8M15 26h46m-46 29h46"/>'
const ore = '<path d="m7 50 17-24 20 5 9 24-17 13-24-5Zm38-27 12-13 18 10-6 19-15-1Zm20 26 18-9 17 12-5 17H72Z" fill="#908475"/><path d="m24 26 9 16-9 15 12 11m21-58 6 15 12-5m8 20 2 17 15-5"/><path d="m18 47 5-4m34-17 4-3m19 33 4-3" stroke="#e2c299" stroke-width="3"/>'
const oreCart = '<path d="M15 8h19v13H15zm74 0h19v13H89zM15 59h19v13H15zm74 0h19v13H89z" fill="#443a34"/><path d="M7 17h108v46H7z" fill="#8a7762"/><path d="M15 25h92v30H15z" fill="#544940"/><path d="m19 47 8-17 16 5 7 14Zm34-8 10-11 15 5 4 14-22 6Zm30 10 7-18 13 5-3 15Z" fill="#a3947e"/><path d="M7 23v34m108-34v34M4 40h-3m119 0h4"/>'
const fittings: [string, string, number, number, number, number, boolean, string][] = [
  ['crate', '箍木箱', 85, 72, 890, 760, true, crate], ['lamp', '壁灯', 80, 65, 570, 450, false, lamp],
  ['rubble', '裂石与砾块', 92, 74, 1560, 1280, false, rubble], ['scree', '堵住洞道的乱石', 92, 74, 1150, 1050, false, rubble],
  ['pump', '带轮阀的抽水泵', 140, 85, 2380, 1410, true, pump], ['hatch', '街道井盖', 100, 100, 1300, 1300, false, hatchCover],
  ['basin', '圆形沉降池', 170, 170, 2650, 2650, true, basin], ['altar', '旧石祭台', 100, 74, 1830, 1290, true, altar],
  ['bench', '带工具的工台', 140, 64, 2060, 940, true, bench], ['shelf', '木架与卷册', 178, 63, 2380, 790, true, shelves],
  ['grate', '铸铁格栅', 138, 65, 1490, 695, false, grate], ['bedroll', '铺盖卷', 100, 120, 920, 1730, true, bedroll],
  ['coffin', '石棺', 92, 151, 1210, 2250, true, coffin], ['chair', '木椅', 76, 79, 660, 680, true, chair],
  ['ore-cart', '载矿车', 126, 80, 1960, 1230, true, oreCart], ['ore', '露矿与碎矿堆', 106, 78, 1640, 1200, false, ore],
]
export const explorationPropArt: VisualSampleArt[] = fittings.map(([key, name, w, h, widthMm, heightMm, blocksMovement, body]) => ({
  key, name, kind: 'prop', widthMm, heightMm, footprintMm: { width: Math.round(widthMm * .86), height: Math.round(heightMm * .84) },
  blocksMovement, blocksSight: false, renderLayer: ['rubble', 'scree', 'hatch', 'grate', 'ore'].includes(key) ? 'ground' : 'object', shadowClass: 'none',
  sourceSvg: view(w, h, `<g fill="none" stroke="#41362d" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round">${body}</g>`),
}))
