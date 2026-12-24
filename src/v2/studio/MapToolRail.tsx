import type { Tool2D } from '@sceneweave/render-canvas2d'
import type { ReactNode } from 'react'
import {
  WORKSPACE_CATEGORIES as categories, WORKSPACE_RAIL_TOOLS as railTools, categoryOfTool as categoryOf,
  type WorkspaceCategory as Category,
} from './workspace/tool-registry.js'
import './map-tool-rail.css'

export { categories, categoryOf, railTools, type Category }

const illustrations = {
  select: <>
    <path d="M5 12V6h6m10 20h6v-6" stroke="#80a789" strokeWidth="2" />
    <path d="M9 5l16 13-8 .5-4 7z" fill="#376b52" stroke="#254c3b" />
    <path d="M11 9l9 7-5 .4-2 4z" fill="#a3c39a" />
  </>,
  inside: <>
    <rect x="4" y="5" width="24" height="22" rx="3" fill="#e9c291" stroke="#916447" />
    <path d="M6 11h20M6 17h20M6 23h20" stroke="#bb8757" />
    <path d="M17 6v11h10M17 17v4m0 4v2" stroke="#7b513c" strokeWidth="2.4" />
    <rect x="6" y="7" width="7" height="7" rx="1.5" fill="#79957a" />
    <path d="M7 8h5v3H7z" fill="#ced8b0" />
  </>,
  terrain: <>
    <path d="M2 22L17 10l13 10-12 8z" fill="#9eb384" />
    <path d="M10 25c14-5 1-10 15-9l5 4c-15 0-4 5-12 8z" fill="#657e89" />
    <path d="M15 26l4-2m.5-4 3-1" stroke="#c4d3d1" strokeDasharray="2 2" />
    <path d="M10 14v7m15-11v5" stroke="#87593e" strokeWidth="2" />
    <path d="M3 16l7-12 7 12z" fill="#467858" />
    <path d="M20 12l5-9 5 9z" fill="#6f9463" />
  </>,
  paths: <>
    <path d="M2 21l11-6 17 5-12 9z" fill="#83b0bd" />
    <path d="M4 23l7-2m5 5 9-4" stroke="#d3e7e9" />
    <path d="M3 17q12-16 26-2v6l-4 1q-9-14-18 1l-4-1z" fill="#d9ab77" stroke="#80563e" />
    <path d="M4 17Q16 3 28 15M4 17v-6m8 0V6m8 5V6m8 9v-5M4 11Q16 0 28 10" fill="none" stroke="#81563c" strokeWidth="1.8" />
  </>,
  districts: <>
    <path d="M6 26L21 11" stroke="#84533a" strokeWidth="5" />
    <path d="M7 25L20 12" stroke="#cc9163" strokeWidth="2" />
    <path d="M23 3l1.6 4.4L29 9l-4.4 1.6L23 15l-1.6-4.4L17 9l4.4-1.6z" fill="#edb660" stroke="#ad6b38" />
    <path d="M8 5l1.1 3L12 9l-2.9 1L8 13l-1-3-3-1 3-1zm17 14 1 2.5 2.5 1L26 24l-1 2.5-1-2.5-2.5-1.5 2.5-1z" fill="#75a18b" />
  </>,
  houses: <>
    <path d="M20 7h5v10h-5z" fill="#905944" />
    <path d="M5 15l11-9 11 9v12H5z" fill="#edc99b" stroke="#9e6c52" />
    <path d="M2 16L16 4l14 12-3 2L16 9 5 18z" fill="#bc654e" stroke="#98513e" />
    <path d="M12 27v-8a4 4 0 018 0v8z" fill="#8c604b" />
    <path d="M7 18h4v5H7zm14 0h4v5h-4z" fill="#648c83" />
  </>,
  items: <>
    <path d="M4 10l12-5 12 5v14l-12 5-12-5z" fill="#b87d4f" stroke="#83563e" />
    <path d="M4 10l12 5 12-5-12-5z" fill="#e4b17b" />
    <path d="M16 15v14l12-5V10z" fill="#996446" />
    <path d="M9 8l13 5v13m-18-9 12 5 12-5" fill="none" stroke="#eec595" strokeWidth="1.6" />
    <path d="M13 18l3 1v4l-3-1z" fill="#f5d58c" />
  </>,
  gm: <>
    <path d="M12 9V7a4 4 0 018 0v2" fill="none" stroke="#547363" strokeWidth="2" />
    <path d="M10 11h12l2 14H8z" fill="#e7ae58" stroke="#94623c" />
    <path d="M13 12h6l1 11h-8z" fill="#fff0a7" />
    <path d="M9 11h14m-16 15h18m-9-14v12" stroke="#6a5942" strokeWidth="2" />
    <path d="M4 14v4m-2-2h4m21-3v4m-2-2h4" stroke="#cca055" />
  </>,
} satisfies Record<Category, ReactNode>

export function MapToolRail({ category, onChoose, radial = false }: {
  category: Category
  onChoose: (category: Category) => void
  radial?: boolean
}) {
  return <nav className={radial ? 'sw-radial' : 'sw-map-tool-rail'} aria-label={radial ? '快捷轮盘' : '绘图工具'}>
    {categories.map(({ id, label, shortcut }) =>
      <button key={id} data-category={id} type="button" aria-pressed={category === id}
        title={label + ' (' + shortcut + ')'} onClick={() => onChoose(id)}>
        <svg className="sw-tool-illustration" viewBox="0 0 32 32" aria-hidden="true" strokeLinecap="round" strokeLinejoin="round">
          {illustrations[id]}
        </svg>
        {label}<kbd aria-hidden="true">{shortcut}</kbd>
      </button>)}
  </nav>
}

export function ToolChoices({ category, tool, onChoose }: {
  category: Category
  tool: Tool2D
  onChoose: (tool: Tool2D) => void
}) {
  const choices = railTools.filter(item => item.group === category)
  if (choices.length < 2 || category === 'items') return null
  return <div className="sw-tool-choices" role="group" aria-label="分类工具">
    {choices.map(item => <button key={item.tool} type="button" className="sw-button"
      aria-label={'工具：' + item.label} aria-pressed={tool === item.tool || (tool === 'nature-brush' && item.tool === 'terrain')}
      title={item.key ? item.label + ' (' + item.key + ')' : item.label} onClick={() => onChoose(item.tool)}>
      <item.icon size={15} aria-hidden="true" />{item.label}
    </button>)}
  </div>
}
