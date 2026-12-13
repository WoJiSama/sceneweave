import type { Matrix4 } from 'three'

/** Three's instanced normal transform assumes orthogonal axes and positive handedness. */
export function canInstance(matrix: Matrix4): boolean {
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = matrix.elements
  const aa = a * a + b * b + c * c
  const bb = d * d + e * e + f * f
  const cc = g * g + h * h + i * i
  return Number.isFinite(x + y + z) && matrix.determinant() > 0
    && Math.abs(a * d + b * e + c * f) <= 1e-7 * Math.sqrt(aa * bb)
    && Math.abs(a * g + b * h + c * i) <= 1e-7 * Math.sqrt(aa * cc)
    && Math.abs(d * g + e * h + f * i) <= 1e-7 * Math.sqrt(bb * cc)
}
