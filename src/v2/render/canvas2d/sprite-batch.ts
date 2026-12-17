/**
 * Draw a run of small symbols in paint order. Each transform is relative to
 * the original map matrix, including its device pixel ratio. The caller saves
 * and restores the context once for the entire run.
 */
export function spriteBatch(ctx: CanvasRenderingContext2D) {
  const { a, b, c, d, e, f } = ctx.getTransform()
  ctx.imageSmoothingQuality = 'low'
  return (image: HTMLCanvasElement, x: number, y: number, w: number, h: number, radians: number) => {
    const cos = Math.cos(radians), sin = Math.sin(radians)
    ctx.setTransform((a * cos + c * sin) * w, (b * cos + d * sin) * w,
      (c * cos - a * sin) * h, (d * cos - b * sin) * h, a * x + c * y + e, b * x + d * y + f)
    ctx.drawImage(image, -0.56, -0.56, 1.12, 1.12)
  }
}
