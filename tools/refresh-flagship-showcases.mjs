import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { openHarnessContext, startHarnessTooling } from './harness/tooling.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const packDir = join(root, 'public/assets/sceneweave-tabletop')
const projectDir = join(root, 'public/assets/home-scenes/projects')
const contentPath = join(root, 'src/platform/browser/content/home-showcase-content.json')
const withIds = (prefix, suffix, mapping) => Object.fromEntries(
  Object.entries(mapping).map(([key, value]) => [`${prefix}${key}${suffix}`, value]),
)

const showcases = {
  fantasy: {
    background: '#2C2119',
    materials: {
      'architectural-walls-v1-material-tavern-warm-masonry': ['masonry-wall', 2300],
      'handdrawn-surfaces-v1-material-dark-basalt-flags': ['stone-flags', 1600],
      'handdrawn-surfaces-v1-material-old-limestone-flags': ['stone-flags', 1600],
      'handdrawn-surfaces-v1-material-warm-plaster': ['stone-flags'],
      'handdrawn-surfaces-v1-material-weathered-oak': ['wood-planks', 2600],
      ...withIds('theme-pack-fantasy-material-', '-v1', {
        'hearth-stone': ['stone-flags', 1600], 'lime-plaster': ['stone-flags'],
        'market-earth': ['dirt-gravel'], 'stable-gravel': ['dirt-gravel'],
        'tavern-plank': ['wood-planks', 2600], 'town-cobble': ['dirt-gravel'],
      }),
    },
    props: {
      ...withIds('theme-pack-fantasy-prop-', '-v1', {
        'trestle-table': 'tavern-table', 'wooden-bench': 'wooden-bench', 'three-leg-stool': 'three-leg-stool',
        'straw-bed': 'straw-bed', barrel: 'barrel', 'open-cask': 'open-cask', 'cross-crate': 'cross-crate',
        'grain-sack': 'grain-sack', cauldron: 'cauldron', 'iron-lantern': 'iron-lantern',
      }),
      'refined-prop-interior-tableware': 'tableware',
      'refined-prop-interior-counter-kitchen': 'kitchen-counter',
      'refined-prop-interior-stove-masonry': 'tavern-stove',
    },
  },
  wilderness: {
    materials: {
      ...withIds('theme-pack-wilderness-material-', '-v2', {
        'meadow-grass': ['meadow-grass', 5200], 'forest-moss': ['forest-moss'], 'forest-loam': ['forest-loam'],
        'river-gravel': ['dirt-gravel'], 'river-water': ['river-water'], 'weathered-boards': ['wood-planks'],
        'hill-rock': ['cabin-timber', 1800],
      }),
      'import-material-creekwarden-road-wear-grain-2': ['dirt-gravel'],
    },
    compositionMaterials: { '林荫连片苔地': 'forest-moss', '林下落叶腐土': 'forest-loam', '河滩细圆砾': 'dirt-gravel' },
    props: {
      ...withIds('theme-pack-wilderness-prop-', '-v2', {
        'broadleaf-tree': 'tree-oak', 'pine-tree': 'tree-pine', 'river-willow': 'tree-willow',
        'low-shrub': 'shrub-bush', fern: 'fern-tuft', 'grass-tuft': 'grass-tuft', boulder: 'boulder',
        'fallen-log': 'fallen-log', 'canvas-tent': 'camp-tent', 'cold-campfire': 'campfire', 'supply-crate': 'cross-crate',
        'watch-table': 'tavern-table', 'field-cot': 'straw-bed', bedroll: 'bedroll', rucksack: 'rucksack',
        'map-roll': 'map-roll', 'trail-sign': 'trail-sign',
      }),
      ...withIds('vegetation-detail-v1-prop-', '', {
        'tree-spreading-oak': 'tree-oak-var2', 'tree-broken-fan-pine': 'tree-pine', 'tree-narrow-birch': 'tree-willow',
        'shrub-notched-thicket': 'shrub-bush', 'shrub-splayed-fern': 'fern-tuft', 'grass-bent-verge': 'grass-tuft',
      }),
    },
  },
  ruins: {
    background: '#212529',
    materials: {
      'architectural-walls-v1-material-ruins-fractured-limestone': ['masonry-wall', 2200],
      'handdrawn-surfaces-v1-material-dark-basalt-flags': ['dungeon-stone', 1800],
      'handdrawn-surfaces-v1-material-old-limestone-flags': ['stone-flags', 1800],
      'handdrawn-surfaces-v1-material-warm-plaster': ['stone-flags', 1800],
      'handdrawn-surfaces-v1-material-weathered-oak': ['wood-planks', 2400],
      ...withIds('theme-pack-ruins-material-', '-v1', {
        'cracked-paving': ['dungeon-stone', 1800], 'dark-basalt': ['dungeon-stone', 1800],
        'lichen-stone': ['dungeon-stone', 1800], 'old-slab': ['dungeon-stone', 1800],
        'pale-limestone': ['stone-flags', 1800], 'burial-earth': ['forest-loam', 2400],
      }),
    },
    props: withIds('theme-pack-ruins-prop-', '-v1', {
      'stone-altar': 'stone-altar', sarcophagus: 'sarcophagus', 'candle-cluster': 'candle-cluster',
      'column-base': 'stone-pillar', 'rubble-pile': 'boulder',
    }),
  },
  volcano: {
    materials: withIds('volcanic-surfaces-v1-material-', '', {
      'wind-laid-ash': ['volcanic-ash', 3000], 'fractured-basalt': ['volcanic-ash', 3000],
      'cooled-lava-crust': ['lava-crust', 2600],
    }),
    props: { 'content-p-basalt-boulder': 'boulder' },
  },
}

async function reskin({ id, config, originalBase64, inputPngs, licenseText }) {
  const { importProject, exportProject } = await import('/src/shared/project/file.ts')
  const { projectContentHash } = await import('/src/shared/project/validate.ts')
  const { createMemoryResources } = await import('/src/shared/project/resources.ts')
  const { projectResourceHashes } = await import('/src/shared/project/source-resources.ts')
  const { sha256Bytes } = await import('/src/shared/project/binary.ts')
  const { equalOwnedJson } = await import('/src/shared/validation/json.ts')
  const { addPropAppearanceSource, addSurfaceAppearanceSource, bitmapVariant } = await import('/src/shared/appearance/graph.ts')
  const { detachChangedOutputs } = await import('/src/shared/terrain-generation/integrity.ts')
  const { newMapArtStyle } = await import('/src/shared/visual/art-style.ts')
  const { browserProjectValidation } = await import('/src/platform/browser/project-validation.ts')
  const original = await importProject(Uint8Array.fromBase64(originalBase64), browserProjectValidation)
  const project = structuredClone(original.project)
  const { document: doc, appearance: graph } = project

  const materials = new Map(Object.entries(config.materials))
  for (const material of Object.values(doc.materials)) {
    const image = config.compositionMaterials?.[material.name]
    if (image && material.id.startsWith('composition-material-')) materials.set(material.id, [image])
  }

  const replacements = new Map()
  const tileSizes = new Map()
  for (const [materialId, [image, size]] of materials) {
    const material = doc.materials[materialId]
    if (!material) throw new Error(`Missing material ${materialId}`)
    const tileSize = size ? { width: size, height: size } : undefined
    replacements.set(material.textureAssetId, { image, tileSize })
    if (tileSize) {
      material.defaultTileSizeMm = tileSize
      tileSizes.set(materialId, tileSize)
    }
  }
  for (const [propId, image] of Object.entries(config.props)) {
    const definition = doc.propDefinitions[propId]
    if (definition?.defaultAppearance.kind !== 'image') throw new Error(`Missing bitmap prop ${propId}`)
    replacements.set(definition.defaultAppearance.assetId, { image, sprite: true })
  }

  // Replaced composition bitmaps are direct paints. Keep variant proofs for
  // untouched sources, including the pale volcanic trail.
  const materialByAsset = new Map(Object.values(doc.materials).map(material => [material.textureAssetId, material]))
  const directMaterials = new Map()
  for (const [variantId, variant] of Object.entries(graph.variants)) {
    if (!replacements.has(variant.sourceAssetId) && !replacements.has(variant.outputAssetId)) continue
    const material = materialByAsset.get(variant.outputAssetId)
    if (!material || !replacements.has(variant.outputAssetId)) throw new Error(`Missing direct paint for ${variant.outputAssetId}`)
    directMaterials.set(variantId, { id: material.id, version: material.version })
    delete graph.variants[variantId]
  }

  const licenseRef = 'Sceneweave-Tabletop-Handpainted-MIT-v1'
  const origin = { kind: 'original', attribution: 'Sceneweave 手绘桌游默认素材包 v1 (MIT)', canEmbed: true }
  const licenseHash = sha256Bytes(new TextEncoder().encode(licenseText))
  const licensePath = `licenses/${licenseHash}.txt`
  project.licenses[licenseHash] = { sha256: licenseHash, text: licenseText }
  const assetBindings = new Map(project.licenseBindings.filter(binding => binding.subjectKind === 'asset').map(binding => [binding.subjectId, binding]))
  const bytes = new Map()
  const pngs = new Map()
  const spriteBounds = new Map()
  const verticalSlots = new Set(['straw-bed', 'bedroll', 'sarcophagus'])

  async function alphaBounds(png) {
    const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
    const { width, height } = bitmap
    const ctx = new OffscreenCanvas(width, height).getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = ctx.getImageData(0, 0, width, height).data
    let left = width, top = height, right = 0, bottom = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] < 32) continue
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x + 1)
        bottom = Math.max(bottom, y + 1)
      }
    }
    if (left >= right || top >= bottom) throw new Error('Empty sprite alpha bounds')
    return { width, height, left, top, right, bottom }
  }

  async function readSprite(image) {
    if (pngs.has(image)) return pngs.get(image)
    let png = Uint8Array.fromBase64(inputPngs[image])
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength)
    if (header.getUint32(16) !== 512 || header.getUint32(20) !== 512) throw new Error(`${image} must be 512 × 512`)
    // These pack sprites run east-west. Turn the embedded pixels to fit the
    // existing north-south slots while keeping the instances' physical poses.
    if (verticalSlots.has(image)) {
      const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(512, 512)
      const ctx = canvas.getContext('2d')
      ctx.translate(0, 512)
      ctx.rotate(-Math.PI / 2)
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    }
    const result = { png, hash: sha256Bytes(png) }
    pngs.set(image, result)
    return result
  }

  for (const [assetId, { image, tileSize, sprite }] of replacements) {
    const asset = doc.assets[assetId]
    const { png, hash } = await readSprite(image)
    if (sprite && asset.sha256 !== hash) {
      const old = await alphaBounds(await original.resources.read(asset.sha256))
      spriteBounds.set(assetId, { old, next: await alphaBounds(png) })
    }
    if (tileSize) asset.logicalSizeMm = tileSize
    Object.assign(asset, { sha256: hash, pixelWidth: 512, pixelHeight: 512, mimeType: 'image/png', licenseRef, origin })
    Object.assign(assetBindings.get(assetId), { licenseRef, licensePath })
    delete project.authoringSources[assetId]
    project.assets[hash] = { sha256: hash, pixelWidth: 512, pixelHeight: 512, mimeType: 'image/png', sizeBytes: png.length }
    bytes.set(hash, png)
  }

  function tuneAppearance(node, appearanceKey, boundsKey) {
    const appearance = node[appearanceKey]
    const fit = spriteBounds.get(appearance?.assetId)
    if (!fit) return
    const bounds = node[boundsKey]
    const { old, next } = fit
    const visibleWidth = bounds.width * (old.right - old.left) / old.width
    const visibleHeight = bounds.height * (old.bottom - old.top) / old.height
    const scale = Math.max(visibleWidth, visibleHeight) / Math.max(next.right - next.left, next.bottom - next.top)
    const width = Math.round(scale * next.width)
    const height = Math.round(scale * next.height)
    const centerU = rect => (rect.left + rect.right) / (2 * rect.width)
    const centerV = rect => {
      const v = (rect.top + rect.bottom) / (2 * rect.height)
      return appearance.mirrorY ? 1 - v : v
    }
    const x = Math.round(bounds.x + bounds.width * centerU(old) - width * centerU(next))
    const y = Math.round(bounds.y + bounds.height * centerV(old) - height * centerV(next))
    node[boundsKey] = { x, y, width, height }

    // Glow anchors are fractions of the sprite rectangle. Keep their local
    // light positions and all other lighting parameters through the refit.
    const preserveGlow = glow => {
      if (!glow) return
      const { u, v } = glow.anchor
      const nextV = (bounds.y + bounds.height * (appearance.mirrorY ? 1 - v : v) - y) / height
      glow.anchor = { u: (bounds.x + bounds.width * u - x) / width, v: appearance.mirrorY ? 1 - nextV : nextV }
    }
    preserveGlow(appearance.glow)
    return preserveGlow
  }

  function tunePaints(node) {
    if (!node || typeof node !== 'object') return
    if (node.materialRef && node.tileSizeMm) {
      const material = doc.materials[node.materialRef.id]
      const variant = node.tint && material && bitmapVariant(material.textureAssetId, node.tint, 1)
      const direct = directMaterials.get(variant?.id)
      if (direct) {
        node.materialRef = direct
        node.tint = null
      }
      const size = tileSizes.get(node.materialRef.id)
      if (size) node.tileSizeMm = size
    }
    for (const child of Object.values(node)) tunePaints(child)
  }

  for (const definition of Object.values(doc.propDefinitions)) tuneAppearance(definition, 'defaultAppearance', 'defaultVisualBoundsMm')
  for (const prop of Object.values(doc.props)) {
    const preserveGlow = tuneAppearance(prop, 'appearance', 'visualBoundsMm')
    for (const adjustment of graph.instanceAdjustments[prop.id] ?? []) {
      if (adjustment.kind === 'propGlow') preserveGlow?.(adjustment.value)
    }
  }
  for (const prefab of Object.values(doc.prefabDefinitions)) {
    for (const member of prefab.members) {
      const preserveGlow = tuneAppearance(member.propTemplate, 'appearance', 'visualBoundsMm')
      const template = graph.prefabAppearanceTemplates[prefab.id]?.members[member.key]
      for (const adjustment of template?.adjustments ?? []) {
        if (adjustment.kind === 'propGlow') preserveGlow?.(adjustment.value)
      }
    }
  }
  tunePaints(doc)
  tunePaints(project.extensions)

  // Source IDs hash their snapshots and parents. Remap every consumer of a
  // changed source, including prefab templates and historical parent chains.
  const { sources, presentations } = graph
  graph.sources = {}
  if (presentations) graph.presentations = {}
  const remapped = new Map()
  function remapSource(sourceId) {
    if (remapped.has(sourceId)) return remapped.get(sourceId)
    const { kind, parentSourceId, snapshot } = sources[sourceId]
    const parent = parentSourceId && remapSource(parentSourceId)
    let nextId
    if (kind === 'prop') {
      tuneAppearance(snapshot, 'appearance', 'visualBoundsMm')
      nextId = addPropAppearanceSource(graph, snapshot, parent, presentations?.[sourceId])
    } else {
      tunePaints(snapshot)
      nextId = addSurfaceAppearanceSource(graph, snapshot, parent)
    }
    remapped.set(sourceId, nextId)
    return nextId
  }
  for (const sourceId of Object.keys(sources)) remapSource(sourceId)
  for (const targets of [graph.propSources, graph.surfaceSources]) {
    for (const [targetId, sourceId] of Object.entries(targets)) targets[targetId] = remapSource(sourceId)
  }
  for (const template of Object.values(graph.prefabAppearanceTemplates)) {
    for (const member of Object.values(template.members)) member.sourceId = remapSource(member.sourceId)
  }

  doc.artStyle = doc.artStyle?.version === 2 ? { ...doc.artStyle, materialDrawing: 1, tabletopPaint: 1 } : newMapArtStyle()
  if (config.background) doc.outputBackground = { mode: 'solid', color: config.background }

  const retainedHashes = new Set(Object.values(doc.assets).map(asset => asset.sha256))
  for (const hash of Object.keys(project.assets)) if (!retainedHashes.has(hash)) delete project.assets[hash]
  const licensePaths = new Set(project.licenseBindings.map(binding => binding.licensePath))
  for (const hash of Object.keys(project.licenses)) if (!licensePaths.has(`licenses/${hash}.txt`)) delete project.licenses[hash]

  let archive, reopened = original
  if (!equalOwnedJson(project, original.project)) {
    doc.revision += 1
    detachChangedOutputs(original.project.document, doc)
    for (const hash of projectResourceHashes(project)) if (!bytes.has(hash)) bytes.set(hash, await original.resources.read(hash))
    archive = await exportProject({ project, resources: createMemoryResources(bytes) }, browserProjectValidation)
    reopened = await importProject(archive, browserProjectValidation)
  }
  const projectHash = projectContentHash(reopened.project)
  if (projectHash !== projectContentHash(project)) throw new Error('Showcase content changed on reimport')

  if (id === 'ruins') {
    const { projectScene } = await import('/src/shared/projection/projection.ts')
    const before = original.project.document
    const after = reopened.project.document
    const hiddenRooms = scene => Object.values(scene.rooms).filter(room => room.visibility === 'gm')
    const roomStructure = scene => hiddenRooms(scene).map(({ floorStyle, ...room }) => room)
    if (!equalOwnedJson(roomStructure(before), roomStructure(after)) || !equalOwnedJson(before.openings, after.openings)
      || !equalOwnedJson(before.notes, after.notes) || !equalOwnedJson(before.regions, after.regions)) throw new Error('Ruins privacy data changed')

    const openings = view => view.walls.flatMap(wall => wall.openings)
    const segment = ({ start, end }) => [start, end].sort((a, b) => a.x - b.x || a.y - b.y)
    for (const floorId of Object.keys(after.floors)) {
      for (const spatial of [false, true]) {
        const options = { floorId, spatial }
        const previous = projectScene(before, 'player', original.project.appearance, options)
        const player = projectScene(after, 'player', reopened.project.appearance, options)
        const gm = projectScene(after, 'gm', reopened.project.appearance, options)
        const secretSegments = openings(gm).filter(opening => opening.secret && !after.openings[opening.id].revealed).map(segment)
        if (!equalOwnedJson(previous.masks, player.masks) || !equalOwnedJson(previous.maskPublicRooms, player.maskPublicRooms)
          || !equalOwnedJson(openings(previous), openings(player))
          || player.rooms.some(room => after.rooms[room.id]?.visibility === 'gm')
          || player.notes.some(note => after.notes[note.id]?.visibility === 'gm')
          || openings(player).some(opening => secretSegments.some(secret => equalOwnedJson(segment(opening), secret)))) {
          throw new Error('Ruins player projection exposed private content or changed the masks')
        }
      }
    }
  }
  return { archive: archive?.toBase64(), projectHash, materials: materials.size, props: Object.keys(config.props).length }
}

const originalContent = await readFile(contentPath, 'utf8')
const content = JSON.parse(originalContent)
const licenseText = await readFile(join(packDir, 'LICENSE.txt'), 'utf8')
const tooling = await startHarnessTooling(root, true)
let browser
try {
  const requestedChannel = process.env.SCENEWEAVE_BROWSER_CHANNEL
  const channels = requestedChannel ? [requestedChannel] : ['chrome', 'msedge', undefined]
  for (const channel of channels) {
    try {
      browser = await chromium.launch({ channel, headless: true })
      break
    } catch (error) {
      if (channel === channels.at(-1)) throw error
    }
  }
  const { context, errors } = await openHarnessContext(browser, tooling.origin)
  const page = await context.newPage()
  await page.goto(tooling.url)
  const results = []
  for (const [id, config] of Object.entries(showcases)) {
    const path = join(projectDir, `${id}.sceneweave`)
    const original = await readFile(path)
    const images = new Set([...Object.values(config.materials).map(([image]) => image),
      ...Object.values(config.compositionMaterials ?? {}), ...Object.values(config.props)])
    const inputPngs = Object.fromEntries(await Promise.all([...images].map(async image =>
      [image, (await readFile(join(packDir, `${image}.png`))).toString('base64')],
    )))
    const result = await page.evaluate(reskin, { id, config, originalBase64: original.toString('base64'), inputPngs, licenseText })
    results.push({ id, path, original, ...result })
    console.log(`${id} validated ${result.materials} material and ${result.props} prop mappings`)
  }
  if (errors.length) throw new Error(errors.join('\n'))

  // Validate all candidates before writing any. Recheck the inputs in case
  // another author changed a showcase while the browser was validating.
  if (await readFile(contentPath, 'utf8') !== originalContent
    || (await Promise.all(results.map(async row => (await readFile(row.path)).equals(row.original)))).includes(false)) {
    throw new Error('Homepage showcase inputs changed during the refresh')
  }
  for (const { id, path, original, archive, projectHash } of results) {
    const output = archive ? Buffer.from(archive, 'base64') : original
    if (archive) await writeFile(path, output)
    content[id].projectHash = projectHash
    console.log(`${id} ${output.length} bytes ${createHash('sha256').update(output).digest('hex')}`)
  }
  const updatedContent = JSON.stringify(content, null, 2) + '\n'
  if (updatedContent !== originalContent) await writeFile(contentPath, updatedContent)
} finally {
  try { await browser?.close() } finally { await tooling.close() }
}
