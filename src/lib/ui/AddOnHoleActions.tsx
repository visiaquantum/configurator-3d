import { useState } from 'react'
import { useConfiguratorStoreApi } from '../state/store'
import type { AssemblyView } from '../state/selectors'
import { HOLE_FAMILIES, beginAddOnPoint, canAddOnPoints, hostHoleSides } from '../scene/addOnPoint'
import type { HoleSide } from '../scene/addOnPoint'
import { Icon } from './Icon'
import { HOLE_FAMILY_TEXT, HOLE_SIDE_TEXT, holeChoiceText, holesText } from './holeSides'

/**
 * The way into adding a part on a hole, in the context menu and in the
 * Inspector. A host with holes on both faces (a side panel) offers each face,
 * and under it the families of its holes (inner: front, back, lateral; outer:
 * front, lateral), so only the holes of that choice are shown; a single
 * action otherwise. In the menu a face opens its families as a submenu; the
 * Inspector shows them grouped under the face.
 */
export function AddOnHoleActions({ view, hostId, menu = false }: { view: AssemblyView; hostId: string; menu?: boolean }) {
  const store = useConfiguratorStoreApi()
  const [open, setOpen] = useState<HoleSide | null>(null)
  const sides = hostHoleSides(view, hostId)
  if (sides.length < 2) {
    return <button className={menu ? 'cfg-menu-action' : 'cfg-button'} style={menu ? undefined : { width: '100%', marginTop: 8 }} title="Scegli un foro di questo componente e il prodotto da agganciarci"
      onClick={() => beginAddOnPoint(store, hostId)}><Icon name="plus" size={menu ? undefined : 16} />Aggiungi componente su un foro{menu && <Icon name="arrow" size={15} />}</button>
  }
  const faces = sides.map((side) => {
    const families = HOLE_FAMILIES[side].map((family) => ({ family, available: canAddOnPoints(view, hostId, side, family) }))
    return { side, families, available: families.some((entry) => entry.available) }
  })
  const titleOf = (side: HoleSide, family: (typeof faces)[number]['families'][number]) => family.available
    ? `Mostra solo i ${holesText(side, family.family).toLowerCase()} e scegli il componente da agganciarci`
    : `Nessun foro ${holeChoiceText(side, family.family)} libero che prenda un componente del catalogo`
  if (menu) {
    return <div role="group" aria-label="Aggiungi componente su un foro">
      <span className="cfg-menu-label">Aggiungi componente su un foro</span>
      {faces.map(({ side, families, available }) => <div key={side}>
        <button className="cfg-menu-action" aria-expanded={open === side} disabled={!available} title={available ? HOLE_SIDE_TEXT[side].title : HOLE_SIDE_TEXT[side].none}
          onClick={() => setOpen(open === side ? null : side)}><Icon name="plus" />{HOLE_SIDE_TEXT[side].action}
          <Icon name="arrow" size={15} style={{ transform: open === side ? 'rotate(90deg)' : undefined, transition: 'transform .15s' }} /></button>
        {open === side && <div className="cfg-submenu" role="group" aria-label={HOLE_SIDE_TEXT[side].holes}>
          {families.map((entry) => <button key={entry.family} className="cfg-menu-action" disabled={!entry.available} title={titleOf(side, entry)}
            onClick={() => beginAddOnPoint(store, hostId, side, entry.family)}>{HOLE_FAMILY_TEXT[entry.family].label}<Icon name="arrow" size={15} /></button>)}
        </div>}
      </div>)}
    </div>
  }
  return <div role="group" aria-label="Aggiungi componente su un foro">
    <span className="cfg-property-label">Aggiungi componente su un foro</span>
    <div style={{ display: 'grid', gap: 10 }}>
      {faces.map(({ side, families }) => <div key={side} className="cfg-hole-choice" role="group" aria-label={HOLE_SIDE_TEXT[side].action}>
        <small>{HOLE_SIDE_TEXT[side].action}</small>
        <div style={{ display: 'grid', gap: 6, gridTemplateColumns: `repeat(${families.length}, 1fr)` }}>
          {families.map((entry) => <button key={entry.family} className="cfg-button" disabled={!entry.available} title={titleOf(side, entry)}
            onClick={() => beginAddOnPoint(store, hostId, side, entry.family)}>{HOLE_FAMILY_TEXT[entry.family].label}</button>)}
        </div>
      </div>)}
    </div>
  </div>
}
