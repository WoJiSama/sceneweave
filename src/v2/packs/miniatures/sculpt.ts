import type { TokenForm, TokenPaint, TokenPart, TokenRole, TokenVector } from '@sceneweave/core'

export function form(shape: TokenForm['shape'], paint: TokenPaint, at: TokenVector, radii: TokenVector, rotation?: TokenVector, bend?: number): TokenForm {
  return { shape, paint, at, radii, ...(rotation && { rotation }), ...(bend !== undefined && { bend }) }
}
export const flesh = (at: TokenVector, radii: TokenVector, rotation?: TokenVector, boxiness = 0): TokenForm =>
  ({ ...form('flesh', 'skin', at, radii, rotation), ...(boxiness && { boxiness }) })
export const oval = (paint: TokenPaint, at: TokenVector, radii: TokenVector, rotation?: TokenVector) => form('oval', paint, at, radii, rotation)
export const tip = (paint: TokenPaint, at: TokenVector, radii: TokenVector, rotation?: TokenVector, bend?: number) => form('tip', paint, at, radii, rotation, bend)
export const drum = (paint: TokenPaint, at: TokenVector, radii: TokenVector, rotation?: TokenVector) => form('drum', paint, at, radii, rotation)
export function relief(paint: TokenPaint, at: TokenVector, radii: TokenVector, outline: [number, number][], rotation?: TokenVector): TokenForm {
  return { ...form('relief', paint, at, radii, rotation), outline }
}
export function sweep(paint: TokenPaint, path: TokenVector[], widths: number[], radius: number, depth = radius): TokenForm {
  return { ...form('sweep', paint, [0, 0, 0], [radius, 100, depth]), path, widths }
}
export function loft(paint: TokenPaint, at: TokenVector, radii: TokenVector, rings: NonNullable<TokenForm['rings']>, pleat = 0, rotation?: TokenVector): TokenForm {
  return { ...form('loft', paint, at, radii, rotation), rings, pleat }
}
export function node(id: string, parent: string | null, name: string, role: TokenRole, at: TokenVector, forms: TokenForm[], joinMm?: number): TokenPart {
  return { id, parent, name, role, at, forms, rotation: [0, 0, 0], scale: [1, 1, 1], bend: 0, ...(joinMm && { joinMm }) }
}
