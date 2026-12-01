import type { HoleSide } from '../scene/addOnPoint'

/** Italian texts for the two faces of a side panel's holes. */
export const HOLE_SIDE_TEXT: Record<HoleSide, { action: string; holes: string; adjective: string; title: string; none: string }> = {
  inner: {
    action: 'Aggancia internamente',
    holes: 'Fori interni',
    adjective: 'interno',
    title: 'Scegli un foro interno e il componente da agganciarci',
    none: 'Nessun foro interno libero',
  },
  outer: {
    action: 'Aggancia esternamente',
    holes: 'Fori esterni',
    adjective: 'esterno',
    title: 'Scegli un foro esterno e il componente da agganciarci',
    none: 'Nessun foro esterno libero',
  },
}
