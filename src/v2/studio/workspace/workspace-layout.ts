import type { Audience, EnvironmentV2, TimeOfDay, WeatherKind } from '@sceneweave/core'
import { daylightTime } from '@sceneweave/terrain'
import type { StudioPanelTab } from '../studio-types.js'
import type { WorkspaceCategory } from './tool-registry.js'

export type WorkspaceLayout = 'canvas' | 'professional'
export const WORKSPACE_LAYOUT_KEY = 'sceneweave.v2.workspace-layout'

export function readWorkspaceLayout(): WorkspaceLayout {
  try {
    return window.localStorage.getItem(WORKSPACE_LAYOUT_KEY) === 'professional' ? 'professional' : 'canvas'
  } catch {
    return 'canvas'
  }
}

export function saveWorkspaceLayout(layout: WorkspaceLayout): void {
  try {
    window.localStorage.setItem(WORKSPACE_LAYOUT_KEY, layout)
  } catch { /* Keep the in-memory layout when browser storage is unavailable. */ }
}

export interface LeftPanelInput {
  layout: WorkspaceLayout
  category: WorkspaceCategory
  tab: StudioPanelTab
  viewsOpen: boolean
  practicing: boolean
  pinnedByUser: boolean
}

/** Apply on tool/layout changes only. A manual collapse lasts until the next such change. */
export function shouldAutoOpenLeftPanel({
  layout, category, tab, viewsOpen, practicing, pinnedByUser,
}: LeftPanelInput): boolean {
  return layout === 'professional' || pinnedByUser || viewsOpen || practicing || tab !== 'inspect'
    || category === 'houses' || category === 'items'
}

const periods: Record<TimeOfDay, string> = { dawn: '清晨', noon: '正午', dusk: '暖暮', night: '夜色' }
const weather: Record<WeatherKind, string> = { clear: '晴', rain: '细雨', snow: '飘雪', fog: '雾' }

export function atmospherePeriod(env: EnvironmentV2, clockMinute: number): TimeOfDay {
  // Match mapClock's nearest lighting stop, including midnight and the legacy -1 bypass.
  const { from, to, t } = daylightTime(env, clockMinute)
  return t < 0.5 ? from : to
}

export function formatAtmosphereSummary(env: EnvironmentV2, clockMinute = -1): string {
  return periods[atmospherePeriod(env, clockMinute)] + ' · ' + weather[env.weather]
}

export interface ContextBarInput {
  audience: Audience
  activeDraft?: boolean
  previewingGeneration?: boolean
  drawingParams?: boolean
  selectionQuick?: boolean
}

export type ContextBarMode = 'player' | 'activeDraft' | 'previewingGeneration' | 'drawingParams' | 'selectionQuick' | 'emptyHint'

export function resolveContextBarMode(input: ContextBarInput): ContextBarMode {
  if (input.audience === 'player') return 'player'
  if (input.activeDraft) return 'activeDraft'
  if (input.previewingGeneration) return 'previewingGeneration'
  if (input.drawingParams) return 'drawingParams'
  if (input.selectionQuick) return 'selectionQuick'
  return 'emptyHint'
}
