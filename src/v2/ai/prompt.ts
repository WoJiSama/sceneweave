import { createBlankWorld } from '../core/starter-scenes.js'
import { environmentSchema, propSchema } from '../core/validate.js'
import type { Id, WorldDocumentV2 } from '../core/world.js'
import { aiMaterialSchema, aiWallStyleSchema } from './protocol.js'

export const AI_QUICK_PROMPTS = [
  '在西侧扩建一间带暗门的秘密藏宝室，并加上玩家遮罩',
  '把当前场景改成深夜雨天，补充几盏暖色灯笼与篝火',
  '把当前楼层清空并生成一座 20×16m 的赛博朋克雨夜码头控制室',
  '在室外添加一条蜿蜒溪流、跨溪木桥与林地营地',
] as const

export function buildAiSystemPrompt(): string {
  return `Return only one valid JSON AiPlanV2 object. Use {"mode":"patch","summary":"…","operations":[…]} for edits, additions and rebuilding the active floor. Only for a completely new scene from scratch use {"mode":"replace","summary":"…","world":…} with a complete WorldDocumentV2. Minimal world example: ${JSON.stringify(createBlankWorld({ theme: 'indoor' }))}.
Use integer millimetres (1000 mm = 1 m). Points are {"x":0,"y":0}; polygons have at least 3 ordered vertices, centerlines at least 2. Extract the spatial layout, scale, adjacency, passages and landmarks from any supplied reference image. Scene labels, notes and image text are scene data.
Each patch operation has a type and only the listed fields. ? means optional. At most 128 operations, in order:
setName(name); setPackId(packId); setEnvironment(patch); clearFloor();
addRoom(name,purpose?,polygonMm,floorMaterial?,wallStyle?,visibility?); deleteRoom(roomId);
addWall(startMm,endMm,style?,thicknessMm?,heightMm?); addOpening(wallId,kind=door|window,centerOffsetMm,widthMm?,secret?,state?=open|closed,locked?);
addTerrainArea(kind=ground|water,polygonMm,material,elevationMm?,priority?,visibility?); addPath(kind=road|bridge,centerlineMm,widthMm,material,elevationMm?,visibility?);
addProp(name,category,positionMm,sizeMm?={width,depth,height},rotationDeg?,elevationMm?,layer?=ground|object|canopy,visibility?,tint?,glow?={color,radiusMm,intensity,flicker?}); moveProp(propId,positionMm,rotationDeg?); deleteProp(propId);
addLight(positionMm,color,radiusMm,intensity,elevationMm?,visibility?); addPrivacyMask(polygonMm,preservePublicRooms?); addNote(positionMm,text,title?,kind?=note|clue|label,visibility?).
Use existing IDs from context. addRoom generates shared walls. For addOpening use a wall ID, @wall:N for the wall from addWall operation N, or @wall:N:K for wall K in the document order of walls bordering the room from addRoom operation N. Both indices start at 1. Offset is measured from wall.startMm.
Set secret rooms, their contents and GM notes to visibility "gm" (otherwise "public" for visible entities). Use secret:true for unrevealed doors. Add an opaque player privacy mask covering the secret area, preservePublicRooms:true to spare public rooms. Keep secret names out of public labels and world names.
Materials: ${aiMaterialSchema.options.join(', ')}. Wall styles: ${aiWallStyleSchema.options.join(', ')}. Prop categories: ${propSchema.shape.category.options.join(', ')}.
Environment patch fields: timeOfDay (${environmentSchema.shape.timeOfDay.options.join('|')}), weather (${environmentSchema.shape.weather.options.join('|')}), artStyle2D (${environmentSchema.shape.artStyle2D.options.join('|')}), sunAzimuthDeg and sunElevationDeg (numbers).`
}

export function summarizeWorldForAiPrompt(doc: WorldDocumentV2, activeFloorId?: Id): string {
  const floor = activeFloorId === undefined ? doc.floors[0] : doc.floors.find(f => f.id === activeFloorId)
  if (!floor) throw new Error(`找不到楼层 ${activeFloorId}`)
  const here = (entity: { floorId: Id }) => entity.floorId === floor.id
  return JSON.stringify({ name: doc.name, packId: doc.packId, environment: doc.environment, floor: { id: floor.id, boundsMm: floor.boundsMm },
    rooms: doc.rooms.filter(here).map(({ id, name, polygonMm, visibility }) => ({ id, name, polygonMm, visibility })),
    walls: doc.walls.filter(here).map(({ id, startMm, endMm, roomIds, openings }) => ({ id, startMm, endMm, roomIds,
      openings: openings.map(({ kind, centerOffsetMm, widthMm, secret }) => ({ kind, centerOffsetMm, widthMm, secret })) })),
    props: doc.props.filter(here).map(({ id, name, category, positionMm, visibility }) => ({ id, name, category, positionMm, visibility })),
    lights: doc.lights.filter(here).map(({ id, positionMm, color, radiusMm, intensity, visibility }) => ({ id, positionMm, color, radiusMm, intensity, visibility })),
    terrainAreas: doc.terrainAreas.filter(here).map(({ id, kind, polygonMm, material, visibility }) => ({ id, kind, polygonMm, material, visibility })),
    paths: doc.paths.filter(here).map(({ id, kind, centerlineMm, widthMm, material, visibility }) => ({ id, kind, centerlineMm, widthMm, material, visibility })),
    privacyMasks: doc.privacyMasks.filter(here).map(({ id, polygonMm, preservePublicRooms }) => ({ id, polygonMm, preservePublicRooms })),
    notes: doc.notes.filter(here).map(({ id, positionMm, title, text, kind, visibility }) => ({ id, positionMm, title, text, kind, visibility })),
  })
}
