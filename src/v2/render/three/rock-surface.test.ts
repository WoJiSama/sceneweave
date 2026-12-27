import * as THREE from 'three'
import { existsSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'
import { createBlankWorld, createNaturalSurface, filterWorldForAudience, filterSceneForAudience } from '@sceneweave/core'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileGeology, geologyForView, type EdgeRunoffV3 } from '@sceneweave/terrain'
import { buildTerrain } from './terrain.js'
import { finishBuild } from './build-steps.js'
import { createNaturalGround } from './natural-ground.js'
import { mineralTint } from './geology-render.js'
import { rockNormals, rockNormalSteps, type RockFaceKind } from './rock-normals.js'
import { attachRockSurface, rockEcologyGLSL } from './rock-surface.js'
import { registerRockEcologyRunoffs, rockEcologyUniforms } from './rock-ecology.js'
import { acquireRockPbrLease, collectRockCustomTextures, rockPbrGpuBytes } from './rock-pbr.js'
import { registerRockFinish } from './rock-finish.js'
import { bindRockContactAtlas, contactGLSL, rockContactAtlas } from './rock-contact-atlas.js'
import { ResourceTracker } from './resource-tracker.js'
import {
  A4_INDIRECT_CAPTURE_UNIFORM, A4_INSTANCE_SKY_VIS_ATTR, A4_LOOK_CALIBRATIONS, A4_SKY_VIS_ATTR,
  A4_SKY_VIS_FLOOR, indirectCaptureUniform, skyVisibilityUniforms,
} from './a4-contract.js'
import { setSurfaceDetailFrame, setSurfaceDetailSettings } from './surface-detail.js'
import { surfaceNoiseTexture } from './surface-detail-textures.js'
import { spatialRoofShelter } from './weather-shelter.js'

function mesh(positions: number[], indices: number[]) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(positions.filter((_, i) => i % 3 !== 1), 2))
  g.setIndex(indices)
  return g
}

const spring: EdgeRunoffV3 = {
  id: 'pocket', pocketId: 'tuft', centerMm: { x: 6000, y: 4000 }, crownElevationMm: 7000, radiusMm: 1500,
  reachMm: 2500, intensity: 1, ecologyClass: 'lush', mossRgb: [.12,.21,.05], activeSpray: false,
}

function ridgeView() {
  const view = filterWorldForAudience(createBlankWorld({ widthMm: 12000, heightMm: 10000 }), 'player')
  view.escarpments = [{ id: 'ridge', floorId: view.floor.id, visibility: 'public', highSide: 'left',
    guideMm: [{x:0,y:4000},{x:12000,y:4000}], stations: [0,12000].map(distanceMm =>
      ({distanceMm,topElevationMm:7000,bottomElevationMm:0})) }]
  return view
}

function compile(material: THREE.MeshStandardMaterial) {
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
  return shader
}

describe('world space rock', () => {
  it('keeps the downward albedo correction exclusive to static COLOR_0', () => {
    const build = (exportStatic: boolean) => {
      const g = mesh([0,0,0, 1,0,0, 0,0,1], [0,1,2])
      g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(9).fill(1),3))
      rockNormals([{ geometry: g, rock: true, kind: 'floating-rock' }], exportStatic)
      expect(g.getAttribute('normal').getY(0)).toBe(-1)
      return g.getAttribute('color')
    }
    expect(build(false).array.every(x => x === 1)).toBe(true)
    const baked = build(true)
    expect(baked.getX(0)).toBeCloseTo(.71)
    expect(baked.getZ(0)).toBeCloseTo(.22 + .78 * .71)
    expect(baked.array.every(x => Number.isFinite(x) && x >= 0 && x <= 1)).toBe(true)
  })

  it('binds one indirect budget and sky factor across rock, ground and combined materials without pigment', () => {
    const tracker = new ResourceTracker(), view = ridgeView()
    view.floor.nature = createNaturalSurface()
    try {
      bindRockContactAtlas(view,tracker,'high')
      const atlas = rockContactAtlas(view,tracker)!
      atlas.swRockContactFlags.value.set(0,0,0,1)
      const natural = finishBuild(createNaturalGround(view,{ minX: 0, minZ: 0, maxX: 12, maxZ: 10 },tracker))!
      const ground = natural.apply(tracker.trackGeometry(new THREE.PlaneGeometry()))
      const rock = tracker.trackMaterial(new THREE.MeshStandardMaterial())
      attachRockSurface(rock,view,tracker,'high',[1,1])
      const sky = skyVisibilityUniforms(tracker), capture = indirectCaptureUniform(tracker)[A4_INDIRECT_CAPTURE_UNIFORM]
      for (const m of [rock,ground,ground]) {
        const { vertexShader, fragmentShader: source, uniforms } = compile(m)
        expect(vertexShader).toContain('attribute float ' + A4_SKY_VIS_ATTR + ';')
        expect(vertexShader).toContain('attribute float ' + A4_INSTANCE_SKY_VIS_ATTR + ';')
        expect(source.match(/uniform float swSkyVisStrength;/g)).toHaveLength(1)
        expect(source.match(/uniform float swIndirectCapture;/g)).toHaveLength(1)
        expect(source.match(/reflectedLight.indirectDiffuse \*=/g)).toHaveLength(1)
        expect(source.match(/\bswShelter\(/g)).toHaveLength(2)
        expect(source.match(/textureLod\(swRockContact,/g)).toHaveLength(4)
        expect(source).toContain('max(1.0 - swSkyVisibility, 0.70 * shelter.x)')
        expect(source).not.toContain('smoothstep(.12,.88,-swN.y)')
        expect(source).not.toContain('reflectedLight.directDiffuse *=')
        expect(source.indexOf('gl_FragColor.a = -min(')).toBeGreaterThan(source.indexOf('#include <fog_fragment>'))
        expect(source).toContain('indirect *= 1.0 - fogFactor')
        expect(source).toContain('min(available, 0.25)')
        expect(uniforms.swRockContact).toBe(atlas.swRockContact)
        expect(uniforms.swSkyVisFloor).toBe(sky.swSkyVisFloor)
        expect(uniforms.swSkyVisFloor.value).toBe(A4_SKY_VIS_FLOOR)
        expect(uniforms.swSkyVisStrength).toBe(sky.swSkyVisStrength)
        expect(uniforms.swIndirectCapture.value).toBe(capture.value)
        const key = m.customProgramCacheKey(), version = m.version
        for (const look of ['monumental','miniature'] as const) {
          sky.swSkyVisStrength.value = A4_LOOK_CALIBRATIONS[look].skyStrength
          capture.value = +(look === 'monumental')
          expect(uniforms.swSkyVisStrength.value).toBe(look === 'monumental' ? .34 : .22)
          expect(uniforms.swIndirectCapture.value).toBe(look === 'monumental' ? 1 : 0)
          expect(m.customProgramCacheKey()).toBe(key)
          expect(m.version).toBe(version)
        }
        if (m === ground) attachRockSurface(ground,view,tracker,'high',[1,1],true)
      }
    } finally { tracker.disposeAll() }
  })

  it('welds the same smooth seam across packed and interleaved tiles with normalized colour', () => {
    const build = (interleaved: boolean) => {
      const row = [0,0,0, 0,0,1, 1,0,0]
      const a = mesh(row, [0,1,2]), b = mesh([0,0,1, 0,0,0, -1,.25,0], [0,1,2])
      if (interleaved) {
        const buffer = new THREE.InterleavedBuffer(new Float32Array([1, 0,0,0, 2, 0,0,1, 3, 1,0,0]), 4)
        a.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 1))
        a.setIndex(new THREE.Uint8BufferAttribute([0,1,2], 1))
      }
      a.setAttribute('color', new THREE.Uint8BufferAttribute([90,115,177,155, 255,85,155,77, 255,255,255,255], 4, true))
      rockNormals([{ geometry: a, rock: true }, { geometry: b, rock: true }], true)
      const normals = a.getAttribute('normal')
      expect(normals.getX(0)).toBeGreaterThan(0)
      expect(normals.getX(0)).toBe(b.getAttribute('normal').getX(1))
      expect(a.getAttribute('color').getW(0)).toBeCloseTo(155 / 255)
      return [normals.array, b.getAttribute('normal').array, a.getAttribute('color').array]
    }
    expect(build(true)).toEqual(build(false))
  })

  it('keeps shallow arches continuous while creasing cliffs and shell facets in the same draw', () => {
    function fold(angle: number, a: RockFaceKind, b = a, curvedGuide = false) {
      const t = angle * Math.PI / 180
      const g = mesh([0,0,0, 0,1,0, 1,0,0, -Math.cos(t),0,Math.sin(t)], [0,2,1, 0,1,3])
      rockNormals([{ geometry: g, rock: true, faceKinds: [a,b], curvedGuide: curvedGuide ? () => true : undefined }])
      return g.getAttribute('normal').count
    }
    for (const degrees of [24.72,24.84,26.47]) {
      expect(fold(degrees,'excavation-ceiling')).toBe(4)
      expect(fold(degrees,'rock')).toBe(6)
    }
    expect(fold(26.5,'floating-rock')).toBe(4)
    expect(fold(27.5,'floating-rock')).toBe(6)
    expect(fold(27.5,'slope')).toBe(4)
    expect(fold(29,'slope')).toBe(6)
    expect(fold(34,'rock','rock',true)).toBe(4)
    expect(fold(39,'rock','rock',true)).toBe(6)
    expect(fold(41,'ground')).toBe(4)
    expect(fold(46,'ground')).toBe(6)
    expect(fold(46,'excavation-ceiling')).toBe(4)
    expect(fold(49,'excavation-ceiling')).toBe(6)
    expect(fold(26,'ground','rock')).toBe(6)
    expect(fold(26,'rock','ground')).toBe(6)
    expect(fold(3,'excavation-wall','rock')).toBe(6)
    expect(fold(3,'rock','excavation-wall')).toBe(6)
  })

  it('keeps mineral and split-vertex COLOR_0 ready for normalized byte encoding', () => {
    for (let i = -256; i < 256; i++) {
      const rgb = mineralTint(13 * i, i / 3, 2 - i * .1, i, i % 2 === 0)
      expect(rgb.every(c => c >= 0 && c <= 1)).toBe(true)
    }
    const g = mesh([0,0,0, 1,0,0, 0,0,1, 0,1,0], [0,2,1, 1,3,0])
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array(4).fill([1.2,-.1,.7,1.05]).flat(), 4))
    rockNormals([{ geometry: g, rock: true, kind: 'rock' }])
    expect(g.getAttribute('color').count).toBe(6)
    expect(g.getAttribute('color').array.every(c => c >= 0 && c <= 1)).toBe(true)
  })

  it('replays detached crease splits on matching pieces and copies this mount’s own attributes', () => {
    const parts = [{}, {}]
    const inputs = { pieces: [parts], guides: 'straight' }
    const build = (uv: number, palette: number) => {
      const geometry = mesh([0,0,0, 1,0,0, 0,0,1, 0,1,0], [0,2,1, 1,3,0])
      geometry.getAttribute('uv').setXY(0, uv, uv)
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(Array(4).fill([palette,1.1,.2,-.4]).flat(), 4))
      finishBuild(rockNormalSteps([{ geometry, rock: true, kind: 'rock' }], false, inputs))
      return geometry
    }
    const first = build(2, .25)
    const index = first.index!.array.slice(), normal = first.getAttribute('normal').array.slice()
    first.getAttribute('normal').array.fill(0)
    first.index!.array.fill(0)
    const next = build(3, .5)
    expect(next.index!.array).toEqual(index)
    expect(next.getAttribute('normal').array).toEqual(normal)
    expect(next.getAttribute('position').count).toBe(6)
    expect(next.getAttribute('uv').getX(next.index!.getX(5))).toBe(3)
    expect(next.getAttribute('color').getX(5)).toBe(.5)
    expect(next.getAttribute('color').getW(5)).toBe(0)
    const changed = mesh([0,0,0, 1,0,0, 0,0,1, 1,0,1], [0,2,1, 1,2,3])
    finishBuild(rockNormalSteps([{ geometry: changed, rock: true }], false, { ...inputs, pieces: [[parts[0], {}]] }))
    expect(changed.getAttribute('position').count).toBe(4)
  })

  it('reuses the albedo slot for fallback grain and preserves signed turf and frame budgets', () => {
    const tracker = new ResourceTracker()
    const view = filterWorldForAudience(createBlankWorld(), 'player')
    const grain = surfaceNoiseTexture(tracker)
    const lease = acquireRockPbrLease('sandstone', tracker)
    const stats = tracker.getStats()
    try {
      for (const natural of [false, true]) {
        const material = new THREE.MeshStandardMaterial()
        attachRockSurface(material, view, tracker, 'balanced', [1,1], natural)
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
        material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
        const key = material.customProgramCacheKey()
        expect(shader.uniforms.swRockGrain).toBeUndefined()
        expect(shader.uniforms.swRockAlbedo.value).toBe(grain)
        lease.uniforms.swRockReady.value = 1
        expect(shader.uniforms.swRockAlbedo.value).toBe(lease.uniforms.swRockAlbedo.value)
        expect(Object.values(shader.uniforms).filter(u => u.value instanceof THREE.Texture)).toHaveLength(3)
        lease.uniforms.swRockReady.value = 0
        expect(shader.fragmentShader).toContain('swN.y > 0.')
        expect(shader.fragmentShader).not.toContain('abs(swN.y)')
        expect(shader.fragmentShader).not.toContain('swRockGrain')
        expect(shader.fragmentShader).toContain('if (swRockReady > .5)')
        expect(shader.fragmentShader).toContain('smoothstep(.52,.86,swN.y)')
        expect(shader.fragmentShader).toContain('dFdx(swHeight)')
        for (const fast of [false,true]) {
          setSurfaceDetailFrame(tracker, { quality: 'balanced', fast, purpose: 'viewport', detailScale: 1 })
          expect(shader.uniforms.swRockFrame.value.x).toBe(fast ? 0 : .55)
          expect(material.customProgramCacheKey()).toBe(key)
        }
        material.dispose()
      }
      expect(tracker.getStats()).toEqual(stats)
    } finally { tracker.disposeAll() }
  })

  it('shares one contact array and limits occlusion to indirect diffuse after authored AO', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'player')
    view.environment = { ...view.environment, globalWaterLevelMm: 0 }
    view.escarpments = [{ id: 'ridge', floorId: view.floor.id, visibility: 'public', highSide: 'left',
      guideMm: [{x:0,y:4000},{x:12000,y:4000}], stations: [{distanceMm:0,topElevationMm:7000,bottomElevationMm:0}] }]
    const tracker = new ResourceTracker()
    try {
      bindRockContactAtlas(view, tracker, 'high')
      const atlas = rockContactAtlas(view, tracker)!
      const texture = atlas.swRockContact.value
      expect(texture).toBeInstanceOf(THREE.DataArrayTexture)
      expect(texture.generateMipmaps).toBe(false)
      expect(texture.minFilter).toBe(THREE.NearestFilter)
      expect(collectRockCustomTextures(tracker)).toEqual([texture])
      const keys = new Set<string>()
      for (const lithology of ['basalt','granite'] as const) {
        const m = new THREE.MeshStandardMaterial()
        registerRockFinish({ material: m, repeat: [2, 2] }, { planner: lithology })
        attachRockSurface(m,view,tracker,'high',[2,2])
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0]
        m.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
        expect(shader.uniforms.swRockContact).toBe(atlas.swRockContact)
        const source = shader.fragmentShader
        expect(source).toContain('#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= swRockAO;')
        expect(source).toContain('max(.62,occlusion)')
        expect(source).toContain('if (swRockEcoFlags.w > .5 && swRockProfile.x == 1.)')
        expect(source).toContain('swRockAO = mix(1.,swRockAO,smoothstep(.024,.055,swLuma))')
        expect(source).not.toContain('reflectedLight.directDiffuse *=')
        expect(source).toContain('strength * swRockFrame.y')
        expect(source).toContain('swHeightBlend(tr,controls.b,sediment)')
        expect(source.match(/textureLod\(swRockContact/g)).toHaveLength(4)
        const version = m.version
        setSurfaceDetailSettings(tracker,{ relief: 0, wet: 35, drying: 40, roughness: 85 })
        expect(shader.uniforms.swRockFrame.value.toArray()).toEqual([1,0,.35,.6])
        keys.add(m.customProgramCacheKey())
        expect(m.version).toBe(version)
      }
      expect(keys.size).toBe(1)
    } finally { tracker.disposeAll() }
  })

  it('keeps the A2 sampler and fetch sites and one program per material across runoff, wetness and quality', () => {
    const view = ridgeView(), keys = new Set<string>(), sources = new Set<string>()
    for (const planted of [false,true]) {
      const tracker = new ResourceTracker()
      try {
        const m = tracker.trackMaterial(new THREE.MeshStandardMaterial())
        // Structural batches may resolve their material before the planner runs.
        attachRockSurface(m,view,tracker,'high',[2,2])
        if (planted) registerRockEcologyRunoffs(tracker,view,[spring])
        bindRockContactAtlas(view,tracker,'high')
        const { fragmentShader: source, uniforms } = compile(m)
        sources.add(source)
        expect(uniforms.swRockEcoFlags.value.x).toBe(Number(planted))
        expect(uniforms.swRockEcoPos.value).toHaveLength(96)
        expect(uniforms.swRockEcoMeta.value).toHaveLength(96)
        const declarations = source.match(/uniform (?:highp )?sampler\w+ \w+;/g)!
        expect(declarations.filter(d => !THREE.ShaderLib.standard.fragmentShader.includes(d))).toEqual([
          'uniform highp sampler2DArray swRockContact;', 'uniform sampler2D swRockAlbedo;',
          'uniform sampler2D swRockNormalXY;', 'uniform sampler2D swRockControls;',
        ])
        expect(source.match(/textureGrad\(swRock\w+,/g)).toHaveLength(5) // 4 axis sites and 1 exclusive fallback
        expect(source.match(/textureGrad\(/g)).toHaveLength(29) // also 4 authored maps × 3 axes × 2 preprocessor paths
        expect(source.match(/textureLod\(swRockContact,/g)).toHaveLength(4)
        expect(source.match(/\b(?:texture\w*|texelFetch\w*)\s*\(/g)).toHaveLength(33)
        expect(source).not.toContain('abs(swN.y)')
        expect(source).toContain('swRockMoss(p,swN.y,toe.z,damp,shelter.y,cavity,controls.b')
        expect(source).toContain('geoY < -.35 && !activeSpray')
        expect(source).toContain('meta.z == 2. && meta.w > .5')
        expect(source).toContain('moss > 0. && swRockFrame.y > 0.')
        expect(source).toContain('grad += .0035*moss*narrow')
        expect(source.indexOf('float moss = swRockMoss(')).toBeGreaterThan(source.indexOf('roughnessFactor = clamp(mix(dry,'))
        const version = m.version
        for (const quality of ['high','balanced'] as const) for (const fast of [false,true]) {
          setSurfaceDetailFrame(tracker, { quality, fast, purpose: 'viewport', detailScale: 1 })
          setSurfaceDetailSettings(tracker,{ relief: 0, wet: 100, drying: 0, roughness: 85 })
          expect(uniforms.swRockFrame.value.toArray()).toEqual([fast ? 0 : quality === 'high' ? 1 : .55,0,1,1])
          keys.add(m.customProgramCacheKey())
        }
        expect(m.version).toBe(version)
        expect(m.allowOverride).toBe(true)
      } finally { tracker.disposeAll() }
    }
    expect(keys.size).toBe(1)
    expect(sources.size).toBe(1)
  })

  it('uses the same binary toe and single contact sample on natural ground and its combined rock shader', () => {
    const view = ridgeView(), tracker = new ResourceTracker()
    view.floor.nature = createNaturalSurface()
    try {
      registerRockEcologyRunoffs(tracker,view,[spring])
      bindRockContactAtlas(view,tracker,'high')
      const contact = rockContactAtlas(view,tracker)!
      expect(contact.swRockContact.value.image.data!.some((v,i) => i % 4 === 3 && v === 254)).toBe(true)
      const surface = finishBuild(createNaturalGround(view,{ minX: 0, minZ: 0, maxX: 12, maxZ: 10 },tracker))!
      const m = surface.apply(tracker.trackGeometry(new THREE.PlaneGeometry()))
      const ground = compile(m)
      expect(ground.uniforms.swRockContact).toBe(contact.swRockContact)
      expect(ground.uniforms.swRockEcoPos).toBeUndefined()
      expect(ground.fragmentShader).toContain('float toeValid = step(.5,toe.a);')
      expect(ground.fragmentShader).toContain('toe.b*toeValid')
      expect(ground.fragmentShader).not.toContain('toe.b*toe.a')
      expect(ground.fragmentShader).toContain('float distanceM = (1.-swGroundToe.y)*reach;')
      attachRockSurface(m,view,tracker,'high',[1,1],true)
      const combined = compile(m)
      expect(combined.uniforms.swRockContact).toBe(contact.swRockContact)
      expect(combined.fragmentShader).toContain('vec3 toe = swGroundToe;')
      expect(combined.fragmentShader).toContain('max(.62,swRockAO*swGroundAO)')
      expect(combined.fragmentShader.match(/swToe\(/g)).toHaveLength(2) // definition + ground call
      expect(combined.fragmentShader.match(/textureLod\(swRockContact,/g)).toHaveLength(4)
      expect(combined.fragmentShader.match(/textureGrad\(swRock/g)).toHaveLength(5)
      expect(combined.fragmentShader.match(/\btexture\(/g)).toEqual(ground.fragmentShader.match(/\btexture\(/g))
    } finally { tracker.disposeAll() }
  })

  it('evaluates open stone, damp streaks, spray, hardy fissures and signed undersides in WebGL2', async ctx => {
    const { chromium } = await import('playwright')
    if (!existsSync(chromium.executablePath())) ctx.skip('Playwright Chromium is optional for the Node test suite')
    const backend = process.env.SCENEWEAVE_E2E_GPU ?? 'swiftshader'
    const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=' + backend, '--ignore-gpu-blocklist'] })
    const view = ridgeView(), tracker = new ResourceTracker()
    try {
      const spray = { ...spring, id: 'spray', sourceKind: 'spray' as const, activeSpray: true }
      registerRockEcologyRunoffs(tracker,view,[spring, { ...spring, id: 'open', intensity: .6 },
        { ...spring, id: 'dry', ecologyClass: 'dry' }, { ...spring, id: 'coast', ecologyClass: 'coastal' },
        spray, { ...spray, id: 'dry-spray', ecologyClass: 'dry', intensity: .9 },
        { ...spray, id: 'coastal-spray', ecologyClass: 'coastal', intensity: .8 }])
      const uniforms = rockEcologyUniforms(tracker,view)
      const bindings = {
        swRockEcoPos: uniforms.swRockEcoPos.value.flatMap(v => v.toArray()),
        swRockEcoMeta: uniforms.swRockEcoMeta.value.flatMap(v => v.toArray()),
        swRockEcoFlags: uniforms.swRockEcoFlags.value.toArray(), swRockEcoTint: uniforms.swRockEcoTint.value.toArray(),
      }
      const page = await browser.newPage()
      const samples = await page.evaluate(({ glsl, bindings }) => {
        const canvas = document.createElement('canvas')
        canvas.width = 194
        canvas.height = 1
        const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, antialias: false })!
        const program = gl.createProgram()!
        function stage(type: number, source: string) {
          const shader = gl.createShader(type)!
          gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source)
          gl.compileShader(shader)
          if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader)!)
          gl.attachShader(program,shader)
        }
        stage(gl.VERTEX_SHADER,`
          void main() {
            vec2 corner = vec2((gl_VertexID << 1) & 2,gl_VertexID & 2);
            gl_Position = vec4(2.*corner-1.,0.,1.);
          }`)
        stage(gl.FRAGMENT_SHADER,glsl + `
          uniform vec4 trial;
          uniform vec4 offsetAndColor;
          uniform vec4 substrate;
          out vec4 pixel;
          void main() {
            if (trial.x < 0.) {
              vec3 toe = swToe(vec2(gl_FragCoord.x/194.,.5),0.);
              pixel = vec4(toe.y,toe.z/255.,0.,1.);
              return;
            }
            vec3 albedo = vec3(offsetAndColor.z);
            float film = .31;
            vec3 p = vec3(6.+offsetAndColor.x,7.-offsetAndColor.y,4.);
            float moss = swRockMoss(p,trial.y,trial.x,substrate.x,substrate.y,trial.z,substrate.z,trial.w,
              offsetAndColor.w,substrate.w,albedo,film);
            pixel = vec4(moss,film,albedo.rg);
          }`)
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!)
        gl.useProgram(program)
        gl.disable(gl.DITHER)
        const location = (name: string) => gl.getUniformLocation(program,name)
        gl.uniform4fv(location('swRockEcoPos[0]'),bindings.swRockEcoPos)
        gl.uniform4fv(location('swRockEcoMeta[0]'),bindings.swRockEcoMeta)
        gl.uniform4fv(location('swRockEcoFlags'),bindings.swRockEcoFlags)
        gl.uniform3fv(location('swRockEcoTint'),bindings.swRockEcoTint)
        const row = new Uint8Array(194 * 4)
        for (let i = 0; i < 194; i++) {
          row[4*i+2] = 211
          row[4*i+3] = i < 97 ? i : 255 - (i-97)
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,gl.createTexture())
        for (const flag of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY,flag,gl.NEAREST)
        gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,194,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,row)
        gl.uniform4f(location('swRockContactFlags'),1,0,0,0)
        gl.uniform4f(location('trial'),-1,0,0,0)
        gl.drawArrays(gl.TRIANGLES,0,3)
        gl.readPixels(0,0,194,1,gl.RGBA,gl.UNSIGNED_BYTE,row)
        for (let i = 0; i < 194; i++) {
          if (row[4*i] !== (i < 97 ? 0 : 211) || row[4*i+1] !== i % 97) throw Error('Toe decode at texel ' + i)
        }
        function sample(q: number, y: number, { cavity = 1, noise = .5, x = 0, drop = .25,
          wet = 1, shelter = 1, height = 0, stone = 1, color = .20, flow = 1 } = {}) {
          gl.uniform4f(location('trial'),q,y,cavity,noise)
          gl.uniform4f(location('offsetAndColor'),x,drop,color,flow)
          gl.uniform4f(location('substrate'),wet,shelter,height,stone)
          gl.drawArrays(gl.TRIANGLES,0,3)
          const pixel = new Uint8Array(4)
          gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
          if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL2 moss probe failed')
          return Array.from(pixel, v => v/255)
        }
        const open = { cavity: 0, height: .5, wet: 0, shelter: 0 }
        return {
          bare: sample(0,0), up: sample(1,1), wall: sample(1,0), steep: sample(1,-.20),
          lighter: sample(1,0,{ color: .4 }), turf: sample(1,0,{ stone: 0 }),
          open: [.1,.5,.8].map(noise => sample(2,0,{ ...open, noise })),
          openUnder: sample(2,-.351,{ ...open, noise: .8 }),
          drop: [0,.5,1.45,2.4].map(drop => sample(2,0,{ ...open, noise: 1, drop })[0]),
          damp: sample(2,0,{ ...open, noise: 1, drop: 1.45, wet: .4, shelter: .2 }),
          dry: sample(33,0), exposed: sample(33,0,{ cavity: 0, noise: 1 }), coastal: sample(34,0),
          hardyOpen: [33,34,66,67].map(q => sample(q,0,{ cavity: 0, height: .5, noise: .8 })),
          drySpray: sample(66,0), coastalSpray: sample(67,0),
          under: [1,2,33,34,68].flatMap(q => [-1,-.351].map(y => sample(q,y))),
          spray: sample(65,-1), below: sample(65,-1,{ noise: 1, drop: 2.6 }), above: sample(1,0,{ noise: 1, drop: -.19 }),
          outside: sample(1,0,{ noise: 1, x: 1.51 }), edge: sample(1,0,{ noise: 1, x: 1.38 }),
          brokenEdge: sample(1,0,{ noise: 1, flow: 0, x: 1.38 }),
          roughness: [0,.5,1].map(noise => sample(1,0,{ noise })[1]),
        }
      }, { glsl: contactGLSL + rockEcologyGLSL, bindings })
      for (const pixel of [...samples.under,...samples.hardyOpen,samples.below,samples.above,samples.outside,
        samples.exposed,samples.open[0],samples.openUnder,samples.turf,samples.brokenEdge]) {
        expect(pixel).toEqual(samples.bare)
      }
      expect(samples.bare[0]).toBe(0)
      expect(samples.bare[1]).toBeCloseTo(.31,2)
      for (const pixel of [samples.up,samples.wall,samples.steep]) {
        expect(pixel[0]).toBe(1)
        expect(pixel[3]).toBeGreaterThan(pixel[2])
      }
      expect(samples.open[1][0]).toBeCloseTo(.21975,2)
      expect(samples.open[2][0]).toBeCloseTo(.52469,2)
      expect(samples.open[1][1]).toBeCloseTo(.905,2)
      expect(samples.open[2][1]).toBeCloseTo(.932,2)
      // Halfway through the taper, the envelope attenuates all drivers exactly once.
      expect(samples.drop).toEqual([expect.closeTo(.57,2),expect.closeTo(.57,2),expect.closeTo(.285,2),0])
      expect(samples.damp[0]).toBeCloseTo(.39,2)
      expect(samples.lighter[2]).toBeGreaterThan(samples.wall[2])
      samples.roughness.forEach((v, i) => expect(v).toBeCloseTo(.86 + .045*i, 2))
      expect(samples.spray[0]).toBeCloseTo(.16,2)
      expect(samples.edge[0]).toBeGreaterThan(0)
      expect(samples.edge[0]).toBeLessThan(samples.wall[0])
      expect(samples.dry[3]).toBeLessThanOrEqual(samples.dry[2])
      expect(samples.dry[3]).toBeLessThan(samples.bare[3])
      expect(samples.dry.slice(0,2)).toEqual(samples.bare.slice(0,2))
      expect(samples.drySpray).toEqual(samples.dry)
      expect(samples.coastalSpray).toEqual(samples.coastal)
      expect(samples.coastal[0]).toBeCloseTo(.36,2)
      expect(samples.coastal[1]).toBeCloseTo(.4756,2)
      expect(samples.coastal[3]-samples.coastal[2]).toBeLessThan(.02)
    } finally { tracker.disposeAll(); await browser.close() }
  }, 20000)

  it('shares the allocation cap across participating floors, and never shares player and GM pixels', () => {
    const doc = createBlankWorld({ widthMm: 128000, heightMm: 128000 })
    const scene = filterSceneForAudience(doc, 'player')
    const view = scene.floors[0]
    view.environment = { ...view.environment, globalWaterLevelMm: 0 }
    view.floor = { ...view.floor, terrainDomain: 'patches' }
    const sibling = { ...view, floor: { ...view.floor, id: 'island', index: 1 } }
    const hidden = { ...view, floor: { ...view.floor, id: 'hidden', index: 2, visibility: 'gm' as const } }
    const player = new ResourceTracker(), gm = new ResourceTracker()
    try {
      const projection = { ...scene, floors: [view, sibling, hidden] }
      for (const floor of projection.floors) bindRockContactAtlas(floor, player, 'high', projection)
      expect(rockContactAtlas(hidden, player)).toBeUndefined()
      expect(collectRockCustomTextures(player)).toHaveLength(2)
      expect(rockPbrGpuBytes(player)).toBeLessThanOrEqual(4 * 1024 * 1024)
      expect(rockPbrGpuBytes(player)).toBeGreaterThan(4_000_000)
      const privateView = { ...view, audience: 'gm' as const }
      bindRockContactAtlas(privateView, gm, 'high')
      const a = rockContactAtlas(view, player)!.swRockContact.value
      const b = rockContactAtlas(privateView, gm)!.swRockContact.value
      expect(rockContactAtlas(privateView, player)).toBeUndefined()
      expect(a.image.data).not.toBe(b.image.data)
      expect(rockPbrGpuBytes(gm)).toBe(4 * 1024 * 1024)
      const released = vi.spyOn(b, 'dispose')
      gm.disposeAll()
      expect(released).toHaveBeenCalledOnce()
      expect(rockContactAtlas(privateView, gm)).toBeUndefined()
      expect(collectRockCustomTextures(player)).toContain(a)
    } finally { player.disposeAll(); gm.disposeAll() }
  })

  it('keeps explicit authored PBR and the distant apron independent of library demand', () => {
    const tracker = new ResourceTracker(), view = filterWorldForAudience(createBlankWorld(), 'gm')
    try {
      for (const paint of ['pbr','landscape'] as const) {
        const m = new THREE.MeshStandardMaterial()
        registerRockFinish({ material: m, repeat: [1, 1] }, { paint })
        attachRockSurface(m,view,tracker,'high',[1,1])
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0]
        m.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
        expect(shader.uniforms.swRockGrain.value).toBe(surfaceNoiseTexture(tracker))
        expect(shader.uniforms.swRockAlbedo).toBeUndefined()
        expect(shader.fragmentShader).not.toContain('swRockAxis(')
      }
      expect(collectRockCustomTextures(tracker)).toHaveLength(0)
    } finally { tracker.disposeAll() }
  })

  it('round-trips visible overhangs bit for bit, without private geometry or editor metadata in compact GLB', async () => {
    // Node has no canvas/image codec. Use a one-pixel PNG in the image
    // slots while exercising the real glTF geometry, packing and decoder.
    class TestCanvas {
      getContext() {
        const createImageData = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
        return { canvas: this, drawImage() {}, putImageData() {}, createImageData,
          getImageData: (_x: number, _y: number, w: number, h: number) => createImageData(w, h) }
      }
      toDataURL() { return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
      toBlob(done: (value: Blob) => void) {
        done(new Blob([Uint8Array.from(atob(this.toDataURL().split(',')[1]), v => v.charCodeAt(0))], { type: 'image/png' }))
      }
    }
    vi.stubGlobal('HTMLCanvasElement', TestCanvas)
    vi.stubGlobal('document', { createElement: () => new TestCanvas() })
    vi.stubGlobal('self', globalThis)
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }))
    vi.stubGlobal('FileReader', class {
      result?: ArrayBuffer
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(result => { this.result = result; this.onloadend?.() })
      }
    })
    const doc = createBlankWorld({ widthMm: 42000, heightMm: 20000 })
    const floorId = doc.floors[0].id
    doc.relations = { enabled: false, spatialVersion: 2 }
    doc.escarpments = (['public','gm'] as const).map((visibility,i) => ({
      id: i ? 'confidential-cliff' : 'ledge', floorId, highSide: 'left', visibility,
      guideMm: [{ x: 0, y: 6000 + i * 9000 }, { x: 42000, y: 6000 + i * 9000 }],
      stations: [0,42000].map(distanceMm => ({ distanceMm, topElevationMm: 7321 + i * 6000, bottomElevationMm: 0, overhangMm: 1957 })),
    }))
    const pack = createFantasyMedievalPack(), tracker = new ResourceTracker()
    const offline = ResourceTracker.buildStatic(() => new ResourceTracker())
    const paint = vi.spyOn(pack, 'getSurfaceMaterial').mockReturnValue({ color: '#836253', roughness: .86, metalness: 0 })
    try {
      for (const audience of ['gm','player'] as const) {
        const scene = filterSceneForAudience(doc, audience)
        compileGeology(scene)
        const { group } = buildTerrain(scene.floors[0], pack, tracker)
        const heights = (obj: THREE.Object3D) => {
          const list: number[] = []
          obj.traverse(o => {
            if (!(o instanceof THREE.Mesh) || !o.name.startsWith('exposed-rock')) return
            const pos = o.geometry.getAttribute('position')
            for (const attr of ['normal','color','uv']) expect(o.geometry.getAttribute(attr).count).toBe(pos.count)
            // Export may deduplicate vertices and Meshopt may rotate the
            // first corner. Compare all indexed corners, not storage order.
            const index = o.geometry.index
            for (let i = 0; i < (index?.count ?? pos.count); i++) list.push(pos.getY(index ? index.getX(i) : i))
          })
          return list.sort((a,b) => a - b)
        }
        const bytes = await exportThreeGroupToGlb(group, { compact: true })
        const jsonLength = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12,true)
        expect(new TextDecoder().decode(bytes.subarray(20,20 + jsonLength))).not.toMatch(/confidential-cliff|weldedTerrain|pickTarget/)
        const decoded = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes.slice().buffer, '')
        const result = heights(decoded.scene)
        expect(result).toEqual(heights(group))
        expect(result.at(-1)).toBeCloseTo(audience === 'gm' ? 13.321 : 7.321)
        const isolated = buildTerrain(scene.floors[0], pack, offline)
        const compact = await exportThreeGroupToGlb(isolated.group, { compact: true })
        const length = new DataView(compact.buffer, compact.byteOffset).getUint32(12, true)
        const json = new TextDecoder().decode(compact.subarray(20, 20 + length))
        expect(json).not.toMatch(/sw(?:Inst)?SkyVis|swPortalApertures|swIndirectCapture|confidential-cliff|weldedTerrain|pickTarget/i)
        const exported = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(compact.slice().buffer, '')
        expect(heights(exported.scene)).toEqual(result)
        exported.scene.traverse(node => {
          if (!(node instanceof THREE.Mesh) || !node.name.startsWith('exposed-rock')) return
          const colors = node.geometry.getAttribute('color')
          expect(colors.normalized).toBe(true)
          expect(colors.array).toBeInstanceOf(Uint8Array)
        })
      }
    } finally {
      paint.mockRestore()
      offline.disposeAll()
      tracker.disposeAll()
      pack.disposeTextures?.()
      vi.unstubAllGlobals()
    }
  })

  it('welds neighbouring tile normals across material and UV seams but splits at a 90° fold', () => {
    const a = mesh([0,0,0, 1,0,0, 0,0,1, 0,1,0], [0,2,1, 1,3,0])
    const b = mesh([1,0,0, 0,0,1, 1,.25,1], [0,1,2])
    b.getAttribute('uv').setXY(0, 12, 13)
    rockNormals([a,b].map(geometry => ({ geometry, rock: true })))
    const na = a.getAttribute('normal'), nb = b.getAttribute('normal')
    expect(na.count).toBe(6)
    expect(na.getY(1)).toBeLessThan(1)
    expect(na.getY(1)).toBeGreaterThan(.95)
    expect(new THREE.Vector3().fromBufferAttribute(na,1)).toEqual(new THREE.Vector3().fromBufferAttribute(nb,0))
    expect(na.getZ(a.index!.getX(3))).toBeCloseTo(1)
    expect(b.getAttribute('uv').getX(0)).toBe(12)
  })

  it('retains paint transforms and changes projection budget without recompiling or altering the mesh', () => {
    const tracker = new ResourceTracker()
    const view = filterWorldForAudience(createBlankWorld(), 'gm')
    const map = new THREE.Texture()
    map.repeat.set(2, 3)
    const m = new THREE.MeshStandardMaterial({ map })
    attachRockSurface(m, view, tracker, 'high', [7, 5])
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0]
    m.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.fragmentShader).toContain('mapTransform * mat3')
    expect(shader.fragmentShader).toContain('textureGrad(map,st,u,v)')
    const version = m.version
    for (const detailScale of [1,.85,.7,.55,.4]) {
      setSurfaceDetailFrame(tracker, { quality: 'high', fast: false, purpose: 'viewport', detailScale })
      expect(shader.uniforms.swRockFrame.value.x).toBe(detailScale)
      expect(m.version).toBe(version)
      expect(m.map).toBe(map)
      expect(map.repeat.toArray()).toEqual([2,3])
    }
    tracker.disposeAll()
  })

  it.each([0,1800])('extends the full directed section at both edges, including %i mm overhang and lower support', overhangMm => {
    const v = filterWorldForAudience(createBlankWorld({ widthMm: 12000, heightMm: 10000 }), 'gm')
    const floorId = v.floor.id
    v.escarpments = [{ id: 'ledge', floorId, highSide: 'left', visibility: 'public',
      guideMm: [{ x: 0, y: 5000 },{ x: 12000, y: 5000 }],
      stations: [0,12000].map(distanceMm => ({ distanceMm, topElevationMm: 7000, bottomElevationMm: 0, overhangMm })) }]
    v.environment = { ...v.environment, landscape: { baseFloorId: floorId, reliefStrength: 0 } }
    const tracker = new ResourceTracker(), pack = createFantasyMedievalPack()
    const checker = new THREE.Texture()
    const paint = vi.spyOn(pack, 'getSurfaceMaterial').mockReturnValue({ map: checker, bumpMap: checker,
      roughnessMap: checker, color: '#82644f', roughness: .89, metalness: 0 })
    try {
      const { group } = buildTerrain(v, pack, tracker)
      const cliff = group.children.find(c => c.userData.pickTarget?.kind === 'escarpment') as THREE.Mesh
      expect(cliff.userData.pickTarget.id).toBe('ledge')
      expect(cliff.name).toBe('exposed-rock')
      const material = cliff.material as THREE.MeshStandardMaterial
      expect(material.color.getHexString()).toBe('82644f')
      expect(material.roughness).toBe(.89)
      expect([material.map,material.bumpMap,material.roughnessMap]).toEqual([null,null,null])
      const apron = group.getObjectByName('distant-landscape') as THREE.Mesh
      apron.raycast = THREE.Mesh.prototype.raycast
      for (const x of [-1, 13]) {
        const mid = new THREE.Raycaster(new THREE.Vector3(x,3.5,12), new THREE.Vector3(0,0,-1))
        const hit = mid.intersectObject(apron).find(h => h.point.z < 9)
        expect(hit?.point.z).toBeCloseTo(5 + overhangMm / 2000)
        const down = new THREE.Raycaster(new THREE.Vector3(x,12,5 + overhangMm / 1800 - .05), new THREE.Vector3(0,-1,0))
        const hits = down.intersectObject(apron)
        expect(hits[0]?.point.y).toBeCloseTo(7)
        if (overhangMm) expect(hits.at(-1)?.point.y).toBeCloseTo(0)
      }
      if (overhangMm) {
        const rock = geologyForView(v)
        const shelter = spatialRoofShelter(undefined, rock, [], undefined, [v])
        expect(shelter?.contains(5,1,5.9)).toBe(true)
        expect(shelter?.contains(5,1,8.5)).toBe(false)
      }
    } finally {
      paint.mockRestore()
      pack.disposeTextures?.()
      tracker.disposeAll()
      checker.dispose()
    }
  })
})
