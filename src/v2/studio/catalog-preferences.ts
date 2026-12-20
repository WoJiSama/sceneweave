import { useSyncExternalStore } from 'react'
import { HOUSE_CATALOG_SIZE } from '@sceneweave/generators'
import { PROP_CATALOG, PROP_MODULE_PRESETS } from './prop-catalog.js'
import type { PropCatalogItem } from './studio-types.js'

export const propCatalogKey = (item: PropCatalogItem) => item.moduleKind ? 'module-' + item.moduleKind : item.category
const categories = new Set<string>([...PROP_CATALOG, ...PROP_MODULE_PRESETS].map(propCatalogKey))
type List = 'recentHouses' | 'favoriteHouses' | 'recentProps' | 'favoriteProps'

export function houseId(value: string): string | undefined {
  const number = Number(value)
  return /^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0 && number <= HOUSE_CATALOG_SIZE
    ? String(number) : undefined
}

export function readCatalogList(list: List, data: unknown): string[] {
  if (!Array.isArray(data)) return []
  const ids = new Set<string>()
  const houses = list === 'recentHouses' || list === 'favoriteHouses'
  for (const key of data) {
    if (typeof key !== 'string') continue
    const id = houses ? houseId(key) : categories.has(key) ? key : undefined
    if (id) ids.add(id)
    if ((list === 'recentHouses' && ids.size === 8) || (list === 'recentProps' && ids.size === 24)) break
  }
  return [...ids]
}

/** Only catalog IDs belong in browser preferences, never placed entities or private map data. */
const ASSET_FAVORITES_KEY = 'sceneweave.asset-favorites.v2'
const ASSET_RECENT_KEY = 'sceneweave.asset-recent.v2'
const MAX_RECENT_ASSETS = 40

export function propAssetCatalogId(key: string): string {
  return key.startsWith('module-') ? `procedural:module:${key.slice(7)}` : `procedural:prop:${key}`
}

export const houseAssetCatalogId = (id: string) => `procedural:building:${id}`

export function propKeysFromAssetCatalogIds(ids: Iterable<string>): string[] {
  return readCatalogList('favoriteProps', Array.from(ids, id =>
    id.startsWith('procedural:prop:') ? id.slice(16) :
      id.startsWith('procedural:module:') ? `module-${id.slice(18)}` : null))
}

export function houseKeysFromAssetCatalogIds(ids: Iterable<string>): string[] {
  return readCatalogList('favoriteHouses', Array.from(ids, id => id.startsWith('procedural:building:') ? id.slice(20) : null))
}

function readBrowserList(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') }
  catch { return null }
}

function writeBrowserList(key: string, values: Iterable<string>): void {
  try { localStorage.setItem(key, JSON.stringify([...values])) }
  catch { /* Keep the list in memory. */ }
}

function assetIds(data: unknown): string[] {
  return Array.isArray(data) ? data.filter((id): id is string => typeof id === 'string'
    && id.length <= 400 && /^(cc0|builtin-glb|procedural|personal):[^\s]+$/.test(id)) : []
}

function legacyAssetIds(props: 'recentProps' | 'favoriteProps', houses: 'recentHouses' | 'favoriteHouses') {
  return [
    ...readCatalogList(props, readBrowserList(`sceneweave.catalog.${props}`)).map(propAssetCatalogId),
    ...readCatalogList(houses, readBrowserList(`sceneweave.catalog.${houses}`)).map(houseAssetCatalogId),
  ]
}

function readFavorites(): ReadonlySet<string> {
  return new Set([
    ...assetIds(readBrowserList(ASSET_FAVORITES_KEY)),
    ...legacyAssetIds('favoriteProps', 'favoriteHouses'),
  ])
}

function readRecent(): readonly string[] {
  const saved = readBrowserList(ASSET_RECENT_KEY)
  const ids = Array.isArray(saved) ? assetIds(saved) : legacyAssetIds('recentProps', 'recentHouses')
  return [...new Set(ids)].slice(0, MAX_RECENT_ASSETS)
}

let favorites: ReadonlySet<string> | undefined
let recentAssets: readonly string[] | undefined
const catalogListeners = new Set<() => void>()

function notifyCatalogListeners() {
  for (const listener of catalogListeners) listener()
}

function refreshCatalogPreferences(event: StorageEvent) {
  if (event.key && event.key !== ASSET_FAVORITES_KEY && event.key !== ASSET_RECENT_KEY && !event.key.startsWith('sceneweave.catalog.')) return
  favorites = readFavorites()
  recentAssets = readRecent()
  notifyCatalogListeners()
}

function subscribeCatalogPreferences(listener: () => void) {
  if (!catalogListeners.size) window.addEventListener('storage', refreshCatalogPreferences)
  catalogListeners.add(listener)
  return () => {
    catalogListeners.delete(listener)
    if (!catalogListeners.size) window.removeEventListener('storage', refreshCatalogPreferences)
  }
}

function readFavoriteSnapshot() {
  return favorites ??= readFavorites()
}

function readRecentSnapshot() {
  return recentAssets ??= readRecent()
}

export function useAssetCatalogFavorites() {
  return useSyncExternalStore(subscribeCatalogPreferences, readFavoriteSnapshot, readFavoriteSnapshot)
}

export function useRecentAssetCatalogIds() {
  return useSyncExternalStore(subscribeCatalogPreferences, readRecentSnapshot, readRecentSnapshot)
}

function saveAssetFavorites(ids: ReadonlySet<string>) {
  favorites = ids
  writeBrowserList(ASSET_FAVORITES_KEY, ids)
  writeBrowserList('sceneweave.catalog.favoriteProps', propKeysFromAssetCatalogIds(ids))
  writeBrowserList('sceneweave.catalog.favoriteHouses', houseKeysFromAssetCatalogIds(ids))
  notifyCatalogListeners()
}

export function toggleAssetCatalogFavorite(id: string) {
  const next = new Set(readFavoriteSnapshot())
  if (next.has(id)) next.delete(id)
  else next.add(id)
  saveAssetFavorites(next)
}

export function setHouseAssetCatalogFavorites(ids: readonly string[]) {
  const favorites = readFavoriteSnapshot()
  const other = [...favorites].filter(id => !id.startsWith('procedural:building:'))
  saveAssetFavorites(new Set([...ids.map(houseAssetCatalogId), ...other]))
}

export function recordAssetCatalogUse(id: string) {
  recentAssets = [id, ...readRecentSnapshot().filter(item => item !== id)].slice(0, MAX_RECENT_ASSETS)
  writeBrowserList(ASSET_RECENT_KEY, recentAssets)
  notifyCatalogListeners()
}
