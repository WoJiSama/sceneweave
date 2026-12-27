import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { A4_LOOK_CALIBRATIONS, indirectCaptureUniform, skyVisibilityUniforms } from './a4-contract.js'
import { aoTaps, aoWeights, bilateralAO, DualScaleAoPass } from './dual-scale-ao.js'
import { captureIndirect, groundReturnColor, indirectResolve, installIndirectCapture, withGroundReturn } from './indirect-capture.js'
import { plainLampShader } from './lamp-shadows.js'

describe('half resolution dual-scale obscurance', () => {
  it('splits exactly the allowed adaptive work and attenuates only the interior macro term', () => {
    expect([1, .85, .70, .55, .40].map(detail => aoTaps('high', detail))).toEqual([[10, 8], [8, 8], [7, 5], [4, 2], [0, 0]])
    expect(aoTaps('balanced')).toEqual([5, 3])
    expect(aoWeights(.42)).toEqual([.34, .19, .42])
    const cal = A4_LOOK_CALIBRATIONS.monumental
    expect(aoWeights(.42, cal)).toEqual([.43, .34, .58])
    expect(aoWeights(.7, cal, true)).toEqual([.43 * 1.15, .34 * 1.15 * .35, .58])
    expect(aoWeights(.01)[0]).toBeCloseTo(.34 * .65)
    expect(aoWeights(0)[0]).toBe(0)
  })

  it('retains a single RGBA8 texture through odd-sized resize, restores the framebuffer and frees the target', () => {
    const geometry = new THREE.PlaneGeometry()
    const pass = new DualScaleAoPass(geometry)
    const camera = new THREE.PerspectiveCamera()
    const source = new THREE.WebGLRenderTarget(1520, 855, { depthTexture: new THREE.DepthTexture(1520, 855) })
    let target = source
    const draws = vi.fn(() => {
      expect(target).not.toBe(source)
      expect(target.samples).toBe(0)
      expect(target.depthBuffer).toBe(false)
      expect(target.depthTexture).toBeNull()
      expect(target.texture).toMatchObject({ type: THREE.UnsignedByteType, internalFormat: 'RGBA8', generateMipmaps: false,
        magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter })
    })
    const renderer = { getRenderTarget: () => target, setRenderTarget: (t: THREE.WebGLRenderTarget) => { target = t },
      render: draws } as unknown as THREE.WebGLRenderer
    try {
      expect(pass.bytes).toBe(0)
      expect(pass.warmup.target).toBe('RGBA8')
      const texture = pass.render(renderer, source, camera, [10, 8])
      expect([pass.width, pass.height, pass.bytes]).toEqual([760, 428, 1301120])
      source.setSize(2309, 1299)
      expect(pass.render(renderer, source, camera, [5, 3])).toBe(texture)
      expect(pass.bytes).toBeLessThan(3 * 1024 ** 2)
      expect(draws).toHaveBeenCalledTimes(2)
      draws.mockImplementationOnce(() => { throw Error('driver') })
      expect(() => pass.render(renderer, source, camera, [5, 3])).toThrow('driver')
      expect(target).toBe(source)
    } finally {
      pass.dispose()
      geometry.dispose()
      source.dispose()
    }
    expect(pass.bytes).toBe(0)
  })

  it('uses one foreground representative, a log-depth round trip and a neutral rejected silhouette', () => {
    const geometry = new THREE.PlaneGeometry()
    const pass = new DualScaleAoPass(geometry)
    const mesh = pass.warmup.scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    const source = mesh.material.fragmentShader
    expect(source).toContain('if (d < depth) { nearest = p; depth = d; }')
    expect(source).toContain('log2(depthM / clipRange.x)')
    expect(source).toContain('mod(code, 256.0)')
    expect(source).not.toMatch(/elapsed|time|random/)
    expect(bilateralAO).toContain('for (int i = 0; i < 4; ++i)')
    expect(bilateralAO).toContain('diff > 3.0 * sigma')
    expect(bilateralAO).toMatch(/weight > 0\.0 .* : 0\.0;/)
    for (const depth of [.04, .15, 1, 10, 35, 450]) {
      const code = Math.round(Math.log2(depth / .04) / Math.log2(1000 / .04) * 65535)
      const restored = .04 * 2 ** (((code >> 8) * 256 + code % 256) / 65535 * Math.log2(1000 / .04))
      expect(Math.abs(restored - depth) / depth).toBeLessThan(.00008)
    }
    pass.dispose()
    geometry.dispose()
  })
})

describe('signed indirect capture', () => {
  it('keeps the upstream cache key and hook, binds the outer scope once and restores after an exception', () => {
    const scope = {}, other = {}
    const m = new THREE.MeshStandardMaterial()
    const before = m.customProgramCacheKey()
    installIndirectCapture(m, scope)
    expect(m.customProgramCacheKey()).toBe(before + '/sw-indirect')
    expect(plainLampShader(m)).toBe(true)
    const first = m.onBeforeCompile
    installIndirectCapture(m, scope)
    expect(m.onBeforeCompile).toBe(first)
    const batch = m.clone()
    batch.onBeforeCompile = (shader, renderer) => {
      first.call(batch, shader, renderer)
      shader.uniforms.custom = { value: 5 }
    }
    batch.customProgramCacheKey = () => 'batch/layer'
    installIndirectCapture(batch, other)
    expect(batch.customProgramCacheKey()).toBe('batch/layer/sw-indirect')
    const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} } as Parameters<typeof first>[0]
    batch.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.custom.value).toBe(5)
    const uniform = shader.uniforms.swIndirectCapture
    expect(uniform.value).toBe(0)
    expect(() => captureIndirect(other, true, () => {
      expect(uniform.value).toBe(1)
      expect(indirectCaptureUniform(scope).swIndirectCapture.value).toBe(0)
      throw Error('aborted')
    })).toThrow('aborted')
    expect(uniform.value).toBe(0)
    const fragment = shader.fragmentShader
    expect(fragment.match(/uniform float swIndirectCapture;/g)).toHaveLength(1)
    expect(fragment.indexOf('indirect *= 1.0 - fogFactor')).toBeGreaterThan(fragment.indexOf('#include <fog_fragment>'))
    expect(fragment).toContain('max(reflectedLight.indirectDiffuse, vec3(0.0))')
    expect(fragment).toContain('gl_FragColor.a = -min(available, 0.25)')
    expect(indirectResolve).toContain('max(0.0, -captured.a)')
    expect(indirectResolve).toContain('captured.rgb -= vec3(1.00, 0.95, 0.85) * budget * combinedAO')
    expect(indirectResolve).toContain('sky ? 0.0 : 1.0')
  })

  it('does not tag unlit, transparent, transmission or coverage-sensitive materials', () => {
    for (const material of [new THREE.MeshBasicMaterial(), new THREE.MeshStandardMaterial({ transparent: true }),
      new THREE.MeshPhysicalMaterial({ transmission: .5 }), new THREE.MeshStandardMaterial({ alphaToCoverage: true })]) {
      const hook = material.onBeforeCompile
      installIndirectCapture(material, {})
      expect(material.onBeforeCompile).toBe(hook)
    }
  })
})


it('keeps ground irradiance across direct and signed captures using one compiled binding', () => {
  const direct = {}, composed = {}, ground = {}
  const geometry = new THREE.BoxGeometry()
  const material = new THREE.MeshStandardMaterial()
  const mesh = new THREE.Mesh(geometry, material)
  const original = material.onBeforeCompile = shader => Object.assign(shader.uniforms, skyVisibilityUniforms(ground))
  const key = material.customProgramCacheKey()
  const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
  const trackerColor = groundReturnColor(ground).setRGB(.21, .16, .09)
  try {
    withGroundReturn(mesh, direct, () => material.onBeforeCompile(shader, {} as THREE.WebGLRenderer))
    expect(shader.fragmentShader).toContain('irradiance += swGroundReturn')
    expect(shader.uniforms.swGroundReturn.value).toBe(trackerColor)
    const binding = shader.uniforms.swIndirectCapture
    const installed = material.onBeforeCompile
    expect(material.customProgramCacheKey()).toBe(key + '/sw-indirect')
    for (let i = 0; i < 8; i++) {
      installIndirectCapture(material, composed)
      captureIndirect(composed, true, () => expect(binding.value).toBe(1))
      expect(binding.value).toBe(0)
      withGroundReturn(mesh, direct, () => {
        expect(binding.value).toBe(0)
        expect(material.onBeforeCompile).toBe(installed)
      })
      expect(shader.uniforms.swGroundReturn.value).toBe(trackerColor)
    }
    material.dispose()
    expect(material.onBeforeCompile).toBe(original)
    expect(material.customProgramCacheKey()).toBe(key)
  } finally {
    geometry.dispose()
    material.dispose()
  }
})
