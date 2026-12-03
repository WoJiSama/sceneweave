import { NumberInput } from '../native-canvas/controls'
import { wideDoorPresentation } from '../../shared/model/door-presentation'

export type OpeningTool = { kind: 'door' | 'window'; widthMm: number }
export default function OpeningPlacementPanel({ value, unit, disabled, onChange, onCancel }: {
  value: OpeningTool; unit: 'm' | 'ft'; disabled: boolean; onChange: (value: OpeningTool) => void; onCancel: () => void
}) {
  return <section className="opening-placement" aria-label="放置门窗">
    <h2>放置门窗</h2>
    <p className="workspace-start-help">点击墙面即可开门或加窗（Esc 退出）</p>
    <fieldset className="workspace-form-pair" disabled={disabled}>
      <label className="building-field">类型<select aria-label="画布门窗类型" value={value.kind} onChange={event => onChange({ ...value, kind: event.target.value as OpeningTool['kind'] })}><option value="door">门</option><option value="window">窗</option></select></label>
      <NumberInput label="净宽" ariaLabel="画布门窗净宽" value={value.widthMm} displayUnit={unit} onCommit={widthMm => onChange({ ...value, widthMm })}/>
    </fieldset>
    {value.kind === 'door' && <small className="asset-muted">门扇 · {wideDoorPresentation(value.kind, value.widthMm) ? '双扇门' : '单扇门'}</small>}
    <button type="button" className="secondary asset-wide" onClick={onCancel}>退出门窗工具</button>
  </section>
}
