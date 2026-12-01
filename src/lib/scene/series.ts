import { nanoid } from 'nanoid'
import type { ConfiguratorStore } from '../state/store'
import type { AssemblyView } from '../state/selectors'
import type { PlacedItem } from '../types'
import type { Joint } from '../assembly/graph'
import { isResolvedJoint } from '../assembly/graph'
import { selectSelectionIds } from '../state/selectors'
import { copiesOnHoles, partSetOf, projectWithCopies, renameCopies } from './partCopies'
import type { CopyState, PartSet } from './partCopies'
import { holeRowStep, isHoleSupport } from './holeRows'

/**
 * A series: copies of parts hung on side-panel holes, `step` holes apart, up
 * or down the same supports. Prepared in the scene with ghosts, committed as
 * one undo entry.
 */
export interface SeriesDraft {
  /** The parts the series repeats (the selection it was opened on). */
  ids: string[]
  /** 1 up, -1 down. */
  direction: 1 | -1
  /** Holes from one copy to the next. */
  step: number
  /** Copies to create. */
  count: number
}

export interface SeriesCopy {
  /** Holes from the originals. */
  steps: number
  valid: boolean
  error?: string
  items: PlacedItem[]
  /** Original part of each copy, by copy id. */
  originals: Record<string, string>
}

export interface SeriesPreview {
  /** At least one copy fits. */
  valid: boolean
  /** Why the series cannot start, or why it stops before `count`. */
  error?: string
  /** Every copy tried, the refused one last. */
  copies: SeriesCopy[]
  /** The copies that fit, in order, and their joints. */
  items: PlacedItem[]
  joints: Joint[]
  /** Distance between two holes of the supports, metres. */
  pitch?: number
}

/** Holes tried when looking for the first free spot. */
export const MAX_SERIES_HOLES = 60
/** More copies than any support carries. */
export const MAX_SERIES_COPIES = 60

type SeriesState = CopyState & Pick<AssemblyView, 'readOnly' | 'walkMode'>

/** The parts a series repeats, or why the selection cannot make one. */
export function seriesParts(state: SeriesState, ids: string[]): PartSet | { error: string } {
  if (!state.project || state.readOnly || state.walkMode) return { error: 'Il progetto non è modificabile' }
  if (!ids.length) return { error: 'Seleziona i componenti appesi ai fianchi' }
  const set = partSetOf(state, ids, 'assembly')
  if (set.items.some((item) => isHoleSupport(state, item.catalogId))) return { error: 'La serie ripete i componenti appesi ai fori, non i fianchi' }
  if (!set.hangers.length) return { error: 'I componenti selezionati non sono appesi ai fori di un fianco' }
  if (set.hangers.some((joint) => !isResolvedJoint(joint))) return { error: 'Attendi il caricamento degli agganci' }
  return set
}

/** Distance between two holes of the rows the parts hang on, metres. */
function holePitch(state: SeriesState, set: PartSet): number | undefined {
  const joint = set.hangers[0]
  if (!joint) return undefined
  const partIsSource = set.items.some((item) => item.id === joint.sourceItemId)
  const step = holeRowStep(state, partIsSource ? joint.targetItemId : joint.sourceItemId, partIsSource ? joint.targetPointId : joint.sourcePointId, 0)
  if (!step || 'error' in step) return undefined
  const next = holeRowStep(state, step.item.id, step.before.id, 1) ?? holeRowStep(state, step.item.id, step.before.id, -1)
  return next && !('error' in next) ? Math.abs(next.change[1]) : undefined
}

const previewName = (copy: number) => (id: string) => `${id}~${copy}`

/**
 * Pure preview of a series: each copy `step` holes further than the one
 * before, checked against the originals and the copies before it. It stops at
 * the first copy that does not fit (end of the row, an occupied hole, a
 * collision) and says why.
 */
export function previewSeries(state: SeriesState, draft: SeriesDraft): SeriesPreview {
  const set = seriesParts(state, draft.ids)
  if ('error' in set) return { valid: false, error: set.error, copies: [], items: [], joints: [] }
  const step = Math.max(1, Math.round(draft.step))
  const count = Math.min(MAX_SERIES_COPIES, Math.max(1, Math.round(draft.count)))
  let project = state.project!
  const copies: SeriesCopy[] = []
  const items: PlacedItem[] = []
  const joints: Joint[] = []
  let error: string | undefined
  for (let copy = 1; copy <= count; copy++) {
    const steps = copy * step * draft.direction
    const rename = previewName(copy)
    const placed = copiesOnHoles(state, project, set, steps, rename)
    copies.push({
      steps, valid: placed.valid, error: placed.error, items: placed.items,
      originals: Object.fromEntries(set.items.map((item) => [rename(item.id), item.id])),
    })
    if (!placed.valid) { error = placed.error; break }
    items.push(...placed.items)
    joints.push(...placed.joints)
    project = projectWithCopies(project, placed)
  }
  return { valid: items.length > 0, error, copies, items, joints, pitch: holePitch(state, set) }
}

let previewMemo: { deps: unknown[]; value: SeriesPreview } | null = null

/** `previewSeries`, computed once per project snapshot and draft: the panel and the scene share it. */
export function seriesPreviewFor(state: SeriesState, draft: SeriesDraft): SeriesPreview {
  const deps = [draft, state.project, state.catalog, state.assemblyManifest, state.itemSnaps, state.itemRules, state.itemSizes, state.interiorBBox, state.enclosureBBox, state.readOnly, state.walkMode]
  if (previewMemo && previewMemo.deps.every((dep, index) => dep === deps[index])) return previewMemo.value
  previewMemo = { deps, value: previewSeries(state, draft) }
  return previewMemo.value
}

/** The smallest step, in holes, at which a first copy fits in `direction`; 1 when none does. */
export function firstFreeSeriesStep(state: SeriesState, ids: string[], direction: 1 | -1): number {
  const set = seriesParts(state, ids)
  if ('error' in set) return 1
  for (let holes = 1; holes <= MAX_SERIES_HOLES; holes++) {
    const placed = copiesOnHoles(state, state.project!, set, holes * direction, previewName(1))
    if (placed.valid) return holes
    // Past the end of the row nothing further fits either.
    if (/Ultimo foro/.test(placed.error ?? '')) break
  }
  return 1
}

/** How many copies fit one after the other at `step` holes, up to `MAX_SERIES_COPIES`. */
export function seriesCapacity(state: SeriesState, draft: Omit<SeriesDraft, 'count'>): number {
  return previewSeries(state, { ...draft, count: MAX_SERIES_COPIES }).copies.filter((copy) => copy.valid).length
}

/** Open the series on the selection (or `ids`), at the first step that fits upwards. */
export function beginSeries(store: ConfiguratorStore, ids?: string[]): boolean {
  const state = store.getState()
  const parts = ids ?? selectSelectionIds(state)
  const set = seriesParts(state, parts)
  if ('error' in set) { store.setState({ interactionNotice: set.error }); return false }
  const up = firstFreeSeriesStep(state, parts, 1)
  state.setSeriesDraft({ ids: parts, direction: 1, step: up, count: 1 })
  return true
}

/** Change direction, step or count of the series being prepared. */
export function updateSeries(store: ConfiguratorStore, patch: Partial<Omit<SeriesDraft, 'ids'>>): void {
  const draft = store.getState().seriesDraft
  if (!draft) return
  const next = { ...draft, ...patch }
  next.step = Math.min(MAX_SERIES_HOLES, Math.max(1, Math.round(next.step)))
  next.count = Math.min(MAX_SERIES_COPIES, Math.max(1, Math.round(next.count)))
  store.getState().setSeriesDraft(next)
}

/** Create the copies of the series that fit, as one undo entry. Returns how many sets were created. */
export function createSeries(store: ConfiguratorStore): number {
  const state = store.getState()
  const draft = state.seriesDraft
  if (!draft) return 0
  const preview = previewSeries(state, draft)
  if (!preview.valid) { store.setState({ interactionNotice: preview.error ?? 'Nessuna copia possibile' }); return 0 }
  const fresh = new Map(preview.items.map((item) => [item.id, nanoid(8)]))
  const { items, joints } = renameCopies(preview.items, preview.joints, (id) => fresh.get(id) ?? id)
  state.insertItems(items, joints)
  const created = preview.copies.filter((copy) => copy.valid).length
  store.setState({
    interactionNotice: `Serie creata: ${created} ${created === 1 ? 'copia' : 'copie'}${created < draft.count && preview.error ? ` · ${preview.error}` : ''}`,
  })
  return created
}
