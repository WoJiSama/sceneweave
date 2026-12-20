import { filterWorldForAudience, planStreetNumbers, type WorldDocumentV2 } from '@sceneweave/core'

/** Authored vocabulary for new riverside maps only. Never infer public text from imported entity names. */
export function nameRiverside(doc: WorldDocumentV2, basic = false): WorldDocumentV2 {
  const modern = doc.packId === 'modern-urban'
  const storybook = doc.packId === 'fairytale-riverside'
  const roads = doc.paths.filter(path => path.id.startsWith('high-street-'))
  const names = new Map([
    ['river-bridge', modern ? '红湾桥' : storybook ? '风铃桥' : '白鹭桥'], ['bridge-lane', '桥北路'], ['crooked-lane', '青石巷'],
    ['artisan-lane', '陶工巷'], ['quay-front-west', '西堤街'], ['quay-front-east', '东堤街'], ['quay-front-spur', '渡口巷'],
  ])
  for (const [i, road] of roads.entries()) {
    names.set(road.id, i === roads.length - 1 ? '河湾街' : i === 0 ? '松针街' : '集市街')
  }
  const paths = doc.paths.map(path => {
    const name = names.get(path.id)
    return name ? { ...path, mapLabel: { name, ...(path.kind === 'bridge' && { landmark: true }) } } : path
  })
  const terrainAreas = doc.terrainAreas.map(area => area.id === 'riverside'
    ? { ...area, mapLabel: { name: '白鹭河' } } : area)
  const named = { ...doc, paths, terrainAreas }
  if (basic) return named
  const addresses = new Map(planStreetNumbers(filterWorldForAudience(named, 'player')).map(item => [item.roomId, item.address]))
  const signs = new Map([
    ['河湾街-13', modern ? '转角书店' : storybook ? '松果面包房' : '余烬酒馆'], ['河湾街-4', '河岸花店'], ['河湾街-19', '青藤旅舍'],
    ['青石巷-3', '白瓷坊'], ['松针街-6', '金麦面包房'], ['松针街-17', '钟表铺'],
    ['集市街-11', '灰鸦书局'], ['集市街-22', modern ? '晴日咖啡' : '铜锤铁铺'], ['西堤街-3', '渡口茶室'],
  ])
  const riverside = [...addresses.values()].filter(address => names.get(address.streetId) === '河湾街')
  const landmark = riverside.find(address => address.number === '13') ?? riverside[Math.floor(riverside.length / 2)]
  const rooms = doc.rooms.map(room => {
    const address = addresses.get(room.id)
    if (!address) return room
    const name = address === landmark ? signs.get('河湾街-13') : signs.get(names.get(address.streetId) + '-' + address.number)
    return { ...room, address, ...(name && { mapLabel: { name, ...(address === landmark && { landmark: true }) } }) }
  })
  return { ...named, rooms }
}
