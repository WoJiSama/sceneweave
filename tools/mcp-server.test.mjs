import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'

const server = fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))
const project = '码头.sceneweave2.zip'
const file = '场景.sceneweave2.zip'
const call = (id, tool, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: `sceneweave_${tool}`, arguments: args } })
const patch = (...operations) => ({ mode: 'patch', summary: '追加密室', operations })
const content = reply => {
  assert.ok(!reply.error && !reply.result.isError, JSON.stringify(reply))
  return JSON.parse(reply.result.content[0].text)
}

async function exchange(root, messages, framed, t) {
  const child = spawn(process.execPath, [server, '--workspace', root], { stdio: 'pipe', windowsHide: true })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const out = [], err = []
  child.stdout.on('data', chunk => out.push(chunk))
  child.stderr.on('data', chunk => err.push(chunk))
  const closed = once(child, 'close')
  const input = Buffer.concat(messages.map(message => {
    const body = Buffer.from(JSON.stringify(message))
    return framed ? Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]) : Buffer.concat([body, Buffer.from('\n')])
  }))
  const split = input.indexOf(Buffer.from('码')) + 1
  child.stdin.write(input.subarray(0, split))
  child.stdin.end(input.subarray(split))
  const [code] = await closed
  assert.equal(code, 0, Buffer.concat(err).toString().slice(-3000))
  let bytes = Buffer.concat(out)
  if (!framed) return bytes.toString().trimEnd().split('\n').map(line => JSON.parse(line))
  const replies = []
  while (bytes.length) {
    const end = bytes.indexOf('\r\n\r\n')
    assert.ok(end > 0)
    const header = /^Content-Length: (\d+)$/.exec(bytes.subarray(0, end).toString())
    assert.ok(header)
    const next = end + 4 + Number(header[1])
    replies.push(JSON.parse(bytes.subarray(end + 4, next)))
    bytes = bytes.subarray(next)
  }
  return replies
}

for (const framed of [false, true]) {
  test(`project lifecycle, privacy and containment over ${framed ? 'Content-Length' : 'newline-delimited JSON'}`, { timeout: 30000 }, async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'sceneweave-mcp-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const root = path.join(directory, 'workspace')
    const outside = path.join(directory, 'outside')
    await mkdir(root)
    await mkdir(outside)
    await symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    const protectedFile = path.join(outside, 'target.sceneweave2.zip')
    await writeFile(protectedFile, 'untouched')
    const polygonMm = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }]
    const plan = patch({ type: 'addRoom', polygonMm, name: 'VAULT', visibility: 'gm' },
      { type: 'addOpening', wallId: '@wall:1:1', kind: 'door', centerOffsetMm: 1800, secret: true },
      { type: 'addProp', name: 'RELIC', positionMm: { x: 1000, y: 800 }, category: 'sarcophagus' },
      { type: 'addPrivacyMask', polygonMm }, { type: 'addNote', text: 'PASSWORD', positionMm: polygonMm[0] })
    const replies = await exchange(root, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'ping' },
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      call(4, 'create_project', { file: project, theme: 'cyberpunk' }),
      call(5, 'apply_ai_plan', { file: project, outputFile: file, plan }),
      call(6, 'inspect_project', { file }),
      call(7, 'export_formats', { file, audience: 'player', formats: ['echois', 'scene3d'], outputBase: 'player' }),
      call(8, 'export_formats', { file, audience: 'gm', formats: ['echois'], outputBase: 'gm' }),
      call(9, 'create_project', { file: '../escape.zip' }),
      call(10, 'apply_ai_plan', { file, plan, outputFile: 'linked/target.sceneweave2.zip' }),
      call(11, 'inspect_project', { file: 'linked/target.sceneweave2.zip' }),
      call(12, 'apply_ai_plan', { file, plan: patch({ type: 'setName', name: 'LOST' }, { type: 'deleteRoom', roomId: 'missing' }) }),
      call(13, 'inspect_project', { file }), call(14, 'inspect_project', { file: project }),
      call(15, 'export_formats', { file, outputBase: 'linked/escape' }),
      call(16, 'inspect_project', { file: protectedFile }),
      call(17, 'apply_ai_plan', { file, plan: patch({ type: 'setName', name: 'Saved' }) }), call(18, 'inspect_project', { file }),
    ], framed, t)
    assert.deepEqual(replies.map(r => r.id), Array.from({ length: 18 }, (_, i) => i + 1))
    const byId = new Map(replies.map(r => [r.id, r]))
    assert.equal(byId.get(1).result.protocolVersion, '2025-06-18')
    assert.deepEqual(byId.get(2).result, {})
    assert.deepEqual(byId.get(3).result.tools.map(tool => tool.name).sort(), ['apply_ai_plan', 'create_project', 'export_formats', 'generate_scene', 'inspect_project'].map(name => `sceneweave_${name}`))
    assert.deepEqual(content(byId.get(4)), { file: project })
    assert.equal(content(byId.get(5)).appliedCount, 5)
    const inspected = content(byId.get(6))
    assert.deepEqual(inspected.counts, { rooms: 1, props: 1, assets: 0 })
    assert.equal(inspected.summary.rooms[0].name, 'VAULT')
    assert.equal(inspected.summary.packId, 'cyberpunk-industrial')
    assert.deepEqual(content(byId.get(7)).files, ['player.echois.json', 'player.scene3d.json'])
    assert.deepEqual(content(byId.get(8)).files, ['gm.echois.json'])
    for (const id of [9, 10, 11, 15, 16]) {
      assert.equal(byId.get(id).result.isError, true)
      assert.match(byId.get(id).result.content[0].text, /workspace/i)
    }
    assert.deepEqual(await readdir(outside), ['target.sceneweave2.zip'])
    assert.equal(await readFile(protectedFile, 'utf8'), 'untouched')
    assert.equal(byId.get(12).result.isError, true)
    assert.equal(JSON.parse(byId.get(12).result.content[0].text).appliedCount, 0)
    assert.deepEqual(content(byId.get(13)), inspected)
    assert.equal(content(byId.get(14)).counts.rooms, 0)
    assert.equal(content(byId.get(17)).ok, true)
    assert.equal(content(byId.get(18)).summary.name, 'Saved')
    const readJson = async name => JSON.parse(await readFile(path.join(root, name), 'utf8'))
    const gm = await readJson('gm.echois.json')
    assert.ok(gm.structures.some(s => s.t === 'room'))
    assert.equal(gm.customProps[0].t, 'sarcophagus')
    const player = await readJson('player.echois.json')
    assert.deepEqual(player.structures, [])
    assert.deepEqual(player.customProps, [])
    const bundle = await readJson('player.scene3d.json')
    for (const key of ['rooms', 'walls', 'buildings', 'props']) assert.deepEqual(bundle[key], [])
    assert.doesNotMatch(JSON.stringify([bundle, player]), /VAULT|RELIC|PASSWORD|sarcophagus/)
  })
}

test('generate a dungeon archive and export its public rooms and props', { timeout: 30000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sceneweave-dungeon-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const outputFile = 'dungeon.sceneweave2.zip'
  const options = { outputFile, archetype: 'dungeon', packId: 'cyberpunk-industrial', size: 'small', seed: 42,
    name: 'Depot', includeSecretRoom: true }
  const [generated, duplicate, escaped, inspected, exported] = await exchange(root, [
    call(1, 'generate_scene', options),
    call(2, 'generate_scene', { ...options, includeSecretRoom: false }),
    call(3, 'generate_scene', { ...options, outputFile: `../${outputFile}` }),
    call(4, 'inspect_project', { file: outputFile }),
    call(5, 'export_formats', { file: outputFile, audience: 'player' }),
  ], false, t)
  assert.equal(duplicate.result.isError, true)
  assert.equal(escaped.result.isError, true)
  assert.match(escaped.result.content[0].text, /workspace/i)
  const { summary } = content(inspected)
  assert.equal(summary.name, options.name)
  assert.equal(summary.packId, options.packId)
  const hiddenRooms = summary.rooms.filter(room => room.visibility === 'gm')
  assert.equal(hiddenRooms.length, 1)
  assert.deepEqual(content(generated), { outputFile, stats: { rooms: summary.rooms.length, walls: summary.walls.length,
    props: summary.props.length, lights: summary.lights.length, secretRooms: 1 } })

  const { files } = content(exported)
  assert.deepEqual(files, ['dungeon.player.scene3d.json', 'dungeon.player.echois.json'])
  const [scene, echois] = await Promise.all(files.map(async file => JSON.parse(await readFile(path.join(root, file), 'utf8'))))
  assert.ok(scene.privacyMasks.length > 0)
  for (const key of ['rooms', 'props', 'lights']) {
    const publicIds = summary[key].filter(entity => entity.visibility !== 'gm').map(entity => entity.id)
    assert.ok(publicIds.length > 0 && publicIds.length < summary[key].length)
    assert.deepEqual(scene[key].map(entity => entity.id).sort(), publicIds.sort())
  }
  assert.ok(summary.walls.some(wall => wall.openings.some(opening => opening.secret)))
  const publicDoors = summary.walls.flatMap(wall => wall.openings).filter(opening => !opening.secret)
  assert.equal(scene.walls.flatMap(wall => wall.openings).length, publicDoors.length)
  const playerText = JSON.stringify([scene, echois])
  for (const value of [hiddenRooms[0].id, hiddenRooms[0].name, ...summary.notes.map(note => note.text)]) {
    assert.ok(!playerText.includes(JSON.stringify(value)))
  }
  assert.equal(echois.structures.filter(structure => structure.t === 'room').length, scene.rooms.length)
  assert.deepEqual(echois.customProps.map(prop => prop.t), scene.props.map(prop => prop.category))
})

test('save blank map defaults and generated weather overrides in the project archives', { timeout: 30000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sceneweave-weather-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const outdoor = '草甸.sceneweave2.zip'
  const indoor = 'indoor.sceneweave2.zip'
  const industrial = 'industrial.sceneweave2.zip'
  const stream = 'stream.sceneweave2.zip'
  const clear = 'clear-stream.sceneweave2.zip'
  const invalid = 'invalid.sceneweave2.zip'
  const options = { archetype: 'wilderness', size: 'medium', seed: 42 }
  const [listed, outdoorCreated, indoorCreated, industrialCreated, generated, overridden, rejected] = await exchange(root, [
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    call(2, 'create_project', { file: outdoor, theme: 'outdoor', widthMm: 18000, heightMm: 13000 }),
    call(3, 'create_project', { file: indoor }),
    call(4, 'create_project', { file: industrial, theme: 'cyberpunk' }),
    call(5, 'generate_scene', { ...options, outputFile: stream }),
    call(6, 'generate_scene', { ...options, outputFile: clear, weather: 'clear' }),
    call(7, 'generate_scene', { ...options, outputFile: invalid, weather: 'wind' }),
  ], false, t)
  const { inputSchema } = listed.result.tools.find(tool => tool.name === 'sceneweave_generate_scene')
  assert.deepEqual(inputSchema.properties.weather.enum, ['clear', 'rain', 'snow', 'fog'])
  assert.ok(!inputSchema.required.includes('weather'))
  assert.deepEqual(content(outdoorCreated), { file: outdoor })
  assert.deepEqual(content(indoorCreated), { file: indoor })
  assert.deepEqual(content(industrialCreated), { file: industrial })
  assert.equal(content(generated).outputFile, stream)
  assert.equal(content(overridden).outputFile, clear)
  assert.equal(rejected.result.isError, true)
  await assert.rejects(readFile(path.join(root, invalid)), { code: 'ENOENT' })

  const docs = await Promise.all([outdoor, indoor, industrial, stream, clear].map(async name => {
    const archive = unzipSync(await readFile(path.join(root, name)))
    return JSON.parse(strFromU8(archive['world.json']))
  }))
  const [meadow, room, deck, foggyCamp, clearCamp] = docs
  assert.deepEqual(meadow.floors[0].boundsMm, { x: 0, y: 0, width: 18000, height: 13000 })
  assert.deepEqual(meadow.rooms, [])
  assert.equal(meadow.floors[0].nature.enabled, true)
  assert.equal(meadow.floors[0].nature.biome, 'meadow')
  assert.equal(meadow.floors[0].nature.season, 'summer')
  assert.ok(meadow.floors[0].nature.grass.windStrength > 0)
  assert.equal(meadow.floors[0].heightfield, undefined)
  assert.equal(meadow.environment.weather, 'clear')
  assert.equal(room.terrainAreas[0].material, 'wood-floor')
  assert.equal(deck.terrainAreas[0].material, 'basalt-floor')
  assert.equal(room.floors[0].nature, undefined)
  assert.equal(deck.floors[0].nature, undefined)
  assert.equal(foggyCamp.environment.weather, 'fog')
  assert.equal(foggyCamp.environment.stageMode, 'landscape')
  assert.equal(foggyCamp.floors[0].nature.seed, options.seed)
  assert.ok(foggyCamp.floors[0].heightfield.rleMm.length > 2)
  assert.ok(foggyCamp.terrainAreas.find(area => area.kind === 'water').fluid.speedMmPerSec > 0)
  assert.deepEqual(clearCamp, { ...foggyCamp, environment: { ...foggyCamp.environment, weather: 'clear' } })
})
