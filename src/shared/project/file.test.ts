import { unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { emptyProject } from '../../../tests/helpers/current-project-fixtures.js'
import type { CompleteValidationOptions } from '../ports/resources.js'
import { encodeUtf8 } from '../validation/json.js'
import { defaultSceneArtStyle, newMapArtStyle } from '../visual/art-style.js'
import { decodeUtf8 } from './binary.js'
import { exportProject, importProject, readProjectManifest } from './file.js'

const unexpectedImage = () => { throw new Error('This project fixture has no images.') }
const validation: CompleteValidationOptions = { images: { decode: unexpectedImage, transform: unexpectedImage, encodePng: unexpectedImage } }

test('keeps the baseline reader header for a theme without tabletop paint', async () => {
  const input = emptyProject()
  input.project.document.artStyle = defaultSceneArtStyle()
  const bytes = await exportProject(input, validation)
  const manifest = JSON.parse(decodeUtf8(unzipSync(bytes)['manifest.json']))
  expect(manifest).not.toHaveProperty('minReaderVersion')
  expect((await importProject(bytes, validation)).project).toEqual(input.project)
})

test('round-trips tabletop paint with reader v14 and rejects a lower declaration', async () => {
  const input = emptyProject()
  input.project.document.artStyle = newMapArtStyle()
  const bytes = await exportProject(input, validation)
  const files: Record<string, Uint8Array> = unzipSync(bytes)
  const manifest = readProjectManifest(JSON.parse(decodeUtf8(files['manifest.json'])))
  expect(manifest.minReaderVersion).toBe(14)
  expect((await importProject(bytes, validation)).project).toEqual(input.project)

  files['manifest.json'] = encodeUtf8(JSON.stringify({ ...manifest, minReaderVersion: 13 }))
  await expect(importProject(zipSync(files, { level: 0 }), validation)).rejects.toThrow(/最低读取协议 v14/)
})
