import type { ConfiguratorState, ConfiguratorStore } from '../state/store'
import type { ItemCut } from '../types'
import { bodyReliefCrossing, cuttableOnBody } from '../assembly/validation'
import { cutFromRelief } from './bodyRelief'
import { lockScope } from './commands'
import { own } from '../util/record'

/**
 * Cutting a side panel on a wheel arch. A side panel may be placed across the
 * arch; confirming the cut records, on each panel of its lock scope that
 * crosses it (the panel and its mirror twin), the volume the product loses,
 * shaped on the arch, and locks them where they are. The cut part is hidden
 * and no longer reported; moving the panel drops the cut.
 */

type CutState = Pick<ConfiguratorState, 'project' | 'catalog' | 'assemblyManifest' | 'itemSizes' | 'itemSnaps' | 'itemRules' | 'bodyRelief' | 'readOnly'>

export interface BodyCutPlan {
  /** The cut each crossing side panel of the scope needs. */
  cuts: Array<{ id: string; cut: ItemCut }>
  /** What the confirmation locks: the panel with its mirror twin. */
  lockIds: string[]
}

const contextOf = (state: CutState) => ({ itemSizes: state.itemSizes, itemSnaps: state.itemSnaps, itemRules: state.itemRules, bodyRelief: state.bodyRelief })

/** Whether `id` crosses the wheel arch beyond any cut it already has. */
export function crossesBody(state: CutState, id: string): boolean {
  const item = state.project?.items.find((entry) => entry.id === id)
  return !!item && !!bodyReliefCrossing(item, state.catalog, state.assemblyManifest, contextOf(state), true)
}

/**
 * The cuts confirming on `id` would make: null unless `id` is a side panel
 * crossing the arch beyond its current cut. A cut covers the whole crossing,
 * so a confirmed one is replaced, not extended.
 */
export function bodyCutPlan(state: CutState, id: string): BodyCutPlan | null {
  const items = state.project?.items ?? []
  const item = items.find((entry) => entry.id === id)
  if (!item || !cuttableOnBody(state.assemblyManifest, item.catalogId) || !crossesBody(state, id)) return null
  const scope = lockScope(state, id).ids
  const cuts = scope.flatMap((memberId) => {
    const member = items.find((entry) => entry.id === memberId)
    const size = member && own(state.itemSizes, member.catalogId)
    if (!member || !size || !cuttableOnBody(state.assemblyManifest, member.catalogId)) return []
    const notch = bodyReliefCrossing(member, state.catalog, state.assemblyManifest, contextOf(state))
    const cut = notch && state.bodyRelief && cutFromRelief(member, state.bodyRelief, notch, size)
    return cut ? [{ id: member.id, cut }] : []
  })
  return cuts.some((entry) => entry.id === id) ? { cuts, lockIds: scope } : null
}

/**
 * Cut `id` (and its twin, when it crosses too) on the wheel arch and lock the
 * pair where it is, as one undo entry. Returns false when there is nothing to cut.
 */
export function confirmBodyCut(store: ConfiguratorStore, id: string): boolean {
  const state = store.getState()
  const plan = bodyCutPlan(state, id)
  if (!state.project || state.readOnly || !plan) return false
  const cuts = new Map(plan.cuts.map((entry) => [entry.id, entry.cut]))
  state.updateItems(plan.lockIds.map((memberId) => ({
    id: memberId,
    patch: { locked: true, ...(cuts.has(memberId) ? { cut: cuts.get(memberId) } : {}) },
  })))
  return true
}

/** Give back the part a cut removed, on `id` alone. The lock stays. One undo entry. */
export function removeBodyCut(store: ConfiguratorStore, id: string): void {
  const state = store.getState()
  const item = state.project?.items.find((entry) => entry.id === id)
  if (!item?.cut || state.readOnly) return
  state.updateItem(id, { cut: undefined })
}
