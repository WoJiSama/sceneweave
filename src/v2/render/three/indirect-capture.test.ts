import * as THREE from 'three'
import { expect, it } from 'vitest'
import { indirectCaptureUniform, skyVisibilityUniforms } from './a4-contract.js'
import { groundReturnColor, installIndirectCapture } from './indirect-capture.js'

it('reuses only identical fragment text and rebinds the current sky and capture uniforms', () => {
  const scope = {}, other = {}, first = {}, second = {}
  const material = new THREE.MeshStandardMaterial()
  let sky: object | undefined = first
  let prefix = '', calls = 0
  material.onBeforeCompile = shader => {
    calls++
    shader.fragmentShader = prefix + shader.fragmentShader
    if (sky) shader.uniforms.swSkyVisStrength = skyVisibilityUniforms(sky).swSkyVisStrength
  }
  const compile = (source = THREE.ShaderLib.standard.fragmentShader) => {
    const shader = { fragmentShader: source, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    return shader
  }
  try {
    installIndirectCapture(material, scope)
    const a = compile()
    expect(a.fragmentShader).toContain('uniform vec3 swGroundReturn;')
    expect(a.uniforms.swGroundReturn.value).toBe(groundReturnColor(first))
    sky = second
    const b = compile()
    expect(b.fragmentShader).toBe(a.fragmentShader)
    expect(b.uniforms.swGroundReturn.value).toBe(groundReturnColor(second))
    expect(b.uniforms.swGroundReturn).not.toBe(a.uniforms.swGroundReturn)
    expect(b.uniforms.swIndirectCapture).toBe(indirectCaptureUniform(scope).swIndirectCapture)
    sky = undefined
    const plain = compile()
    expect(plain.uniforms.swGroundReturn).toBeUndefined()
    expect(plain.fragmentShader).not.toContain('swGroundReturn')
    prefix = '#define LAYER 1\n'
    expect(compile().fragmentShader).toContain(prefix)
    installIndirectCapture(material, other)
    expect(compile().uniforms.swIndirectCapture).toBe(indirectCaptureUniform(other).swIndirectCapture)
    expect(compile('void main() {}').uniforms.swIndirectCapture).toBeUndefined()
    expect(calls).toBe(6)
  } finally { material.dispose() }
})
