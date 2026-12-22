import type { WorldViewV2 } from '@sceneweave/core'
import { strToU8, zipSync } from 'fflate'
import type { Object3D } from 'three'
import { compileWorldKitZoneBundle, type WorldKitZoneCompiled } from './zone-pack.js'

const modelLimit = 32 * 1024 * 1024

export interface WorldKitPackOptions {
  /** Both optional inputs must come from this same audience-filtered view in Sceneweave world metres. */
  staticGlbBytes?: Uint8Array
  rootObject?: Object3D
}

/** With no mesh, the same playable zone uses its built-in ground and collision guide. */
export async function exportWorldKitPackZip(view: WorldViewV2, options: WorldKitPackOptions = {}): Promise<{
  filename: string; bytes: Uint8Array; compiled: WorldKitZoneCompiled; warnings: string[]
}> {
  const compiled = compileWorldKitZoneBundle(view)
  const warnings = [...compiled.lintReport.warnings]
  const entries: Record<string, Uint8Array> = {
    'echois-pack.html': strToU8(compiled.echoisPackHtml), 'zone-pack.js': strToU8(compiled.zonePackJs),
    'starter-room.html': strToU8(compiled.starterRoomHtml), 'echois.json': strToU8(compiled.echoisJson),
    'README.md': strToU8(compiled.readmeMd),
  }
  if (compiled.directorScriptJson) entries['director-script.json'] = strToU8(compiled.directorScriptJson)
  let glb = options.staticGlbBytes
  if (glb === undefined && options.rootObject) {
    const { exportThreeGroupToGlb: exportSceneToGlb } = await import('@sceneweave/exporters/glb')
    glb = await exportSceneToGlb(options.rootObject, { playerMasks: view.audience === 'player' ? view.privacyVolumes : undefined })
  }
  if (glb?.byteLength) {
    if (glb.byteLength > modelLimit) throw new RangeError('静态 GLB 超过回声岛单模型 32 MiB 上限。')
    entries[compiled.staticGlbAssetName] = glb
  } else warnings.push('未附静态 GLB。房间将显示地面与碰撞轮廓，上传 ' + compiled.staticGlbAssetName + ' 后即可显示完整场景。')
  for (const { assetId, filename } of compiled.clipAssets) {
    const url = view.assets[assetId].dataUrl!
    const payload = url.slice(url.indexOf(',') + 1)
    if (payload.length > 4 * Math.ceil(modelLimit / 3)) throw new RangeError(filename + ' 超过 32 MiB 上限。')
    const binary = atob(payload)
    if (binary.length > modelLimit || binary.length < 12 || binary.slice(0, 4) !== 'glTF') throw new Error(filename + ' 的 GLB 数据无效。')
    entries[filename] = Uint8Array.from(binary, c => c.charCodeAt(0))
  }
  return { filename: compiled.slug + '.worldkit-pack.zip', bytes: zipSync(entries), compiled, warnings }
}
