import { describe, expect, it } from 'vitest'
import { OrthographicCamera, Vector3 } from 'three'
import { configureTopDownCamera } from './render-camera.js'
import { mirrorWaterCamera } from './reflection.js'

describe('orthographic map framing', () => {
  const viewport = { centerMm: { x: -1220, y: 3000 }, widthPx: 900, heightPx: 500, zoomPxPerM: 137 }
  const camera = new OrthographicCamera()
  configureTopDownCamera(camera, viewport, -10, 45)
  const project = (x: number, y: number, elevation: number) => new Vector3(x, elevation, y).project(camera)

  it('matches 2D pixel coordinates at every elevation', () => {
    for (const elevation of [-10, 0, 45]) {
      const point = project(2.431, 2.443, elevation)
      expect((point.x * .5 + .5) * viewport.widthPx).toBeCloseTo(450 + (2.431 + 1.22) * 137, 10)
      expect((.5 - point.y * .5) * viewport.heightPx).toBeCloseTo(250 + (2.443 - 3) * 137, 10)
      expect(Math.abs(point.z)).toBeLessThan(1)
    }
  })

  it('mirrors with parallel rays and clips below the water surface', () => {
    const mirror = new OrthographicCamera()
    expect(mirrorWaterCamera(camera, mirror, 0)).toBe(true)
    const high = new Vector3(-2.5, 12, 3.2).project(mirror)
    const low = new Vector3(-2.5, -2, 3.2).project(mirror)
    expect(high.x).toBeCloseTo(low.x, 10)
    expect(high.y).toBeCloseTo(low.y, 10)
    expect(high.z).toBeGreaterThan(-1)
    expect(low.z).toBeLessThan(-1)
  })
})
