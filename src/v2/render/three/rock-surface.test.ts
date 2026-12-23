import * as THREE from 'three'
import { describe, it, expect, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, filterSceneForAudience } from '@sceneweave/core'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { exportThreeGroupToGlb } from '@sceneweave/exporters/glb'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { compileGeology, geologyForView } from '@sceneweave/terrain'
import { buildTerrain } from './terrain.js'
import { mineralTint } from './geology-render.js'
import { rockNormals, type RockFaceKind } from './rock-normals.js'
import { attachRockSurface } from './rock-surface.js'
import { ResourceTracker } from './resource-tracker.js'
import { setSurfaceDetailFrame } from './surface-detail.js'
import { surfaceNoiseTexture } from './surface-detail-textures.js'
import { spatialRoofShelter } from './weather-shelter.js'

function mesh(positions: number[], indices: number[]) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(positions.filter((_, i) => i % 3 !== 1), 2))
  g.setIndex(indices)
  return g
}

describe('world space rock', () => {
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

  it('borrows the public detail tile for every rock program and preserves signed turf and frame budgets', () => {
    const tracker = new ResourceTracker()
    const view = filterWorldForAudience(createBlankWorld(), 'player')
    const grain = surfaceNoiseTexture(tracker)
    const stats = tracker.getStats()
    try {
      for (const natural of [false, true]) {
        const material = new THREE.MeshStandardMaterial()
        attachRockSurface(material, view, tracker, 'balanced', [1,1], natural)
        const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
        material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
        const key = material.customProgramCacheKey()
        expect(shader.uniforms.swRockGrain.value).toBe(grain)
        expect(Object.values(shader.uniforms).filter(u => u.value instanceof THREE.Texture)).toHaveLength(1)
        expect(shader.fragmentShader).toContain('swN.y > 0.')
        expect(shader.fragmentShader).not.toContain('abs(swN.y)')
        expect(shader.fragmentShader.match(/textureGrad\(swRockGrain,/g)).toHaveLength(3)
        expect(shader.fragmentShader.match(/swRock_swRockGrain\(swW,/g)).toHaveLength(2)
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
      }
    } finally {
      paint.mockRestore()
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
