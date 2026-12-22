import type { PointMm, TerrainHeightfieldV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, inspectHeightfield } from './heightfield.js'
import type { TerrainAnalysis } from './sculpt.js'

export const terrainPalettes = {
  elevation: ['#295490', '#4eadb1', '#9ebf68', '#e6b35b', '#f7ead5'],
  slope: ['#399880', '#aaca64', '#f1c048', '#da743f', '#a02d49'],
}

export const slopeBreaks = [10, 20, 30, 45] as const
type BandMode = keyof typeof terrainPalettes
const gradients = slopeBreaks.map(angle => Math.tan(angle * Math.PI / 180) ** 2)

function band(value: number, limits: readonly number[]) {
  return value < limits[0] ? 0 : value < limits[1] ? 1 : value < limits[2] ? 2 : value < limits[3] ? 3 : 4
}

function elevationBand(min: number, max: number, heightMm: number) {
  if (max === min) return 2
  return Math.round(4 * Math.max(0, Math.min(1, (heightMm - min) / (max - min))))
}

const immutableRanges = new WeakMap<number[], { min: number; max: number }>()

export function terrainRange(hf?: TerrainHeightfieldV2) {
  if (!hf) return { min: 0, max: 0 }
  const { rleMm } = hf
  const known = immutableRanges.get(rleMm)
  if (known) return { ...known }
  let min = Infinity, max = -Infinity
  for (let i = 1; i < rleMm.length; i += 2) {
    min = Math.min(min, rleMm[i])
    max = Math.max(max, rleMm[i])
  }
  if (Object.isFrozen(rleMm)) immutableRanges.set(rleMm, { min, max })
  return { min, max }
}

export function inspectTerrain(hf: TerrainHeightfieldV2 | undefined, p: PointMm, samples?: Int32Array) {
  return hf ? inspectHeightfield(hf, p, samples) : { heightMm: 0, slope: 0 }
}

/** Both views use the same five elevation bands or the same slope breaks. */
export function terrainColor(analysis: TerrainAnalysis, min: number, max: number, heightMm: number, slope: number) {
  if (analysis === 'slope') return terrainPalettes.slope[band(slope, slopeBreaks)]
  return terrainPalettes.elevation[elevationBand(min, max, heightMm)]
}

/**
 * RGBA8 in plan order, north to south. The same texels feed the 2D overlay and the
 * clipped 3D ground. Sample the bilinear height and its gradient inside each cell,
 * independent of the tessellation, material and LOD of the rendered mesh.
 */
export function terrainBandRaster(hf: TerrainHeightfieldV2, mode: BandMode, samples = decodeHeightfieldRle(hf)) {
  const { cols, rows, cellSizeMm } = hf
  const { min, max } = terrainRange(hf)
  const steps = Math.min(24, Math.floor(768 / (Math.max(cols, rows) - 1)))
  const width = (cols - 1) * steps, height = (rows - 1) * steps
  const data = new Uint8Array(width * height * 4)
  // Pack using the platform's own byte order, so a single word writes all four channels.
  const bytes = new Uint8Array(4 * terrainPalettes[mode].length)
  terrainPalettes[mode].forEach((color, index) => {
    const rgb = Number.parseInt(color.slice(1), 16)
    bytes.set([rgb >>> 16, (rgb >>> 8) & 255, rgb & 255, 255], 4 * index)
  })
  const palette = new Uint32Array(bytes.buffer), pixels = new Uint32Array(data.buffer)
  const squared = gradients.map(t => t * cellSizeMm ** 2)
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const i = y * cols + x
      const a = samples[i], dx = samples[i + 1] - a, dy = samples[i + cols] - a
      const twist = samples[i + cols + 1] - a - dx - dy
      let start = (y * width + x) * steps
      for (let row = 0; row < steps; row++, start += width) {
        const v = (row + 0.5) / steps
        const gx = dx + twist * v
        if (mode === 'slope' && !twist) {
          pixels.fill(palette[band(gx * gx + dy * dy, squared)], start, start + steps)
          continue
        }
        for (let col = 0; col < steps; col++) {
          const u = (col + 0.5) / steps
          const gy = dy + twist * u
          const index = mode === 'slope' ? band(gx * gx + gy * gy, squared)
            : elevationBand(min, max, Math.round(a + dy * v + gx * u))
          pixels[start + col] = palette[index]
        }
      }
    }
  }
  return { data, width, height }
}
