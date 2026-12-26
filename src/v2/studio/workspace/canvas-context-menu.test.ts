import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, type WorldDocumentV2 } from '@sceneweave/core'
import { CanvasContextMenu, type CanvasContextMenuProps } from './CanvasContextMenu.js'

const noop = () => {}

function makeWorld(): WorldDocumentV2 {
  const doc = createBlankWorld()
  const floorId = doc.floors[0].id
  return {
    ...doc,
    rooms: [
      {
        id: 'r-1',
        floorId,
        name: '余烬大厅',
        purpose: 'hall',
        polygonMm: [
          { x: 0, y: 0 },
          { x: 5000, y: 0 },
          { x: 5000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        elevationMm: 0,
        floorMaterial: 'wood-floor',
        visibility: 'public',
      },
    ],
    props: [
      {
        id: 'p-1',
        floorId,
        name: '栎木长桌',
        category: 'trestle-table',
        positionMm: { x: 2000, y: 2000 },
        elevationMm: 0,
        rotationDeg: 0,
        sizeMm: { width: 1800, depth: 800, height: 760 },
        layer: 'object',
        visibility: 'public',
      },
      {
        id: 'p-2',
        floorId,
        name: '粗木圆凳',
        category: 'stool',
        positionMm: { x: 2100, y: 2000 },
        elevationMm: 0,
        rotationDeg: 0,
        sizeMm: { width: 400, depth: 400, height: 460 },
        layer: 'object',
        visibility: 'public',
      },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `p-stack-${index}`,
        floorId,
        name: `堆叠物件 ${index + 1}`,
        category: 'crate' as const,
        positionMm: { x: 2000, y: 2000 },
        elevationMm: 0,
        rotationDeg: 0,
        sizeMm: { width: 600, depth: 600, height: 600 },
        layer: 'object' as const,
        visibility: 'public' as const,
      })),
    ],
  }
}

function baseProps(overrides: Partial<CanvasContextMenuProps> = {}): CanvasContextMenuProps {
  const doc = makeWorld()
  const view = filterWorldForAudience(doc, 'gm')
  return {
    x: 120,
    y: 80,
    view,
    hit: null,
    hits: [],
    selectedItems: [],
    locked: false,
    canCopy: false,
    canDuplicate: false,
    canPaste: false,
    canRotate: false,
    canMirror: false,
    canEyedropper: false,
    canReorderZ: false,
    visibilityTarget: null,
    canDelete: false,
    showGrid: true,
    canOnionSkin: false,
    onSelectHit: noop,
    onCopy: noop,
    onDuplicate: noop,
    onPasteHere: noop,
    onRotate: noop,
    onMirror: noop,
    onEyedropper: noop,
    onBringToFront: noop,
    onSendToBack: noop,
    onToggleVisibility: noop,
    onDelete: noop,
    onFitView: noop,
    onToggleGrid: noop,
    onCycleOnionSkin: noop,
    onClose: noop,
    ...overrides,
  }
}

describe('CanvasContextMenu', () => {
  it('renders blank canvas actions with shortcut badges and optional onion skin', () => {
    const html = renderToStaticMarkup(
      createElement(
        CanvasContextMenu,
        baseProps({ canPaste: true, showGrid: true, canOnionSkin: true, onionSkinLabel: '洋葱皮：下层' }),
      ),
    )
    expect(html).toContain('role="menu"')
    expect(html).toContain('画布空白处')
    expect(html).toContain('粘贴到此位置')
    expect(html).toContain('适配全图')
    expect(html).toContain('隐藏格线')
    expect(html).toContain('洋葱皮：下层')
    expect(html).toContain('<kbd class="sw-cmenu-kbd">Ctrl+V</kbd>')
    expect(html).toContain('<kbd class="sw-cmenu-kbd">Home</kbd>')
    expect(html).not.toContain('删除')
  })

  it('switches grid label to 显示格线 and omits onion skin when unavailable', () => {
    const html = renderToStaticMarkup(
      createElement(CanvasContextMenu, baseProps({ canPaste: false, showGrid: false, canOnionSkin: false })),
    )
    expect(html).toContain('显示格线')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('洋葱皮')
  })

  it('renders full grouped entity actions with kbd badges and danger delete', () => {
    const html = renderToStaticMarkup(
      createElement(
        CanvasContextMenu,
        baseProps({
          hit: { kind: 'prop', id: 'p-1' },
          selectedItems: [{ kind: 'prop', id: 'p-1' }],
          canRotate: true,
          canMirror: true,
          canEyedropper: true,
          canCopy: true,
          canDuplicate: true,
          canPaste: true,
          canReorderZ: true,
          visibilityTarget: { visibility: 'public' },
          canDelete: true,
        }),
      ),
    )
    expect(html).toContain('栎木长桌')
    expect(html).toContain('物件')
    expect(html).toContain('旋转 90°')
    expect(html).toContain('水平镜像')
    expect(html).toContain('垂直镜像')
    expect(html).toContain('吸取样式')
    expect(html).toContain('复制')
    expect(html).toContain('创建副本')
    expect(html).toContain('粘贴到此位置')
    expect(html).toContain('置于顶层')
    expect(html).toContain('置于底层')
    expect(html).toContain('仅主持人可见')
    expect(html).toContain('sw-cmenu-danger')
    expect(html).toContain('>R</kbd>')
    expect(html).toContain('>I</kbd>')
    expect(html).toContain('>Ctrl+C</kbd>')
    expect(html).toContain('>Ctrl+D</kbd>')
    expect(html).toContain('>Del</kbd>')
  })

  it('renders multi-select header and honors locked state without disabling read-only eyedropper/copy', () => {
    const html = renderToStaticMarkup(
      createElement(
        CanvasContextMenu,
        baseProps({
          hit: { kind: 'prop', id: 'p-1' },
          selectedItems: [
            { kind: 'prop', id: 'p-1' },
            { kind: 'prop', id: 'p-2' },
          ],
          locked: true,
          canRotate: true,
          canEyedropper: true,
          canCopy: true,
          canDelete: true,
        }),
      ),
    )
    expect(html).toContain('已选 2 项')
    expect(html).toContain('多选')
    expect(html).toContain('已锁定')
    const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? []
    const buttonFor = (label: string) => buttons.find(markup => markup.includes(label))
    expect(buttonFor('旋转 90°')).toContain('disabled=""')
    expect(buttonFor('删除')).toContain('disabled=""')
    expect(buttonFor('吸取样式')).toBeDefined()
    expect(buttonFor('吸取样式')).not.toContain('disabled=""')
    expect(buttonFor('复制')).toBeDefined()
    expect(buttonFor('复制')).not.toContain('disabled=""')
  })

  it('renders stacked hit picker capped at 6 rows with rank badges and active marker', () => {
    const hits = [
      { kind: 'prop' as const, id: 'p-1' },
      { kind: 'prop' as const, id: 'p-2' },
      { kind: 'room' as const, id: 'r-1' },
      ...Array.from({ length: 5 }, (_, index) => ({ kind: 'prop' as const, id: `p-stack-${index}` })),
    ]
    const html = renderToStaticMarkup(
      createElement(
        CanvasContextMenu,
        baseProps({
          hit: { kind: 'prop', id: 'p-2' },
          hits,
          selectedItems: [{ kind: 'prop', id: 'p-2' }],
        }),
      ),
    )
    expect(html).toContain('拾取下方对象（6/8）')
    expect(html).toContain('1/8')
    expect(html).toContain('2/8')
    expect(html).toContain('6/8')
    expect(html).not.toContain('7/8')
    expect(html).toContain('余烬大厅')
    expect(html).toContain('aria-current="true"')
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
  })
})
