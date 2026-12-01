import { useConfiguratorStoreApi } from '../state/store'
import type { AssemblyView } from '../state/selectors'
import { beginAddOnPoint, canAddOnPoints, hostHoleSides } from '../scene/addOnPoint'
import { Icon } from './Icon'
import { HOLE_SIDE_TEXT } from './holeSides'

/**
 * The way into adding a part on a hole, in the context menu and in the
 * Inspector: one action per face when the host has holes on both (a side
 * panel), so only the holes of that face are shown; a single action otherwise.
 */
export function AddOnHoleActions({ view, hostId, menu = false }: { view: AssemblyView; hostId: string; menu?: boolean }) {
  const store = useConfiguratorStoreApi()
  const sides = hostHoleSides(view, hostId)
  const className = menu ? 'cfg-menu-action' : 'cfg-button'
  const iconSize = menu ? undefined : 16
  const arrow = menu && <Icon name="arrow" size={15} />
  if (sides.length < 2) {
    return <button className={className} style={menu ? undefined : { width: '100%', marginTop: 8 }} title="Scegli un foro di questo componente e il prodotto da agganciarci"
      onClick={() => beginAddOnPoint(store, hostId)}><Icon name="plus" size={iconSize} />Aggiungi componente su un foro{arrow}</button>
  }
  return <div role="group" aria-label="Aggiungi componente su un foro">
    <span className={menu ? 'cfg-menu-label' : 'cfg-property-label'}>Aggiungi componente su un foro</span>
    <div style={menu ? undefined : { display: 'grid', gap: 8 }}>
      {sides.map((side) => {
        const available = canAddOnPoints(view, hostId, side)
        return <button key={side} className={className} disabled={!available} title={available ? HOLE_SIDE_TEXT[side].title : HOLE_SIDE_TEXT[side].none}
          onClick={() => beginAddOnPoint(store, hostId, side)}><Icon name="plus" size={iconSize} />{HOLE_SIDE_TEXT[side].action}{arrow}</button>
      })}
    </div>
  </div>
}
