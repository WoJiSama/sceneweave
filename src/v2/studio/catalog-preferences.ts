import { useEffect, useState } from 'react'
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

/** Only public catalog IDs belong in browser preferences, never placed entities or private map data. */
export function useCatalogList(list: List) {
  const key = 'sceneweave.catalog.' + list
  const [items, setItems] = useState<string[]>(() => {
    try { return readCatalogList(list, JSON.parse(localStorage.getItem(key) ?? 'null')) }
    catch { return [] }
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(items)) } catch { /* Keep the list in memory. */ }
  }, [items, key])
  return [items, setItems] as const
}
