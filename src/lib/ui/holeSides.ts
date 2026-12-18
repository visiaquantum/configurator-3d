import type { HoleFamily, HoleSide } from '../scene/addOnPoint'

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

/** Italian names of the hole families of a face (`label`: menu and switch; `adjective`/`plural`: after «foro interno», «fori interni»). */
export const HOLE_FAMILY_TEXT: Record<HoleFamily, { label: string; adjective: string; plural: string }> = {
  front: { label: 'Frontale', adjective: 'frontale', plural: 'frontali' },
  back: { label: 'Posteriore', adjective: 'posteriore', plural: 'posteriori' },
  lateral: { label: 'Laterale', adjective: 'laterale', plural: 'laterali' },
}

/** «interno frontale», «esterno»: what follows «foro» for a face, of one family when given. */
export function holeChoiceText(side: HoleSide | undefined, family: HoleFamily | undefined): string {
  if (!side) return ''
  return family ? `${HOLE_SIDE_TEXT[side].adjective} ${HOLE_FAMILY_TEXT[family].adjective}` : HOLE_SIDE_TEXT[side].adjective
}

/** «Fori interni frontali», «Fori esterni»: the holes of a face, of one family when given. */
export function holesText(side: HoleSide, family: HoleFamily | undefined): string {
  return family ? `${HOLE_SIDE_TEXT[side].holes} ${HOLE_FAMILY_TEXT[family].plural}` : HOLE_SIDE_TEXT[side].holes
}
