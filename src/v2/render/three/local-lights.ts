import * as THREE from 'three'

export const localLightSlots = 32

/** A visible source on the active floor, resolved to world metres and linear RGB. */
export interface LocalLightSource {
  id: string
  position: THREE.Vector3
  color: THREE.Color
  intensity: number
  distance: number
  decay: number
}

interface OcclusionRows {
  updatePosition(slot: number, position: THREE.Vector3, distance: number): void
}

function writeRow(buffer: Float32Array, offset: number, x: number, y: number, z: number, w: number) {
  // Compare at shader precision so rounding a JS double cannot dirty every frame.
  const changed = buffer[offset] !== Math.fround(x) || buffer[offset + 1] !== Math.fround(y) ||
    buffer[offset + 2] !== Math.fround(z) || buffer[offset + 3] !== Math.fround(w)
  if (changed) {
    buffer[offset] = x
    buffer[offset + 1] = y
    buffer[offset + 2] = z
    buffer[offset + 3] = w
  }
  return changed
}

export class LocalLights {
  readonly uniforms = {
    swLocalLightCount: { value: 0 },
    swLocalPositionRange: { value: new Float32Array(localLightSlots * 4) },
    swLocalColorDecay: { value: new Float32Array(localLightSlots * 4) },
  }

  private readonly candidates = new Array<LocalLightSource | undefined>(localLightSlots)
  private readonly ranks = new Float64Array(localLightSlots)
  private readonly slots = new Array<LocalLightSource | undefined>(localLightSlots)
  private readonly previous = new Map<string, number>()
  private readonly placed = new Uint8Array(localLightSlots)
  private readonly frustum = new THREE.Frustum()
  private readonly projectionView = new THREE.Matrix4()
  private readonly sphere = new THREE.Sphere()
  private readonly inView = new THREE.Vector3()
  private readonly ndc = new THREE.Vector3()
  private revision = 0

  constructor(private cap: 0 | 16 | 32) {}

  setCapacity(cap: 0 | 16 | 32) {
    if (this.cap === cap) return
    this.cap = cap
    if (this.count > cap) this.reset()
  }

  get count() { return this.uniforms.swLocalLightCount.value }
  /** Only changes to the light buffer actually consumed by the shaders
   * invalidate a stationary frame. Most candidates never occupy a slot. */
  get version() { return this.revision }

  reset() {
    if (this.count) this.revision++
    this.uniforms.swLocalLightCount.value = 0
    this.uniforms.swLocalPositionRange.value.fill(0)
    this.uniforms.swLocalColorDecay.value.fill(0)
    this.candidates.fill(undefined)
    this.slots.fill(undefined)
    this.previous.clear()
    this.placed.fill(0)
  }

  update(camera: THREE.Camera, sources: readonly LocalLightSource[], shadows?: OcclusionRows) {
    if (!this.cap || !sources.length) {
      if (this.count) this.reset()
      return
    }
    camera.updateWorldMatrix(true, false)
    this.projectionView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projectionView, camera.coordinateSystem, camera.reversedDepth)
    this.candidates.fill(undefined)
    let count = 0
    for (const source of sources) {
      const { color, intensity, position, distance } = source
      const brightness = intensity * (.2126 * color.r + .7152 * color.g + .0722 * color.b)
      if (!(brightness > 0) || !Number.isFinite(brightness)) continue
      const wasActive = this.previous.has(source.id)
      this.sphere.center.copy(position)
      this.sphere.radius = distance * (wasActive ? 1.08 : 1)
      if (distance > 0 && !this.frustum.intersectsSphere(this.sphere)) continue

      this.inView.copy(position).applyMatrix4(camera.matrixWorldInverse)
      this.ndc.copy(this.inView).applyMatrix4(camera.projectionMatrix)
      const distanceSquared = this.inView.lengthSq()
      const forward = Math.max(0, -this.inView.z / Math.sqrt(Math.max(.01, distanceSquared)))
      const screenDistance = this.ndc.x ** 2 + this.ndc.y ** 2
      const screenWeight = 1 / (1 + Math.min(8, Number.isNaN(screenDistance) ? 0 : screenDistance))
      const score = brightness * (.20 + .80 * forward) * (.32 + .68 * screenWeight)
        * (wasActive ? 1.12 : 1) / (1 + .025 * distanceSquared)
      if (!Number.isFinite(score)) continue
      let index = count
      while (index > 0 && (score > this.ranks[index - 1]
        || score === this.ranks[index - 1] && source.id < this.candidates[index - 1]!.id)) index--
      if (index >= this.cap) continue
      count = Math.min(this.cap, count + 1)
      for (let i = count - 1; i > index; i--) {
        this.candidates[i] = this.candidates[i - 1]
        this.ranks[i] = this.ranks[i - 1]
      }
      this.candidates[index] = source
      this.ranks[index] = score
    }

    // A light that remains selected keeps its atlas row if that row is still active.
    this.slots.fill(undefined)
    this.placed.fill(0)
    for (let i = 0; i < count; i++) {
      const source = this.candidates[i]!
      const slot = this.previous.get(source.id)
      // External generators can repeat a label. Keep the first assignment
      // and place each remaining candidate in a separate available row.
      if (slot === undefined || slot >= count || this.slots[slot]) continue
      this.slots[slot] = source
      this.placed[i] = 1
    }
    let slot = 0
    for (let i = 0; i < count; i++) {
      const source = this.candidates[i]!
      if (this.placed[i]) continue
      while (this.slots[slot]) slot++
      this.slots[slot] = source
    }

    const { swLocalPositionRange, swLocalColorDecay, swLocalLightCount } = this.uniforms
    const positions = swLocalPositionRange.value, colors = swLocalColorDecay.value
    let changed = this.count !== count
    this.previous.clear()
    for (let i = 0; i < count; i++) {
      const source = this.slots[i]!
      const { id, position, color, distance, decay, intensity } = source
      const offset = i * 4
      if (writeRow(positions, offset, position.x, position.y, position.z, distance)) changed = true
      if (writeRow(colors, offset, color.r * intensity, color.g * intensity, color.b * intensity, decay)) changed = true
      if (!this.previous.has(id)) this.previous.set(id, i)
      shadows?.updatePosition(i, position, distance)
    }
    if (count < swLocalLightCount.value) {
      positions.fill(0, count * 4)
      colors.fill(0, count * 4)
    }
    swLocalLightCount.value = count
    if (changed) this.revision++
  }
}
