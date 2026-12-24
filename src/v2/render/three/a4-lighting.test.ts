import { existsSync, readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { describe, expect, it, type TestContext } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, type AtmosphereLightingPreset, type EnvironmentV2 } from '@sceneweave/core'
import { createFairytaleRiversidePack } from '@sceneweave/pack-fairytale-riverside'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { daylightTime, mapLight } from '@sceneweave/terrain'
import { A4_LOOK_CALIBRATIONS, parsePreviewLookOverride } from './a4-contract.js'
import { groundReturn, onlyLookChanged, resolveLighting, shaftFraction } from './lighting-look.js'
import { configureSky, mediumSky, skyUniforms } from './medium-sky.js'
import { mediumOptics } from './medium-optics.js'
import { gradeShader, visualShader } from './visual-shader.js'

const view = filterWorldForAudience(createBlankWorld(), 'player')
const preset: AtmosphereLightingPreset = {
  skyTop: '#212836', skyBottom: '#222222', skyHorizon: '#6688aa',
  fogColor: '#778899', fogNearM: 20, fogFarM: 80, sunColor: '#fedcba', sunPosition: [1, 2, 3], sunIntensity: 2,
  hemiSkyColor: '#aaccff', hemiGroundColor: '#707070', hemiIntensity: 1.4, ambientColor: '#ffffff', ambientIntensity: .12,
  exposure: 1, windowEmissiveColor: '#ffc080', windowEmissiveIntensity: .6, pointLightMultiplier: 1,
}
const pack = {
  renderRecipe: { grade: { ambientOcclusion: .42, coolAmbient: '#aaccff', warmSun: '#ffffff' } },
  getAtmosphere: (time: string, weather: string) => ({
    lighting: { ...preset, sunIntensity: time === 'night' ? .65 : time === 'dawn' ? .5 : 2,
      hemiIntensity: time === 'dawn' ? 3 : 1.4 },
    weather: { fogDensityMultiplier: 1, sunMultiplier: weather === 'fog' ? .62 : 1,
      particleKind: 'none', particleCount: 0, particleColor: '#ffffff' },
  }),
} satisfies Parameters<typeof resolveLighting>[1]
const base: EnvironmentV2 = { ...view.environment, weather: 'clear', timeOfDay: 'noon', sunAzimuthDeg: 35, sunElevationDeg: 47 }

async function probeShader(ctx: TestContext, fragment: string, trials: Record<string, number[]>[]) {
  const { chromium } = await import('playwright')
  if (!existsSync(chromium.executablePath())) ctx.skip('Playwright Chromium is optional for the Node test suite')
  const backend = process.env.SCENEWEAVE_E2E_GPU ?? 'swiftshader'
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=' + backend, '--ignore-gpu-blocklist',
    '--enable-logging=stderr'] })
  try {
    const page = await browser.newPage()
    return await page.evaluate(({ fragment, trials }) => {
      const canvas = document.createElement('canvas')
      canvas.width = 2048
      canvas.height = 1
      const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false })!
      const program = gl.createProgram()!
      function stage(type: number, source: string) {
        const part = gl.createShader(type)!
        gl.shaderSource(part, '#version 300 es\nprecision highp float;\n' + source)
        gl.compileShader(part)
        if (!gl.getShaderParameter(part, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(part)!)
        gl.attachShader(program, part)
      }
      stage(gl.VERTEX_SHADER, `
        void main() {
          vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
          gl_Position = vec4(2.0 * corner - 1.0, 0.0, 1.0);
        }`)
      stage(gl.FRAGMENT_SHADER, fragment)
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!)
      gl.useProgram(program)
      gl.disable(gl.DITHER)
      const row = new Uint8Array(canvas.width * 4)
      return trials.map(uniforms => {
        for (const [name, value] of Object.entries(uniforms)) {
          const location = gl.getUniformLocation(program, name)
          if (value.length === 3) gl.uniform3fv(location, value)
          else gl.uniform4fv(location, value)
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.readPixels(0, 0, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, row)
        if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL2 lighting probe failed')
        return Array.from(row)
      })
    }, { fragment, trials })
  } finally { await browser.close() }
}

describe('calibrated look and legacy lighting', () => {
  it.each([
    ['canyon-city', 'miniature', 3.160592, 1.180240, .108459, 1.219800, 'ffcb94', 'c0d3f6', .644363, 2.360003],
    ['canyon-city', 'monumental', 3.910563, .717401, .045667, 1.174200, 'ffcf9d', 'a9c4ee', .539224, 2.360003],
    ['sky-island', 'miniature', 3.25, 1.12, .110, 1.04, 'fff1d1', 'cfe2ff', .750839, 1],
    ['sky-island', 'monumental', 4.10, .72, .045, 1, 'ffe7ba', 'b4d1fb', .625474, 1],
    ['cliff-fortress', 'miniature', 1.144520, 1.070176, .132587, 1.233587, 'bfd3fc', '9fb9ef', .483287, 4.204688],
    ['cliff-fortress', 'monumental', 1.452660, .815373, .079552, 1.278040, 'bdd3fd', '8fade1', .410915, 4.204688],
  ] as const)('resolves the published %s lighting in %s', (name, look, key, hemi, ambient, exposure, tint, fill, y, lamps) => {
    const url = new URL('../../../../public/assets/home-scenes/projects/' + name + '.sceneweave2.zip', import.meta.url)
    const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
    const floor = filterWorldForAudience(doc, 'player', doc.cameraViewpoints![0].floorId)
    const theme = name === 'sky-island' ? createFairytaleRiversidePack() : createFantasyMedievalPack()
    const { atmosphere: a, settings } = resolveLighting(floor, theme, floor.environment, true, look)
    expect(a.sunIntensity).toBeCloseTo(key, 6)
    expect(a.hemiIntensity).toBeCloseTo(hemi, 6)
    expect(a.ambientIntensity).toBeCloseTo(ambient, 6)
    expect(a.exposure).toBeCloseTo(exposure, 6)
    expect(a.sunColor.getHexString()).toBe(tint)
    expect(a.hemiSky.getHexString()).toBe(fill)
    const { r, g, b } = a.hemiSky
    expect(Math.abs(.2126 * r + .7152 * g + .0722 * b - y)).toBeLessThan(1e-6)
    expect(Math.abs(a.pointMultiplier - lamps)).toBeLessThan(1e-6)
    if (name === 'canyon-city' && look === 'monumental') {
      expect(a.lookGrade.x + settings.color.warmth / 100).toBe(0)
      expect(a.lookGrade.y * settings.color.saturation / 100).toBeCloseTo(.95545, 6)
      expect(a.lookGrade.z * settings.color.contrast / 100).toBeCloseTo(1.089, 6)
    }
    if (name === 'cliff-fortress') {
      expect(a.lookGrade.toArray()).toEqual(look === 'miniature' ? [-.015, 1, 1.015] : [-.025, 1.01, 1.045])
    }
  })

  it.each(['miniature', 'monumental'] as const)('uses clear targets and linear tint interpolation in %s', lookStyle => {
    const env = { ...base, lookStyle }
    const { atmosphere: a, settings } = resolveLighting(view, pack, env, true)
    const cal = A4_LOOK_CALIBRATIONS[lookStyle], target = cal.lighting.bright
    expect([a.sunIntensity, a.hemiIntensity, a.ambientIntensity, a.exposure]).toEqual([target.key, target.hemi, target.ambient, target.exposure])
    expect(a.sunColor).toEqual(new THREE.Color(preset.sunColor).lerp(new THREE.Color(target.keyTint), cal.tintBlend))
    expect(a.hemiSky).toEqual(new THREE.Color(preset.hemiSkyColor).lerp(new THREE.Color(target.skyFillTint), cal.tintBlend))
    const sun = mapLight(env, settings.light)
    expect(a.direction.toArray()).toEqual([sun.x, sun.y, sun.z])
    expect(a.waterLight).toEqual(new THREE.Color(preset.sunColor).multiplyScalar(.72 * preset.sunIntensity))
    expect(a.lookGrade.toArray()).toEqual([target.grade.warmthDelta, target.grade.saturationMultiplier, target.grade.contrastMultiplier])
  })

  it('resolves grim dusk and night independently while preserving weather and lamp character', () => {
    const env: EnvironmentV2 = { ...base, timeOfDay: 'night', weather: 'fog', mood: 'grim', lookStyle: 'monumental',
      visuals3D: { light: { sun: 142, fill: 113, lamps: 125 }, color: { exposure: 120 } } }
    const { atmosphere: a } = resolveLighting(view, pack, env, true)
    expect(a.sunIntensity).toBeCloseTo(1.65 * .62 * 1.42)
    expect(a.hemiIntensity).toBeCloseTo(.64 * 1.13)
    expect(a.ambientIntensity).toBeCloseTo(.06 * 1.13)
    expect(a.exposure).toBeCloseTo(1.15 * 1.2)
    expect(a.pointMultiplier).toBeCloseTo(1.5 * 1.25)
    expect(a.windowIntensity).toBeCloseTo(.6 * 1.48 * 1.25)
    expect(a.fogNear).toBeCloseTo(20 * .78)
    const minute = 1160, { t } = daylightTime(env, minute)
    const { atmosphere: blend } = resolveLighting(view, pack, { ...env,
      visuals3D: { light: { minute, sun: 142 } } }, true)
    expect(blend.sunIntensity).toBeCloseTo(THREE.MathUtils.lerp(3.25, 1.65, t) * .62 * 1.42)
    expect(blend.lookGrade.z).toBeCloseTo(THREE.MathUtils.lerp(1.07, 1.045, t))
  })

  it('bounds relative variation, honours zero and leaves omitted ungraded packs alone', () => {
    const env: EnvironmentV2 = { ...base, timeOfDay: 'dawn', mood: 'warm' }
    const { atmosphere: a } = resolveLighting(view, pack, env, false)
    expect(a.sunIntensity).toBeCloseTo(2.95 * .75)
    expect(a.hemiIntensity).toBeCloseTo(1.02 * 1.25)
    const { atmosphere: off } = resolveLighting(view, pack, { ...env, visuals3D: { light: { sun: 0, fill: 0, lamps: 0 } } }, false)
    expect([off.sunIntensity, off.ambientIntensity, off.hemiIntensity, off.pointMultiplier]).toEqual([0, 0, 0, 0])
    const legacy = { ...pack, renderRecipe: undefined }
    expect(resolveLighting(view, legacy, base, true).atmosphere.hemiIntensity).toBeCloseTo(1.4 * 1.06)
    expect(resolveLighting(view, legacy, base, true, 'monumental').style).toBe('monumental')
    expect(resolveLighting(view, pack, base, true, 'monumental', true).style).toBeUndefined()
    expect(parsePreviewLookOverride('?look=monumental&clay=1')).toBeUndefined()
    expect(onlyLookChanged(base, { ...base, lookStyle: 'miniature' })).toBe(true)
    expect(onlyLookChanged(base, { ...base, lookStyle: 'miniature', weather: 'snow' })).toBe(false)
  })

  it('limits downward diffuse return to exposed suspended patches and respects zero sun and fill', () => {
    const world = createBlankWorld()
    world.floors[0].terrainDomain = 'patches'
    world.terrainAreas = [{ id: 'patch', floorId: world.floors[0].id, kind: 'ground', visibility: 'public',
      elevationMm: 15000, priority: 1, material: 'ground-rock', groundSupport: { mode: 'floating' },
      polygonMm: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 0, y: 3000 }] }]
    const floor = filterWorldForAudience(world, 'player')
    const { atmosphere } = resolveLighting(floor, pack, base, true)
    const color = new THREE.Color()
    const clear = { ...base, sky: {} }
    expect(groundReturn(floor, atmosphere, 100, color, clear).r).toBeGreaterThan(0)
    expect(groundReturn(floor, atmosphere, 0, color, clear).r).toBe(0)
    expect(groundReturn(floor, { ...atmosphere, sunIntensity: 0 }, 100, color, clear).r).toBe(0)
    expect(groundReturn(floor, atmosphere, 100, color, { ...clear, sky: { sunVisible: false } }).r).toBe(0)
    expect(groundReturn(floor, atmosphere, 100, color, base).r).toBe(0)
    expect(groundReturn(view, atmosphere, 100, color, clear).r).toBe(0)
  })

  it('preserves zero and bypassed shafts while providing outdoor defaults only for a visible sun', () => {
    const env = { ...base, sky: {} }
    for (const cal of Object.values(A4_LOOK_CALIBRATIONS)) {
      expect(shaftFraction(env, cal)).toBe(cal.defaultOutdoorShaftFraction)
      expect(shaftFraction(base, cal)).toBe(0)
      expect(shaftFraction({ ...env, visuals3D: { air: { shafts: 0 } } }, cal)).toBe(0)
      expect(shaftFraction({ ...env, visuals3D: { air: { enabled: false, shafts: 90 } } }, cal)).toBe(0)
      expect(shaftFraction({ ...env, sky: { sunVisible: false } }, cal)).toBe(0)
      expect(shaftFraction({ ...env, timeOfDay: 'night' }, cal)).toBe(0)
    }
    expect(visualShader.match(/textureGrad\(sunDepth,/g)).toHaveLength(2)
    expect(visualShader).toContain('z * length(fogRay)')
    expect(visualShader).toContain('q.w <= 0.0')
    expect(visualShader).toContain('swExteriorAir(world)')
    expect(gradeShader).toContain('smoothstep(.012, .15, Y)')
    expect(gradeShader).toContain('(1.0 - exp(-Y / .003)) * exp(-Y / .035)')
  })

  it('preserves black and strictly increasing neutral ramps through the actual WebGL2 shadow grade', async ctx => {
    const trials = [[.003, 0, 0, 1.02], [.0045, 0, 0, 1.075], [.003, .0038, 0, 1.01475],
      [.0045, .0075, 0, 1.089], [.0055, 0, 0, 1.1077], [.0045, 0, 0, 1], [0, 0, 0, 1]]
    const rows = await probeShader(ctx, `
      uniform vec3 grade;
      ${gradeShader}
      out vec4 pixel;
      void main() {
        float y = floor(gl_FragCoord.x) * .0001;
        float current = gradeColor(vec3(y)).r;
        float nextValue = gradeColor(vec3(y + .0001)).r;
        pixel = vec4(current < nextValue ? 1.0 : 0.0, current * 40.0, current == 0.0 ? 1.0 : 0.0, 1.0);
      }`, trials.map(([base, toe, night, contrast]) =>
      ({ grade: [0, 1, 1], swLookGrade: [0, 1, contrast], swShadowLift: [base, toe, night] })))
    for (const row of rows) {
      expect(row[2]).toBe(255)
      expect(row.every((v, i) => i % 4 !== 0 || v === 255)).toBe(true)
    }
    // At Y=.005, the warm toe opens the deepest shadows and the night curve restrains them.
    const sample = rows.map(row => row[4 * 50 + 1] / (255 * 40))
    expect(sample[2]).toBeCloseTo(.009804, 4)
    expect(sample[3]).toBeCloseTo(.013247, 4)
    expect(sample[4]).toBeCloseTo(.009067, 3)
    expect(sample[5]).toBe(sample[1])
    expect(sample[6]).toBeCloseTo(.0052, 4)
  }, 20000)

  it('keeps clear foreground, authored far opacity and split-span transport in WebGL2', async ctx => {
    const tiers = Object.values(A4_LOOK_CALIBRATIONS).flatMap(({ aerial }) => [aerial, aerial.dusk, aerial.night])
    const rows = await probeShader(ctx, `
      #define SW_NO_OCEAN
      #define SW_NO_SEALS
      ${mediumOptics}
      out vec4 pixel;
      void main() {
        vec3 ray = vec3(1.0, 0.0, 0.0);
        float split = gl_FragCoord.x * .1;
        SwPath whole = swTransport(ray, 205.0, false);
        SwPath spans = swTransport(ray, split, false);
        swAirSpan(spans, split, 205.0, ray, false);
        SwPath high = swTransport(vec3(0.0, 1.0, 0.0), 205.0, true);
        vec3 error = abs(whole.light - spans.light) + abs(whole.through - spans.through);
        pixel = vec4(swTransport(ray, 43.0, false).through.r == 1.0 ? 1.0 : 0.0,
          abs(whole.through.r - .12) < .000001 ? 1.0 : 0.0,
          all(lessThan(error, vec3(.000002))) ? 1.0 : 0.0,
          high.through.r == 1.0 && abs(swTiers(92.56).x - swAerial.z) < .000001 ? 1.0 : 0.0);
      }`, tiers.map(({ midWeight, verticalVariation }) => ({
      swHorizon: [43, 161, .88], swEye: [0, 10, 0], swAerial: [0, 20, midWeight, verticalVariation],
      swSkyFill: [.17, .26, .47], swAir: [.19, .27, .39], swForward: [1, 0, 0], swBeamColor: [1, .8, .6],
    })))
    for (const row of rows) expect(row.every(v => v === 255)).toBe(true)
  }, 20000)

  it('normalizes lunar luminance and retains position and angular diameter as exposure changes', () => {
    const u = skyUniforms()
    const moon = { visible: true, color: '#ffe3ac', azimuthDeg: 90, elevationDeg: 30, angularDiameterDeg: 8 }
    for (const exposure of [1, 1.5, 2]) {
      configureSky(u, { ...base, sky: { moon } }, exposure)
      expect(u.swMoon.value.w).toBeCloseTo(2 * Math.sin(Math.PI / 90))
      expect(u.swMoon.value.x).toBeCloseTo(Math.sqrt(.75))
      expect(u.swMoon.value.y).toBeCloseTo(.5)
      const { r, g, b } = u.swMoonColor.value
      expect(exposure * (.2126 * r + .7152 * g + .0722 * b)).toBeCloseTo(1)
      expect(b).toBeGreaterThan(r)
    }
    expect(mediumSky.match(/swNoise\(local/g)).toHaveLength(2)
    expect(mediumSky).toContain('sqrt(max(0.0, 1.0 - radius * radius))')
    expect(mediumSky).toContain('.55, .72)')
    configureSky(u, base)
    expect(u.swMoon.value.w).toBe(0)
  })
})
