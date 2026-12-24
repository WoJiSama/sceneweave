import * as THREE from 'three'
import {
  isLayerHidden, moodEnvironmentPatch, pointInPolygonMm, resolveLookStyle, resolveMood, resolveVisuals, sameJsonValue,
  type AtmosphereLightingPreset, type EnvironmentV2, type LightingLook, type ThemePack3D, type TimeOfDay, type WeatherPreset, type WorldViewV2,
} from '@sceneweave/core'
import { daylightTime, mapLight } from '@sceneweave/terrain'
import { A4_LIGHTING_ENERGY_CORRECTION, A4_LOOK_CALIBRATIONS, type A4LookCalibration } from './a4-contract.js'

export function onlyLookChanged(a: EnvironmentV2, b: EnvironmentV2) {
  return a.lookStyle !== b.lookStyle && sameJsonValue({ ...a, lookStyle: undefined }, { ...b, lookStyle: undefined })
}

export function indoorView(view: WorldViewV2, eye: THREE.Vector3) {
  const point = { x: eye.x * 1000, y: eye.z * 1000 }
  const elevation = eye.y * 1000
  return view.rooms.some(room => {
    if (elevation < room.elevationMm || isLayerHidden(view.layers, room.layerId) ||
      !pointInPolygonMm(point, room.polygonMm)) return false
    return view.walls.some(wall => wall.roomIds.includes(room.id) && !isLayerHidden(view.layers, wall.layerId)
      && elevation <= wall.elevationMm + wall.heightMm)
  })
}

export function shaftFraction(environment: EnvironmentV2, cal?: A4LookCalibration) {
  const air = environment.visuals3D?.air
  const sky = environment.sky
  if (air?.enabled === false || sky && !(sky.sunVisible ?? environment.timeOfDay !== 'night')) return 0
  if (air?.shafts !== undefined) return air.shafts / 100
  return sky && cal ? cal.defaultOutdoorShaftFraction : 0
}

// The open lower hemisphere of a suspended patch sees sunlit ground and
// clouds. Supply diffuse return before material AO, never as emissive light
// or a screen-space floor. The normal in the shader limits it to the underside.
export function groundReturn(view: WorldViewV2, state: Atmosphere, fill: number, result: THREE.Color, env = view.environment) {
  const { sky, timeOfDay } = env
  if (!sky || !(sky.sunVisible ?? timeOfDay !== 'night') || view.floor.terrainDomain !== 'patches'
    || !view.terrainAreas.some(area => area.kind === 'ground' && !isLayerHidden(view.layers, area.layerId)
      && (area.groundSupport?.mode === 'floating' || area.groundSupport?.mode === 'auto'))) return result.setScalar(0)
  const incident = state.sunIntensity * Math.max(0, state.direction.y)
  return result.setScalar(1).lerp(state.sunColor, .4).multiplyScalar(.64 * incident * fill / 100)
}

function atmosphereState(lighting: AtmosphereLightingPreset, weather: WeatherPreset, environment: EnvironmentV2, packId: string,
  { air, light, color }: ReturnType<typeof resolveVisuals>, volumeSupported: boolean, period: TimeOfDay, cal?: A4LookCalibration, reference?: AtmosphereLightingPreset) {
  const mood = resolveMood(cal ? { ...environment, timeOfDay: period } : environment, packId)
  const sun = mapLight(environment, light)
  const direction = new THREE.Vector3(sun.x, sun.y, sun.z)
  const fogDensity = Math.max(0.01, weather.fogDensityMultiplier)
  const base = environment.weather === 'fog' && volumeSupported ? THREE.MathUtils.lerp(1, fogDensity, 0.12) : fogDensity
  const density = Math.max(0.001, base * air.haze / 100)
  const fogNear = lighting.fogNearM / density
  const state = {
    skyTop: new THREE.Color(lighting.skyTop),
    skyHorizon: new THREE.Color(lighting.skyHorizon),
    skyBottom: new THREE.Color(lighting.skyBottom),
    fogColor: new THREE.Color(lighting.fogColor),
    fogNear,
    fogFar: Math.max(fogNear + 0.1, lighting.fogFarM / density),
    fogClarity: 1 / Math.sqrt(Math.max(1, density)),
    fogDensity,
    sunColor: new THREE.Color(lighting.sunColor),
    sunIntensity: lighting.sunIntensity * weather.sunMultiplier * light.sun / 100,
    direction,
    hemiSky: new THREE.Color(lighting.hemiSkyColor),
    hemiGround: new THREE.Color(lighting.hemiGroundColor),
    hemiIntensity: lighting.hemiIntensity * light.fill / 100,
    ambientColor: new THREE.Color(lighting.ambientColor),
    ambientIntensity: lighting.ambientIntensity * light.fill / 100,
    exposure: lighting.exposure * color.exposure / 100,
    windowColor: new THREE.Color(lighting.windowEmissiveColor),
    windowIntensity: lighting.windowEmissiveIntensity * light.lamps / 100,
    pointMultiplier: lighting.pointLightMultiplier * light.lamps / 100,
  }
  switch (mood) {
    case 'bright':
      state.fogNear *= 1.12
      state.fogFar *= 1.18
      state.hemiIntensity *= 1.06
      state.exposure *= 1.03
      break
    case 'warm': {
      const haze = new THREE.Color('#f2c099')
      state.sunColor.lerp(new THREE.Color('#ffba72'), 0.22)
      state.skyHorizon.lerp(haze, 0.18)
      state.fogColor.lerp(haze, 0.18)
      state.windowIntensity *= 1.18
      state.pointMultiplier *= 1.15
      break
    }
    case 'grim': {
      const mist = new THREE.Color('#798a9f')
      state.skyTop.lerp(new THREE.Color('#52637d'), 0.35)
      state.skyHorizon.lerp(mist, 0.42)
      state.fogColor.lerp(mist, 0.42)
      state.fogNear *= 0.78
      state.fogFar *= 0.80
      state.sunIntensity *= 0.68
      state.sunColor.lerp(new THREE.Color('#b9cbe0'), 0.35)
      state.hemiSky.lerp(new THREE.Color('#9cb4d4'), 0.35)
      state.hemiGround.lerp(new THREE.Color('#596272'), 0.32)
      state.windowIntensity *= 1.48
      state.pointMultiplier *= 1.50
      break
    }
    case 'night':
      state.hemiSky.lerp(new THREE.Color('#a5b5e1'), 0.20)
      state.hemiGround.lerp(new THREE.Color('#626887'), 0.24)
      state.windowIntensity *= 1.2
      state.pointMultiplier *= 1.2
      break
  }
  // Water transport was tuned against the original key, including its mood adjustment.
  const waterLight = state.sunColor.clone().multiplyScalar(Math.min(2, state.sunIntensity * .72))
  const lookGrade = new THREE.Vector3(0, 1, 1)
  if (cal && reference) {
    const target = cal.lighting[period === 'night' ? 'night' : mood]
    const corrected = (value: number, anchor: number, energy: number) =>
      energy * THREE.MathUtils.clamp(anchor > 0 ? value / anchor : 1, ...A4_LIGHTING_ENERGY_CORRECTION)
    state.sunIntensity = corrected(lighting.sunIntensity, reference.sunIntensity, target.key) * weather.sunMultiplier * light.sun / 100
    state.hemiIntensity = corrected(lighting.hemiIntensity, reference.hemiIntensity, target.hemi) * light.fill / 100
    state.ambientIntensity = corrected(lighting.ambientIntensity, reference.ambientIntensity, target.ambient) * light.fill / 100
    state.exposure = corrected(lighting.exposure, reference.exposure, target.exposure) * color.exposure / 100
    state.sunColor.set(lighting.sunColor).lerp(new THREE.Color(target.keyTint), cal.tintBlend)
    state.hemiSky.set(lighting.hemiSkyColor).lerp(new THREE.Color(target.skyFillTint), cal.tintBlend)
    const { warmthDelta, saturationMultiplier, contrastMultiplier } = target.grade
    lookGrade.set(warmthDelta, saturationMultiplier, contrastMultiplier)
  }
  return { ...state, waterLight, lookGrade }
}

export type Atmosphere = ReturnType<typeof atmosphereState>

export function resolveLighting(view: WorldViewV2, pack: Pick<ThemePack3D, 'getAtmosphere' | 'renderRecipe'>, environment: EnvironmentV2,
  volumeSupported: boolean, preview?: LightingLook, clay = false) {
  const settings = resolveVisuals(environment)
  const style = !clay && (preview || environment.lookStyle || pack.renderRecipe?.grade)
    ? preview ?? resolveLookStyle(environment) : undefined
  const cal = style && A4_LOOK_CALIBRATIONS[style]
  const { from, to, t } = daylightTime(environment, settings.light.minute)
  const context = { townSurface: view.terrainAreas.some(area => area.townSurface) }
  const first = pack.getAtmosphere(from, environment.weather, context)
  function endpoint(period: TimeOfDay, { lighting, weather }: typeof first) {
    const mood = period === 'night' ? 'night' : resolveMood({ ...environment, timeOfDay: period }, view.packId)
    const anchor = moodEnvironmentPatch(mood, view.packId).timeOfDay
    const reference = cal && (period === anchor && environment.weather === 'clear'
      ? lighting : pack.getAtmosphere(anchor, 'clear', context).lighting)
    return atmosphereState(lighting, weather, environment, view.packId, settings, volumeSupported, period, cal, reference)
  }
  const atmosphere = endpoint(from, first)
  if (from !== to && t > 0) {
    const target = endpoint(to, pack.getAtmosphere(to, environment.weather, context))
    for (const key of Object.keys(atmosphere) as (keyof Atmosphere)[]) {
      const a = atmosphere[key], b = target[key]
      if (a instanceof THREE.Color && b instanceof THREE.Color) a.lerp(b, t)
      if (a instanceof THREE.Vector3 && b instanceof THREE.Vector3) a.lerp(b, t)
      if (typeof a === 'number' && typeof b === 'number') Object.assign(atmosphere, { [key]: THREE.MathUtils.lerp(a, b, t) })
    }
  }
  settings.air.shafts = shaftFraction(environment, cal) * 100
  return { atmosphere, settings, style, ...first }
}
