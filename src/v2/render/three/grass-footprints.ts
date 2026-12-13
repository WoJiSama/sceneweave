import * as THREE from 'three'

const size = 256
const cellsPerMetre = 8
const wrap = (coordinate: number) => coordinate & (size - 1)
const circle = Math.PI * 2

export class GrassFootprints {
  private readonly pixels = new Float32Array(size * size * 4)
  readonly texture = new THREE.DataTexture(this.pixels, size, size, THREE.RGBAFormat, THREE.FloatType)
  readonly origin: THREE.Vector2
  private dirty = false
  private uploaded = false
  private uploadFull = false
  private stamped = false

  constructor(xM: number, zM: number, private readonly recoverySec: number) {
    this.origin = new THREE.Vector2(Math.floor(xM * cellsPerMetre) / cellsPerMetre, Math.floor(zM * cellsPerMetre) / cellsPerMetre)
    this.texture.name = 'Natural grass footprints'
    this.texture.onUpdate = () => { this.uploaded = true; this.uploadFull = false }
    this.texture.needsUpdate = true
  }

  private pressure(index: number, x: number, z: number, time: number): number {
    const data = this.pixels
    if (data[index] !== x || data[index + 1] !== z || data[index + 2] === 0) return 0
    return Math.floor(data[index + 3] / 256) / 255 * (1 - THREE.MathUtils.smoothstep(time + 1 - data[index + 2], 0, this.recoverySec))
  }

  pressureAt(xM: number, zM: number, time: number): number {
    const x = Math.floor((xM - this.origin.x) * cellsPerMetre)
    const z = Math.floor((zM - this.origin.y) * cellsPerMetre)
    return this.pressure((wrap(z) * size + wrap(x)) * 4, x, z, time)
  }

  /** Stamps a capsule so quick drags and slow steps leave continuous contact. */
  stamp(ax: number, az: number, bx: number, bz: number, radius: number, time: number): void {
    const x0 = (ax - this.origin.x) * cellsPerMetre, x1 = (bx - this.origin.x) * cellsPerMetre
    const z0 = (az - this.origin.y) * cellsPerMetre, z1 = (bz - this.origin.y) * cellsPerMetre
    const radiusCells = radius * cellsPerMetre
    const dx = x1 - x0, dz = z1 - z0, lengthSquared = dx * dx + dz * dz
    const minX = Math.floor(Math.min(x0, x1) - radiusCells), maxX = Math.floor(Math.max(x0, x1) + radiusCells)
    const minZ = Math.floor(Math.min(z0, z1) - radiusCells), maxZ = Math.floor(Math.max(z0, z1) + radiusCells)
    const data = this.pixels
    for (let z = minZ; z <= maxZ; z++) {
      const row = wrap(z) * size
      let rangeStart = -1, rangeEnd = -1
      for (let x = minX; x <= maxX; x++) {
        const tx = x + 0.5 - x0, tz = z + 0.5 - z0
        const t = lengthSquared ? THREE.MathUtils.clamp((tx * dx + tz * dz) / lengthSquared, 0, 1) : 0
        const awayX = tx - t * dx, awayZ = tz - t * dz
        const strength = 1 - THREE.MathUtils.smoothstep(Math.hypot(awayX, awayZ) / radiusCells, 0.11, 1)
        if (strength < 1 / 255) continue
        const index = (row + wrap(x)) * 4
        if (strength + 1 / 255 < this.pressure(index, x, z, time)) continue
        const angle = Math.atan2(awayZ, awayX)
        const heading = Math.floor((angle / circle + 1) * 256) & 255
        data[index] = x
        data[index + 1] = z
        data[index + 2] = time + 1
        data[index + 3] = Math.round(strength * 255) * 256 + heading
        if (index < rangeEnd) {
          this.recordRange(rangeStart, rangeEnd)
          rangeStart = -1
        }
        if (rangeStart < 0) rangeStart = index
        rangeEnd = index
      }
      this.recordRange(rangeStart, rangeEnd)
    }
  }

  private recordRange(start: number, end: number): void {
    if (start < 0) return
    this.dirty = this.stamped = true
    if (!this.uploaded || this.uploadFull) return
    if (this.texture.updateRanges.length < size) this.texture.addUpdateRange(start, end - start + 4)
    else {
      this.texture.clearUpdateRanges()
      this.uploadFull = true
    }
  }

  upload(): void {
    if (!this.dirty) return
    this.texture.needsUpdate = true
    this.dirty = false
  }

  inherit(previous: GrassFootprints): void {
    if (!previous.stamped || !this.origin.equals(previous.origin)) return
    this.pixels.set(previous.pixels)
    this.texture.clearUpdateRanges()
    this.uploadFull = true
    this.dirty = this.stamped = true
  }
}

export const grassFootprintShader = /* glsl */ `
uniform highp sampler2D grassFootprints;
uniform vec2 grassFootprintOrigin;
uniform vec2 grassBend;

vec3 grassPressure(vec2 world, float time) {
  vec2 address = floor((world - grassFootprintOrigin) * ${cellsPerMetre}.0);
  vec4 footprint = texelFetch(grassFootprints, ivec2(mod(address, ${size}.0)), 0);
  if (footprint.z == 0.0 || any(notEqual(footprint.xy, address))) return vec3(0.0);
  float pressure = grassBend.x * floor(footprint.w / 256.0) / 255.0;
  pressure *= 1.0 - smoothstep(0.0, grassBend.y, time + 1.0 - footprint.z);
  float heading = mod(footprint.w, 256.0) * (6.28318530718 / 256.0);
  return vec3(cos(heading) * pressure, sin(heading) * pressure, pressure);
}
`
