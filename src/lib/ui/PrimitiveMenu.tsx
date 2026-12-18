import { useEffect, useRef, useState } from 'react'
import { useConfiguratorStore, useConfiguratorStoreApi } from '../state/store'
import { PRIMITIVE_COLOR, PRIMITIVE_LIMITS, createPrimitive, primitiveLabel, primitiveSpecError } from '../scene/primitiveShape'
import type { PrimitiveKind, PrimitiveSpec } from '../scene/primitiveShape'
import type { Vec3 } from '../types'
import { Icon } from './Icon'

/** What is typed in the menu, centimetres as text: kept between openings. */
interface Draft {
  kind: PrimitiveKind
  box: [string, string, string]
  diameter: string
  color: string
}

const INITIAL: Draft = { kind: 'box', box: ['30', '30', '30'], diameter: '30', color: PRIMITIVE_COLOR }

const metres = (text: string) => {
  const value = text.trim() === '' ? NaN : Number(text.replace(',', '.'))
  return value / 100
}

function specOf(draft: Draft): PrimitiveSpec {
  const size: Vec3 = draft.kind === 'sphere'
    ? [metres(draft.diameter), metres(draft.diameter), metres(draft.diameter)]
    : draft.box.map(metres) as Vec3
  return { kind: draft.kind, size, color: draft.color }
}

/** The axes of a box, named as the anchor distances name them, short enough for three columns. */
const BOX_FIELDS = [
  { index: 0, label: 'X · prof.', title: 'X · profondità' },
  { index: 1, label: 'Y · alt.', title: 'Y · altezza' },
  { index: 2, label: 'Z · largh.', title: 'Z · larghezza' },
] as const

const KINDS: Array<{ kind: PrimitiveKind; label: string; icon: 'cube' | 'sphere' }> = [
  { kind: 'box', label: 'Cubo', icon: 'cube' },
  { kind: 'sphere', label: 'Sfera', icon: 'sphere' },
]

/**
 * The menu of a new object (⌘A / Ctrl+A over the scene): a box or a sphere of
 * the size typed in, placed on the floor where the menu was opened.
 */
export function PrimitiveMenu() {
  const store = useConfiguratorStoreApi()
  const menu = useConfiguratorStore((state) => state.primitiveMenu)
  const [draft, setDraft] = useState<Draft>(INITIAL)
  // A refusal belongs to the opening it happened in.
  const [refusal, setRefusal] = useState<{ menu: unknown; text: string } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!menu) return
    const root = formRef.current?.closest<HTMLElement>('.cfg-ui')
    const field = formRef.current?.querySelector<HTMLInputElement>('input[type=number]')
    field?.focus()
    field?.select()
    // Closing removes the field that had the focus: the scene takes it back, so
    // its keys (⌘A again, undo) keep working. A focus moved elsewhere stays there.
    return () => {
      if (!document.activeElement || document.activeElement === document.body) root?.focus({ preventScroll: true })
    }
  }, [menu])
  if (!menu) return null
  const error = refusal?.menu === menu ? refusal.text : null
  const setError = (text: string | null) => setRefusal(text ? { menu, text } : null)
  const close = () => store.getState().setPrimitiveMenu(null)
  const spec = specOf(draft)
  const invalid = primitiveSpecError(spec)
  const choose = (kind: PrimitiveKind) => { setDraft({ ...draft, kind }); setError(null) }
  const sizeField = (label: string, title: string, value: string, onChange: (text: string) => void) => (
    <label key={label} title={title}><b>{label}</b>
      <input type="number" inputMode="decimal" step={0.1} min={PRIMITIVE_LIMITS.min * 100} max={PRIMITIVE_LIMITS.max * 100} value={value}
        onChange={(event) => { onChange(event.target.value); setError(null) }} />
    </label>
  )
  return <>
    <button className="cfg-menu-dismiss" aria-label="Chiudi menu nuovo oggetto" onClick={close} onContextMenu={(event) => { event.preventDefault(); close() }} />
    <form ref={formRef} className="cfg-context-menu cfg-primitive-menu" role="dialog" aria-label="Nuovo oggetto" style={{ left: menu.screen[0], top: menu.screen[1] }}
      // The keyboard shortcuts skip text fields: Esc in a size field closes from here.
      onKeyDown={(event) => { if (event.key === 'Escape') close() }}
      onSubmit={(event) => {
        event.preventDefault()
        if (invalid) { setError(invalid); return }
        try { createPrimitive(store, spec) } catch (cause) { setError((cause as Error).message) }
      }}>
      <span className="cfg-eyebrow">NUOVO OGGETTO</span><strong>{invalid ? 'Forma semplice' : primitiveLabel(spec)}</strong>
      <div className="cfg-primitive-kind" role="group" aria-label="Forma">
        {KINDS.map(({ kind, label, icon }) => <button key={kind} type="button" className="cfg-button" aria-pressed={draft.kind === kind} onClick={() => choose(kind)}><Icon name={icon} size={16} />{label}</button>)}
      </div>
      <span className="cfg-property-label">{draft.kind === 'sphere' ? 'Diametro · cm' : 'Dimensioni · cm'}</span>
      <div className={`cfg-anchor-offset cfg-primitive-size${draft.kind === 'sphere' ? ' cfg-single' : ''}`}>
        {draft.kind === 'sphere'
          ? sizeField('Ø · diametro', 'Diametro', draft.diameter, (text) => setDraft({ ...draft, diameter: text }))
          : BOX_FIELDS.map(({ index, label, title }) => sizeField(label, title, draft.box[index], (text) => {
            const box = [...draft.box] as Draft['box']
            box[index] = text
            setDraft({ ...draft, box })
          }))}
      </div>
      <label className="cfg-primitive-color"><span>Colore</span><input type="color" value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value })} /></label>
      {error && <small className="cfg-error-text" role="alert">{error}</small>}
      <div className="cfg-primitive-actions">
        <button type="button" className="cfg-button cfg-quiet" onClick={close}>Annulla</button>
        <button type="submit" className="cfg-button cfg-primary" disabled={!!invalid} title={invalid ?? undefined}><Icon name="plus" size={15} />Crea qui</button>
      </div>
    </form>
  </>
}
