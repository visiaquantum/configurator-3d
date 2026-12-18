import type { ConfiguratorState, ConfiguratorStore } from '../state/store'
import type { CatalogItem, ItemConstraint, ItemSnapPoint, PlacedItem, Vec3 } from '../types'
import { connectorForSnap, definitionFor } from '../assembly/manifest'
import { jointsOf } from '../assembly/graph'
import type { Joint } from '../assembly/graph'
import { worldPoint } from './geometry'
import { positionForItemSnap, snapsForItem } from './mating'
import { itemHeight } from './assemblyPlacement'
import { mirrorPairConstraint } from './mirrorPair'
import { own } from '../util/record'

/**
 * Variants: the same product in another state (loaded with what it carries,
 * open, …), each a catalogue entry of its own with its GLB and size, linked
 * to the base product by `variantOf`. An item changes variant in place: its
 * `catalogId` changes, the point it hangs by stays where it is and its joints
 * are carried over, so the assembly shows what the product takes up in use.
 */

type VariantView = Pick<ConfiguratorState, 'project' | 'catalog' | 'assemblyManifest' | 'itemSnaps' | 'itemRules' | 'itemSizes' | 'readOnly' | 'walkMode'>

/** Catalogue id of the product `catalogId` is a variant of, or its own. */
export function variantBaseId(catalog: Record<string, CatalogItem>, catalogId: string): string {
  return own(catalog, catalogId)?.variantOf ?? catalogId
}

/**
 * The base product and its variants, base first, then in catalogue order.
 * Empty for a product that has no variant.
 */
export function variantFamily(catalog: Record<string, CatalogItem>, catalogId: string): CatalogItem[] {
  const baseId = variantBaseId(catalog, catalogId)
  const base = own(catalog, baseId)
  const variants = Object.values(catalog).filter((entry) => entry.variantOf === baseId && entry.id !== baseId)
  return base && variants.length ? [base, ...variants] : []
}

/** What a variant is called among its product's: its `variantLabel`, else «Base» or its label. */
export function variantName(product: CatalogItem): string {
  return product.variantLabel ?? (product.variantOf ? product.label : 'Base')
}

/** Variants of the selected item whose metadata is not loaded yet: the scene loads them, so a change is immediate. */
export function variantsToLoad(state: Pick<ConfiguratorState, 'project' | 'catalog' | 'itemSizes' | 'itemSnaps' | 'selectedId'>): string[] {
  const item = state.project?.items.find((entry) => entry.id === state.selectedId)
  if (!item) return []
  return variantFamily(state.catalog, item.catalogId).map((entry) => entry.id)
    .filter((id) => !own(state.itemSizes, id) || !Object.hasOwn(state.itemSnaps, id))
}

const hydrated = (state: VariantView, catalogId: string) => !!own(state.itemSizes, catalogId) && Object.hasOwn(state.itemSnaps, catalogId)

/**
 * The point of the new variant that stands for `pointId` of the current one:
 * the point with the same id, else the one its connector owns in the new
 * variant (a re-export may rename a marker), the nearest when it owns several.
 */
function variantPoint(state: VariantView, from: PlacedItem, to: PlacedItem, pointId: string): ItemSnapPoint | null {
  const targets = snapsForItem(to, state.itemSnaps, state.itemRules)
  const same = targets.find((point) => point.id === pointId)
  if (same) return same
  const point = snapsForItem(from, state.itemSnaps, state.itemRules).find((entry) => entry.id === pointId)
  if (!point) return null
  const connector = connectorForSnap(definitionFor(state.assemblyManifest, from.catalogId), point)
  const definition = definitionFor(state.assemblyManifest, to.catalogId)
  const candidates = connector
    ? targets.filter((entry) => connectorForSnap(definition, entry)?.id === connector.id)
    : state.assemblyManifest ? [] : targets.filter((entry) => entry.kind === point.kind)
  // Heights above the base: the two bodies need not be as tall.
  const lift = (itemHeight(state, to) - itemHeight(state, from)) / 2
  const distance = (entry: ItemSnapPoint) => Math.hypot(entry.position[0] - point.position[0], entry.position[1] + lift - point.position[1], entry.position[2] - point.position[2])
  return candidates.reduce<ItemSnapPoint | null>((best, entry) => !best || distance(entry) < distance(best) ? entry : best, null)
}

export interface VariantChange {
  /** One patch per item that changes: the item and, in a mirror pair, its twin. */
  patches: Array<{ id: string; patch: Partial<PlacedItem> }>
  /** The whole graph after the change. */
  joints: Joint[]
  /** Joints the new variant has no point for: they are released. */
  released: number
}

export type VariantPreview =
  | { status: 'ready'; change: VariantChange }
  | { status: 'current' }
  | { status: 'loading' }
  | { status: 'refused'; reason: string }

/**
 * What changing `itemId` to the variant `catalogId` does, without doing it.
 * The item keeps its rotation; the point it hangs by (a joint, else its seat
 * on an enclosure anchor, else any point both variants have) stays where it
 * is, so a variant that grows upwards grows from the same place. A mirror
 * twin changes with it: the two halves are one product. What the larger body
 * now touches is left to validation, which is the point of the variant.
 */
export function variantPreview(state: VariantView, itemId: string, catalogId: string): VariantPreview {
  const project = state.project
  const item = project?.items.find((entry) => entry.id === itemId)
  if (!project || !item) return { status: 'refused', reason: 'Componente inesistente' }
  if (item.catalogId === catalogId) return { status: 'current' }
  if (!variantFamily(state.catalog, item.catalogId).some((entry) => entry.id === catalogId)) return { status: 'refused', reason: 'Non è una variante di questo prodotto' }
  if (state.readOnly || state.walkMode) return { status: 'refused', reason: 'Sola lettura' }
  const twinId = mirrorPairConstraint(item)?.target
  const twin = twinId ? project.items.find((entry) => entry.id === twinId) : undefined
  const changing = [item, ...(twin ? [twin] : [])]
  if (changing.some((entry) => entry.locked)) return { status: 'refused', reason: 'Sblocca il componente per cambiare variante' }
  if (changing.some((entry) => entry.constraints?.some((constraint) => constraint.type === 'lockAxis'))) return { status: 'refused', reason: 'Bloccato da un vincolo d’asse del progetto' }
  if (!changing.every((entry) => hydrated(state, entry.catalogId)) || !hydrated(state, catalogId)) return { status: 'loading' }

  const graph = jointsOf(project)
  const next = new Map<string, PlacedItem>()
  const points = new Map<string, ItemSnapPoint | null>()
  for (const current of changing) {
    const swapped: PlacedItem = { ...current, catalogId }
    const mapped = (pointId: string) => {
      const key = `${current.id}:${pointId}`
      if (!points.has(key)) points.set(key, variantPoint(state, current, swapped, pointId))
      return points.get(key)!
    }
    const held = current.constraints?.find((constraint) => constraint.type === 'snapToAnchor')
    const jointPoints = graph.flatMap((joint) => [
      ...(joint.sourceItemId === current.id ? [joint.sourcePointId] : []),
      ...(joint.targetItemId === current.id ? [joint.targetPointId] : []),
    ])
    const ownPoints = snapsForItem(current, state.itemSnaps, state.itemRules).map((point) => point.id)
    const reference = [...jointPoints, ...(held?.point ? [held.point] : []), ...ownPoints].find((pointId) => mapped(pointId))
    let position = current.position
    if (reference) {
      const from = snapsForItem(current, state.itemSnaps, state.itemRules).find((point) => point.id === reference)!
      const world = worldPoint(current, from.position, itemHeight(state, current))
      const placed = positionForItemSnap(mapped(reference)!.position, current.rotation, itemHeight(state, swapped), world)
      // Rounding noise is not a move: the item stays exactly where it was.
      if (placed.some((value, axis) => Math.abs(value - current.position[axis]) > 1e-7)) position = placed.map((value) => Math.round(value * 1e6) / 1e6) as Vec3
    }
    // An anchor seat by a point follows the point; by a corner or the centre it
    // holds only while the body keeps its place and footprint.
    const before = own(state.itemSizes, current.catalogId)!
    const after = own(state.itemSizes, catalogId)!
    const sameFootprint = position === current.position && Math.abs(before[0] - after[0]) < 1e-6 && Math.abs(before[2] - after[2]) < 1e-6
    const constraints = current.constraints?.flatMap<ItemConstraint>((constraint) => {
      if (constraint.type !== 'snapToAnchor') return [constraint]
      if (!constraint.point) return sameFootprint ? [constraint] : []
      const point = mapped(constraint.point)
      return point ? [{ ...constraint, point: point.id }] : []
    })
    next.set(current.id, { ...swapped, position, ...(constraints ? { constraints } : {}) })
  }

  const definition = definitionFor(state.assemblyManifest, catalogId)
  let released = 0
  const joints = graph.flatMap<Joint>((joint) => {
    const source = next.get(joint.sourceItemId)
    const target = next.get(joint.targetItemId)
    if (!source && !target) return [joint]
    const sourcePoint = source ? points.get(`${source.id}:${joint.sourcePointId}`) ?? null : undefined
    const targetPoint = target ? points.get(`${target.id}:${joint.targetPointId}`) ?? null : undefined
    const sourceConnector = sourcePoint && connectorForSnap(definition, sourcePoint)
    const targetConnector = targetPoint && connectorForSnap(definition, targetPoint)
    // A resolved joint needs its connector on the new variant as well.
    if (sourcePoint === null || targetPoint === null || (joint.sourceConnectorId && source && !sourceConnector) || (joint.targetConnectorId && target && !targetConnector)) {
      released += 1
      return []
    }
    return [{
      ...joint,
      ...(sourcePoint ? { sourcePointId: sourcePoint.id, ...(joint.sourceConnectorId ? { sourceConnectorId: sourceConnector!.id } : {}) } : {}),
      ...(targetPoint ? { targetPointId: targetPoint.id, ...(joint.targetConnectorId ? { targetConnectorId: targetConnector!.id } : {}) } : {}),
      ...(source && joint.resolvedTransform ? { resolvedTransform: { position: source.position, rotation: source.rotation } } : {}),
    }]
  })
  const patches = changing.map((current) => {
    const { catalogId: id, position, constraints } = next.get(current.id)!
    return { id: current.id, patch: { catalogId: id, ...(position !== current.position ? { position } : {}), ...(constraints ? { constraints } : {}) } }
  })
  return { status: 'ready', change: { patches, joints, released } }
}

/**
 * Change an item (and its mirror twin) to another variant of its product, in
 * one undo entry. Returns false when `variantPreview` is not `ready`.
 */
export function setItemVariant(store: ConfiguratorStore, itemId: string, catalogId: string): boolean {
  const state = store.getState()
  const preview = variantPreview(state, itemId, catalogId)
  if (preview.status !== 'ready') return false
  state.commitJoints(preview.change.patches, preview.change.joints)
  return store.getState().project?.items.find((item) => item.id === itemId)?.catalogId === catalogId
}
