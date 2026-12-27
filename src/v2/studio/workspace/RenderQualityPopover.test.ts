import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { resolveRenderFeatures, type RenderProfilePreference } from '@sceneweave/core'
import { describe, expect, it } from 'vitest'
import {
  customizeQuality, exitClayQuality, RenderQualityPopover, restoreQualityDefaults, selectQualityPreset, toggleQualityMotion,
} from './RenderQualityPopover.js'

const high: RenderProfilePreference = { preset: 'high', adaptiveFallback: true, overrides: { motion: 'reduced' } }
const render = (profile: RenderProfilePreference, variant: 'rail' | 'settings') =>
  renderToStaticMarkup(createElement(RenderQualityPopover, { profile, variant, onChange() {} }))

describe('render quality controls', () => {
  it('opens only the settings quality panel by default and scopes the rail accessible names', () => {
    const rail = render(high, 'rail')
    const settings = render(high, 'settings')
    expect(rail).toMatch(/class="sw-render-quality-panel" id="[^"]+" hidden=""/)
    expect(settings).not.toMatch(/class="sw-render-quality-panel" id="[^"]+" hidden=""/)
    for (const label of ['3D 画质档位', '流畅模式', '高画质', '自动稳帧', '自定义开关']) {
      expect(settings).toContain(`aria-label="${label}"`)
      expect(rail).toContain(`aria-label="视口${label}"`)
      expect(rail).not.toContain(`aria-label="${label}"`)
    }
    expect(settings).toContain('<details class="sw-render-quality-custom">')
    expect(settings).toContain('仅影响本设备显示，不改动地图存档与导出。')
    expect(rail).toContain('仅影响本设备显示，不改动地图存档与导出。')
    for (const field of ['动态', '阴影', '局部光', '水体光学', '空间介质', '屋瓦', '草地', '树木远景', '水下装饰', '岩体细节', '分辨率上限']) {
      expect(rail).toContain(`<span>${field}</span>`)
      expect(rail).not.toContain(`<span>视口${field}</span>`)
      expect(rail).toContain(`aria-label="视口${field}"`)
    }
    expect(rail).toContain('<legend>后处理</legend>')
    expect(rail).toContain('<legend>细节与分辨率</legend>')
    expect(rail).not.toContain('<legend>视口后处理</legend>')
    for (const label of ['环境光遮蔽', '体积光雾', '辉光', '景深', '调色']) {
      expect(settings).toContain(`aria-label="${label}"`)
    }
    expect(settings).toContain('option value="refraction"')
    expect(settings).toContain('option value="0.75"')
    expect(settings).toContain('option value="1.5"')
  })

  it('restores the non-clay profile after customizing or restoring clay defaults', () => {
    const clay = selectQualityPreset(high, 'clay')
    const altered = customizeQuality(clay, { ...resolveRenderFeatures(clay), shadows: 'off' })
    expect(resolveRenderFeatures(altered).shadows).toBe('off')
    expect(selectQualityPreset(altered, 'high')).toBe(high)
    const clayDefault = restoreQualityDefaults(altered)
    expect(selectQualityPreset(clayDefault, 'high')).toBe(high)
    expect(exitClayQuality(clayDefault)).toBe(high)
    expect(render(altered, 'settings')).toContain('退出白模')
    expect(render(altered, 'settings')).not.toContain('水体光学')
  })

  it('can exit a persisted clay profile with no current session history', () => {
    const clay = { preset: 'clay', overrides: { shadows: 'off' } } as const
    expect(render(clay, 'settings')).toContain('退出白模')
    expect(exitClayQuality(clay)).toEqual({ preset: 'balanced', adaptiveFallback: false })
  })

  it('resumes the last motion level while keeping unrelated overrides', () => {
    const paused = toggleQualityMotion(high)
    expect(resolveRenderFeatures(paused).motion).toBe('off')
    const updated = customizeQuality(paused, { ...resolveRenderFeatures(paused), worldMedium: 'simple' })
    expect(toggleQualityMotion(updated)).toEqual({
      preset: 'high', adaptiveFallback: true, overrides: { motion: 'reduced', worldMedium: 'simple' },
    })
    expect(restoreQualityDefaults(updated)).toEqual({ preset: 'high', adaptiveFallback: false })
  })
})
