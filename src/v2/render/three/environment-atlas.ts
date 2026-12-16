import * as THREE from 'three'
import { localEnvironment, paintTileCells, type LocalEnvironment } from '@sceneweave/terrain'
import type { EnvironmentStrokeV2, EnvironmentV2, WorldViewV2 } from '@sceneweave/core'

const side = paintTileCells + 2

// The first rows hold the tile directory. Each RG pair locates a padded
// square below it, so even the fluid shader needs only one texture unit.
export const environmentSampler = /* glsl */ `
  vec4 paintedEnvironment(sampler2D field, vec4 region, vec2 positionXZ) {
    if (region.z <= 0.0) return vec4(0.0);
    vec2 uv = (positionXZ - region.xy) * region.z;
    vec2 size = vec2(textureSize(field, 0));
    if (any(lessThan(uv, vec2(0.0))) || uv.x >= size.x || uv.y >= region.w) return vec4(0.0);
    vec2 tile = round(texelFetch(field, ivec2(uv), 0).rg * 255.0);
    if (tile.x < 1.0) return vec4(0.0);
    vec2 start = vec2(0.0, region.w) + (tile - 1.0) * ${side}.0;
    return textureLod(field, (start + 1.0 + fract(uv) * ${paintTileCells}.0) / size, 0.0);
  }
`

export class EnvironmentAtlas {
  readonly region = new THREE.Vector4()
  texture?: THREE.DataTexture
  field?: LocalEnvironment
  private floor?: WorldViewV2['floor']
  private key = ''

  update(view: WorldViewV2, environment: EnvironmentV2, draft?: EnvironmentStrokeV2) {
    const { air, wind, light } = environment.visuals3D ?? {}
    const key = [view.sourceId, view.audience, air?.enabled, wind?.enabled, light?.enabled].join('/')
    if (!draft && this.floor === view.floor && this.key === key) return
    this.floor = draft ? undefined : view.floor
    this.key = key
    const field = this.field = localEnvironment({ ...view, environment }, draft)
    if (!field) {
      this.clear()
      return
    }
    const { bounds: b, cols, rows, span, tiles, pixels } = field
    this.region.set(b.x / 1000, b.y / 1000, 1000 / span, rows)
    const perRow = Math.max(Math.ceil(cols / side), Math.ceil(Math.sqrt(tiles.size)))
    const width = perRow * side, height = rows + Math.ceil(tiles.size / perRow) * side
    if (!this.texture || this.texture.image.width !== width || this.texture.image.height !== height) {
      this.texture?.dispose()
      this.texture = new THREE.DataTexture(new Uint8Array(width * height * 4), width, height)
      this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter
    }
    const data = this.texture.image.data!
    data.fill(0, 0, width * rows * 4)
    let id = 0
    for (const { col, row, offset } of tiles.values()) {
      const x = id % perRow, y = Math.floor(id / perRow)
      const entry = (row * width + col) * 4
      data[entry] = x + 1
      data[entry + 1] = y + 1
      for (let j = 0; j < side; j++) {
        const p = offset + j * side * 4
        data.set(pixels.subarray(p, p + side * 4), ((rows + y * side + j) * width + x * side) * 4)
      }
      id++
    }
    this.texture.needsUpdate = true
  }

  private clear() {
    this.texture?.dispose()
    this.texture = undefined
    this.region.set(0, 0, 0, 0)
  }

  dispose() {
    this.clear()
    this.floor = this.field = undefined
  }
}
