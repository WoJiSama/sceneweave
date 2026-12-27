import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, RENDER_PRESETS } from '@sceneweave/core'
import { colorBuiltinMaterial } from './builtin-material-color.js'
import { ResourceTracker } from './resource-tracker.js'
import { sampleSurfaceNoise, surfaceNoiseTexture } from './surface-detail-textures.js'
import { attachSurfaceDetail, isInstancedSurfaceDetailMaterial, isWorldSurfaceDetailMaterial, rockFrameUniform, setSurfaceDetailFrame, setSurfaceDetailWater,
  surfaceDetailInstanceColor, surfaceWaterDetails } from './surface-detail.js'
import { outdoorFilm } from './rain-film.js'
import { mountSurfaceDetails } from './surface-visuals.js'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import type { WorldDocumentV2 } from '@sceneweave/core'

const recipe = { relief: .7, staining: .6, moss: .5, importedWeight: .18 }
function thisShader(material: THREE.Material) {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
  return shader as typeof shader & { uniforms: Record<string, THREE.IUniform> }
}

const lake = (id: string, x: number, y: number, elevationMm: number) => ({ id, floorId: 'ground', kind: 'water' as const,
  polygonMm: [{ x, y }, { x: x + 4200, y }, { x: x + 4200, y: y + 5200 }, { x, y: y + 5200 }],
  material: 'water-stream' as const, elevationMm, visibility: 'public' as const, priority: 1 })

function lakeWorld(): WorldDocumentV2 {
  const doc = createBlankWorld()
  doc.floors[0].implicitWaterLevel = 'bed'
  doc.terrainAreas = [lake('low', 1000, 1000, -1000), lake('high', 8000, 1000, 1300)]
  return doc
}

describe('procedural surface detail', () => {
  it('independently gates rocky effects and lazily restores surface grain and shoreline bindings', () => {
    const tracker = new ResourceTracker()
    const view = filterWorldForAudience(lakeWorld(), 'gm')
    const draft = RENDER_PRESETS.draft
    const frame = { quality: 'high', purpose: 'viewport', fast: false } as const
    try {
      setSurfaceDetailFrame(tracker, { ...frame, features: draft })
      const waterLayer = setSurfaceDetailWater(tracker, view)
      const material = attachSurfaceDetail(new THREE.MeshStandardMaterial(), tracker, {
        kind: 'stone', recipe, elevationMm: 0, waterLayer,
      })
      const { uniforms } = thisShader(material)
      expect(uniforms.swSurfaceNoise.value).toBeNull()
      expect(uniforms.swShoreAtlas.value).toBeNull()

      setSurfaceDetailFrame(tracker, { ...frame, features: { ...draft, detail: { ...draft.detail, rockDetail: 'full' } } })
      expect(uniforms.swDetailFrame.value.x).toBe(0)
      expect(rockFrameUniform(tracker).value.x).toBe(1)
      expect(uniforms.swSurfaceNoise.value).toBeNull()

      setSurfaceDetailFrame(tracker, { ...frame, features: RENDER_PRESETS.high })
      expect(uniforms.swSurfaceNoise.value).toBeInstanceOf(THREE.DataTexture)
      const atlas = uniforms.swShoreAtlas.value as THREE.DataTexture
      const disposed = vi.fn()
      atlas.addEventListener('dispose', disposed)
      setSurfaceDetailFrame(tracker, { ...frame, features: draft })
      expect(disposed).toHaveBeenCalledOnce()
      expect(uniforms.swSurfaceNoise.value).toBeNull()
      expect(uniforms.swShoreAtlas.value).toBeNull()
      expect(rockFrameUniform(tracker).value.x).toBe(0)
    } finally { tracker.disposeAll() }
  })

  it('generates one tiling grain and cell texture and releases it with the last renderer', () => {
    for (const [x, y] of [[0, 0], [.13, .4], [.79, .93]]) {
      const sample = sampleSurfaceNoise(x, y)
      expect(sampleSurfaceNoise(x + 1, y - 1)).toEqual(sample.map(value => expect.closeTo(value, 6)))
      expect(sample.every(value => value >= 0 && value <= 1)).toBe(true)
    }
    const a = new ResourceTracker(), b = new ResourceTracker()
    const texture = surfaceNoiseTexture(a)
    const dispose = vi.spyOn(texture, 'dispose')
    expect(texture.image).toMatchObject({ width: 256, height: 256 })
    expect(texture.wrapS).toBe(THREE.RepeatWrapping)
    expect(texture.generateMipmaps).toBe(true)
    expect(surfaceNoiseTexture(b)).toBe(texture)
    a.disposeAll()
    expect(dispose).not.toHaveBeenCalled()
    b.disposeAll()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('preserves imported PBR slots, prior hooks and shader state while using the import weight', () => {
    const tracker = new ResourceTracker()
    const map = new THREE.Texture(), normalMap = new THREE.Texture()
    const source = new THREE.MeshStandardMaterial({ map, normalMap, roughness: .62 })
    source.customProgramCacheKey = () => 'test-upstream'
    source.onBeforeCompile = shader => { shader.uniforms.existing = { value: 1 } }
    const options = { kind: 'stone' as const, quality: 'balanced' as const, elevationMm: 600, imported: true, recipe }
    const detail = attachSurfaceDetail(source, tracker, options)
    expect(attachSurfaceDetail(source, tracker, options)).toBe(detail)
    expect(detail).not.toBe(source)
    expect(detail.map).toBe(map)
    expect(detail.normalMap).toBe(normalMap)
    expect(detail.roughness).toBe(.62)
    expect(detail.customProgramCacheKey()).toContain('test-upstream')
    const shader = thisShader(detail)
    expect(shader.uniforms.existing.value).toBe(1)
    expect(shader.uniforms.swDetailRecipe.value.w).toBe(.18)
    expect(shader.fragmentShader.indexOf('#include <normal_fragment_maps>')).toBeLessThan(shader.fragmentShader.indexOf('if (swDetailFrame.x > 0.0)'))
    expect(shader.vertexShader).toContain('instanceMatrix * swDetailPosition')
    expect(shader.uniforms.swDetailFrame.value.x).toBe(.55)
    const version = detail.version
    setSurfaceDetailFrame(tracker, { quality: 'balanced', fast: true, purpose: 'viewport' }, { relief: 45, roughness: 80, wet: 33, drying: 12 })
    expect(shader.uniforms.swDetailFrame.value.toArray()).toEqual([0, .45, .33, .88])
    setSurfaceDetailFrame(tracker, { quality: 'balanced', fast: true, purpose: 'capture' })
    expect(shader.uniforms.swDetailFrame.value.x).toBe(1)
    expect(detail.version).toBe(version)
    expect(isInstancedSurfaceDetailMaterial(detail)).toBe(false)
    expect(thisShader(source).uniforms.swDetailRecipe).toBeUndefined()
    expect(attachSurfaceDetail(source, tracker, { ...options, recipe: undefined })).toBe(source)
    tracker.disposeAll()
  })

  it('retains instance color sharing and allows CPU merge only for world grain', () => {
    const tracker = new ResourceTracker()
    const source = new THREE.MeshStandardMaterial({ color: '#a39187' })
    const colored = colorBuiltinMaterial(source, [1, .8, 1], tracker) as THREE.MeshStandardMaterial
    const woodOptions = { recipe, kind: 'wood' as const, elevationMm: 0, localGrain: 'z' as const }
    const wood = attachSurfaceDetail(colored, tracker, woodOptions)
    expect(isInstancedSurfaceDetailMaterial(wood)).toBe(true)
    expect(isWorldSurfaceDetailMaterial(wood)).toBe(false)
    expect(surfaceDetailInstanceColor(wood)?.base).toBe(attachSurfaceDetail(source, tracker, woodOptions))
    const stone = attachSurfaceDetail(source, tracker, { ...woodOptions, localGrain: undefined, kind: 'stone' })
    expect(isWorldSurfaceDetailMaterial(stone)).toBe(true)
    expect(stone.customProgramCacheKey()).toBe(wood.customProgramCacheKey())
    tracker.disposeAll()
  })

  it('anchors plaster and stone grounding to the assigned elevation and weights imported finishes', () => {
    const tracker = new ResourceTracker()
    const source = new THREE.MeshStandardMaterial()
    try {
      for (const [kind, index] of [['wall', 0], ['stone', 1], ['roof', 3]] as const) {
        const detail = attachSurfaceDetail(source, tracker, { kind, elevationMm: 2350, imported: true, recipe })
        const shader = thisShader(detail)
        expect(shader.uniforms.swDetailPlacement.value.toArray()).toEqual([2.35, index, 0, 0])
        expect(shader.uniforms.swDetailRecipe.value.toArray()).toEqual([.7, .6, .5, .18])
        expect(shader.fragmentShader).toContain('swDetailWorld.y - swDetailPlacement.x')
        expect(shader.fragmentShader).toContain('smoothstep(0.05,0.55,groundLine)')
        expect(shader.fragmentShader).toContain('ceramic * firing')
        expect(shader.fragmentShader).toContain('mix(diffuseColor.rgb,paint,effective)')
        expect(attachSurfaceDetail(source, tracker, {
          kind, elevationMm: 2350, imported: true, recipe: { ...recipe, importedWeight: 0 },
        })).toBe(source)
      }
    } finally {
      tracker.disposeAll()
      source.dispose()
    }
  })

  it('shares programs across material parameters, trackers and water layers while keeping their uniforms separate', () => {
    const a = new ResourceTracker(), b = new ResourceTracker()
    const source = new THREE.MeshStandardMaterial()
    const view = filterWorldForAudience(lakeWorld(), 'gm')
    const waterLayer = setSurfaceDetailWater(a, view)
    const replacementLayer = setSurfaceDetailWater(b, { ...view, terrainAreas: [lake('new', 1000, 1000, 4200)] })
    try {
      const inputs = { recipe, kind: 'wood' as const, localGrain: 'x' as const, elevationMm: 250, waterLayer }
      const first = attachSurfaceDetail(source, a, inputs)
      const second = attachSurfaceDetail(source, a, { ...inputs, kind: 'wall', elevationMm: 1800 })
      const remounted = attachSurfaceDetail(source, b, { ...inputs, waterLayer: replacementLayer, quality: 'balanced' })
      const dry = attachSurfaceDetail(source, a, { ...inputs, waterLayer: undefined })
      expect(attachSurfaceDetail(source, a, inputs)).toBe(first)
      expect(first).not.toBe(second)
      expect(first).not.toBe(remounted)
      expect(first.customProgramCacheKey()).toBe(second.customProgramCacheKey())
      expect(first.customProgramCacheKey()).toBe(remounted.customProgramCacheKey())
      expect(first.customProgramCacheKey()).not.toBe(dry.customProgramCacheKey())
      const firstShader = thisShader(first), secondShader = thisShader(second), remountedShader = thisShader(remounted)
      expect(firstShader.fragmentShader).toBe(secondShader.fragmentShader)
      expect(firstShader.uniforms.swDetailPlacement.value.toArray()).toEqual([.25, 2, 1, 0])
      expect(secondShader.uniforms.swDetailPlacement.value.toArray()).toEqual([1.8, 0, 1, 0])
      expect(firstShader.uniforms.swShoreAtlas).toBe(waterLayer.swShoreAtlas)
      expect(remountedShader.uniforms.swShoreAtlas).toBe(replacementLayer.swShoreAtlas)
      expect(firstShader.uniforms.swShoreAtlas).not.toBe(remountedShader.uniforms.swShoreAtlas)
      expect(firstShader.uniforms.swDetailFrame).not.toBe(remountedShader.uniforms.swDetailFrame)
    } finally {
      a.disposeAll()
      b.disposeAll()
    }
  })

  it('writes visible water levels and updates an existing material without rebuilding it', () => {
    const tracker = new ResourceTracker()
    const doc = lakeWorld()
    const view = filterWorldForAudience(doc, 'gm')
    const atlas = surfaceWaterDetails(view)!
    expect(atlas.elevations.toArray()).toEqual([-1, 2.3])
    const get = (x: number, y: number) => {
      const [minX, minY, scaleX, scaleY] = atlas.region.toArray()
      const i = Math.floor((x - minX) * scaleX * atlas.width)
      const j = Math.floor((y - minY) * scaleY * atlas.height)
      return [...atlas.pixels.subarray((j * atlas.width + i) * 4, (j * atlas.width + i + 1) * 4)]
    }
    expect(get(3, 3)).toEqual([0, 255, 0, 255])
    expect(get(10, 3)).toEqual([255, 255, 0, 255])
    expect(get(6.5, 3)[1]).toBeLessThan(40)
    expect(get(6.5, -.4)).toEqual([0, 0, 0, 0])

    const layer = setSurfaceDetailWater(tracker, view)
    const base = new THREE.MeshStandardMaterial()
    const material = attachSurfaceDetail(base, tracker, { recipe, kind: 'wall', elevationMm: 0, waterLayer: layer })
    const shader = thisShader(material)
    const previousAtlas = shader.uniforms.swShoreAtlas.value as THREE.DataTexture
    const disposal = vi.spyOn(previousAtlas, 'dispose')
    const oldKey = material.customProgramCacheKey()
    const relocated = { ...view, terrainAreas: [lake('relocated', 3000, 1000, 300)] }
    expect(setSurfaceDetailWater(tracker, relocated)).toBe(layer)
    expect(shader.uniforms.swShoreElevations.value.x).toBe(.3)
    expect(material.customProgramCacheKey()).toBe(oldKey)
    expect(disposal).toHaveBeenCalledTimes(1)
    setSurfaceDetailWater(tracker, { ...relocated, terrainAreas: [] })
    expect(shader.uniforms.swShoreAtlas.value).toBeNull()
    expect(shader.uniforms.swShoreRect.value.z).toBe(0)
    tracker.disposeAll()
  })

  it('does not derive shore samples from player masks or secret water and leaves glazing shared', () => {
    const doc = lakeWorld()
    doc.terrainAreas[1].visibility = 'gm'
    expect(surfaceWaterDetails(filterWorldForAudience(doc, 'player'))?.elevations.toArray()).toEqual([-1, .001])
    doc.privacyMasks.push({ id: 'blackout', floorId: 'ground', polygonMm: doc.terrainAreas[1].polygonMm, preservePublicRooms: false })
    expect(surfaceWaterDetails(filterWorldForAudience(doc, 'player'))).toBeUndefined()

    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
    const otherPack = { ...pack, renderRecipe: undefined }
    const view = filterWorldForAudience(doc, 'gm')
    const chunk = new THREE.Group()
    chunk.userData.packId = 'different'
    const palette = new THREE.MeshStandardMaterial({ color: 'white' })
    const roof = new THREE.Mesh(new THREE.BoxGeometry(), palette)
    roof.name = 'roof-tile'
    const pane = new THREE.Mesh(new THREE.BoxGeometry(), palette)
    pane.name = 'window-pane'
    chunk.add(roof, pane)
    mountSurfaceDetails(chunk, view, tracker, { pack, resolvePack: id => id === 'different' ? otherPack : pack })
    expect(roof.material).toBe(palette)
    mountSurfaceDetails(chunk, view, tracker, { pack })
    expect(roof.material).not.toBe(palette)
    expect(pane.material).toBe(palette)
    tracker.disposeAll()
    pack.disposeTextures()
  })
})

it('keeps the rain shader key in sync with a late contact texture array across floors', () => {
  const tracker = new ResourceTracker()
  const terrain = new THREE.Group()
  const view = filterWorldForAudience(createBlankWorld(), 'player')
  let atlas = false
  const source = tracker.trackMaterial(new THREE.MeshStandardMaterial())
  source.customProgramCacheKey = () => 'ground-sky' + (atlas ? '/rock-ground' : '')
  source.onBeforeCompile = shader => {
    if (atlas) shader.uniforms.swRockContact = { value: null }
  }
  const material = attachSurfaceDetail(source, tracker, { kind: 'terrain', recipe, quality: 'balanced', elevationMm: 0 })
  const mesh = new THREE.Mesh(tracker.trackGeometry(new THREE.PlaneGeometry()), material)
  mesh.name = 'terrain-ground'
  terrain.add(mesh)
  try {
    outdoorFilm(view, terrain, tracker)
    const initial = material.customProgramCacheKey()
    expect(thisShader(material).uniforms.swRockContact).toBeUndefined()
    atlas = true
    expect(material.customProgramCacheKey()).not.toBe(initial)
    expect(thisShader(material).uniforms.swRockContact).toBeDefined()
    atlas = false
    expect(material.customProgramCacheKey()).toBe(initial)
  } finally { tracker.disposeAll() }
})
