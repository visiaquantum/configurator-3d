import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useConfiguratorStore, useConfiguratorStoreApi } from '../state/store'
import { selectAssemblyView } from '../state/selectors'
import { createSeries, MAX_SERIES_COPIES, MAX_SERIES_HOLES, seriesCapacity, seriesPreviewFor, updateSeries } from '../scene/series'
import { Icon } from './Icon'
import { own } from '../util/record'

/** A number of holes or copies, with − and + around it. */
function Stepper({ label, value, min, max, onChange, suffix }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void; suffix?: string }) {
  return <label className="cfg-series-stepper" style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: 8, marginTop: 8 }}>
    <span className="cfg-property-label" style={{ margin: 0 }}>{label}</span>
    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <button type="button" className="cfg-icon-button" aria-label={`${label}: meno`} disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
      <input type="number" aria-label={label} min={min} max={max} value={value} style={{ width: 52, textAlign: 'center' }}
        onChange={(event) => { const next = Number(event.target.value); if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, Math.round(next)))) }} />
      <button type="button" className="cfg-icon-button" aria-label={`${label}: più`} disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
      {suffix && <small style={{ color: 'var(--cfg-text-muted)', minWidth: 54 }}>{suffix}</small>}
    </span>
  </label>
}

/**
 * The series being prepared: direction, step in holes and number of copies,
 * with the copies shown as ghosts in the scene and each one checked like a
 * guided attachment. Creates the copies that fit as one undo entry.
 */
export function SeriesPanel() {
  const store = useConfiguratorStoreApi()
  const view = useConfiguratorStore(useShallow(selectAssemblyView))
  const draft = view.seriesDraft
  const preview = draft ? seriesPreviewFor(view, draft) : null
  const direction = draft?.direction
  const step = draft?.step
  const ids = draft?.ids
  const capacity = useMemo(() => ids && direction && step ? seriesCapacity(view, { ids, direction, step }) : 0, [view, ids, direction, step])
  if (!draft || !preview) return null
  const labels = draft.ids.map((id) => {
    const item = view.project?.items.find((entry) => entry.id === id)
    return item ? own(view.catalog, item.catalogId)?.label ?? item.catalogId : id
  })
  const created = preview.copies.filter((copy) => copy.valid).length
  const pitchMm = preview.pitch ? Math.round(preview.pitch * draft.step * 1000) : null
  return <div className="cfg-attachment-panel" aria-label="Crea serie">
    <div className="cfg-attachment-heading"><span className="cfg-mode-badge"><Icon name="series" size={15} />SERIE</span><button className="cfg-icon-button" aria-label="Annulla serie" title="Annulla (Esc)" onClick={() => store.getState().setSeriesDraft(null)}><Icon name="close" /></button></div>
    <h3>Crea una serie</h3>
    <p>{labels.join(' · ')}: copie appese agli stessi fianchi, ogni {draft.step} {draft.step === 1 ? 'foro' : 'fori'}.</p>
    <span className="cfg-property-label">Direzione</span>
    <div className="cfg-series-direction" style={{ display: 'flex', gap: 8 }}>
      <button className="cfg-button" style={{ flex: 1 }} aria-pressed={draft.direction === 1} onClick={() => updateSeries(store, { direction: 1 })}>↑ Verso l’alto</button>
      <button className="cfg-button" style={{ flex: 1 }} aria-pressed={draft.direction === -1} onClick={() => updateSeries(store, { direction: -1 })}>↓ Verso il basso</button>
    </div>
    <Stepper label="Passo · fori" value={draft.step} min={1} max={MAX_SERIES_HOLES} onChange={(value) => updateSeries(store, { step: value })} suffix={pitchMm !== null ? `${pitchMm} mm` : undefined} />
    <Stepper label="Copie" value={draft.count} min={1} max={MAX_SERIES_COPIES} onChange={(value) => updateSeries(store, { count: value })} suffix={`max ${capacity}`} />
    {capacity > 0 && capacity !== draft.count && <button className="cfg-button cfg-quiet" style={{ marginTop: 6 }} onClick={() => updateSeries(store, { count: capacity })}>Riempi: {capacity} {capacity === 1 ? 'copia' : 'copie'}</button>}
    <div className="cfg-snap-feedback" role="status" aria-live="polite">
      {created === draft.count ? <span className="cfg-positive">{created} {created === 1 ? 'copia pronta' : 'copie pronte'}</span>
        : <span className="cfg-error-text">{created ? `${created} su ${draft.count} copie: ` : ''}{preview.error ?? 'Nessuna copia possibile'}</span>}
    </div>
    <details className="cfg-point-list" open><summary>Copie ({created} su {draft.count})</summary><div>
      {preview.copies.map((copy, index) => <button key={index} disabled data-status={copy.valid ? 'free' : 'blocked'} title={copy.error}>
        <span>{index + 1}</span>{copy.steps > 0 ? '+' : ''}{copy.steps} fori<em className="cfg-point-status">{copy.valid ? 'Entra' : copy.error}</em></button>)}
    </div></details>
    <button className="cfg-button cfg-primary cfg-confirm-attachment" disabled={!preview.valid} onClick={() => createSeries(store)}>Crea {created} {created === 1 ? 'copia' : 'copie'}</button>
    <div className="cfg-attachment-footer"><button className="cfg-button cfg-quiet" onClick={() => store.getState().setSeriesDraft(null)}><Icon name="back" size={16} />Annulla</button><span>Le copie compaiono in verde nella scena <kbd>Esc</kbd> per uscire</span></div>
  </div>
}
