import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import type { TokenDesign, TokenVector } from '@sceneweave/core'
import { isCoreTokenBodyPart, TOKEN_BASE_THICKNESS_MM } from '@sceneweave/core'
import { activeTokenPose, tokenMm, usesAimPoseDrag } from './miniature-rig.js'
import { MiniatureModel } from './miniature-model.js'
import { formMatrix } from './miniature-skin.js'
import { ResourceTracker } from './resource-tracker.js'
export { changeMiniatureSpine } from './miniature-rig.js'

export type MiniatureMode = 'build' | 'pose' | 'paint' | 'base'
export type MiniatureGesture = 'target' | 'turn' | 'move'
interface PlacementHit { id: string; local: TokenVector; world: TokenVector }
export interface MiniatureCallbacks {
  select(id: string): void
  hover(name: string): void
  edit(id: string, gesture: MiniatureGesture, value: TokenVector): void
  sculpt(id: string, form: number, radius: number): void
  attach(point: PlacementHit, kit?: string): void
  preview(point: PlacementHit): void
}
interface Drag {
  pointer: number; id: string; x: number; y: number; origin: THREE.Vector3; start: THREE.Vector3
  plane: THREE.Plane; gesture: MiniatureGesture; aim?: boolean; value?: TokenVector
}
interface FaceDrag {
  pointer: number; id: string; form: number; radius: number; plane: THREE.Plane
  start: THREE.Vector3; axis: THREE.Vector3; value: number
}

export class MiniatureViewport {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(33, 1, 5, 110000)
  private readonly renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
  private readonly controls: OrbitControls
  private readonly resources = new ResourceTracker()
  private readonly environment: THREE.WebGLRenderTarget
  private readonly observer: ResizeObserver
  private readonly ray = new THREE.Raycaster()
  private readonly marker = new THREE.Mesh(new THREE.TorusGeometry(40, 3.5, 8, 48), new THREE.MeshBasicMaterial({ color: 0xffdc92, depthTest: false }))
  private readonly handles = new Map<string, HTMLButtonElement>()
  private readonly faceHandles = new Map<number, HTMLButtonElement>()
  private frame = 0
  private model?: MiniatureModel
  private placement?: MiniatureModel
  private placementKey = ''
  private placementTimer?: number
  private hoveredPlacement?: PlacementHit
  private design?: TokenDesign
  private atlasImage?: HTMLImageElement
  private atlas?: THREE.Texture
  private baseImage?: HTMLImageElement
  private baseTexture?: THREE.Texture
  private geometryKey = ''
  private previewTimer?: number
  private pendingPreview?: TokenDesign
  private selection = ''
  private mode: MiniatureMode = 'build'
  private armed: false | 'part' | 'base' = false
  private drag?: Drag
  private faceDrag?: FaceDrag
  private tap?: { x: number; y: number; id: number }
  private readonly light = new THREE.DirectionalLight(0xffead7, 2.85)
  private readonly ground = new THREE.Mesh(new THREE.PlaneGeometry(30000,30000),new THREE.ShadowMaterial({opacity:.28}))
  readonly canvas = this.renderer.domElement
  constructor(private readonly host: HTMLElement, private readonly callbacks: MiniatureCallbacks) {
    const r = this.renderer
    r.setPixelRatio(Math.min(1.7, window.devicePixelRatio || 1))
    r.setClearColor(0x000000, 0)
    r.shadowMap.enabled = true
    r.shadowMap.type = THREE.PCFShadowMap
    r.toneMapping = THREE.ACESFilmicToneMapping
    const pmrem = new THREE.PMREMGenerator(r), room = new RoomEnvironment()
    try { this.environment = pmrem.fromScene(room, 0.04) } finally { room.dispose(); pmrem.dispose() }
    this.scene.environment = this.environment.texture
    this.scene.environmentIntensity = 0.14
    this.canvas.setAttribute('aria-label', '棋子三维视口')
    this.canvas.tabIndex = 0
    host.append(this.canvas)
    this.controls = new OrbitControls(this.camera, this.canvas)
    this.controls.minDistance = 280
    this.controls.maxDistance = 64000
    this.controls.maxPolarAngle = Math.PI * 0.91
    this.controls.addEventListener('change', this.invalidate)
    this.scene.add(new THREE.HemisphereLight(0xd4e4ed, 0x665450, 1.05))
    this.light.position.set(-2500, 3600, 3600)
    this.light.castShadow = true
    Object.assign(this.light.shadow.camera, { left: -2000, right: 2000, top: 2600, bottom: -1600, far: 12000 })
    this.light.shadow.mapSize.set(1024, 1024)
    this.light.shadow.normalBias = 2
    this.scene.add(this.light)
    const rim = new THREE.DirectionalLight(0xd3e7f2, 2.45)
    rim.position.set(1800, 2000, -2400)
    this.scene.add(rim)
    const ground = this.ground
    ground.rotation.x = -Math.PI / 2; ground.position.y = -95; ground.receiveShadow = true
    this.scene.add(ground, this.marker)
    this.marker.visible = false
    this.marker.renderOrder = 8
    this.resources.trackObject(ground); this.resources.trackObject(this.marker)
    this.observer = new ResizeObserver(this.resize)
    this.observer.observe(host)
    host.addEventListener('pointerdown', this.down, true)
    host.addEventListener('pointermove', this.move, true)
    host.addEventListener('pointerup', this.up, true)
    host.addEventListener('pointercancel', this.cancel, true)
    host.addEventListener('lostpointercapture', this.cancel, true)
    this.canvas.addEventListener('dragover', this.over)
    this.canvas.addEventListener('drop', this.drop)
    this.resize()
  }
  setDesign(design: TokenDesign, image?: HTMLImageElement, baseImage?: HTMLImageElement) {
    this.stopPreview()
    this.stopPlacementAim()
    this.clearPlacement()
    if (image !== this.atlasImage) {
      if (this.atlas) this.resources.disposeTexture(this.atlas)
      this.atlasImage = image
      this.atlas = undefined
      if (image) {
        const atlas = new THREE.Texture(image)
        atlas.colorSpace = THREE.SRGBColorSpace
        atlas.minFilter = atlas.magFilter = THREE.NearestFilter
        atlas.generateMipmaps = false
        atlas.needsUpdate = true
        this.atlas = this.resources.trackTexture(atlas)
      }
      this.geometryKey = ''
    }
    if (baseImage !== this.baseImage) {
      if (this.baseTexture) this.resources.disposeTexture(this.baseTexture)
      this.baseImage = baseImage
      this.baseTexture = undefined
      if (baseImage) {
        const texture = new THREE.Texture(baseImage)
        texture.colorSpace = THREE.SRGBColorSpace
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping
        texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
        texture.needsUpdate = true
        this.baseTexture = this.resources.trackTexture(texture)
      }
    }
    this.design = design
    this.display(design)
  }
  previewDesign(design: TokenDesign) {
    this.pendingPreview = design
    if (this.previewTimer !== undefined) return
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = undefined
      const pending = this.pendingPreview
      this.pendingPreview = undefined
      if (pending) this.display(pending)
    }, 45)
  }
  private stopPreview() {
    window.clearTimeout(this.previewTimer)
    this.previewTimer = undefined; this.pendingPreview = undefined
  }
  private display(design: TokenDesign) {
    const key = JSON.stringify([design.parts, design.palette, design.base === 'none'])
    const first = !this.model
    if (key !== this.geometryKey) {
      const next = new MiniatureModel(design, undefined, this.atlas, this.baseTexture)
      if (this.model) { this.scene.remove(this.model.object); this.model.dispose() }
      this.model = next
      next.object.visible = !this.placement
      this.scene.add(next.object)
      this.geometryKey = key
    } else {
      this.model?.setBase(design, this.baseTexture)
      this.model?.pose(activeTokenPose(design))
    }
    this.ground.position.y = design.base === 'none' ? -95 : -(design.baseStyle?.thicknessMm ?? TOKEN_BASE_THICKNESS_MM.initial) - 2
    this.decorate()
    if (first) this.frameModel()
    this.invalidate()
  }
  setPlacement(design: TokenDesign, highlighted: string[]) {
    const key = JSON.stringify([design, highlighted])
    if (key === this.placementKey) return
    const model = new MiniatureModel(design, new Set(highlighted), this.atlas, this.baseTexture)
    this.clearPlacement()
    this.placement = model
    this.placementKey = key
    if (this.model) this.model.object.visible = false
    this.scene.add(model.object)
    this.invalidate()
  }
  clearPlacement() {
    if (!this.placement) return
    this.scene.remove(this.placement.object)
    this.placement.dispose()
    this.placement = undefined
    this.placementKey = ''
    if (this.model) this.model.object.visible = true
    this.invalidate()
  }
  setTools(mode: MiniatureMode, selection: string, armed: false | 'part' | 'base') {
    this.stopPlacementAim()
    this.mode = mode; this.selection = selection; this.armed = armed
    this.canvas.style.cursor = armed ? 'crosshair' : 'grab'
    this.decorate()
    this.invalidate()
  }
  position(id: string) { return this.model?.rig.indices.has(id) ? tokenMm(this.model.rig.point(id)) : undefined }
  socket(id: string, world: TokenVector) { return this.model?.rig.localSocket(id, new THREE.Vector3(...world)) }
  frameModel(showBase = false) {
    if (!this.model) return
    const box = new THREE.Box3().setFromObject(this.model.object)
    const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3())
    this.controls.target.copy(center)
    if (showBase || size.y < Math.max(size.x,size.z) * 0.72) {
      const direction = (showBase ? new THREE.Vector3(.68, 1.55, 1.08) : new THREE.Vector3(1.28, .9, .82)).normalize()
      this.controls.target.copy(this.fitMeshes(this.camera,direction,center,.64,.56))
    } else {
      const span = Math.max(size.y, size.x / Math.max(0.35, this.camera.aspect), 400)
      this.camera.position.copy(center).addScaledVector(new THREE.Vector3(0.25,0.18,1).normalize(),span*3.25)
    }
    this.controls.update()
    this.invalidate()
  }
  private fitMeshes(camera: THREE.PerspectiveCamera, direction: THREE.Vector3, center: THREE.Vector3, width: number, height: number) {
    const right = new THREE.Vector3(direction.z,0,-direction.x)
    if (right.lengthSq() < 1e-10) right.set(1,0,0).applyQuaternion(camera.quaternion)
    right.normalize()
    const up = new THREE.Vector3().crossVectors(direction,right)
    const tangent = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    const h = tangent * camera.aspect * width, v = tangent * height
    const vertex = new THREE.Vector3()
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity
    // Account for perspective at the nearest edges of the posed figure and its base.
    this.model!.object.traverse(mesh => {
      if (!(mesh instanceof THREE.Mesh)) return
      const vertices = mesh.geometry.getAttribute('position')
      for (let i = 0; i < vertices.count; i++) {
        mesh.getVertexPosition(i,vertex).applyMatrix4(mesh.matrixWorld).sub(center)
        const x = vertex.dot(right), y = vertex.dot(up), z = vertex.dot(direction)
        xMin = Math.min(xMin,x-z*h); xMax = Math.max(xMax,x+z*h)
        yMin = Math.min(yMin,y-z*v); yMax = Math.max(yMax,y+z*v)
      }
    })
    if (!Number.isFinite(xMin)) {
      camera.position.copy(center).addScaledVector(direction,this.controls.minDistance)
      camera.lookAt(center)
      return center
    }
    const target = center.clone().addScaledVector(right,(xMin+xMax)/2).addScaledVector(up,(yMin+yMax)/2)
    const distance = Math.max((xMax-xMin)/(2*h),(yMax-yMin)/(2*v),this.controls.minDistance)
    camera.position.copy(target).addScaledVector(direction,distance)
    camera.lookAt(target)
    return target
  }
  async renderTokenPng(): Promise<Blob> {
    if (!this.model) throw new Error('棋子仍在加载')
    const output = document.createElement('canvas')
    output.width = output.height = 1024
    const context = output.getContext('2d')
    if (!context) throw new Error('当前浏览器无法生成棋子图')
    const camera = this.camera.clone()
    camera.aspect = 1; camera.updateProjectionMatrix()
    const center = new THREE.Box3().setFromObject(this.model.object).getCenter(new THREE.Vector3())
    this.fitMeshes(camera,this.camera.getWorldDirection(new THREE.Vector3()).negate(),center,.93,.93)
    const size = this.renderer.getSize(new THREE.Vector2()), ratio = this.renderer.getPixelRatio()
    const marker = this.marker.visible
    try {
      this.marker.visible = false
      this.ground.visible = false
      if (this.placement) this.placement.object.visible = false
      this.model.object.visible = true
      this.renderer.setDrawingBufferSize(output.width,output.height,1)
      this.renderer.render(this.scene,camera)
      context.drawImage(this.canvas,0,0)
    } finally {
      this.renderer.setDrawingBufferSize(size.x,size.y,ratio)
      this.marker.visible = marker; this.ground.visible = true
      if (this.placement) this.placement.object.visible = true
      this.model.object.visible = !this.placement
      this.invalidate()
    }
    const blob = await new Promise<Blob | null>(done => output.toBlob(done,'image/png'))
    if (!blob) throw new Error('浏览器未能编码 PNG')
    return blob
  }
  private resize = () => {
    const { clientWidth: w, clientHeight: h } = this.host
    if (!w || !h) return
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix()
    this.invalidate()
  }
  private invalidate = () => {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.marker.quaternion.copy(this.camera.quaternion)
      this.renderer.render(this.scene, this.camera)
      for (const [id, handle] of this.handles) {
        this.projectHandle(handle, this.design ? this.model!.rig.poseHandlePoint(id, this.design) : this.model!.rig.point(id))
      }
      for (const [i, handle] of this.faceHandles) {
        this.projectHandle(handle, new THREE.Vector3(1, 0, 0).applyMatrix4(this.faceFrame(i)))
      }
    })
  }
  private projectHandle(handle: HTMLButtonElement, point: THREE.Vector3) {
    point.project(this.camera)
    handle.style.left = (point.x + 1) * 50 + '%'
    handle.style.top = (1 - point.y) * 50 + '%'
    handle.hidden = !(Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1 && Math.abs(point.z) <= 1)
  }
  private decorate() {
    const rig = this.model?.rig
    if (!rig) return
    this.marker.visible = this.mode !== 'paint' && rig.indices.has(this.selection)
      && (this.mode !== 'base' || !!this.model?.scenery.has(this.selection))
    if (this.marker.visible) {
      const target = this.mode === 'pose' && this.design ? rig.poseHandlePoint(this.selection, this.design) : rig.point(this.selection)
      this.marker.position.copy(target)
    }
    for (const [id, handle] of this.handles) if (this.mode !== 'pose' || !rig.indices.has(id)) {
      handle.remove(); this.handles.delete(id)
    }
    if (this.mode === 'pose') for (const p of rig.parts.filter(p => ['head', 'hand', 'foot', 'segment', 'tail'].includes(p.role)
      || (this.design?.playerSkin && ['upperArm', 'thigh'].includes(p.role)))) {
      let handle = this.handles.get(p.id)
      if (!handle) {
        handle = document.createElement('button')
        handle.hidden = true
        handle.type = 'button'; handle.dataset.joint = p.id; handle.className = 'tk-joint'
        handle.onclick = event => { if (event.detail === 0) this.callbacks.select(p.id) }
        this.handles.set(p.id, handle); this.host.append(handle)
      }
      handle.title = '拖动' + p.name
      handle.setAttribute('aria-label', handle.title)
      handle.setAttribute('aria-pressed', String(this.selection === p.id))
    }
    const selected = rig.parts[rig.indices.get(this.selection) ?? -1]
    const forms = this.mode === 'build' && !this.armed ? selected?.forms : undefined
    for (const [i, handle] of this.faceHandles) if (!forms?.[i]?.control) { handle.remove(); this.faceHandles.delete(i) }
    forms?.forEach((form, i) => {
      if (!form.control) return
      let handle = this.faceHandles.get(i)
      if (!handle) {
        handle = document.createElement('button')
        handle.hidden = true
        handle.type = 'button'; handle.className = 'tk-joint tk-face-point'; handle.dataset.facePoint = String(i)
        handle.onkeydown = event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          const part = this.design?.parts.find(p => p.id === this.selection)
          if (part) this.callbacks.sculpt(part.id, i, THREE.MathUtils.clamp(part.forms[i].radii[0]
            + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 10 : 1), 15, 400))
        }
        this.faceHandles.set(i, handle); this.host.append(handle)
      }
      handle.title = '拖动' + form.control
      handle.setAttribute('aria-label', handle.title)
    })
  }
  private faceFrame(i: number) {
    const rig = this.model!.rig, index = rig.indices.get(this.selection)!, part = rig.parts[index]
    return rig.bones[index].matrixWorld.clone().multiply(formMatrix(part, part.forms[i]))
  }
  private aim(event: MouseEvent) {
    const rect = this.canvas.getBoundingClientRect()
    this.camera.updateMatrixWorld()
    this.ray.setFromCamera(new THREE.Vector2(2 * (event.clientX - rect.left) / rect.width - 1,
      1 - 2 * (event.clientY - rect.top) / rect.height), this.camera)
  }
  private hit(event: MouseEvent) {
    this.aim(event)
    if (!this.model) return
    const joint = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('button[data-joint]')?.dataset.joint : undefined
    if (joint && this.handles.has(joint)) {
      return { id: joint, point: this.design ? this.model.rig.poseHandlePoint(joint, this.design) : this.model.rig.point(joint) }
    }
    for (const intersection of this.ray.intersectObject(this.model.object)) {
      const id = this.model.pick(intersection)
      if (id && ((this.mode !== 'base' && this.armed !== 'base') || this.model.scenery.has(id))) return { id, point: intersection.point }
    }
  }
  private baseHit() {
    const top = this.model?.baseTop
    if (!this.design || !top) return
    const hit = this.ray.intersectObject(top).find(item => (item.face?.normal.y ?? 0) > .9)
    if (hit) return { id: this.design.parts[0].id, point: hit.point }
  }
  private placementHit(event: MouseEvent): PlacementHit | undefined {
    if (!this.model) return
    const hit = this.hit(event) ?? this.baseHit()
    if (hit) return { id: hit.id, local: this.model.rig.localSocket(hit.id, hit.point), world: tokenMm(hit.point) }
  }
  private previewAt(event: MouseEvent) {
    const hit = this.placementHit(event)
    if (!hit) { this.stopPlacementAim(); return }
    this.hoveredPlacement = hit
    if (this.placementTimer !== undefined) return
    this.placementTimer = window.setTimeout(() => {
      const pending = this.hoveredPlacement
      this.stopPlacementAim()
      if (pending) this.callbacks.preview(pending)
    }, 80)
  }
  private stopPlacementAim() {
    window.clearTimeout(this.placementTimer)
    this.placementTimer = undefined; this.hoveredPlacement = undefined
  }
  private down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || !this.model || !this.design) {
      if (this.drag || this.faceDrag) event.stopImmediatePropagation()
      this.tap = undefined; return
    }
    this.tap = { x: event.clientX, y: event.clientY, id: event.pointerId }
    const control = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('[data-face-point]') : null
    if (control) {
      const index = Number(control.dataset.facePoint), frame = this.faceFrame(index)
      const origin = new THREE.Vector3(1, 0, 0).applyMatrix4(frame)
      const radius = this.design.parts.find(p => p.id === this.selection)!.forms[index].radii[0]
      const axis = new THREE.Vector3().setFromMatrixColumn(frame, 0).divideScalar(radius)
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), origin)
      this.aim(event)
      const start = this.ray.ray.intersectPlane(plane, new THREE.Vector3())
      if (!start) return
      event.stopImmediatePropagation(); this.canvas.setPointerCapture(event.pointerId)
      this.faceDrag = { pointer: event.pointerId, id: this.selection, form: index, radius, plane, start, axis, value: radius }
      return
    }
    const hit = this.hit(event)
    if (!hit || this.armed) return
    const rig = this.model.rig
    let part = rig.parts[rig.indices.get(hit.id)!]
    const selected = part.id === this.selection
    if (this.mode === 'pose') {
      while (['detail', 'gear', 'mark'].includes(part.role) && part.parent) part = rig.parts[rig.indices.get(part.parent)!]
    } else if (this.mode === 'paint' || !selected) return
    else if (this.mode === 'build' && isCoreTokenBodyPart(this.design, part)) return
    const axialHead = this.design.bodyPlan === 'segmented' && part.role === 'head' && rig.parts[rig.indices.get(part.parent ?? '') ?? -1]?.role === 'segment'
    const gesture: MiniatureGesture = this.mode !== 'pose' ? 'move' : (axialHead || ['hand', 'foot'].includes(part.role)) ? 'target' : 'turn'
    const aim = gesture === 'turn' && usesAimPoseDrag(part, this.design)
    const origin = aim ? rig.poseHandlePoint(part.id, this.design) : rig.point(part.id)
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), origin)
    const start = this.ray.ray.intersectPlane(plane, new THREE.Vector3())
    if (!start) return
    event.stopImmediatePropagation()
    this.canvas.setPointerCapture(event.pointerId)
    this.drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, id: part.id, origin, plane, start, gesture, aim }
    this.callbacks.select(part.id)
  }
  private move = (event: PointerEvent) => {
    if (!this.design || !this.model) return
    const face = this.faceDrag
    if (face && face.pointer === event.pointerId) {
      event.stopImmediatePropagation(); this.aim(event)
      const point = this.ray.ray.intersectPlane(face.plane, new THREE.Vector3())
      if (point) {
        face.value = THREE.MathUtils.clamp(Math.round(face.radius + point.sub(face.start).dot(face.axis) / face.axis.lengthSq()), 15, 400)
        this.previewDesign({ ...this.design, parts: this.design.parts.map(p => p.id !== face.id ? p : { ...p,
          forms: p.forms.map((f, i) => i !== face.form ? f : { ...f, radii: [face.value, f.radii[1], f.radii[2]] }) }) })
      }
      return
    }
    const drag = this.drag
    if (!drag) {
      if (!event.buttons && event.pointerType !== 'touch') {
        if (this.armed) { this.previewAt(event); return }
        const hit = this.hit(event)
        this.callbacks.hover(hit ? this.model.rig.parts[this.model.rig.indices.get(hit.id)!].name : '')
      }
      return
    }
    if (event.pointerId !== drag.pointer) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!drag.value && Math.hypot(dx, dy) < 3) return
    event.stopImmediatePropagation()
    const pose = activeTokenPose(this.design)
    if (drag.gesture === 'turn' && !drag.aim) {
      const turns = pose.turns[drag.id] ?? [0, 0, 0]
      const role = this.model.rig.parts[this.model.rig.indices.get(drag.id)!]?.role
      const pitchLimit = role === 'head' ? 50 : 180
      const yawLimit = role === 'head' ? 75 : 180
      drag.value = [THREE.MathUtils.clamp(Math.round(turns[0] + dy * 0.48), -pitchLimit, pitchLimit),
        THREE.MathUtils.clamp(Math.round(turns[1] + dx * 0.48), -yawLimit, yawLimit), turns[2]]
      this.model.pose({ ...pose, turns: { ...pose.turns, [drag.id]: drag.value } })
    } else {
      this.aim(event)
      const point = this.ray.ray.intersectPlane(drag.plane, new THREE.Vector3())
      if (!point) return
      point.sub(drag.start).add(drag.origin).clampScalar(-30000, 30000)
      if (drag.gesture === 'turn' && drag.aim) {
        const next = this.model.rig.aimTurn(drag.id, point, this.design, pose.turns[drag.id])
        if (!next) return
        drag.value = next
        this.model.pose({ ...pose, turns: { ...pose.turns, [drag.id]: next } })
      } else if (drag.gesture === 'target') {
        drag.value = tokenMm(point)
        this.model.pose({ ...pose, targets: { ...pose.targets, [drag.id]: drag.value } })
      } else {
        const p = this.model.rig.parts[this.model.rig.indices.get(drag.id)!]
        const parent = p.parent ? this.model.rig.parts[this.model.rig.indices.get(p.parent)!] : null
        drag.value = parent && !(p.role === 'scenery' && parent.role !== 'scenery') ? this.model.rig.localSocket(parent.id, point) : tokenMm(point)
        const at = drag.value
        this.previewDesign({ ...this.design, parts: this.design.parts.map(item => item.id === p.id ? { ...item, at } : item) })
        this.marker.position.copy(point)
      }
    }
    if (drag.gesture !== 'move') this.decorate()
    this.invalidate()
  }
  private up = (event: PointerEvent) => {
    const face = this.faceDrag
    if (face && event.pointerId === face.pointer) {
      this.move(event)
      this.faceDrag = undefined; this.tap = undefined; event.stopImmediatePropagation()
      if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId)
      if (face.value !== face.radius) this.callbacks.sculpt(face.id, face.form, face.value)
      else if (this.design) this.setDesign(this.design, this.atlasImage, this.baseImage)
      return
    }
    const drag = this.drag
    if (drag && event.pointerId === drag.pointer) {
      this.move(event)
      this.drag = undefined; this.tap = undefined
      event.stopImmediatePropagation()
      if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId)
      if (drag.value) this.callbacks.edit(drag.id, drag.gesture, drag.value)
      return
    }
    const tap = this.tap
    this.tap = undefined
    if (!tap || tap.id !== event.pointerId || Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 5 || !this.model) return
    if (this.armed) {
      const hit = this.placementHit(event)
      this.stopPlacementAim()
      if (hit) {
        if (event.pointerType === 'mouse') this.callbacks.attach(hit)
        else this.callbacks.preview(hit)
      }
      return
    }
    const hit = this.hit(event)
    if (!hit) return
    let part = this.model.rig.parts[this.model.rig.indices.get(hit.id)!]
    if (event.pointerType !== 'mouse' && part.role === 'detail' && part.parent && this.selection !== part.parent && this.selection !== part.id) {
      part = this.model.rig.parts[this.model.rig.indices.get(part.parent)!]
    }
    this.callbacks.select(part.id)
  }
  private cancel = (event: PointerEvent) => {
    if (this.drag?.pointer !== event.pointerId && this.faceDrag?.pointer !== event.pointerId) return
    this.drag = undefined; this.faceDrag = undefined; this.tap = undefined
    if (this.design) this.setDesign(this.design, this.atlasImage, this.baseImage)
    this.decorate(); this.invalidate()
  }
  private over = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes('application/x-sceneweave-part')) return
    event.preventDefault()
    this.previewAt(event)
  }
  private drop = (event: DragEvent) => {
    const kit = event.dataTransfer?.getData('application/x-sceneweave-part')
    if (!kit || !this.model) return
    event.preventDefault()
    this.stopPlacementAim()
    const hit = this.placementHit(event)
    if (hit) this.callbacks.attach(hit, kit)
  }
  dispose() {
    this.observer.disconnect()
    this.stopPreview()
    this.stopPlacementAim()
    this.clearPlacement()
    this.controls.dispose()
    this.host.removeEventListener('pointerdown', this.down, true)
    this.host.removeEventListener('pointermove', this.move, true)
    this.host.removeEventListener('pointerup', this.up, true)
    this.host.removeEventListener('pointercancel', this.cancel, true)
    this.host.removeEventListener('lostpointercapture', this.cancel, true)
    for (const handle of this.handles.values()) handle.remove()
    this.handles.clear()
    for (const handle of this.faceHandles.values()) handle.remove()
    this.faceHandles.clear()
    this.canvas.removeEventListener('dragover', this.over); this.canvas.removeEventListener('drop', this.drop)
    cancelAnimationFrame(this.frame)
    this.model?.dispose(); this.resources.disposeAll(); this.light.shadow.dispose(); this.environment.dispose()
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.canvas.remove()
  }
}
