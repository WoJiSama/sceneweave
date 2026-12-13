import { mix } from './fluid-geometry.js'
import { smoothstep } from './heightfield.js'

function lattice(x: number, y: number, seed: number): number {
  let bits = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ Math.imul(seed, 0x6c8e9cf5)
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return ((bits ^ (bits >>> 16)) >>> 0) / 0xffffffff
}

/** Grid value noise with smooth interpolation and a stable, coordinate-keyed seed. */
export function naturalNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y)
  const tx = smoothstep(x - ix), ty = smoothstep(y - iy)
  return mix(mix(lattice(ix, iy, seed), lattice(ix + 1, iy, seed), tx),
    mix(lattice(ix, iy + 1, seed), lattice(ix + 1, iy + 1, seed), tx), ty)
}
