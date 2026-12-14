import { Icon } from './Icon'

/**
 * The search field over a list of a guide, and the line that says the search
 * leaves nothing (`empty`). Esc empties the field; on an empty one it cancels
 * the operation, as it does anywhere else in the panel.
 */
export function ListSearch({ label, value, onChange, onCancel, empty }: { label: string; value: string; onChange: (value: string) => void; onCancel: () => void; empty: boolean }) {
  return <>
    <label className="cfg-search">
      <Icon name="search" size={15} />
      <input aria-label={label} placeholder={`${label}…`} value={value} autoComplete="off" spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          if (value) onChange('')
          else onCancel()
        }} />
      {value && <button type="button" aria-label="Svuota la ricerca" onClick={() => onChange('')}><Icon name="close" size={13} /></button>}
    </label>
    {value && empty && <small className="cfg-search-empty" role="status">Nessun risultato per «{value.trim()}».</small>}
  </>
}
