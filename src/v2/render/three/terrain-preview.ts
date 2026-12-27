import * as THREE from 'three'
import { measurePathDeckMm, sameJsonValue, type TerrainHeightfieldV2, type WorldViewV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, getFluidSurfaceElevationMm, reliefChanges, sampleHeightfieldMm, terrainBandRaster, terrainColor,
  type TerrainAnalysis, type TerrainProviderV2, type TerrainSculptConfig, type TerrainStrokePreview } from '@sceneweave/terrain'
import { footprintRing, surfaceGeometry } from './architecture.js'
import { refitGround, type TerrainScene } from './terrain.js'
import { ResourceTracker } from './resource-tracker.js'

// Keep new footprints visible while their clipped ground, banks and decks are
// being built. The overlay lives outside the selectable/exportable world.
export function previewFootprints(before: WorldViewV2, view: WorldViewV2, terrain?: TerrainProviderV2, flatRelief = false,
  firstNewRoom?: number) {
  if (view.audience !== 'gm') return
  const root = new THREE.Group()
  root.name = 'pending-footprints'
  const tracker = new ResourceTracker()
  if (!sameJsonValue(before.boundsMm, view.boundsMm)) {
    // Expanding a floor moves no existing entity. Indicate the new limits
    // while the replacement terrain is sampled outside the current board.
    const { x, y, width, height } = view.boundsMm
    const level = view.floor.elevationMm / 1000 + 0.03
    const corners = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
    const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
      corners.map(([u, v]) => new THREE.Vector3(u / 1000, level, v / 1000))),
    new THREE.LineBasicMaterial({ color: '#ffdf85', depthTest: false, depthWrite: false, transparent: true, toneMapped: false }))
    root.add(tracker.trackObject(outline))
  }
  const add = (points: WorldViewV2['terrainAreas'][number]['polygonMm'], height: number | ((x: number, z: number) => number), color: string) => {
    const geometry = surfaceGeometry([footprintRing(points)], height)
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, side: THREE.DoubleSide,
      depthWrite: false, depthTest: false, toneMapped: false })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.renderOrder = 2
    root.add(tracker.trackObject(mesh))
  }
  if (firstNewRoom !== undefined) {
    // Keep the snapped ground and actual wall elevations visible while
    // the replacement materials, shared walls and roof are being prepared.
    const ids = new Set<string>()
    for (const room of view.rooms.slice(firstNewRoom)) {
      ids.add(room.id)
      add(room.polygonMm, room.elevationMm / 1000, '#ffdf85')
    }
    const lines: number[] = []
    for (const wall of view.walls) {
      if (!wall.roomIds.some(id => ids.has(id))) continue
      const { startMm: a, endMm: b, elevationMm: base, heightMm } = wall
      const top = base + heightMm
      lines.push(a.x, base, a.y, a.x, top, a.y, a.x, top, a.y, b.x, top, b.y, b.x, top, b.y, b.x, base, b.y)
    }
    if (lines.length) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3))
      geometry.scale(0.001, 0.001, 0.001)
      const outline = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
        color: '#fff9e6', depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
      }))
      outline.renderOrder = 3
      root.add(tracker.trackObject(outline))
    }
  }
  const areas = new Map(before.terrainAreas.map(a => [a.id, a]))
  for (const area of view.terrainAreas) {
    if (sameJsonValue(area, areas.get(area.id))) continue
    if (area.kind === 'water') add(area.polygonMm, getFluidSurfaceElevationMm(view, area) / 1000, '#5abada')
    else add(area.polygonMm, terrain?.getGroundHeightAt ?? area.elevationMm / 1000, '#d2c582')
  }
  const paths = new Map(before.paths.map(p => [p.id, p]))
  for (const path of view.paths) {
    if (sameJsonValue(path, paths.get(path.id))) continue
    const deck = measurePathDeckMm(path)
    if (deck) add([...deck.corners.map(c => c.left), ...deck.corners.map(c => c.right).reverse()],
      terrain?.getHeightAt ?? path.elevationMm / 1000, '#d2c582')
  }
  // A flat plinth has no height grid to refit until the first sculpt has
  // finished building. Show its exact signed displacement in the meantime.
  const heightfield = view.floor.heightfield
  const rise = flatRelief && heightfield ? createTerrainDelta() : undefined
  if (rise && heightfield) {
    rise.update(before, heightfield, decodeHeightfieldRle(heightfield))
    root.add(rise.surface)
  }
  if (!root.children.length) return
  return { root, dispose() { root.removeFromParent(); tracker.disposeAll(); rise?.dispose() } }
}

export interface TerrainPreview3D extends Partial<TerrainStrokePreview> {
  brush: TerrainSculptConfig
  analysis: TerrainAnalysis
}

// Borrow the exact clipped ground triangles. A second regular grid would cut through steep
// slopes, fill open water and draw over foundations. Only own the overlay material and texture.
function createAnalysisLayer() {
  const root = new THREE.Group()
  const layers = new Map<THREE.Mesh, THREE.Mesh>()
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
    layers.clear()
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
      layers.clear()
      for (const node of group.children) {
        if (!(node instanceof THREE.Mesh) || node.name !== 'terrain-ground') continue
        const layer = new THREE.Mesh(node.geometry, material)
        layers.set(node, layer)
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
  return { root, layers, material, update, clear, dispose() { clear(); material.dispose() } }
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

// Shader keys include the presence of normals and the colour item size.
// Match the actual unlit overlay buffers, not the lit ground beneath them.
export function terrainPreviewSamples(ground: THREE.BufferGeometry) {
  const geometry = new THREE.PlaneGeometry().deleteAttribute('normal').deleteAttribute('uv')
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(16), 4))
  return [new THREE.Mesh(geometry, terrainDeltaMaterial()), new THREE.Mesh(ground, createAnalysisLayer().material),
    brushLine('brush-sample', '#ffffff', 1).line]
}

function terrainDeltaMaterial() {
  // The grid is a single surface without overlapping front and back layers.
  return new THREE.MeshBasicMaterial({ transparent: true, vertexColors: true, side: THREE.DoubleSide, forceSinglePass: true,
    depthTest: false, depthWrite: false, toneMapped: false, fog: false })
}

function createTerrainDelta() {
  const geometry = new THREE.BufferGeometry()
  const material = terrainDeltaMaterial()
  const surface = new THREE.Mesh(geometry, material)
  surface.renderOrder = 9
  surface.frustumCulled = false
  let original: Int32Array | undefined
  let capacity = 0
  let indexCols = 0, indexRows = 0
  const cut = new THREE.Color('#58cdf6'), fill = new THREE.Color('#ffb34c')
  let base: TerrainHeightfieldV2 | undefined
  function update(view: WorldViewV2, hf: TerrainHeightfieldV2, samples: Int32Array) {
    const datum = view.floor.elevationMm
    const { cols: stride, rows: height, cellSizeMm: size, originMm } = hf
    const before = view.floor.heightfield
    if (before !== base) {
      base = before
      original = before && decodeHeightfieldRle(before)
    }
    const aligned = before && stride === before.cols && height === before.rows && size === before.cellSizeMm
      && originMm.x === before.originMm.x && originMm.y === before.originMm.y
    // Keep one ring of zero-alpha neighbours to interpolate the edge exactly.
    // A small stroke on a large map only needs a few triangles on the GPU.
    let left = 0, top = 0, cols = stride, rows = height
    if ((!before || aligned) && stride * height > 1024) {
      left = stride
      top = height
      let right = -1, bottom = -1
      for (let i = 0; i < samples.length; i++) {
        if (samples[i] === (original?.[i] ?? 0)) continue
        const x = i % stride, y = Math.floor(i / stride)
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = y
      }
      if (right < 0) {
        geometry.setDrawRange(0, 0)
        indexCols = 0
        return
      }
      left = Math.max(0, left - 1)
      top = Math.max(0, top - 1)
      cols = Math.min(right + 2, stride) - left
      rows = Math.min(bottom + 2, height) - top
    }
    const count = cols * rows
    if (capacity < count) {
      if (capacity) geometry.dispose()
      capacity = Math.min(stride * height, Math.max(count, capacity * 2))
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 3), 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(capacity * 4), 4))
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(capacity * 6), 1))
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
      const col = left + i % cols, row = top + Math.floor(i / cols)
      const sample = row * stride + col
      const px = originMm.x + col * size, py = originMm.y + row * size
      const x = Math.max(bounds.x, Math.min(bounds.x + bounds.width, px))
      const y = Math.max(bounds.y, Math.min(bounds.y + bounds.height, py))
      const clipped = px !== x || py !== y
      const h = clipped ? sampleHeightfieldMm(hf, x, y, samples) : samples[sample]
      position.setXYZ(i, x / 1000, (datum + h) / 1000 + 0.028, y / 1000)
      const old = !before ? 0 : aligned && !clipped ? original![sample] : sampleHeightfieldMm(before, x, y, original)
      const delta = h - old
      const tint = delta < 0 ? cut : fill
      color.setXYZW(i, tint.r, tint.g, tint.b, Math.min(0.62, Math.abs(delta) / 180))
    }
    position.needsUpdate = color.needsUpdate = true
  }
  return { surface, update, dispose() { geometry.dispose(); material.dispose() } }
}

/** Transient GM tools sit outside the export group. Never rebuild the world while dragging. */
export function createTerrainPreview() {
  const root = new THREE.Group()
  root.name = 'terrain-preview'
  root.visible = false
  const diagnostic = createAnalysisLayer()
  const delta = createTerrainDelta()
  const { surface } = delta
  const edge = brushLine('brush-edge', '#ffdf85', 0.95)
  const core = brushLine('brush-core', '#ffdf85', 0.65)
  const axis = brushLine('slope-axis', '#68d9bd', 1, false)
  root.add(surface, edge.line, core.line, axis.line, diagnostic.root)
  let cached: TerrainHeightfieldV2 | undefined, colors: TerrainAnalysis | undefined, activeGround: THREE.Group | undefined
  let analyzed: TerrainHeightfieldV2 | undefined
  let preview: TerrainPreview3D | undefined
  let samples: Int32Array | undefined
  const relief: { mesh: THREE.Mesh; source: THREE.BufferGeometry; draft: THREE.BufferGeometry }[] = []
  let displayed: TerrainHeightfieldV2 | undefined
  let displayedDeck = 0
  function releaseRelief() {
    for (const { draft } of relief) draft.dispose()
    relief.length = 0
    displayed = undefined
  }
  function clear() {
    root.visible = false
    analyzed = cached = samples = activeGround = preview = colors = undefined
    releaseRelief()
    diagnostic.clear()
  }
  function update(view: WorldViewV2, ground: THREE.Group, next: TerrainPreview3D) {
    const { brush, pointMm, startMm, draft, analysis } = next
    if (view.audience !== 'gm') return clear()
    root.visible = true
    preview = next
    const hf = draft ?? view.floor.heightfield
    const changed = cached !== hf || colors !== analysis || activeGround !== ground
    // A commit can refit the existing mesh in place. Refresh its bands now,
    // without baking another full texture for every move of a live brush.
    if (activeGround !== ground || colors !== analysis || !sameJsonValue(analyzed, view.floor.heightfield)) {
      activeGround = ground
      releaseRelief()
      diagnostic.update(ground, analysis, view.floor)
    }
    analyzed = view.floor.heightfield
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
    delta.update(view, hf, samples)
  }
  function drawRelief(view: WorldViewV2, terrain: TerrainScene, draw: () => void) {
    const hf = preview?.draft
    if (!root.visible || !hf || hf === view.floor.heightfield || !terrain.sampled || terrain.group !== activeGround) return draw()
    if (!relief.length) {
      for (const mesh of terrain.group.children) {
        if (!(mesh instanceof THREE.Mesh) || (mesh.name !== 'terrain-ground' && mesh !== terrain.plinth?.skirt)) continue
        relief.push({ mesh, source: mesh.geometry, draft: mesh.geometry.clone() })
      }
    }
    // Draw with transient buffers only. A moving brush keeps picking against
    // the committed terrain, and cancellation never has to undo a world edit.
    const deck = terrain.plinth?.base.position
    const originalDeck = deck?.y
    for (const item of relief) {
      item.mesh.geometry = item.draft
      const layer = diagnostic.layers.get(item.mesh)
      if (layer) layer.geometry = item.draft
    }
    try {
      // Let the lit, textured slope remain visible under the cut/fill tint.
      surface.material.opacity = 0.26
      if (displayed !== hf) {
        const previous = displayed ? { ...view, floor: { ...view.floor, heightfield: displayed } } : view
        const next = { ...view, floor: { ...view.floor, heightfield: hf } }
        refitGround(terrain, next, undefined, reliefChanges(previous, next))
        displayedDeck = deck?.y ?? 0
        displayed = hf
      }
      if (deck) deck.y = displayedDeck
      draw()
    } finally {
      surface.material.opacity = 1
      if (deck) deck.y = originalDeck!
      for (const item of relief) {
        item.mesh.geometry = item.source
        const layer = diagnostic.layers.get(item.mesh)
        if (layer) layer.geometry = item.source
      }
    }
  }
  return {
    root, update, clear, drawRelief,
    get draft() { return root.visible ? preview?.draft : undefined },
    // Quality and material switches rebuild the ground even when the active tool stays put.
    rebind(view: WorldViewV2, ground: THREE.Group, preserveStroke = false) {
      if (!preserveStroke && activeGround === ground) releaseRelief()
      if (preview) update(view, ground, preserveStroke ? preview : { brush: preview.brush, analysis: preview.analysis })
    },
    dispose() { releaseRelief(); delta.dispose(); edge.dispose(); core.dispose(); axis.dispose(); diagnostic.dispose() },
  }
}
