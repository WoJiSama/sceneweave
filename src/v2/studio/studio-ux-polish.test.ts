import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createBlankWorld } from '@sceneweave/core'
import { DistrictActions } from './workspace/DistrictInlineBar.js'
import { RenderQualityPopover } from './workspace/RenderQualityPopover.js'
import {
  parsePreviewLookOverride,
  resolveDistrictCategoryAction,
  resolveEffectiveLookPreview,
  withPreviewLook,
} from './StudioWorkspace.js'

const noop = () => {}

describe('studio UX polish regressions', () => {
  it('enters draw district immediately when category 5 is chosen without a selected district', () => {
    expect(resolveDistrictCategoryAction(false, false)).toBe('draw')
    expect(resolveDistrictCategoryAction(false, true)).toBe('keep-drawing')
    expect(resolveDistrictCategoryAction(true, false)).toBe('edit')
    expect(resolveDistrictCategoryAction(true, true)).toBe('edit')
  })

  it('presents draw district as the calm first action and leaves elastic insert neutral', () => {
    const html = renderToStaticMarkup(createElement(DistrictActions, { onIntent: noop, onInsert: noop }))
    expect(html).toContain('class="sw-ws-district-primary"')
    expect(html).toContain('data-district-action="draw">画分区</button>')
    expect(html).toContain('data-district-action="insert">弹性插块</button>')
    expect(html).not.toContain('sw-ws-district-launch')
  })

  it('keeps lookStyle previews non-destructive in showcase preview mode', () => {
    const doc = createBlankWorld()
    const baseLook = doc.environment.lookStyle
    const urlLook = parsePreviewLookOverride('?look=monumental')

    expect(resolveEffectiveLookPreview('preview', 'miniature', urlLook)).toBe('miniature')
    expect(resolveEffectiveLookPreview('preview', undefined, urlLook)).toBe('monumental')
    expect(resolveEffectiveLookPreview('saved', 'miniature', urlLook)).toBe('monumental')
    expect(resolveEffectiveLookPreview('saved', 'miniature', undefined)).toBeUndefined()
    expect(resolveEffectiveLookPreview('temporary', 'monumental', undefined)).toBeUndefined()

    const previewed = withPreviewLook(doc, resolveEffectiveLookPreview('preview', 'monumental'))
    expect(previewed.environment.lookStyle).toBe('monumental')
    expect(doc.environment.lookStyle).toBe(baseLook)
  })

  it('exposes night tone, removes Three.js jargon, and aligns 3D rail controls', () => {
    const source = readFileSync(new URL('./StudioWorkspace.tsx', import.meta.url), 'utf8')
    expect(source).toContain("data-scene-tone={atmospherePeriod(view.environment, clock.minute) === 'night' ? 'night' : undefined}")
    expect(source).not.toContain('Three.js 3D 实时同步')
    expect(source).toContain('aria-label="3D 实时沙盘"')
    expect(source).toContain('<span className="sw-pane-label">3D 实时沙盘</span>')
    expect(source).toContain('<select className="sw-ws-story" aria-label="取景" title="取景机位"')
    expect(source).toContain('<RenderQualityPopover variant="rail" profile={renderProfile} onChange={changeRenderProfile} />')
    const quality = renderToStaticMarkup(createElement(RenderQualityPopover, {
      variant: 'rail', profile: { preset: 'balanced' }, onChange: noop,
    }))
    expect(quality).toContain('aria-label="展开视口画质"')
    expect(quality).toContain('aria-label="视口暂停动效"')
    expect(source).not.toContain('暂停入场动效')
    expect(source).not.toContain('播放入场动效')
  })
})
