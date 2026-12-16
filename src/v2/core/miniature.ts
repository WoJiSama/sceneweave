import { z } from 'zod'
import { cloneSafeJson } from './safe-json.js'

export const MINIATURE_ID = 'token-workshop'
export const TOKEN_SKIN_EDGE = 64
export const tokenBaseShapes = ['round', 'square', 'hex'] as const
export const tokenBasePatterns = ['plain', 'paving', 'planks', 'runes', 'gravel', 'image'] as const
export const tokenBaseFinishes = ['worn', 'dusty', 'mossy'] as const
export const TOKEN_BASE_THICKNESS_MM = { min: 24, max: 640, initial: 93 } as const
export type TokenVector = [number, number, number]
const mm = z.int().min(-30000).max(30000)
const angle = z.number().min(-360).max(360)
const vector = z.tuple([mm, mm, mm])
const angles = z.tuple([angle, angle, angle])
const scale = z.number().min(0.15).max(5)
const size = z.int().min(1).max(6000)
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).refine(id => !['__proto__', 'constructor', 'prototype'].includes(id))
const label = z.string().trim().min(1).max(80)
const originalPaints = ['skin', 'cloth', 'leather', 'metal', 'bone', 'wood', 'stone', 'gold', 'eye', 'ink', 'warpaint'] as const
export const tokenPaints = [...originalPaints, 'shell'] as const
const paint = z.enum(tokenPaints)
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const footprint = z.int().min(250).max(6000)
const baseFinish = z.strictObject({ kind: z.enum(tokenBaseFinishes), intensity: z.int().min(0).max(100) })
export type TokenBaseFinish = z.infer<typeof baseFinish>
export const tokenBaseStyleSchema = z.strictObject({
  thicknessMm: z.int().min(TOKEN_BASE_THICKNESS_MM.min).max(TOKEN_BASE_THICKNESS_MM.max),
  topColor: color, edgeColor: color, accentColor: color, rim: z.boolean(),
  pattern: z.enum(tokenBasePatterns), patternColor: color, repeat: z.int().min(1).max(8), bearingDeg: z.int().min(-180).max(180),
  textureAssetId: key.optional(),
}).refine(style => style.pattern !== 'image' || !!style.textureAssetId, '底座图片缺少素材引用')
export const tokenBaseProfileSchema = z.strictObject({
  shape: z.enum(tokenBaseShapes), footprintMm: footprint, style: tokenBaseStyleSchema, finish: baseFinish.optional(),
})
export type TokenBaseStyle = z.infer<typeof tokenBaseStyleSchema>
export type TokenBaseProfile = z.infer<typeof tokenBaseProfileSchema>
const baseColors = Object.fromEntries(originalPaints.map(region => [region, color])) as Record<typeof originalPaints[number], typeof color>
const role = z.enum(['body', 'spine', 'neck', 'head', 'upperArm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'detail', 'gear', 'mark', 'scenery', 'segment', 'tail', 'leg'])
const percent = z.int().min(-400).max(400)
const radiusPercent = z.int().min(1).max(400)
const texel = z.int().min(0).max(TOKEN_SKIN_EDGE)
const texelSpan = texel.positive()
const atlasBox = z.strictObject({
  origin: z.tuple([texel, texel]), size: z.tuple([texelSpan, texelSpan, texelSpan]),
  cutout: z.boolean().optional(), mirror: z.boolean().optional(),
}).refine(({ origin: [x, y], size: [width, height, depth] }) =>
  x + 2 * (width + depth) <= TOKEN_SKIN_EDGE && y + depth + height <= TOKEN_SKIN_EDGE)
const form = z.strictObject({
  shape: z.enum(['flesh', 'oval', 'tip', 'box', 'cuboid', 'drum', 'band', 'drape', 'ribbon', 'relief', 'sweep', 'loft', 'shell']),
  paint, at: vector, radii: z.tuple([size, size, size]), rotation: angles.optional(),
  atlas: atlasBox.optional(),
  bend: z.number().min(-2).max(2).optional(), control: label.optional(), flexible: z.boolean().optional(),
  path: z.array(vector).min(2).max(32).optional(), topRatio: z.number().min(0.2).max(2).optional(),
  outline: z.array(z.tuple([percent, percent])).min(3).max(36).optional(),
  // Loft rings specify height, two radii and fore/aft offset in percent, then front opening in degrees.
  rings: z.array(z.tuple([percent, radiusPercent, radiusPercent, percent, z.int().min(0).max(320)])).min(2).max(24).optional(),
  // A vaulted plate uses longitudinal position, half-width, edge height, crown height and wing sweep.
  sections: z.array(z.tuple([percent, radiusPercent, percent, percent, percent])).min(2).max(24).optional(),
  widths: z.array(radiusPercent).min(2).max(32).optional(), pleat: z.number().min(0).max(0.4).optional(),
  trim: paint.optional(),
  boxiness: z.number().min(0).max(0.8).optional(), carve: z.boolean().optional(),
}).refine(f => {
  if (f.atlas && f.shape !== 'cuboid') return false
  if (f.shape === 'relief') return !!f.outline
  if (f.shape === 'loft') return !!f.rings && f.rings.every((r, i, rings) => i === 0 || r[0] > rings[i - 1][0])
  if (f.shape === 'shell') return !!f.sections && f.sections.every((r, i, sections) =>
    r[3] >= r[2] && (i === 0 || (r[0] > sections[i - 1][0] && r[0] + r[4] > sections[i - 1][0] + sections[i - 1][4])))
  if (f.shape === 'sweep') return !!f.path && f.widths?.length === f.path.length && f.path.some(p => p.some((v, i) => v !== f.path![0][i]))
  return f.shape !== 'ribbon' || !!f.path
})
const part = z.strictObject({
  id: key, parent: key.nullable(), name: label, role,
  kitFamily: key.optional(),
  at: vector, rotation: angles, scale: z.tuple([scale, scale, scale]),
  bend: z.number().min(-2).max(2), forms: z.array(form).max(48),
  // Organic sockets grow a smooth bridge between this joint and its parent.
  joinMm: z.int().min(1).max(1600).optional(),
})
const pose = z.strictObject({
  id: key, name: label, turns: z.record(key, angles), targets: z.record(key, vector), draft: z.boolean().optional(),
})
export type TokenForm = z.infer<typeof form>
export type TokenShellSection = NonNullable<TokenForm['sections']>[number]

/** Normalized surface coordinates shared by the mesh and any fittings drawn against it. */
export function shellSurfacePoint(section: TokenShellSection, u: number): TokenVector {
  const [z,width,edge,crown,sweep] = section, flank = Math.abs(u)
  const axialLobe = Math.exp(-((flank / 0.29) ** 4))
  const furrow = Math.exp(-(((flank - 0.37) / 0.083) ** 2))
  const vault = 0.68 * Math.sqrt(Math.max(0,1-u*u)) + 0.32 * axialLobe - 0.08 * furrow
  return [u * width / 100, (edge + (crown-edge)*vault) / 100, (z + sweep*flank**1.65) / 100]
}
export type TokenPart = z.infer<typeof part>
export type TokenRole = TokenPart['role']
export type TokenPose = z.infer<typeof pose>
export type TokenPaint = typeof tokenPaints[number]
export interface TokenKit { name: string; parts: TokenPart[] }

// A parent precedes its children. This also rejects cycles, disconnected roots and duplicate IDs.
function validTree(parts: TokenPart[]): boolean {
  const known = new Set<string>()
  return parts.every((item, index) => {
    if (known.has(item.id) || (index === 0 ? item.parent !== null : !known.has(item.parent ?? ''))) return false
    known.add(item.id)
    return true
  })
}
export const tokenKitSchema = z.strictObject({ name: label, parts: z.array(part).min(1).max(240).refine(validTree) })
export const tokenSchema = z.strictObject({
  version: z.literal(1), bodyPlan: z.literal('segmented').optional(), parts: z.array(part).min(1).max(240).refine(validTree),
  style: z.literal('block').optional(),
  playerSkin: z.strictObject({ assetId: key, arms: z.enum(['classic', 'slim']), sample: z.boolean() }).optional(),
  palette: z.strictObject({ ...baseColors, shell: color.optional() }),
  base: z.enum([...tokenBaseShapes, 'none']), footprintMm: footprint, baseStyle: tokenBaseStyleSchema.optional(), baseFinish: baseFinish.optional(),
  poses: z.array(pose).min(1).max(32), activePose: key,
}).refine(token => {
  const roles = new Map(token.parts.map(p => [p.id, p.role]))
  const poses = new Set(token.poses.map(p => p.id))
  const forms = token.parts.flatMap(p => p.forms)
  return token.parts[0].role === 'body'
    && token.parts[0].forms.some(f => (f.shape === 'flesh' && !f.carve) || (f.shape === 'cuboid' && !f.atlas?.cutout))
    && (!token.playerSkin || (token.style === 'block' && !token.bodyPlan))
    && (token.baseStyle?.textureAssetId === undefined || token.baseStyle.textureAssetId !== token.playerSkin?.assetId)
    && forms.length <= 1200 && forms.filter(f => f.shape === 'flesh').length <= 180
    && poses.size === token.poses.length && poses.has(token.activePose)
    && token.poses.every(p => Object.keys(p.turns).every(id => roles.has(id))
      && Object.keys(p.targets).every(id => ['hand', 'foot'].includes(roles.get(id) ?? '') || (token.bodyPlan === 'segmented' && roles.get(id) === 'head')))
}, '棋子骨架或姿势引用无效')
export type TokenDesign = z.infer<typeof tokenSchema>
export type TokenSkinArms = NonNullable<TokenDesign['playerSkin']>['arms']
export const tokenDescriptor = { id: MINIATURE_ID, version: 1, parse: (value: unknown) => tokenSchema.parse(value) }

export function tokenBaseStyle(design: TokenDesign): TokenBaseStyle {
  return design.baseStyle ?? {
    thicknessMm: TOKEN_BASE_THICKNESS_MM.initial, topColor: design.palette.stone, edgeColor: '#302c2b',
    accentColor: design.palette.gold, rim: true, pattern: 'plain', patternColor: '#776851', repeat: 1, bearingDeg: 0,
  }
}

/** Base parts and every decoration attached to one of them. */
export function tokenSceneryIds(parts: readonly TokenPart[]): Set<string> {
  const ids = new Set<string>()
  for (const part of parts) if (part.role === 'scenery' || (part.parent && ids.has(part.parent))) ids.add(part.id)
  return ids
}

const coreBodyRoles = new Set<TokenRole>(['body', 'spine', 'neck', 'head', 'upperArm', 'forearm', 'hand', 'thigh', 'shin', 'foot'])

/** Core anatomical skeleton parts that stay attached in sculpt mode instead of being pulled apart. */
export function isCoreTokenBodyPart(design: TokenDesign, part: TokenPart): boolean {
  if (coreBodyRoles.has(part.role)) return true
  if (design.playerSkin && part.role === 'detail' && part.forms.length === 0
    && (part.id === 'right-grip' || part.id === 'left-grip')) return true
  return false
}

export function tokenColor(design: TokenDesign, region: TokenPaint): string {
  return design.palette[region] ?? design.palette.stone
}

export function tokenSubtree(parts: TokenPart[], root: string): TokenPart[] {
  const included = new Set([root])
  return parts.filter(item => {
    if (item.parent && included.has(item.parent)) included.add(item.id)
    return included.has(item.id)
  })
}

export function collectTokenKit(parts: TokenPart[], root: string): TokenKit {
  const branch = tokenSubtree(parts, root)
  if (!branch.length) throw new Error('请选择要收藏的部件')
  return tokenKitSchema.parse({ name: branch[0].name, parts: [{ ...branch[0], parent: null }, ...branch.slice(1)] })
}

export function attachTokenKit(design: TokenDesign, kit: TokenKit, parent: string, at?: TokenVector, mirror = false): string {
  if (!design.parts.some(p => p.id === parent)) throw new Error('请选择连接部位')
  const source = tokenKitSchema.parse(kit).parts
  if (design.parts.length + source.length > 240) throw new Error('每枚棋子最多可使用 240 个部件')
  const used = new Set(design.parts.map(p => p.id))
  const replacements = new Map<string, string>()
  let next = 1
  for (const item of source) {
    while (used.has('part-' + next)) next++
    const id = 'part-' + next++
    replacements.set(item.id, id)
    item.id = id
    item.parent = item.parent ? replacements.get(item.parent)! : parent
    if (mirror) {
      item.at[0] = 0 - item.at[0]
      item.rotation[1] = 0 - item.rotation[1]
      item.rotation[2] = 0 - item.rotation[2]
      item.bend = 0 - item.bend
      if (item.name.startsWith('左')) item.name = '右' + item.name.slice(1)
      else if (item.name.startsWith('右')) item.name = '左' + item.name.slice(1)
      for (const f of item.forms) {
        f.at[0] = 0 - f.at[0]
        if (f.rotation) { f.rotation[1] = 0 - f.rotation[1]; f.rotation[2] = 0 - f.rotation[2] }
        if (f.bend) f.bend *= -1
        if (f.atlas) f.atlas.mirror = !f.atlas.mirror
        for (const point of f.path ?? []) point[0] = 0 - point[0]
        for (const point of f.outline ?? []) point[0] = 0 - point[0]
      }
    }
  }
  if (at) source[0].at = [...at]
  design.parts.push(...source)
  return source[0].id
}

export function reconnectTokenPart(design: TokenDesign, id: string, parent: string) {
  const branch = tokenSubtree(design.parts, id)
  const included = new Set(branch.map(p => p.id))
  if (!branch[0]?.parent || !design.parts.some(p => p.id === parent) || included.has(parent)) throw new Error('请选择部件之外的连接部位')
  branch[0].parent = parent
  branch[0].at = [0, 0, 0]
  design.parts = [...design.parts.filter(p => !included.has(p.id)), ...branch]
}

export function removeTokenBranch(design: TokenDesign, root: string) {
  if (design.parts[0].id === root) throw new Error('躯干是棋子的根部')
  const removed = new Set(tokenSubtree(design.parts, root).map(p => p.id))
  design.parts = design.parts.filter(p => !removed.has(p.id))
  for (const p of design.poses) for (const id of removed) { delete p.turns[id]; delete p.targets[id] }
}

const axial = (part: TokenPart) => part.role === 'segment' || part.role === 'head' || part.role === 'tail'

/** Copy a body segment with its plates and appendages, stopping before the next axial joint. */
export function collectTokenSegment(parts: TokenPart[], id: string): TokenKit {
  const joint = parts.find(p => p.id === id && p.role === 'segment')
  if (!joint) throw new Error('请选择体节')
  const included = new Set([id])
  for (const p of parts) if (p.parent && included.has(p.parent) && !axial(p) && p.role !== 'scenery') included.add(p.id)
  return collectTokenKit(parts.filter(p => included.has(p.id)), id)
}

export function insertTokenSegment(design: TokenDesign, parentId: string, kit: TokenKit, copyPose = false): string {
  const index = design.parts.findIndex(p => p.id === parentId && (p.role === 'segment' || p.role === 'body'))
  if (index < 0 || kit.parts[0]?.role !== 'segment') throw new Error('请选择躯干或体节作为连接点')
  const following = design.parts.filter(p => p.parent === parentId && (p.role === 'segment' || p.role === 'head'))
  const first = design.parts.length
  const added = attachTokenKit(design, kit, parentId)
  const copy = design.parts.splice(first)
  design.parts.splice(index + 1, 0, ...copy)
  for (const child of following) child.parent = added
  if (copyPose) for (const pose of design.poses) for (const [i, source] of kit.parts.entries()) {
    if (i > 0 && pose.turns[source.id]) pose.turns[copy[i].id] = [...pose.turns[source.id]]
    if (pose.targets[source.id]) pose.targets[copy[i].id] = [...pose.targets[source.id]]
  }
  return added
}

export function removeTokenSegment(design: TokenDesign, id: string): string {
  const joint = design.parts.find(p => p.id === id && p.role === 'segment')
  if (!joint?.parent) throw new Error('请选择体节')
  for (const child of design.parts) if (child.parent === id && (axial(child) || child.role === 'scenery')) child.parent = joint.parent
  removeTokenBranch(design, id)
  return joint.parent
}

export function editToken(design: TokenDesign, edit: (draft: TokenDesign) => void): TokenDesign {
  const draft = cloneSafeJson(design) as TokenDesign
  edit(draft)
  return tokenSchema.parse(draft)
}

export function editableTokenPose(design: TokenDesign): TokenPose {
  const current = design.poses.find(p => p.id === design.activePose)!
  if (current.draft) return current
  if (design.poses.length >= 32) throw new Error('每枚棋子最多可保存 32 个姿势')
  let i = design.poses.length + 1
  while (design.poses.some(p => p.id === 'pose-' + i)) i++
  const next = { ...current, id: 'pose-' + i, name: '姿势 ' + i, draft: true,
    turns: { ...current.turns }, targets: { ...current.targets } }
  design.poses.push(next)
  design.activePose = next.id
  return next
}
