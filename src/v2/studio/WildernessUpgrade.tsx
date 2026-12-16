import type { FloorV2, WorldDocumentV2 } from '@sceneweave/core'
import { supportsWildernessTerrain, wildernessTerrainProfile, withWildernessTerrain } from '@sceneweave/generators'
import { weatherLabels } from './scene-effects.js'

/** Saved copies keep their authored settings until the GM explicitly opts in. */
export default function WildernessUpgrade({ doc, floor, seed, onApply }: {
  doc: WorldDocumentV2
  floor: FloorV2
  seed?: number
  onApply: (create: () => WorldDocumentV2) => void
}) {
  const profile = wildernessTerrainProfile(doc.packId)
  if (!profile || !supportsWildernessTerrain(doc, floor.id)) return null
  const weather = doc.environment.weather === 'clear' ? profile.weather : doc.environment.weather
  const changes = ['本层自然地表']
  if (!floor.heightfield) changes.push('本层起伏')
  if (!doc.environment.stageMode) changes.push('全图远景')
  if (weather !== doc.environment.weather) changes.push(`全图${weatherLabels[weather]}`)
  return <>
    <button type="button" className="sw-button" onClick={() => onApply(() =>
      withWildernessTerrain(doc, { floorId: floor.id, seed, weather }))}>应用林溪环境</button>
    <p className="sw-muted">添加{changes.join('、')}。可一次撤销。</p>
  </>
}
