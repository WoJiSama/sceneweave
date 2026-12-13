import {
  clampOpeningOnWall, mapLengthToMm, wallLengthMm, type OpeningV2, type RoomV2, type TacticalGridV2, type WallV2,
} from '@sceneweave/core'
import { formatLength, unitLabels } from './MapUnits.js'

export function OpeningMeasurements({ opening, wall, grid, onUpdate, onError }: {
  opening: OpeningV2; wall: WallV2; grid: TacticalGridV2
  onUpdate: (placement: Pick<OpeningV2, 'widthMm' | 'centerOffsetMm'>) => void
  onError: (message: string) => void
}) {
  const format = (mm: number) => formatLength(mm, grid.unit, grid.sizeMm, 5)
  const unit = unitLabels[grid.unit]
  const label = opening.kind === 'door' ? '门宽' : '窗宽'
  return <div className="sw-opening-measures">
    {(['widthMm', 'centerOffsetMm'] as const).map(field => {
      const original = format(opening[field])
      return <label key={field} className="sw-field">
        <span>{field === 'widthMm' ? label : '中心距墙起点'}（{unit}）</span>
        <input key={`${opening.id}-${original}-${unit}`} type="number" step="any" min="0" max={format(wallLengthMm(wall))}
          defaultValue={original} onKeyDown={event => {
            if (event.key === 'Escape') event.currentTarget.value = original
            if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
          }} onBlur={event => {
            const input = event.currentTarget
            if (input.value === original) return
            const value = input.valueAsNumber
            input.value = original
            if (!Number.isFinite(value) || value <= 0 || value > Number(format(wallLengthMm(wall)))) {
              onError('请输入墙长范围内的正数。')
              return
            }
            const mm = mapLengthToMm(value, grid.unit, grid.sizeMm)
            if (mm === opening[field]) return
            const next = { ...opening, [field]: mm }
            const fit = clampOpeningOnWall(wall, next.centerOffsetMm, next.widthMm, opening.id)
            if (!fit || fit.widthMm !== next.widthMm || Math.abs(fit.centerOffsetMm - next.centerOffsetMm) > 0.5) {
              onError('这里靠近墙角或其他门窗，请调整宽度或中心位置。')
              return
            }
            onUpdate(fit)
          }} />
      </label>
    })}
  </div>
}

export function wallBordersSecret(wall: WallV2, rooms: readonly RoomV2[]) {
  return rooms.some(room => room.visibility === 'gm' && wall.roomIds.includes(room.id))
}

export function RoomConnections({ room, walls, rooms, onDoor, onSelect, isLocked }: {
  room: RoomV2; walls: readonly WallV2[]; rooms: readonly RoomV2[]
  onDoor: (wall: WallV2) => void; onSelect: (wall: WallV2, opening: OpeningV2) => void
  isLocked: (wall: WallV2) => boolean
}) {
  const shared = walls.filter(wall => wall.roomIds.length === 2 && wall.roomIds.includes(room.id))
  if (!shared.length) return null
  return <div className="sw-shared-doors" role="group" aria-label="相邻房间">
    {shared.map(wall => {
      const neighbour = rooms.find(item => item.id !== room.id && wall.roomIds.includes(item.id))
      if (!neighbour) return null
      const existing = wall.openings.find(entry => entry.kind === 'door')
      const secret = room.visibility === 'gm' || neighbour.visibility === 'gm'
      const placement = clampOpeningOnWall(wall, wallLengthMm(wall) / 2, 900)
      const allowed = !isLocked(wall) && placement?.widthMm === 900
      return <div key={wall.id}>
        <button className="sw-button" type="button" disabled={!existing && !allowed}
          title={existing ? '选中共墙上的门' : allowed ? '在共墙靠近中点的位置开 0.9 米宽的门' : '图层已锁定或没有足够位置'}
          onClick={() => existing ? onSelect(wall, existing) : onDoor(wall)}>
          {existing ? '查看通往' : secret ? '开暗门通往' : '开门通往'}「{neighbour.name}」{existing ? '的门' : ''}
        </button>
        {secret && wall.openings.some(entry => !entry.secret || entry.revealed) &&
          <p className="sw-muted">共墙上仍有玩家可见的门窗，可选中后设为秘密。</p>}
      </div>
    })}
  </div>
}
