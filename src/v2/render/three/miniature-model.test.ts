import { describe, expect, it } from 'vitest'
import { Mesh, SkinnedMesh, Vector3 } from 'three'
import { createMiniature } from '@sceneweave/pack-miniatures'
import { editableTokenPose } from '@sceneweave/core'
import { changeMiniatureSpine, MiniatureRig, tokenMm } from './miniature-rig.js'
import { MiniatureModel } from './miniature-model.js'

describe('miniature skeleton and bind surface', () => {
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
})
