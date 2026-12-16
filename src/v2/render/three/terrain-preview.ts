import * as THREE from 'three'
import type { TerrainHeightfieldV2, WorldViewV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, sampleHeightfieldMm, terrainBandRaster, terrainColor,
  type TerrainAnalysis, type TerrainSculptConfig, type TerrainStrokePreview } from '@sceneweave/terrain'

export interface TerrainPreview3D extends Partial<TerrainStrokePreview> {
  brush: TerrainSculptConfig
  analysis: TerrainAnalysis
}

// Borrow the exact clipped ground triangles. A second regular grid would cut through steep
// slopes, fill open water and draw over foundations. Only own the overlay material and texture.
function createAnalysisLayer() {
  const root = new THREE.Group()
  const uniforms = {
    datum: { value: 0 }, channel: { value: 0 }, flatTint: { value: new THREE.Color() },
    bands: { value: null as THREE.DataTexture | null }, grid: { value: new THREE.Vector4() },
  }
  const material = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    toneMapped: false, fog: false,
    vertexShader: `
      varying vec3 ground;
      void main() {
        ground = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 ground;
      uniform float datum;
      uniform int channel;
      uniform vec3 flatTint;
      uniform vec4 grid;
      uniform sampler2D bands;
      void main() {
        float h = ground.y - datum;
        vec3 normal = normalize(cross(dFdx(ground), dFdy(ground)));
        float dh = fwidth(h);
        float line = 1.0 - smoothstep(0.0, max(dh, 0.00001), abs(fract(h*2.0 + 0.5)-0.5)*0.5);
        line *= smoothstep(0.0001, 0.004, dh) * (1.0 - smoothstep(0.14, 0.4, dh));
        if (channel == 0) {
          gl_FragColor = vec4(0.06, 0.04, 0.015, line * 0.68);
        } else {
          vec2 uv = (ground.xz - grid.xy) * grid.zw;
          if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) discard;
          vec3 tint = channel == 1 ? flatTint : texture2D(bands, uv).rgb;
          gl_FragColor = vec4(tint * (0.75 + 0.25 * abs(normal.y)) * (1.0 - 0.24 * line), 0.72);
        }
        #include <colorspace_fragment>
      }`,
  })
  let mounted: THREE.Group | undefined
  function clear() {
    root.clear()
    mounted = undefined
    uniforms.bands.value?.dispose()
    uniforms.bands.value = null
  }
  function update(group: THREE.Group, analysis: TerrainAnalysis, floor: WorldViewV2['floor']) {
    root.visible = analysis !== 'off' && (analysis !== 'contours' || !!floor.heightfield)
    if (!root.visible) return clear()
    if (mounted !== group) {
      mounted = group
      root.clear()
      for (const node of group.children) {
        if (!(node instanceof THREE.Mesh) || node.name !== 'terrain-ground') continue
        const layer = new THREE.Mesh(node.geometry, material)
        layer.renderOrder = 8
        root.add(layer)
      }
    }
    uniforms.bands.value?.dispose()
    uniforms.bands.value = null
    uniforms.grid.value.set(0, 0, 0, 0)
    uniforms.datum.value = floor.elevationMm / 1000
    uniforms.channel.value = 0
    if (analysis !== 'elevation' && analysis !== 'slope') return
    const hf = floor.heightfield
    if (!hf) {
      uniforms.channel.value = 1
      uniforms.flatTint.value.set(terrainColor(analysis, 0, 0, 0, 0))
      return
    }
    const { width, height, data } = terrainBandRaster(hf, analysis)
    const texture = new THREE.DataTexture(data, width, height)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.minFilter = texture.magFilter = THREE.LinearFilter
    texture.needsUpdate = true
    uniforms.channel.value = 2
    uniforms.bands.value = texture
    uniforms.grid.value.set(hf.originMm.x / 1000, hf.originMm.y / 1000,
      1000 / ((hf.cols - 1) * hf.cellSizeMm), 1000 / ((hf.rows - 1) * hf.cellSizeMm))
  }
  return { root, update, clear, dispose() { clear(); material.dispose() } }
}

function brushLine(name: string, color: string, opacity: number, closed = true) {
  const vertices = new THREE.BufferAttribute(new Float32Array((closed ? 64 : 65) * 3), 3)
  const geometry = new THREE.BufferGeometry().setAttribute('position', vertices)
  const material = new THREE.LineBasicMaterial({ color, opacity, depthTest: false, transparent: true,
    depthWrite: false, toneMapped: false, fog: false })
  const line = closed ? new THREE.LineLoop(geometry, material) : new THREE.Line(geometry, material)
  line.name = name
  line.renderOrder = 10
  line.frustumCulled = false
  return { line, vertices, dispose() { geometry.dispose(); material.dispose() } }
}

/** Transient GM tools sit outside the export group. Never rebuild the world while dragging. */
export function createTerrainPreview() {
  const root = new THREE.Group()
  root.name = 'terrain-preview'
  root.visible = false
  const diagnostic = createAnalysisLayer()
  const geometry = new THREE.BufferGeometry()
  const material = new THREE.MeshBasicMaterial({ transparent: true, vertexColors: true, side: THREE.DoubleSide,
    depthTest: false, depthWrite: false, toneMapped: false, fog: false })
  const surface = new THREE.Mesh(geometry, material)
  surface.renderOrder = 9
  surface.frustumCulled = false
  const edge = brushLine('brush-edge', '#ffdf85', 0.95)
  const core = brushLine('brush-core', '#ffdf85', 0.65)
  const axis = brushLine('slope-axis', '#68d9bd', 1, false)
  root.add(surface, edge.line, core.line, axis.line, diagnostic.root)
  let cached: TerrainHeightfieldV2 | undefined, colors: TerrainAnalysis | undefined, activeGround: THREE.Group | undefined
  let currentBrush: TerrainSculptConfig | undefined
  let samples: Int32Array | undefined
  let original: Int32Array | undefined
  let capacity = 0
  let indexCols = 0, indexRows = 0
  const cut = new THREE.Color('#58cdf6'), fill = new THREE.Color('#ffb34c')
  function clear() {
    root.visible = false
    cached = samples = original = activeGround = currentBrush = colors = undefined
    diagnostic.clear()
  }
  function update(view: WorldViewV2, ground: THREE.Group, { brush, pointMm, startMm, draft, analysis }: TerrainPreview3D) {
    if (view.audience !== 'gm') return clear()
    root.visible = true
    currentBrush = brush
    const hf = draft ?? view.floor.heightfield
    const changed = cached !== hf || colors !== analysis || activeGround !== ground
    if (activeGround !== ground || colors !== analysis) {
      activeGround = ground
      original = undefined
      diagnostic.update(ground, analysis, view.floor)
    }
    if (changed) {
      samples = hf && decodeHeightfieldRle(hf)
      cached = hf
      colors = analysis
    }
    const datum = view.floor.elevationMm
    const { radiusMm, shape, hardness = 0 } = brush
    edge.line.visible = !!pointMm
    core.line.visible = !!pointMm && hardness > 0 && hardness < 1
    axis.line.visible = !!pointMm && !!startMm && brush.mode === 'slope'
    if (pointMm) {
      const project = (vertices: THREE.BufferAttribute, i: number, x: number, y: number) => {
        const height = hf ? sampleHeightfieldMm(hf, x, y, samples) : 0
        vertices.setXYZ(i, x / 1000, (datum + height) / 1000 + 0.035, y / 1000)
      }
      for (let i = 0; i < edge.vertices.count; i++) {
        const a = i * Math.PI * 2 / edge.vertices.count
        const u = Math.cos(a), v = Math.sin(a)
        const r = radiusMm / (shape === 'diamond' ? Math.abs(u) + Math.abs(v) : shape === 'square' ? Math.max(Math.abs(u), Math.abs(v)) : 1)
        project(edge.vertices, i, pointMm.x + r * u, pointMm.y + r * v)
        if (core.line.visible) project(core.vertices, i, pointMm.x + hardness * r * u, pointMm.y + hardness * r * v)
      }
      edge.vertices.needsUpdate = true
      if (core.line.visible) core.vertices.needsUpdate = true
      if (axis.line.visible && startMm) {
        for (let i = 0; i < axis.vertices.count; i++) {
          const t = i / (axis.vertices.count - 1)
          project(axis.vertices, i, startMm.x + (pointMm.x - startMm.x) * t, startMm.y + (pointMm.y - startMm.y) * t)
        }
        axis.vertices.needsUpdate = true
      }
    }
    // A slope starts with the untouched grid. Do not reshow a previous stroke's cached deltas.
    surface.visible = !!draft && draft !== view.floor.heightfield
    if (!surface.visible || !changed || !hf || !samples) return
    const { cols, rows, cellSizeMm: size, originMm } = hf
    const before = view.floor.heightfield
    if (before) original ??= decodeHeightfieldRle(before)
    const aligned = before && cols === before.cols && rows === before.rows && size === before.cellSizeMm
      && originMm.x === before.originMm.x && originMm.y === before.originMm.y
    const count = cols * rows
    if (capacity < count) {
      if (capacity) geometry.dispose()
      capacity = count
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 4), 4))
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(count * 6), 1))
    }
    const position = geometry.getAttribute('position'), color = geometry.getAttribute('color')
    if (cols !== indexCols || rows !== indexRows) {
      indexCols = cols
      indexRows = rows
      const indices = geometry.index!
      let k = 0
      for (let row = 1; row < rows; row++) {
        for (let col = 1; col < cols; col++) {
          const i = row * cols + col
          indices.setXYZ(k, i - cols - 1, i - 1, i)
          indices.setXYZ(k + 3, i - cols - 1, i, i - cols)
          k += 6
        }
      }
      geometry.setDrawRange(0, k)
      indices.needsUpdate = true
    }
    const bounds = view.boundsMm
    for (let i = 0; i < count; i++) {
      const px = originMm.x + (i % cols) * size, py = originMm.y + Math.floor(i / cols) * size
      const x = Math.max(bounds.x, Math.min(bounds.x + bounds.width, px))
      const y = Math.max(bounds.y, Math.min(bounds.y + bounds.height, py))
      const clipped = px !== x || py !== y
      const h = clipped ? sampleHeightfieldMm(hf, x, y, samples) : samples[i]
      position.setXYZ(i, x / 1000, (datum + h) / 1000 + 0.028, y / 1000)
      const old = !before ? 0 : aligned && !clipped ? original![i] : sampleHeightfieldMm(before, x, y, original)
      const delta = h - old
      const tint = delta < 0 ? cut : fill
      color.setXYZW(i, tint.r, tint.g, tint.b, Math.min(0.62, Math.abs(delta) / 180))
    }
    position.needsUpdate = color.needsUpdate = true
  }
  return {
    root, update, clear,
    // Quality and material switches rebuild the ground even when the active tool stays put.
    rebind(view: WorldViewV2, ground: THREE.Group) {
      if (currentBrush && colors) update(view, ground, { brush: currentBrush, analysis: colors })
    },
    dispose() { geometry.dispose(); material.dispose(); edge.dispose(); core.dispose(); axis.dispose(); diagnostic.dispose() },
  }
}
