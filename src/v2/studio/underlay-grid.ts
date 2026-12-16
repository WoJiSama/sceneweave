export interface UnderlayGridSuggestion {
  pixelsPerCell: number
  columns: number
  originPx: { x: number; y: number }
  edgeAlignment: { columns: number | null; rows: number | null }
}

type Raster = Pick<ImageData, 'width' | 'height' | 'data'>
type Line = { position: number; coverage: number }
type AxisFit = { quality: number; meanPosition: number; meanLine: number; slopeSum: number; spacingSum: number }

const maxSide = 1280
const lineRadius = 2
const minContrast = 14
const minCoverage = 0.28
const minLines = 4
const minPitch = 8
const phaseTolerance = 1.25
const binsPerPixel = 4

function countEdgeAlignedCells(length: number, offset: number, pitch: number): number | null {
  const tolerance = Math.min(phaseTolerance, pitch * 0.05)
  const phase = offset > pitch / 2 ? offset - pitch : offset
  const cells = Math.round((length - phase) / pitch)
  return Math.abs(phase) <= tolerance && Math.abs(length - (phase + cells * pitch)) <= tolerance ? cells : null
}

function findLines(luminance: Uint8Array, length: number, across: number, stride: number, acrossStride: number): Line[] {
  const coverage = new Float32Array(length)
  const flank = lineRadius * stride
  for (let position = lineRadius; position < length - lineRadius; position++) {
    let darker = 0, lighter = 0
    for (let sample = 0, index = position * stride; sample < across; sample++, index += acrossStride) {
      const differenceA = luminance[index - flank] - luminance[index]
      const differenceB = luminance[index + flank] - luminance[index]
      if (differenceA >= minContrast && differenceB >= minContrast) darker++
      if (differenceA <= -minContrast && differenceB <= -minContrast) lighter++
    }
    coverage[position] = Math.max(darker, lighter) / across
  }
  const lines: Line[] = []
  for (let i = lineRadius; i < length - lineRadius; i++) {
    if (coverage[i] < minCoverage) continue
    let weightedPosition = 0, total = 0, strongest = 0
    while (coverage[i] >= minCoverage) {
      const weight = coverage[i]
      weightedPosition += (i + 0.5) * weight
      total += weight
      strongest = Math.max(strongest, weight)
      i++
    }
    lines.push({ position: weightedPosition / total, coverage: strongest })
  }
  return lines
}

function pitchVotes(lines: Line[], maxPitch: number) {
  const strength = new Float64Array(Math.ceil(maxPitch * binsPerPixel) + 2)
  const weightedPitch = new Float64Array(strength.length)
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const gap = lines[j].position - lines[i].position
      const coverage = Math.min(lines[i].coverage, lines[j].coverage)
      for (let cells = 1; cells <= Math.min(6, gap / minPitch); cells++) {
        const pitch = gap / cells
        if (pitch > maxPitch) continue
        const bin = Math.round(pitch * binsPerPixel)
        const weight = coverage / cells
        strength[bin] += weight
        weightedPitch[bin] += weight * pitch
      }
    }
  }
  return { strength, weightedPitch }
}

function fitAxis(lines: Line[], length: number, pitch: number): AxisFit | null {
  let best: AxisFit | null = null
  const tested = new Set<number>()
  for (const anchor of lines) {
    const phase = anchor.position % pitch
    const bucket = Math.round(phase * binsPerPixel)
    if (tested.has(bucket)) continue
    tested.add(bucket)
    const first = Math.ceil((lineRadius + 0.5 - phase) / pitch)
    const last = Math.floor((length - lineRadius - 0.5 - phase) / pitch)
    const expected = last - first + 1
    if (expected < minLines) continue
    const matched = new Array<Line | undefined>(expected)
    for (const line of lines) {
      const slot = Math.round((line.position - phase) / pitch)
      const index = slot - first
      if (index < 0 || index >= expected || Math.abs(line.position - (phase + slot * pitch)) > phaseTolerance) continue
      if (line.coverage > (matched[index]?.coverage ?? 0)) matched[index] = line
    }

    let count = 0, coverage = 0, lineSum = 0, positionSum = 0, spacingSum = 0, slopeSum = 0
    for (const [index, line] of matched.entries()) {
      if (!line) continue
      const slot = index + first
      count++
      coverage += line.coverage
      lineSum += slot
      positionSum += line.position
      spacingSum += slot ** 2
      slopeSum += slot * line.position
    }
    if (count < minLines || count / expected < 0.73 || coverage / count < 0.44) continue
    const quality = coverage / expected
    if (best && quality <= best.quality) continue
    best = {
      quality, meanLine: lineSum / count, meanPosition: positionSum / count,
      spacingSum: spacingSum - lineSum ** 2 / count, slopeSum: slopeSum - lineSum * positionSum / count,
    }
  }
  return best
}

/** A candidate needs thin, continuous, regularly spaced lines at the same pitch in both axes. */
export function detectSquareGrid({ width, height, data }: Raster): UnderlayGridSuggestion | null {
  const maxPitch = (Math.min(width, height) - 2 * lineRadius) / (minLines - 1)
  if (maxPitch < minPitch || Math.max(width, height) > maxSide || data.length !== width * height * 4) return null
  const luminance = new Uint8Array(width * height)
  for (let i = 0, j = 0; i < luminance.length; i++, j += 4) {
    const value = (54 * data[j] + 183 * data[j + 1] + 19 * data[j + 2]) >> 8
    luminance[i] = 255 - Math.round((255 - value) * data[j + 3] / 255)
  }
  const xLines = findLines(luminance, width, height, 1, width)
  const yLines = findLines(luminance, height, width, width, 1)
  if (xLines.length < minLines || yLines.length < minLines) return null

  const xVotes = pitchVotes(xLines, maxPitch)
  const yVotes = pitchVotes(yLines, maxPitch)
  const candidates: { pitch: number; strength: number }[] = []
  for (let bin = 1; bin < xVotes.strength.length - 1; bin++) {
    const x = xVotes.strength[bin - 1] + xVotes.strength[bin] + xVotes.strength[bin + 1]
    const y = yVotes.strength[bin - 1] + yVotes.strength[bin] + yVotes.strength[bin + 1]
    const strength = Math.min(x, y)
    if (strength === 0) continue
    const weighted = xVotes.weightedPitch[bin - 1] + xVotes.weightedPitch[bin] + xVotes.weightedPitch[bin + 1]
      + yVotes.weightedPitch[bin - 1] + yVotes.weightedPitch[bin] + yVotes.weightedPitch[bin + 1]
    candidates.push({ strength, pitch: weighted / (x + y) })
  }

  const fits: { pitch: number; quality: number; x: AxisFit; y: AxisFit }[] = []
  const tested = new Set<number>()
  for (const { pitch } of candidates.sort((a, b) => b.strength - a.strength)) {
    if (tested.size === 24) break
    const bucket = Math.round(pitch * binsPerPixel)
    if (tested.has(bucket)) continue
    tested.add(bucket)
    const x = fitAxis(xLines, width, pitch)
    const y = fitAxis(yLines, height, pitch)
    if (!x || !y) continue
    const refined = (x.slopeSum + y.slopeSum) / (x.spacingSum + y.spacingSum)
    fits.push({ pitch: refined, quality: Math.min(x.quality, y.quality), x, y })
  }
  const strongest = Math.max(...fits.map(fit => fit.quality))
  const plausible = fits.filter(fit => fit.quality >= strongest * 0.86).sort((a, b) => a.pitch - b.pitch)
  const result = plausible[0]
  if (!result || plausible.some(fit => {
    const ratio = fit.pitch / result.pitch
    return Math.abs(ratio - Math.round(ratio)) > 0.035
  })) return null

  const phase = ({ meanPosition, meanLine }: AxisFit) => {
    const position = (meanPosition - meanLine * result.pitch) % result.pitch
    const offset = (position + result.pitch) % result.pitch
    return Math.min(offset, result.pitch - offset) < 0.05 ? 0 : offset
  }
  const columns = width / result.pitch
  const nearest = Math.round(columns)
  const originPx = { x: phase(result.x), y: phase(result.y) }
  return {
    pixelsPerCell: result.pitch, columns: Math.abs(nearest * result.pitch - width) <= 0.5 ? nearest : columns,
    originPx,
    edgeAlignment: {
      columns: countEdgeAlignedCells(width, originPx.x, result.pitch),
      rows: countEdgeAlignedCells(height, originPx.y, result.pitch),
    },
  }
}

export async function detectGridFromImage(image: HTMLImageElement): Promise<UnderlayGridSuggestion | null> {
  await image.decode()
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) return null
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const suggestion = detectSquareGrid(context.getImageData(0, 0, canvas.width, canvas.height))
  if (!suggestion) return null
  const scaleX = image.naturalWidth / canvas.width, scaleY = image.naturalHeight / canvas.height
  return {
    ...suggestion, pixelsPerCell: suggestion.pixelsPerCell * scaleX,
    originPx: { x: suggestion.originPx.x * scaleX, y: suggestion.originPx.y * scaleY },
  }
}
