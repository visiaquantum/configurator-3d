import { nanoid } from 'nanoid'
import { Group } from 'three'
import type { ConfiguratorStore } from '../state/store'
import type { AssemblyView } from '../state/selectors'
import type { ConnectorDefinition, ItemSnapPoint, PlacedItem } from '../types'
import { connectorForSnap, definitionFor } from '../assembly/manifest'
import { attachmentDestinationStates, attachmentPointStates, computeAttachmentPreview, selectAttachmentPoint } from './attachment'
import type { AttachmentPointState } from './attachment'
import { canMate, snapsForItem } from './mating'
import { own } from '../util/record'

/**
 * Adding a part from the part it goes on: pick a point of the host (a hole
 * of a side panel), then one of the catalogue products the rules let on it,
 * shown with whether it fits there; the new part is placed and joined in one
 * undo entry. The guided attachment the other way round, and the same rules:
 * manifest connectors, capacity, bays and collisions.
 */

/** A point of the host with the catalogue products its connector takes. */
export interface HostPointState extends AttachmentPointState {
  /** Catalogue ids the manifest lets on this point, catalogue order. */
  products: string[]
}

type Kinded = { connector: ConnectorDefinition; kind?: string }

/** One side's `compatibleWith` admits the other, by connector id or point kind. */
const admits = (a: Kinded, b: Kinded) => !a.connector.compatibleWith ||
  a.connector.compatibleWith.includes(b.connector.id) || (!!b.kind && a.connector.compatibleWith.includes(b.kind))

/**
 * Catalogue products that may go on `point` of `host`, from the manifest
 * alone (point positions and collisions come later, on the hydrated part).
 * Without a manifest, the hydrated products whose point kinds mate with it.
 */
export function productsForPoint(state: AssemblyView, host: PlacedItem, point: ItemSnapPoint): string[] {
  const products = Object.keys(state.catalog)
  if (!state.assemblyManifest) {
    return products.filter((id) => own(state.itemSnaps, id)?.some((candidate) => canMate(candidate.kind, point.kind)))
  }
  const connector = connectorForSnap(definitionFor(state.assemblyManifest, host.catalogId), point)
  if (!connector) return []
  const mine = { connector, kind: point.kind }
  return products.filter((id) => definitionFor(state.assemblyManifest, id)?.connectors.some((other) => {
    const theirs = { connector: other, kind: other.snapKind }
    return (!!connector.compatibleWith || !!other.compatibleWith) && admits(mine, theirs) && admits(theirs, mine)
  }))
}

/**
 * The face of a side panel a hole is on: the fit-out parts (drawers, shelves,
 * doors, angles) hang on the inner holes, the accessories on the outer ones.
 */
export type HoleSide = 'inner' | 'outer'

export const HOLE_SIDES: readonly HoleSide[] = ['inner', 'outer']

/** The face of a point, from its kind (`frontale_int`, `laterale_est`, …); null for points on neither (the head of a panel). */
export function holeSideOf(point: ItemSnapPoint): HoleSide | null {
  return point.kind.endsWith('_int') ? 'inner' : point.kind.endsWith('_est') ? 'outer' : null
}

/**
 * The flange of a side panel a hole is on, from the family of its kind
 * (`frontale_int`, `frontale_seat_int` → `front`): the front flange, the back
 * flange, or the lateral web between them.
 */
export type HoleFamily = 'front' | 'back' | 'lateral'

const FAMILY_OF_KIND: Record<string, HoleFamily> = { frontale: 'front', posteriore: 'back', laterale: 'lateral' }

/** The families offered on each face, in menu order: the outer face has no back holes to add on. */
export const HOLE_FAMILIES: Readonly<Record<HoleSide, readonly HoleFamily[]>> = {
  inner: ['front', 'back', 'lateral'],
  outer: ['front', 'lateral'],
}

/** The family of a hole, from the first word of its kind; null for points on neither face or of another family. */
export function holeFamilyOf(point: ItemSnapPoint): HoleFamily | null {
  if (!holeSideOf(point)) return null
  return FAMILY_OF_KIND[point.kind.split('_')[0]] ?? null
}

/**
 * Whether a point is offered for `side`: the holes of that face, and the
 * points on neither face. With `family` too, only the holes of that face and
 * family. Every point without `side`.
 */
export const onHoleSide = (point: ItemSnapPoint, side: HoleSide | undefined, family?: HoleFamily) => !side ||
  (family ? holeSideOf(point) === side && holeFamilyOf(point) === family : (holeSideOf(point) ?? side) === side)

/**
 * Points of `hostId` that take some product, free or not; the scene dims the
 * ones that are not free. With `side`, the holes of the other face are left
 * out; with `family` too, every point but the holes of that face and family.
 */
export function hostPointStates(state: AssemblyView, hostId: string, side?: HoleSide, family?: HoleFamily): HostPointState[] {
  const host = state.project?.items.find((item) => item.id === hostId)
  if (!host) return []
  return attachmentPointStates(state, hostId)
    .filter((entry) => onHoleSide(entry.point, side, family))
    .map((entry) => ({ ...entry, products: productsForPoint(state, host, entry.point) }))
    .filter((entry) => entry.products.length > 0)
}

/** True when some free point of the item (of `side` and `family`, when given) takes a catalogue product. */
export function canAddOnPoints(state: AssemblyView, hostId: string, side?: HoleSide, family?: HoleFamily): boolean {
  const host = state.project?.items.find((item) => item.id === hostId)
  if (!host || state.readOnly || state.walkMode) return false
  // Stops at the first free point that takes something: a side panel has hundreds.
  return attachmentPointStates(state, hostId).some((entry) => entry.status === 'free' && onHoleSide(entry.point, side, family) &&
    productsForPoint(state, host, entry.point).length > 0)
}

/**
 * The faces of `hostId` with holes that take some product, free or not. A
 * side panel has both, and the add starts by choosing one; a part with holes
 * on one face only (or none) needs no choice.
 */
export function hostHoleSides(state: AssemblyView, hostId: string): HoleSide[] {
  const host = state.project?.items.find((item) => item.id === hostId)
  if (!host) return []
  const sides = new Set<HoleSide>()
  for (const entry of attachmentPointStates(state, hostId)) {
    const side = holeSideOf(entry.point)
    if (!side || sides.has(side) || productsForPoint(state, host, entry.point).length === 0) continue
    sides.add(side)
    if (sides.size === HOLE_SIDES.length) break
  }
  return HOLE_SIDES.filter((side) => sides.has(side))
}

/** Whether, and how, one product goes on the chosen point. */
export type ProductFitStatus = 'fits' | 'loading' | 'error' | 'blocked' | 'occupied' | 'bay-not-allowed'

export interface ProductFit {
  catalogId: string
  status: ProductFitStatus
  /** Default (Italian) explanation. */
  message: string
  /** The product's point seated on the host point. */
  pointId?: string
  /** Joints the new part forms there (both ends of a drawer: 2). */
  joints: number
  preview?: ReturnType<typeof computeAttachmentPreview>
}

const FIT_MESSAGES: Record<ProductFitStatus, string> = {
  fits: 'Entra',
  loading: 'Verifica in corso…',
  error: 'Modello non disponibile',
  blocked: 'Non entra: urta un altro pezzo',
  occupied: 'Punto occupato',
  'bay-not-allowed': 'Campata non ammessa',
}

/** The project with the new part in it, still unplaced, so the attachment rules can be run on it. */
export function withNewPart(state: AssemblyView, part: PlacedItem): AssemblyView {
  const itemRegistry = new Map(state.itemRegistry)
  itemRegistry.set(part.id, { id: part.id, group: new Group(), localCorners: [] })
  return { ...state, project: { ...state.project!, items: [...state.project!.items, part] }, itemRegistry, attachment: null }
}

const STATUS_ORDER: ProductFitStatus[] = ['fits', 'loading', 'bay-not-allowed', 'blocked', 'occupied', 'error']

let fitsMemo: { deps: unknown[]; value: ProductFit[] } | null = null

/**
 * Every product that may go on `pointId` of `hostId`, with where and whether
 * it fits: each of its points that mates with the host point is tried, and
 * the valid seat forming the most joints wins (a drawer hung by the end that
 * also reaches the twin panel). Products still loading say so. Fits first.
 */
export function productFitsOnPoint(state: AssemblyView, hostId: string, pointId: string, newItemId: string): ProductFit[] {
  const deps = [state.project, state.catalog, state.assemblyManifest, state.itemSnaps, state.itemSizes, state.itemRules, state.interiorBBox, state.assetErrors, state.readOnly, state.walkMode, hostId, pointId, newItemId]
  if (fitsMemo && fitsMemo.deps.every((dep, index) => dep === deps[index])) return fitsMemo.value
  const host = state.project?.items.find((item) => item.id === hostId)
  const point = host && snapsForItem(host, state.itemSnaps, state.itemRules).find((entry) => entry.id === pointId)
  const fits = !host || !point ? [] : productsForPoint(state, host, point).flatMap((catalogId): ProductFit[] => {
    const fit = (status: ProductFitStatus, extra: Partial<ProductFit> = {}): ProductFit[] => [{ catalogId, status, message: FIT_MESSAGES[status], joints: 0, ...extra }]
    if (own(state.assetErrors, `preload:${catalogId}`) || own(state.assetErrors, `product:${catalogId}`)) return fit('error')
    if (!own(state.itemSizes, catalogId) || !Object.hasOwn(state.itemSnaps, catalogId)) return fit('loading')
    const part: PlacedItem = { id: newItemId, catalogId, position: [0, 0, 0], rotation: [0, 0, 0] }
    const view = withNewPart(state, part)
    let best: ProductFit | null = null
    let refusal: ProductFit | null = null
    for (const candidate of attachmentPointStates(view, newItemId)) {
      if (candidate.status !== 'free') continue
      const source = { itemId: newItemId, pointId: candidate.point.id }
      const there = attachmentPointStates(view, hostId, source).find((entry) => entry.point.id === pointId)
      if (!there || there.status === 'incompatible') continue
      if (there.status !== 'free') { refusal ??= fit(there.status === 'occupied' ? 'occupied' : 'bay-not-allowed', { pointId: source.pointId })[0]; continue }
      const preview = computeAttachmentPreview(view, newItemId, source.pointId, hostId, pointId)
      if (!preview.valid) { refusal ??= fit('blocked', { pointId: source.pointId, preview, message: preview.reason === 'collision' ? FIT_MESSAGES.blocked : preview.error ?? FIT_MESSAGES.blocked })[0]; continue }
      const joints = preview.joints.filter((joint) => joint.sourceItemId === newItemId || joint.targetItemId === newItemId).length
      if (!best || joints > best.joints) best = fit('fits', { pointId: source.pointId, preview, joints })[0]
    }
    return best ? [best] : refusal ? [refusal] : []
  }).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status))
  fitsMemo = { deps, value: fits }
  return fits
}

/** Products of the chosen point whose metadata is not loaded yet: the scene loads them. */
export function productsToLoad(state: AssemblyView): string[] {
  const interaction = state.attachment
  if (interaction?.stage !== 'product' || !interaction.sourcePointId) return []
  const host = state.project?.items.find((item) => item.id === interaction.sourceItemId)
  const point = host && snapsForItem(host, state.itemSnaps, state.itemRules).find((entry) => entry.id === interaction.sourcePointId)
  if (!host || !point) return []
  return productsForPoint(state, host, point).filter((id) => !own(state.itemSizes, id) || !Object.hasOwn(state.itemSnaps, id))
}

/**
 * Start adding a part on a point of `hostId`; with `side`, on the holes of
 * that face only (and the points on neither face); with `family` too, on the
 * holes of that face and family only (inner front holes, outer lateral ones…).
 */
export function beginAddOnPoint(store: ConfiguratorStore, hostId: string, side?: HoleSide, family?: HoleFamily): boolean {
  const state = store.getState()
  const holeFamily = side ? family : undefined
  if (!state.itemRegistry.has(hostId) || !canAddOnPoints(state, hostId, side, holeFamily)) return false
  const previous = state.attachment
  state.setAttachment(null)
  const previousXray = previous ? previous.previousXray : store.getState().xrayEnabled
  store.setState({ selectedId: hostId, selectedIds: [hostId], interactionNotice: null, xrayEnabled: true, attachment: {
    stage: 'hole', sourceItemId: hostId, newItemId: nanoid(8), previousXray,
    ...(side ? { holeSide: side } : {}), ...(holeFamily ? { holeFamily } : {}),
  } })
  return true
}

/**
 * Switch the face (and the family) whose holes are offered, while the point
 * is being chosen. Without `family`, a family in use is kept when the new face
 * has it, else the first family of the new face with a free hole taking a
 * product stands in (the first family, if none has); without a family in use,
 * every hole of the new face is offered. `null` clears the family.
 */
export function setHoleSide(store: ConfiguratorStore, side: HoleSide, family?: HoleFamily | null): boolean {
  const state = store.getState()
  const interaction = state.attachment
  if (interaction?.stage !== 'hole') return false
  const current = interaction.holeFamily
  const families = HOLE_FAMILIES[side]
  const kept = !current ? undefined : families.includes(current) ? current
    : families.find((candidate) => canAddOnPoints(state, interaction.sourceItemId, side, candidate)) ?? families[0]
  const holeFamily = family === undefined ? kept : family ?? undefined
  if (interaction.holeSide !== side || interaction.holeFamily !== holeFamily) {
    state.setAttachment({ ...interaction, holeSide: side, holeFamily, hoveredPointId: undefined, error: undefined })
  }
  return true
}

/** Choose the host point; the products it takes are offered next. */
export function chooseHostPoint(store: ConfiguratorStore, pointId: string): boolean {
  const state = store.getState()
  const interaction = state.attachment
  if (interaction?.stage !== 'hole') return false
  const entry = hostPointStates(state, interaction.sourceItemId, interaction.holeSide, interaction.holeFamily).find((candidate) => candidate.point.id === pointId)
  if (!entry || entry.status !== 'free') {
    state.setAttachment({ ...interaction, hoveredPointId: pointId, error: entry?.message ?? 'Punto non disponibile' })
    return false
  }
  state.setAttachment({ ...interaction, stage: 'product', sourcePointId: pointId, hoveredPointId: undefined, productId: undefined, hoveredProductId: undefined, error: undefined })
  return true
}

/** Preview one product on the chosen point. */
export function chooseAddProduct(store: ConfiguratorStore, catalogId: string): void {
  const interaction = store.getState().attachment
  if (interaction?.stage !== 'product') return
  store.getState().setAttachment({ ...interaction, productId: catalogId, hoveredProductId: undefined, error: undefined })
}

/** Place the chosen product and join it, as one undo entry. Returns the new id. */
export function confirmAddOnPoint(store: ConfiguratorStore): string | null {
  const state = store.getState()
  const interaction = state.attachment
  if (interaction?.stage !== 'product' || !interaction.sourcePointId || !interaction.productId || !interaction.newItemId) return null
  const fit = productFitsOnPoint(state, interaction.sourceItemId, interaction.sourcePointId, interaction.newItemId)
    .find((entry) => entry.catalogId === interaction.productId)
  const pose = fit?.preview?.patches.find((entry) => entry.id === interaction.newItemId)?.patch
  if (!fit || fit.status !== 'fits' || !fit.preview || !pose?.position || !pose.rotation) {
    state.setAttachment({ ...interaction, error: fit?.message ?? 'Componente non disponibile' })
    return null
  }
  const id = interaction.newItemId
  const joints = fit.preview.joints.filter((joint) => joint.sourceItemId === id || joint.targetItemId === id)
  state.insertItems([{ id, catalogId: fit.catalogId, position: pose.position, rotation: pose.rotation }], joints, [id])
  store.setState({ interactionNotice: fit.preview.warning ?? 'Componente aggiunto e agganciato' })
  return id
}


/** A point drawn in the scene during an attachment; the ones that are not usable are dimmed. */
export interface AttachmentMarker {
  point: ItemSnapPoint
  usable: boolean
}

/**
 * The points the scene draws on `itemId` for the current attachment stage:
 * every interface of the part being placed, every destination of the chosen
 * family (dimmed when occupied, of another bay, or where the part's footprint
 * would collide), the host points that take some product (of the chosen face and family),
 * or the host point chosen for the new part.
 */
export function attachmentMarkers(state: AssemblyView, itemId: string): AttachmentMarker[] {
  const interaction = state.attachment
  if (!interaction) return []
  const mark = (entry: AttachmentPointState) => ({ point: entry.point, usable: entry.status === 'free' })
  if (interaction.stage === 'source' && interaction.sourceItemId === itemId) return attachmentPointStates(state, itemId).map(mark)
  if (interaction.stage === 'point' && interaction.targetItemId === itemId && interaction.sourcePointId) {
    return attachmentDestinationStates(state, itemId, { itemId: interaction.sourceItemId, pointId: interaction.sourcePointId })
      .filter((entry) => entry.status !== 'incompatible').map(mark)
  }
  if (interaction.stage === 'hole' && interaction.sourceItemId === itemId) return hostPointStates(state, itemId, interaction.holeSide, interaction.holeFamily).map(mark)
  if (interaction.stage === 'product' && interaction.sourceItemId === itemId) {
    const host = state.project?.items.find((item) => item.id === itemId)
    const point = host && snapsForItem(host, state.itemSnaps, state.itemRules).find((entry) => entry.id === interaction.sourcePointId)
    return point ? [{ point, usable: true }] : []
  }
  return []
}

/** What a pick on a scene marker means at the current stage. */
export function pickAttachmentMarker(store: ConfiguratorStore, pointId: string): void {
  const stage = store.getState().attachment?.stage
  if (stage === 'hole') chooseHostPoint(store, pointId)
  else if (stage === 'source' || stage === 'point') selectAttachmentPoint(store, pointId)
}
