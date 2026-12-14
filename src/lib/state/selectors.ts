import type { Anchor, ProjectData } from '../types'
import { assemblyMembers, fixedOnVehicle, jointsOf } from '../assembly/graph'
import type { Joint } from '../assembly/graph'
import type { ConfiguratorState } from './storeTypes'

/**
 * Selectors read derived data once per project snapshot. Projects are
 * immutable, so a cache keyed by the snapshot can never go stale and lets
 * every placed item ask the same question without recomputing the graph.
 */
function perProject<T>(compute: (project: ProjectData) => T): (project: ProjectData) => T {
  const cache = new WeakMap<ProjectData, T>()
  return (project) => {
    if (!cache.has(project)) cache.set(project, compute(project))
    return cache.get(project)!
  }
}

const NO_JOINTS: Joint[] = []
const NO_ANCHORS: Anchor[] = []
const NOTHING_FROZEN: ReadonlySet<string> = new Set()

const jointsByProject = perProject(jointsOf)

/** Every joint of the current project, resolved or pending. */
export const selectJoints = (state: Pick<ConfiguratorState, 'project'>): Joint[] =>
  state.project ? jointsByProject(state.project) : NO_JOINTS

const fixedByProject = perProject((project) => fixedOnVehicle(project.items))

/** Locked parts the vehicle holds, and their mirror twins: fixed, like the vehicle itself. */
export const selectVehicleFixedIds = (state: Pick<ConfiguratorState, 'project'>): ReadonlySet<string> =>
  state.project ? fixedByProject(state.project) : NOTHING_FROZEN

/**
 * What moves with `id`: its assembly, short of the parts fixed on the
 * vehicle. Joints to those are left behind by the move. A new set each call.
 */
export function selectTravellingMembers(state: Pick<ConfiguratorState, 'project'>, id: string): Set<string> {
  if (!state.project) return new Set([id])
  return assemblyMembers(state.project.items, jointsByProject(state.project), id, fixedByProject(state.project))
}

/**
 * Items gestures and commands must leave in place: the parts fixed on the
 * vehicle, and whatever moves together with a locked part.
 */
const frozenByProject = perProject((project) => {
  const joints = jointsByProject(project)
  const fixed = fixedByProject(project)
  const frozen = new Set<string>(fixed)
  for (const item of project.items) {
    if (frozen.has(item.id) || !(item.locked || item.constraints?.some((constraint) => constraint.type === 'lockAxis'))) continue
    assemblyMembers(project.items, joints, item.id, fixed).forEach((id) => frozen.add(id))
  }
  return frozen
})

export const selectFrozenIds = (state: Pick<ConfiguratorState, 'project'>): ReadonlySet<string> =>
  state.project ? frozenByProject(state.project) : NOTHING_FROZEN

/** The same editability rule for scene gestures, guided attachment and the inspector. */
export function selectCanMove(state: Pick<ConfiguratorState, 'project' | 'readOnly' | 'walkMode'>, id: string): boolean {
  return !!state.project && !state.readOnly && !state.walkMode &&
    state.project.items.some((item) => item.id === id) && !selectFrozenIds(state).has(id)
}

/** JSON-declared anchors win over the ones extracted from the enclosure GLB. */
export const selectEffectiveAnchors = (state: Pick<ConfiguratorState, 'project' | 'runtimeAnchors'>): Anchor[] =>
  state.project?.enclosure.anchors?.length ? state.project.enclosure.anchors
    : state.runtimeAnchors.length > 0 ? state.runtimeAnchors
      : state.project?.enclosure.anchors ?? NO_ANCHORS

/** Interior cargo bounds when the enclosure declares them, the whole body otherwise. */
export const selectCollisionBounds = (state: Pick<ConfiguratorState, 'interiorBBox' | 'enclosureBBox'>) =>
  state.interiorBBox ?? state.enclosureBBox

const NOTHING_SELECTED: string[] = []

/**
 * Every selected item that still exists, the primary one included. A
 * selection set aside by a plain `selectedId` change (a click, an attachment)
 * reads as that one item alone.
 */
export function selectSelectionIds(state: Pick<ConfiguratorState, 'project' | 'selectedId' | 'selectedIds'>): string[] {
  const primary = state.selectedId
  if (!primary || !state.project) return NOTHING_SELECTED
  if (!state.selectedIds.includes(primary)) return state.project.items.some((item) => item.id === primary) ? [primary] : NOTHING_SELECTED
  const existing = new Set(state.project.items.map((item) => item.id))
  return state.selectedIds.filter((id) => existing.has(id))
}

export const selectSelectedItem = (state: Pick<ConfiguratorState, 'project' | 'selectedId'>) =>
  state.project?.items.find((item) => item.id === state.selectedId) ?? null

/** A guided operation: joining parts, seating on the vehicle, adding on a hole, a series. */
export type Operation = 'attach' | 'anchor' | 'add' | 'series'

/** The operation a panel is guiding, if any. The right-click menu of a part is not one. */
export function selectOperation(state: Pick<ConfiguratorState, 'attachment' | 'seriesDraft'>): Operation | null {
  const stage = state.attachment?.stage
  if (stage === 'anchor') return 'anchor'
  if (stage === 'hole' || stage === 'product') return 'add'
  if (stage && stage !== 'menu') return 'attach'
  return state.seriesDraft ? 'series' : null
}

/**
 * The fields assembly logic reads (attachment, previews, inspector). Use with
 * `useShallow` so panels follow project and metadata changes, not every
 * pointer move of a drag.
 */
export const selectAssemblyView = (state: ConfiguratorState) => ({
  project: state.project,
  catalog: state.catalog,
  assemblyManifest: state.assemblyManifest,
  itemSnaps: state.itemSnaps,
  itemRules: state.itemRules,
  itemSizes: state.itemSizes,
  interiorBBox: state.interiorBBox,
  enclosureBBox: state.enclosureBBox,
  bodyRelief: state.bodyRelief,
  assetErrors: state.assetErrors,
  itemRegistry: state.itemRegistry,
  attachment: state.attachment,
  seriesDraft: state.seriesDraft,
  readOnly: state.readOnly,
  walkMode: state.walkMode,
  xrayEnabled: state.xrayEnabled,
})

export type AssemblyView = ReturnType<typeof selectAssemblyView>
