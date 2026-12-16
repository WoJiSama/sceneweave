import { describe, expect, it, vi } from 'vitest'
import { Box3, Mesh, MeshStandardMaterial, SkinnedMesh, Texture, Vector3 } from 'three'
import { createMiniature, miniatureBaseDecorations, miniatureBasePresets, setPlayerSkinArms } from '@sceneweave/pack-miniatures'
import { attachTokenKit, editableTokenPose, editToken, isCoreTokenBodyPart } from '@sceneweave/core'
import { changeMiniatureSpine, MiniatureRig, tokenMm } from './miniature-rig.js'
import { MiniatureModel } from './miniature-model.js'

describe('miniature skeleton and bind surface', () => {
  it('changes plate thickness below the figure and hides the full decoration branch when the base is removed', () => {
    const original = createMiniature('blockPlayer')
    const { shape, style } = miniatureBasePresets.find(preset => preset.id === 'summoning')!
    const design = editToken(original, d => {
      d.base = shape
      d.baseStyle = { ...style, thicknessMm: 217 }
      const wall = attachTokenKit(d, miniatureBaseDecorations[0], d.parts[0].id, [441, 0, 200])
      attachTokenKit(d, miniatureBaseDecorations[1], wall, [0, 73, 0])
    })
    const model = new MiniatureModel(design)
    const hidden = new MiniatureModel({ ...design, base: 'none' })
    try {
      const plate = () => new Box3().setFromObject(model.baseTop!.parent!)
      expect(plate().min.y).toBe(-217)
      expect(plate().max.y).toBe(0)
      expect(plate().getSize(new Vector3()).z).toBe(1200)
      expect(model.baseTop!.geometry.getAttribute('position').count).toBe(7)
      const standing = model.rig.point('head')
      const surface = model.baseTop
      model.setBase({ ...design, baseFinish: { kind: 'mossy', intensity: 65 } })
      expect(model.baseTop).toBe(surface)
      model.setBase({ ...design, baseStyle: { ...design.baseStyle!, thicknessMm: 382 } })
      expect(plate().min.y).toBe(-382)
      expect(plate().max.y).toBe(0)
      expect(model.rig.point('head')).toEqual(standing)
      expect(hidden.baseTop).toBeUndefined()
      expect(hidden.rig.parts.map(p => p.id)).toEqual(original.parts.map(p => p.id))
      expect(hidden.rig.point('head')).toEqual(standing)
    } finally { model.dispose(); hidden.dispose() }
  })

  it('maps each cuboid to its skin net and resizes slim arms without touching their poses or attachments', () => {
    const standing = createMiniature('blockPlayer')
    const slim = editToken(standing, d => setPlayerSkinArms(d, 'slim'))
    expect(slim.poses).toEqual(standing.poses)
    const atlas = new Texture()
    const model = new MiniatureModel(slim, undefined, atlas)
    const disposed = vi.fn()
    atlas.addEventListener('dispose', disposed)
    try {
      const meshes = (id: string) => model.rig.bones[model.rig.indices.get(id)!].children.filter(child => child instanceof Mesh)
      const [head, hat] = meshes('head')
      const [arm, sleeve] = meshes('right-arm')
      const uv = (mesh: Mesh, i: number) => {
        const attr = mesh.geometry.getAttribute('uv')
        return [attr.getX(i) * 64, (1 - attr.getY(i)) * 64]
      }
      expect([0, 4, 8, 12, 16, 20].map(i => uv(head, i))).toEqual([[16, 8], [0, 8], [8, 0], [16, 8], [8, 8], [24, 8]])
      expect(uv(hat, 16)).toEqual([40, 8])
      expect([uv(arm, 16), uv(arm, 17), uv(sleeve, 16)]).toEqual([[44, 20], [47, 20], [44, 36]])
      expect((arm.material as MeshStandardMaterial).map).toBe(atlas)
      expect((hat.material as MeshStandardMaterial).transparent).toBe(true)
      expect((hat.material as MeshStandardMaterial).alphaTest).toBeGreaterThan(0)
      expect((head.material as MeshStandardMaterial).alphaTest).toBe(0)
      expect(arm.scale.x).toBe(84)
      expect(slim.parts.find(p => p.name === '方块法杖')).toEqual(standing.parts.find(p => p.name === '方块法杖'))
      expect(editToken(slim, d => setPlayerSkinArms(d, 'classic'))).toEqual(standing)
    } finally { model.dispose() }
    expect(disposed).not.toHaveBeenCalled()
    atlas.dispose()
  })

  it('bends a plated chain to the head target while the rear anchor stays planted', () => {
    const d = createMiniature('crawler'), model = new MiniatureModel(d)
    try {
      const segments = d.parts.filter(p => p.role === 'segment')
      const head = d.parts.find(p => p.role === 'head')!
      const plate = d.parts.find(p => p.parent === segments[1].id && p.role === 'gear')!
      const anchor = model.rig.point(segments[0].id)
      const oldPlate = model.rig.bones[model.rig.indices.get(plate.id)!].matrixWorld.clone()
      const target = model.rig.point(head.id).add(new Vector3(60,120,-145))
      const chain = [...segments,head]
      const distances = chain.slice(1).map((p,i) => model.rig.point(p.id).distanceTo(model.rig.point(chain[i].id)))
      const pose = editableTokenPose(d)
      pose.targets[head.id] = tokenMm(target)
      model.pose(pose)
      expect(model.rig.point(head.id).distanceTo(target)).toBeLessThan(2)
      expect(model.rig.point(segments[0].id).distanceTo(anchor)).toBeLessThan(.001)
      expect(model.rig.bones[model.rig.indices.get(plate.id)!].matrixWorld.equals(oldPlate)).toBe(false)
      for (let i=1;i<chain.length;i++) expect(model.rig.point(chain[i].id).distanceTo(model.rig.point(chain[i-1].id))).toBeCloseTo(distances[i-1],5)
      pose.targets[head.id] = [4000,1200,2300]
      model.pose(pose)
      expect(model.rig.point(head.id).distanceTo(anchor)).toBeCloseTo(distances.reduce((a,b) => a+b,0),3)
    } finally {model.dispose()}
  })
  it('keeps both shoulder junctions on one weighted surface through independent head turns', () => {
    const design = createMiniature('ogre'), model = new MiniatureModel(design)
    try {
      const skin = model.skin, pos = skin.geometry.getAttribute('position'), weights = skin.geometry.getAttribute('skinWeight')
      const ids = skin.geometry.getAttribute('skinIndex')
      const necks = design.parts.filter(p => p.role === 'neck')
      const joined = new Set<number>(), colors = skin.geometry.getAttribute('color')
      const vertices = new Map<string, number>(), components: number[] = [], sampleByBone = new Map<number, { weight: number; vertex: number }>()
      function component(i: number): number {
        while (components[i] !== i) { components[i] = components[components[i]]; i = components[i] }
        return i
      }
      let triangle = 0
      let hasPaint = false
      for (let i = 0; i < pos.count; i++) {
        const indices = [0, 1, 2, 3].filter(j => weights.getComponent(i, j) > 0.04).map(j => ids.getComponent(i, j))
        if (indices.length >= 2) for (const id of indices) joined.add(id)
        if (colors.getZ(i) > colors.getX(i)) hasPaint = true
        const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map(v => Math.round(v * 100)).join(',')
        let vertex = vertices.get(key)
        if (vertex === undefined) { vertex = components.length; components.push(vertex); vertices.set(key, vertex) }
        if (i % 3 === 0) triangle = vertex
        else components[component(vertex)] = component(triangle)
        for (let k = 0; k < 4; k++) {
          const bone = ids.getComponent(i, k), weight = weights.getComponent(i, k)
          if (weight > (sampleByBone.get(bone)?.weight ?? 0)) sampleByBone.set(bone, { weight, vertex })
        }
      }
      expect(pos.count).toBeGreaterThan(500)
      expect(hasPaint).toBe(true)
      for (const neck of necks) expect(joined.has(model.rig.indices.get(neck.id)!)).toBe(true)
      const island = (id: string) => {
        const sample = sampleByBone.get(model.rig.indices.get(id)!)!
        expect(sample.weight, id).toBeGreaterThan(0.25)
        return component(sample.vertex)
      }
      const chest = island('chest')
      expect(chest).toBeTypeOf('number')
      for (const p of [...necks, ...design.parts.filter(p => p.role === 'head')]) expect(island(p.id)).toBe(chest)
      const left = design.parts.find(p => p.name === '左头')!, right = design.parts.find(p => p.name === '右头')!
      const original = model.rig.bones[model.rig.indices.get(right.id)!].matrixWorld.clone()
      const next = editableTokenPose(design)
      next.turns[left.id] = [42, 58, 0]
      model.pose(next)
      expect(model.rig.bones[model.rig.indices.get(right.id)!].matrixWorld.equals(original)).toBe(true)
      expect(model.skin.geometry.getAttribute('position')).toBe(pos)
    } finally { model.dispose() }
  })
  it('reaches the wrist target with fixed feet, deforming the sleeve and carrying rigid gear with the hand', () => {
    const d = createMiniature('shaman'), model = new MiniatureModel(d)
    try {
      const hand = d.parts.find(p => p.name === '左手')!, shoulder = d.parts.find(p => p.name === '左上臂')!
      const foot = d.parts.find(p => p.name === '左脚')!, staff = d.parts.find(p => p.name === '祭司法杖')!
      const anchor = model.rig.point(foot.id), desired = model.rig.point(shoulder.id).add(new Vector3(100, -120, 180))
      const local = model.rig.bones[model.rig.indices.get(hand.id)!].worldToLocal(model.rig.point(staff.id))
      const sleeveId = d.parts.find(p => p.parent === shoulder.id && p.name === '编织袖')!.id
      const sleeve = model.object.getObjectsByProperty('isSkinnedMesh', true).find(o => o.userData.partId === sleeveId) as SkinnedMesh
      expect(sleeve).toBeInstanceOf(SkinnedMesh)
      const attrib = sleeve.geometry.getAttribute('skinWeight')
      const vertex = Array.from({ length: attrib.count }, (_, i) => i).find(i => attrib.getY(i) > 0.4)!
      const before = sleeve.getVertexPosition(vertex, new Vector3())
      const pose = editableTokenPose(d)
      pose.targets[foot.id] = tokenMm(anchor); pose.targets[hand.id] = tokenMm(desired)
      model.pose(pose)
      expect(model.rig.point(hand.id).distanceTo(desired)).toBeLessThan(1)
      expect(model.rig.point(foot.id).distanceTo(anchor)).toBeLessThan(1)
      expect(model.rig.bones[model.rig.indices.get(hand.id)!].worldToLocal(model.rig.point(staff.id)).distanceTo(local)).toBeLessThan(0.001)
      expect(sleeve.getVertexPosition(vertex, new Vector3()).distanceTo(before)).toBeGreaterThan(10)
      expect(model.rig.bones[model.rig.indices.get(staff.id)!].children[0]).toBeInstanceOf(Mesh)
    } finally { model.dispose() }
  })
  it('inserts and removes spine nodes without shifting other bind joints', () => {
    const d = createMiniature('shaman'), before = new MiniatureRig(d.parts)
    const added = changeMiniatureSpine(d, 'chest', true), after = new MiniatureRig(d.parts)
    for (const p of before.parts.filter(p => p.id !== added)) if (before.indices.has(p.id)) {
      expect(before.point(p.id).distanceTo(after.point(p.id))).toBeLessThan(2)
    }
    changeMiniatureSpine(d, added, false)
    expect(d.parts.find(p => p.id === 'chest')!.parent).toBe('waist')
    expect(d.parts.find(p => p.id === added)).toBeUndefined()
  })

  it('locks core body parts while keeping attached gear editable, and aims block player tip handles naturally', () => {
    const design = createMiniature('blockPlayer')
    const byId = (id: string) => design.parts.find(p => p.id === id)!
    expect(isCoreTokenBodyPart(design, byId('body'))).toBe(true)
    expect(isCoreTokenBodyPart(design, byId('head'))).toBe(true)
    expect(isCoreTokenBodyPart(design, byId('right-arm'))).toBe(true)
    expect(isCoreTokenBodyPart(design, byId('right-grip'))).toBe(true)
    expect(isCoreTokenBodyPart(design, design.parts.find(p => p.role === 'gear')!)).toBe(false)

    const rig = new MiniatureRig(design.parts)
    const armPivot = rig.point('right-arm')
    const armHandle = rig.poseHandlePoint('right-arm', design)
    const legPivot = rig.point('right-leg')
    const legHandle = rig.poseHandlePoint('right-leg', design)
    const headPivot = rig.point('head')
    const headHandle = rig.poseHandlePoint('head', design)
    expect(armHandle.y).toBeLessThan(armPivot.y - 400)
    expect(legHandle.y).toBeLessThan(legPivot.y - 500)
    expect(headHandle.z).toBeGreaterThan(headPivot.z + 200)

    const forwardArm = rig.aimTurn('right-arm', armPivot.clone().add(new Vector3(0, 0, 500)), design)
    expect(forwardArm).toEqual([-90, 0, 0])
    const sideArm = rig.aimTurn('left-arm', rig.point('left-arm').clone().add(new Vector3(500, 0, 0)), design)
    expect(sideArm).toEqual([0, 0, 90])

    const headBehind = rig.aimTurn('head', headPivot.clone().add(new Vector3(500, 600, -500)), design)
    expect(Math.abs(headBehind![1])).toBeLessThanOrEqual(75)
    expect(Math.abs(headBehind![0])).toBeLessThanOrEqual(50)
  })
})
