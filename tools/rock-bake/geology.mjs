import { clamp, crystals, field, inclusions, joints, ramp, random, size, variation } from './fields.mjs'

export const materials = {
  sandstone: { seed: 104729, macroMeters: [12.4, 11.2], microMeters: [3.1, 2.9], normalStrength: 1 },
  basalt: { seed: 224737, macroMeters: [11.3, 12.7], microMeters: [2.8, 3.2], normalStrength: 1.05 },
  granite: { seed: 350377, macroMeters: [13.1, 10.9], microMeters: [2.7, 3], normalStrength: 1 },
}

// Count, strike and spread in degrees, length and aperture in texels, throw in mm.
const jointFamilies = {
  sandstone: [[32, 65, 22, 285, 3.8, 54], [35, 124, 25, 175, 2.5, 35], [82, 74, 38, 63, 1.8, 18]],
  basalt: [[48, 101, 16, 291, 4.5, 81], [48, 51, 20, 214, 3.4, 66], [68, -18, 20, 121, 2.4, 38],
    [210, 85, 65, 65, 1.7, 24]],
  granite: [[25, 36, 19, 304, 4.2, 70], [24, 114, 22, 235, 3.2, 52], [78, 45, 34, 103, 2.1, 30]],
}

function substrate(lithology, seed) {
  const warpX = field(), warpY = field(), wear = field(), grit = field()
  const bendX = variation(seed + 1, 14, 15, -6), bendY = variation(seed + 2, 14, 15, 6)
  const flakeX = variation(seed + 3, 62, 65, 23), flakeY = variation(seed + 4, 62, 65, -23)
  const chip = variation(seed + 5, 145, 167, -56), dust = variation(seed + 6, 343, 365, 132)
  const porosity = variation(seed + 7, 29, 21, -9)
  for (let i = 0; i < wear.length; i++) {
    const x = i % size, y = Math.floor(i / size)
    const a = flakeX(x, y), b = flakeY(x, y), c = chip(x, y)
    grit[i] = dust(x, y)
    warpX[i] = 6 * bendX(x, y) + 1.85 * a + 0.65 * c + 0.27 * grit[i]
    warpY[i] = 5 * bendY(x, y) + 1.46 * b - 0.52 * c + 0.22 * grit[i]
    wear[i] = 0.82 * porosity(x, y) + 0.57 * a - 0.36 * b + 0.34 * c + 0.22 * grit[i]
  }
  const cuts = joints(seed + (lithology === 'sandstone' ? 29 : 28), jointFamilies[lithology], warpX, warpY, wear)
  return { ...cuts, warpX, warpY, wear, grit }
}

// Vary the depositional interval, sandstone content and joint resistance
// independently. Each contact has a hanging lip and a softer bed beneath it.
function bedding(seed) {
  const roll = random(seed)
  const beds = Array.from({ length: 16 }, () => ({
    thickness: 0.36 + roll() ** 1.5, hardness: roll(), clay: roll(), width: 3 + 9 * roll(),
  }))
  const total = beds.reduce((n, b) => n + b.thickness, 0)
  for (const b of beds) b.thickness *= size / total
  return y => {
    let d = (y + size + 47) % size
    for (let i = 0; i < beds.length; i++) {
      const bed = beds[i]
      if (d < bed.thickness) {
        const contact = d < bed.thickness / 2 ? i : (i + 1) % beds.length
        return { bed, contact: beds[contact], d: contact === i ? d : d - bed.thickness }
      }
      d -= bed.thickness
    }
  }
}

function sandstone(seed, s) {
  const beds = bedding(seed + 10)
  const fold = variation(seed + 11, 3, 3, 1), lens = variation(seed + 12, 7, 12, -2)
  const cement = variation(seed + 13, 8, 25, 2), clay = variation(seed + 14, 12, 64, -3)
  const fines = variation(seed + 15, 18, 177, 4), scour = variation(seed + 21, 7, 9, -1)
  const flakes = crystals(seed + 16, 15, 44, -3)
  const pits = inclusions(seed + 17, 14500, 8, 0.58, 0, 1.1)
  return (i, x, y) => {
    const { slip, damage, wear, grit } = s
    const u = x + s.warpX[i], v = y + 0.89 * s.warpY[i] + 0.22 * slip[i]
    const t = v + 31 * fold(x, y) + 11 * lens(x, y)
    const { bed, contact, d } = beds(t)
    const block = flakes(u, t)
    const channel = scour(x, y)
    const binder = cement(u, t), sand = clay(u, t + 7 * binder - 8 * channel)
    const lamina = fines(u, t + 2 * sand + 6 * channel)
    const intact = 0.09 + 0.91 * ramp(-0.46, 0.34, channel + 0.25 * binder + 0.14 * sand)
    const hard = (bed.hardness - 0.5) * ramp(0, 7, Math.abs(d)) * intact + 0.51 * binder
    const soft = ramp(-0.65, 0.65, wear[i] - hard)
    const exposure = intact * ramp(-0.43, 0.78, contact.clay + 0.59 * sand - 0.45 * binder)
    const width = contact.width * (0.73 + 0.58 * soft)
    const seam = ramp(width * (d < 0 ? 0.76 : 1.62), 0, Math.abs(d)) * exposure
    const lip = ramp(1, 0, Math.abs((d + width * 0.74) / (width * 0.8))) * exposure
    const parting = ramp(0.15, 0.81, -sand - 0.27 * lamina) * soft
    const spall = ramp(0.05, 0.72, wear[i] + 0.52 * block.level) * ramp(0, 0.15, block.edge)
    const pitsExposed = pits[i] * clamp(0.18 + lip + soft * 0.46 + damage[i])
    const iron = clamp(0.81 * seam + 0.76 * damage[i] + 0.43 * lip + parting)
    const erosion = 57 * seam + 32 * parting + 29 * spall + 18 * pitsExposed
    return {
      height: 74 * hard + 21 * lip + 14 * sand + 4.5 * lamina - erosion,
      tone: 18 * hard + 14 * sand + 7 * lamina - 11 * spall - 12 * parting - 13 * iron - 23 * pitsExposed,
      tint: 2.8 + 13 * iron + 3 * sand - 4 * binder,
      rough: 0.38 + 0.43 * soft - 0.32 * hard + 0.22 * iron + 0.16 * lamina,
      pocket: 0.55 * seam + 0.42 * parting + 0.28 * spall + 0.32 * pitsExposed,
      grain: (0.72 + 1.2 * soft + 0.9 * lip) * grit[i],
    }
  }
}

function basalt(seed, s) {
  const plates = crystals(seed + 10, 11, 6, -3), shards = crystals(seed + 11, 29, 22, 9)
  const cooling = variation(seed + 12, 9, 5, -2), rind = variation(seed + 13, 23, 13, 5)
  const pores = inclusions(seed + 14, 11800, 6, 0.92, 1.3, 2.2)
  const streak = variation(seed + 15, 105, 26, -24)
  return (i, x, y) => {
    const u = x + s.warpX[i] * 0.72, v = y + s.warpY[i] + 0.065 * s.slip[i]
    const plate = plates(u, v), chip = shards(u + s.warpX[i], v + 1.25 * s.warpY[i])
    const flow = cooling(x, y), skin = rind(u, v)
    const bare = ramp(-0.8, 0.42, 0.56 * skin - 0.76 * s.wear[i] + 0.4 * flow)
    const stria = streak(u, v)
    const glass = ramp(0.22, 0, chip.edge) * bare * ramp(-0.35, 0.31, stria - 0.58 * skin)
    const cleavage = ramp(0.18, 0, plate.edge) * ramp(-0.1, 0.7, skin - 0.61 * flow)
    const spall = ramp(-0.18, 0.58, s.wear[i] + 0.32 * chip.level) * ramp(0, 0.24, chip.edge)
    const pitted = pores[i] * ramp(-0.38, 0.51, s.wear[i] - 0.6 * skin)
    const slab = (0.62 * plate.level + plate.plane) * ramp(0, 0.26, plate.edge)
    const facet = (0.54 * chip.level + chip.plane) * ramp(0, 0.26, chip.edge)
    return {
      height: 54 * slab + 20 * facet - 38 * cleavage - 28 * spall - 19 * pitted + 15 * skin + 3 * stria,
      tone: 11 * plate.level + 9 * chip.level * bare + 8 * flow + 10 * skin + 11 * glass - 11 * cleavage
        - 9 * spall - 31 * pitted - 13 * s.damage[i] + 9 * stria + 6 * s.wear[i],
      tint: -3.4 - 3.7 * bare + 3.2 * skin + 1.9 * plate.level,
      rough: 0.74 - 0.29 * bare - 0.64 * glass - 0.14 * chip.level + 0.22 * spall + 0.16 * pitted,
      pocket: 0.32 * spall + 0.4 * cleavage + 0.65 * pitted,
      grain: (0.48 + spall + 0.68 * pitted) * s.grit[i],
    }
  }
}

function granite(seed, s) {
  const masses = crystals(seed + 10, 11, 13, 5)
  const laths = crystals(seed + 11, 24, 39, -14), grains = crystals(seed + 12, 67, 55, 27)
  const band = variation(seed + 13, 7, 13, -4), foliation = variation(seed + 14, 14, 37, -11)
  const mica = inclusions(seed + 15, 19400, 7, 0.55, 0.58, 1.9)
  const cleavage = variation(seed + 16, 76, 114, -41)
  return (i, x, y) => {
    const u = x + 1.22 * s.warpX[i], v = y + s.warpY[i] + 0.12 * s.slip[i]
    const vein = band(x, y), line = foliation(u, v), split = cleavage(u, v)
    const mass = masses(u, v), lath = laths(u + 2.5 * split, v + 3 * line), grain = grains(u, v)
    const feldspar = ramp(0.43, 0.85, lath.mineral + 0.32 * vein + 0.23 * line
      + 0.21 * split + 0.25 * grain.level)
    const quartz = (1 - feldspar) * ramp(0.24, 0.82, grain.mineral + 0.36 * line - 0.21 * split)
    const dark = mica[i] * ramp(-0.51, 0.62, -vein - line + 0.53 * s.wear[i])
    const facet = ramp(0, 0.22, lath.edge) * (lath.level * 0.63 + lath.plane)
    const grit = ramp(0, 0.27, grain.edge) * (grain.level * 0.6 + grain.plane)
    const weather = ramp(0, 0.86, s.wear[i] - 0.53 * feldspar + 0.25 * line)
    const slab = (mass.plane + mass.level * 0.62) * ramp(0, 0.28, mass.edge)
    return {
      height: 63 * slab + 21 * facet + 13 * feldspar + 9 * quartz + 11 * grit - 27 * weather - 12 * dark,
      tone: 8 * mass.level + 6 * lath.level + 14 * feldspar - 11 * quartz + 9 * grain.level
        + 7 * vein - 54 * dark - 9 * weather - 12 * s.damage[i] + 7 * split,
      tint: 6.4 * feldspar - 5.8 * quartz + 2.6 * vein + 2 * lath.level,
      rough: 0.68 - 0.27 * feldspar - 0.42 * quartz + 0.18 * grain.level - 0.32 * dark + 0.29 * weather,
      pocket: 0.42 * weather + 0.29 * dark + 0.11 * (1 - feldspar),
      grain: (0.56 + 0.64 * weather + 0.41 * quartz) * s.grit[i],
    }
  }
}

export function geology(lithology, seed) {
  const s = substrate(lithology, seed)
  const sample = { sandstone, basalt, granite }[lithology](seed, s)
  const swell = variation(seed + 18, 4, 5, -2)
  const height = field(), roughness = field(), pocket = field()
  const albedo = Buffer.alloc(size * size * 4)
  const base = { sandstone: 215, basalt: 212, granite: 210 }[lithology]
  for (let i = 0; i < height.length; i++) {
    const x = i % size, y = Math.floor(i / size)
    const rock = sample(i, x, y)
    const broad = swell(x, y)
    height[i] = 54 * broad + rock.height + s.slip[i] - s.depth[i] + 1.4 * rock.grain
    roughness[i] = clamp(rock.rough + 0.12 * rock.grain + 0.21 * s.damage[i])
    pocket[i] = rock.pocket + 0.44 * s.damage[i]
    // Delighted reflectance. The oxide/cool shift and mineral value contain
    // no directional shading or AO. The authored palette supplies the base.
    const value = base + rock.tone + 7 * broad + 9 * rock.grain
    albedo[i * 4] = Math.round(Math.min(248, value + rock.tint))
    albedo[i * 4 + 1] = Math.round(Math.min(248, value))
    albedo[i * 4 + 2] = Math.round(Math.min(248, value - rock.tint))
    albedo[i * 4 + 3] = 255
  }
  return { height, roughness, pocket, albedo }
}
