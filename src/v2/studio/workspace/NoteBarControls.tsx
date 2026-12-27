import { Eye, EyeOff } from 'lucide-react'
import type { MapLetteringStyle, NotePinTone, Visibility } from '@sceneweave/core'

export type NoteToolMode = 'pin' | 'curved-label' | 'note'

export interface NoteBarControlsProps {
  mode: NoteToolMode
  nextPinNumber: number
  pinTone: NotePinTone
  labelStyle: MapLetteringStyle
  labelText: string
  visibility: Visibility
  onModeChange: (mode: NoteToolMode) => void
  onPinToneChange: (tone: NotePinTone) => void
  onLabelStyleChange: (style: MapLetteringStyle) => void
  onLabelTextChange: (text: string) => void
  onVisibilityChange: (visibility: Visibility) => void
}

const PIN_TONE_OPTIONS: readonly { id: NotePinTone; label: string; hex: string }[] = [
  { id: 'crimson', label: '绛红', hex: '#9e2a2b' },
  { id: 'amber', label: '琥珀', hex: '#b87324' },
  { id: 'cobalt', label: '钴蓝', hex: '#2d5b8e' },
  { id: 'emerald', label: '翠绿', hex: '#2e6b4f' },
  { id: 'slate', label: '岩灰', hex: '#4b5563' },
]

const LETTERING_STYLE_OPTIONS: readonly { id: MapLetteringStyle; label: string }[] = [
  { id: 'region', label: '大区标题' },
  { id: 'river', label: '河流水系' },
  { id: 'road', label: '道路古道' },
  { id: 'landmark', label: '地标铭文' },
  { id: 'banner', label: '卷轴横幅' },
]

export function NoteBarControls(props: NoteBarControlsProps) {
  const {
    mode,
    nextPinNumber,
    pinTone,
    labelStyle,
    labelText,
    visibility,
    onModeChange,
    onPinToneChange,
    onLabelStyleChange,
    onLabelTextChange,
    onVisibilityChange,
  } = props

  const isGm = visibility === 'gm'

  return (
    <div
      className="sw-ws-note-bar"
      role="group"
      aria-label="地图叙事标注控制"
      style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 5, fontSize: 12, whiteSpace: 'nowrap' }}
    >
      <div className="sw-ws-segments" role="group" aria-label="标注模式">
        <button
          type="button"
          data-note-mode="pin"
          aria-pressed={mode === 'pin'}
          style={{ minHeight: 26, paddingInline: 6 }}
          onClick={() => onModeChange('pin')}
        >
          遭遇图钉
          <span
            className="sw-ws-note-pin-badge"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '0 4px',
              marginLeft: 2,
              borderRadius: 999,
              background: 'var(--sw-gold-soft)',
              color: 'var(--sw-gold)',
              fontSize: 11,
              fontWeight: 650,
            }}
          >
            #{nextPinNumber}
          </span>
        </button>
        <button
          type="button"
          data-note-mode="curved-label"
          aria-pressed={mode === 'curved-label'}
          style={{ minHeight: 26, paddingInline: 6 }}
          onClick={() => onModeChange('curved-label')}
        >
          弯曲地名
        </button>
        <button
          type="button"
          data-note-mode="note"
          aria-pressed={mode === 'note'}
          style={{ minHeight: 26, paddingInline: 6 }}
          onClick={() => onModeChange('note')}
        >
          文本注记
        </button>
      </div>

      {mode === 'pin' && (
        <div
          className="sw-ws-note-tones"
          role="group"
          aria-label="图钉配色"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
        >
          {PIN_TONE_OPTIONS.map(tone => {
            const active = pinTone === tone.id
            return (
              <button
                key={tone.id}
                type="button"
                data-pin-tone={tone.id}
                aria-label={`图钉配色：${tone.label}`}
                aria-pressed={active}
                title={tone.label}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 22,
                  height: 22,
                  padding: 3,
                  borderRadius: 999,
                  border: active ? '2px solid var(--sw-gold)' : '1px solid var(--sw-line)',
                  background: 'var(--sw-panel)',
                  cursor: 'pointer',
                }}
                onClick={() => onPinToneChange(tone.id)}
              >
                <span
                  aria-hidden="true"
                  style={{
                    display: 'block',
                    width: '100%',
                    height: '100%',
                    borderRadius: 999,
                    background: tone.hex,
                  }}
                />
              </button>
            )
          })}
        </div>
      )}

      {mode === 'curved-label' && (
        <>
          <select
            aria-label="字形样式"
            value={labelStyle}
            style={{
              minWidth: 0,
              minHeight: 26,
              maxWidth: '7.5rem',
              border: '1px solid var(--sw-line)',
              borderRadius: 8,
              background: 'var(--sw-panel)',
              color: 'var(--sw-text)',
              padding: '2px 5px',
              font: 'inherit',
            }}
            onChange={event => onLabelStyleChange(event.currentTarget.value as MapLetteringStyle)}
          >
            {LETTERING_STYLE_OPTIONS.map(option => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
          <input
            type="text"
            aria-label="弯曲地名文字"
            maxLength={80}
            value={labelText}
            placeholder="输入地名后在画布拖出弧线"
            style={{
              minWidth: 110,
              width: 175,
              maxWidth: '13rem',
              minHeight: 26,
              border: '1px solid var(--sw-line)',
              borderRadius: 8,
              background: 'var(--sw-panel)',
              color: 'var(--sw-text)',
              padding: '2px 7px',
              font: 'inherit',
            }}
            onChange={event => onLabelTextChange(event.currentTarget.value)}
          />
        </>
      )}

      <button
        type="button"
        className="sw-ws-button"
        aria-pressed={isGm}
        aria-label={isGm ? '仅主持人可见' : '公开可见'}
        title={isGm ? '当前仅GM可见，点击改为公开' : '当前公开可见，点击改为仅GM可见'}
        style={{ minHeight: 26, padding: '3px 6px', borderColor: 'var(--sw-line)' }}
        onClick={() => onVisibilityChange(isGm ? 'public' : 'gm')}
      >
        {isGm ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
        <span>{isGm ? '仅GM' : '公开'}</span>
      </button>
    </div>
  )
}
