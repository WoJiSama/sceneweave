import * as THREE from 'three'
import type { PathV2 } from '@sceneweave/core'

export type PathCurve = THREE.CurvePath<THREE.Vector2>

export function roundedCenterline(path: PathV2): PathCurve | undefined {
  const points = path.centerlineMm.map(({ x, y }) => new THREE.Vector2(x / 1000, y / 1000))
    .filter((point, i, all) => i === 0 || !point.equals(all[i - 1]))
  if (points.length < 2) return undefined
  const curve = new THREE.CurvePath<THREE.Vector2>()
  const lineTo = (a: THREE.Vector2, b: THREE.Vector2) => {
    const line = new THREE.LineCurve(a, b)
    line.arcLengthDivisions = 1
    curve.add(line)
  }
  let start = points[0]
  for (let i = 1; i < points.length - 1; i++) {
    const [previous, corner, next] = [points[i - 1], points[i], points[i + 1]]
    const before = previous.distanceTo(corner)
    const after = corner.distanceTo(next)
    const trim = Math.min(before * 0.28, after * 0.28, path.widthMm / 1750)
    const entry = corner.clone().lerp(previous, trim / before)
    const exit = corner.clone().lerp(next, trim / after)
    lineTo(start, entry)
    const bend = new THREE.QuadraticBezierCurve(entry, corner, exit)
    bend.arcLengthDivisions = 16
    curve.add(bend)
    start = exit
  }
  lineTo(start, points[points.length - 1])
  return curve
}

export function atDistance(curve: PathCurve, distance: number): THREE.Vector2 {
  return curve.getPoint(THREE.MathUtils.clamp(distance / curve.getLength(), 0, 1))
}

export function acrossPath(curve: PathCurve, distance: number): THREE.Vector2 {
  const step = Math.min(0.035, curve.getLength() * 0.15)
  const ahead = atDistance(curve, distance + step)
  const delta = ahead.clone().sub(atDistance(curve, distance - step))
  if (delta.lengthSq() < 1e-16) delta.copy(ahead).sub(atDistance(curve, distance))
  return new THREE.Vector2(-delta.y, delta.x).normalize()
}

export function bridgeWidthAt(width: number, length: number, distance: number): number {
  const approachLength = Math.min(0.9, length * 0.20)
  const approach = Math.min(distance, length - distance, approachLength)
  return width * (0.77 + 0.23 * approach / approachLength)
}
