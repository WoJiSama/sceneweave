import type { PropV2, WorldViewV2 } from '@sceneweave/core'
import {
  DEFAULT_WORLDKIT_GAMEPLAY_STATE, DEFAULT_WORLDKIT_PHYSICS, filterWorldKitGameplayForAudience, parseWorldKitGameplayState,
  type WorldKitGameplayState, type WorldKitPhysics, type WorldKitPortal, type WorldKitTrigger,
} from './model.js'

export interface WorldKitGameplayPanelContext {
  view: WorldViewV2
  selectedProp?: PropV2
  state: WorldKitGameplayState | undefined
  setState(data: unknown): boolean
  patchState<TWire = WorldKitGameplayState>(updater: (current: TWire | undefined) => TWire | undefined): boolean
}

function ValueField({ label, value, type = 'text', step, min, onCommit }: {
  label: string
  value: string
  type?: 'text' | 'number' | 'multiline'
  step?: string
  min?: number
  onCommit: (value: string) => boolean
}) {
  // Match the browser's line-ending normalization when comparing the edited value.
  const displayValue = type === 'multiline' ? value.replace(/\r\n?/g, '\n') : value.replace(/[\r\n]/g, '')
  function commit(input: HTMLInputElement | HTMLTextAreaElement) {
    if (input.value === displayValue) return
    if (!input.validity.valid || !onCommit(input.value)) input.value = displayValue
  }
  return <label className="sw-field">
    <span>{label}</span>
    {type === 'multiline'
      ? <textarea key={value} rows={2} defaultValue={displayValue} onBlur={event => commit(event.currentTarget)} style={{
        minWidth: 0, resize: 'vertical', padding: '6px 8px', border: '1px solid var(--sw-line)', borderRadius: 6,
        background: 'rgb(14 10 8 / 42%)', fontSize: '.82rem',
      }} />
      : <input key={value} type={type} defaultValue={displayValue} step={step} min={min} onBlur={event => commit(event.currentTarget)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }} />}
  </label>
}

function NumberField({ label, value, step = 'any', min, onCommit }: {
  label: string
  value: number
  step?: string
  min?: number
  onCommit: (value: number) => boolean
}) {
  return <ValueField label={label} value={String(value)} type="number" step={step} min={min} onCommit={raw => {
    const number = Number(raw)
    return raw !== '' && Number.isFinite(number) && onCommit(number)
  }} />
}

function RadiusField({ radiusMm, onCommit }: { radiusMm: number; onCommit: (radiusMm: number) => boolean }) {
  return <NumberField label="半径 (m)" value={radiusMm / 1000} step="0.001" min={0.001} onCommit={meters => {
    const mm = Math.round(meters * 1000)
    return Number.isSafeInteger(mm) && mm > 0 && onCommit(mm)
  }} />
}

export function WorldKitGameplayPanel(ctx: WorldKitGameplayPanelContext) {
  const { view } = ctx
  const canEdit = view.audience === 'gm'
  const { portals, triggers, physics, showColliderDebug } = filterWorldKitGameplayForAudience(
    ctx.state ?? DEFAULT_WORLDKIT_GAMEPLAY_STATE, view.audience,
  )
  const { x, y, width, height } = view.floor.boundsMm
  const center = { xMm: Math.round(x + width / 2), yMm: Math.round(y + height / 2) }
  const edit = (update: (current: WorldKitGameplayState) => WorldKitGameplayState) =>
    canEdit && ctx.patchState<unknown>(raw => update(parseWorldKitGameplayState(raw)))

  function addPortal() {
    edit(current => ({
      ...current,
      portals: [...current.portals, {
        id: crypto.randomUUID(), label: '新传送门', ...center, radiusMm: 1500, targetZoneId: '',
      }],
    }))
  }
  function addTrigger() {
    edit(current => ({
      ...current,
      triggers: [...current.triggers, {
        id: crypto.randomUUID(), label: '新触发器', ...center, radiusMm: 2000, message: '',
      }],
    }))
  }
  function updatePortal(id: string, patch: Partial<WorldKitPortal>) {
    return edit(current => ({ ...current, portals: current.portals.map(portal => portal.id === id ? { ...portal, ...patch } : portal) }))
  }
  function updateTrigger(id: string, patch: Partial<WorldKitTrigger>) {
    return edit(current => ({ ...current, triggers: current.triggers.map(trigger => trigger.id === id ? { ...trigger, ...patch } : trigger) }))
  }
  function updatePhysics(patch: Partial<WorldKitPhysics>) {
    return edit(current => ({ ...current, physics: { ...current.physics, ...patch } }))
  }

  return <>
    <section className="sw-panel-section">
      <h3>传送门管理</h3>
      <fieldset className="sw-locked-fields" disabled={!canEdit}>
        <button className="sw-button" type="button" onClick={addPortal}>添加传送门</button>
        {portals.length > 0 && <ul className="sw-manager-list">
          {portals.map(portal => <li key={portal.id}>
            <div className="sw-item-info">
              <ValueField label="传送门名称" value={portal.label} onCommit={label => updatePortal(portal.id, { label })} />
              <ValueField label="目标 Zone ID" value={portal.targetZoneId} onCommit={targetZoneId => updatePortal(portal.id, { targetZoneId })} />
              <RadiusField radiusMm={portal.radiusMm} onCommit={radiusMm => updatePortal(portal.id, { radiusMm })} />
              <label className="sw-check">
                <input type="checkbox" checked={portal.secret === true} onChange={event => updatePortal(portal.id, { secret: event.currentTarget.checked })} />
                隐秘传送门
              </label>
              <button className="sw-button" type="button" aria-label={`删除传送门 ${portal.label}`} onClick={() =>
                edit(current => ({ ...current, portals: current.portals.filter(item => item.id !== portal.id) }))
              }>删除传送门</button>
            </div>
          </li>)}
        </ul>}
      </fieldset>
    </section>
    <section className="sw-panel-section">
      <h3>范围触发器</h3>
      <fieldset className="sw-locked-fields" disabled={!canEdit}>
        <button className="sw-button" type="button" onClick={addTrigger}>添加触发器</button>
        {triggers.length > 0 && <ul className="sw-manager-list">
          {triggers.map(trigger => <li key={trigger.id}>
            <div className="sw-item-info">
              <ValueField label="触发器名称" value={trigger.label} onCommit={label => updateTrigger(trigger.id, { label })} />
              <ValueField label="触发消息" type="multiline" value={trigger.message} onCommit={message => updateTrigger(trigger.id, { message })} />
              <RadiusField radiusMm={trigger.radiusMm} onCommit={radiusMm => updateTrigger(trigger.id, { radiusMm })} />
              <label className="sw-check">
                <input type="checkbox" checked={trigger.gmOnly === true} onChange={event => updateTrigger(trigger.id, { gmOnly: event.currentTarget.checked })} />
                仅 GM 可见
              </label>
              <button className="sw-button" type="button" aria-label={`删除触发器 ${trigger.label}`} onClick={() =>
                edit(current => ({ ...current, triggers: current.triggers.filter(item => item.id !== trigger.id) }))
              }>删除触发器</button>
            </div>
          </li>)}
        </ul>}
      </fieldset>
    </section>
    <section className="sw-panel-section">
      <h3>3D 碰撞体与物理参数</h3>
      <fieldset className="sw-locked-fields" disabled={!canEdit}>
        {canEdit && <label className="sw-check">
          <input type="checkbox" checked={showColliderDebug} onChange={event => {
            const checked = event.currentTarget.checked
            edit(current => ({ ...current, showColliderDebug: checked }))
          }} />
          显示 3D 碰撞盒线框
        </label>}
        <div className="sw-path-fields">
          <button className="sw-button" type="button" onClick={() => updatePhysics({ gravity: DEFAULT_WORLDKIT_PHYSICS.gravity })}>标准重力</button>
          <button className="sw-button" type="button" onClick={() => updatePhysics({ gravity: -DEFAULT_WORLDKIT_PHYSICS.gravity })}>反重力</button>
          <NumberField label="重力 (m/s²)" value={physics.gravity} onCommit={gravity => updatePhysics({ gravity })} />
          <NumberField label="台阶高度 (m)" value={physics.stepHeight} onCommit={stepHeight => updatePhysics({ stepHeight })} />
          <NumberField label="跳跃高度 (m)" value={physics.jumpHeight} onCommit={jumpHeight => updatePhysics({ jumpHeight })} />
          <NumberField label="移动速度 (m/s)" value={physics.moveSpeed} onCommit={moveSpeed => updatePhysics({ moveSpeed })} />
        </div>
      </fieldset>
    </section>
  </>
}
