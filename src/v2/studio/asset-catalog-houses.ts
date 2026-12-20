import { buildCatalogHouse } from '@sceneweave/generators'
import type { UnifiedAssetEntry } from './asset-catalog-types.js'

// Real catalog numbers covering the wall, roof and window combinations.
export const FEATURED_HOUSE_IDS = ['1', '6', '17', '12', '55', '7', '81', '161', '135', '2', '28', '16',
  '15', '108', '22', '8', '162', '14', '5', '82', '21', '34', '52', '113']


export function describeHouse(id: string) {
  const stamp = buildCatalogHouse(Number(id) - 1, { floorId: 'preview', originMm: { x: 0, y: 0 } })
  const { room, roof, openings } = stamp
  const [a, b, c] = room.polygonMm
  const width = (b.x - a.x) / 1000, depth = (c.y - b.y) / 1000
  const [wall, tags, face, side] = room.wallStyle === 'timber-cabin' ? ['木屋', '原木 木墙 小屋', '#c98953', '#87553c']
    : room.wallStyle === 'plaster-timber' ? ['梁屋', '白墙 木梁 灰泥', '#eed7a6', '#ae8a67']
      : ['石屋', '砖石 石墙 酒馆', '#d4c3ad', '#8e8178']
  const [tile, sun, shade] = roof.material === 'terracotta' ? ['红瓦', '#c86540', '#8e3c30']
    : roof.material === 'slate' ? ['板岩', '#6893a6', '#435269'] : ['木瓦', '#c49250', '#895931']
  const form = roof.style === 'hip' ? '四坡顶' : roof.ridgeAxis === 'y' ? '双坡顶 · 山墙朝街' : '双坡顶 · 屋脊沿街'
  const label = tile + wall
  const detail = `${width} × ${depth} 米 · ${form} · ${openings.length - 1} 扇窗${roof.hasChimney ? ' · 烟囱' : ''}`
  return {
    id, label, detail, width, depth, face, side, sun, shade, stamp,
    tags: ['房屋', '建筑', '民居', tile, wall, roof.style === 'hip' ? '四坡顶' : '双坡顶', ...tags.split(' '),
      ...(roof.hasChimney ? ['烟囱'] : [])],
  }
}

export type House = ReturnType<typeof describeHouse>

export function houseCatalogEntry(house: House): UnifiedAssetEntry {
  return {
    id: `procedural:building:${house.id}`,
    name: `${house.label} #${house.id}`,
    source: 'procedural',
    sourceLabel: '程序化',
    roles: [],
    tags: house.tags,
    places: ['outdoor'],
    buildingId: house.id,
    sizeMm: {
      width: house.width * 1000,
      depth: house.depth * 1000,
      height: house.stamp.room.wallHeightMm ?? 2700,
    },
  }
}
