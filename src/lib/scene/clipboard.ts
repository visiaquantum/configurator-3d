import { nanoid } from 'nanoid'
import type { ConfiguratorStore } from '../state/store'
import { assemblyMembers, jointsOf } from '../assembly/graph'
import { selectSelectionIds } from '../state/selectors'
import { copiesNextTo, copiesOnHoles, partSetOf } from './partCopies'
import type { PartSet, PlacedCopies } from './partCopies'
import { MAX_SERIES_HOLES } from './series'

/**
 * Copy and paste inside the configurator. The clipboard keeps the copied
 * parts as they were (poses, joints among them, the holes they hang on); it
 * is not the system clipboard and is never saved.
 */
export type ClipboardContent = PartSet

const parts = (count: number) => `${count} ${count === 1 ? 'componente' : 'componenti'}`
/** «Copiato 1 componente», «Incollati 3 componenti». */
const done = (verb: string, count: number) => `${verb}${count === 1 ? 'o' : 'i'} ${parts(count)}`

/** Copy the selection, each mirror pair whole. Returns how many parts were copied. */
export function copySelection(store: ConfiguratorStore): number {
  const state = store.getState()
  const ids = selectSelectionIds(state)
  if (!ids.length || state.walkMode) return 0
  const set = partSetOf(state, ids, 'twins')
  if (!set.items.length) return 0
  store.setState({ clipboard: structuredClone(set), interactionNotice: done('Copiat', set.items.length) })
  return set.items.length
}

/** Holes tried for a hung paste: the same ones first, then ever further up and down. */
function holeSearch(): number[] {
  const order = [0]
  for (let holes = 1; holes <= MAX_SERIES_HOLES; holes++) order.push(holes, -holes)
  return order
}

/**
 * Paste the clipboard as one undo entry and select the copies. Parts that
 * hung on side-panel holes are hung again on the same panels, at the nearest
 * free holes where they fit; anything else, or hung parts with no room left,
 * is set down free next to the originals. Returns the new ids.
 */
export function pasteClipboard(store: ConfiguratorStore): string[] {
  const state = store.getState()
  const clip = state.clipboard
  if (!clip?.items.length || !state.project || state.readOnly || state.walkMode || state.attachment || state.seriesDraft) return []
  const unknown = clip.items.find((item) => !Object.hasOwn(state.catalog, item.catalogId))
  if (unknown) { store.setState({ interactionNotice: `Prodotto ${unknown.catalogId} non presente nel catalogo` }); return [] }
  const fresh = new Map(clip.items.map((item) => [item.id, nanoid(8)]))
  const rename = (id: string) => fresh.get(id) ?? id
  let placed: PlacedCopies | null = null
  let notice = ''
  if (clip.hangers.length) {
    for (const steps of holeSearch()) {
      const attempt = copiesOnHoles(state, state.project, clip, steps, rename)
      if (attempt.valid) {
        placed = attempt
        notice = steps === 0 ? 'sugli stessi fori' : `${Math.abs(steps)} ${Math.abs(steps) === 1 ? 'foro' : 'fori'} più in ${steps > 0 ? 'alto' : 'basso'}`
        break
      }
      // The supports are gone: no hole will do.
      if (/non è più nella scena/.test(attempt.error ?? '')) break
    }
  }
  if (!placed) {
    const free = copiesNextTo(state, state.project, clip, rename)
    placed = free
    notice = clip.hangers.length ? 'accanto agli originali (nessun foro libero)' : free.crowded ? 'accanto agli originali: controlla le collisioni' : 'accanto agli originali'
  }
  const ids = placed.items.map((item) => item.id)
  store.getState().insertItems(placed.items, placed.joints, ids)
  store.setState({ interactionNotice: `${done('Incollat', ids.length)} ${notice}` })
  return ids
}

/** Copy the selection and paste it at once, leaving the clipboard as it was. */
export function duplicateSelection(store: ConfiguratorStore): string[] {
  const previous = store.getState().clipboard
  if (!copySelection(store)) return []
  const ids = pasteClipboard(store)
  store.setState({ clipboard: previous })
  return ids
}

/** Select every part that travels with `id`. */
export function selectAssembly(store: ConfiguratorStore, id: string): void {
  const project = store.getState().project
  if (!project) return
  const members = assemblyMembers(project.items, jointsOf(project), id)
  store.getState().selectMany([id, ...project.items.filter((item) => members.has(item.id) && item.id !== id).map((item) => item.id)])
}
