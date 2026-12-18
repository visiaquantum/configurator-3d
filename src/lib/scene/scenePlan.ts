import { nanoid } from 'nanoid'
import type { ConfiguratorState, ConfiguratorStore } from '../state/store'
import type { Anchor, CatalogItem, ItemSnapPoint, PlacedItem, Vec3 } from '../types'
import type { SceneAction, ScenePlan } from '../io/scenePlan'
import { selectCanMove, selectCollisionBounds, selectEffectiveAnchors } from '../state/selectors'
import { validationForState } from '../state/readiness'
import { normalizeProductCode } from '../assembly/manifest'
import { addItemToScene, setMirrorPairDistance, snapAssemblyToAnchor } from './commands'
import { anchorConstraintOf, anchorOffsetRule, restoreLiveItems, rotateAssembly, ruleAnchorOffset } from './itemMovement'
import { computeAnchorPlacement, computeAttachmentPreview, isAnchorPoint } from './attachment'
import { hostHoleSides, hostPointStates, productFitsOnPoint, productsForPoint } from './addOnPoint'
import type { HoleSide, HostPointState } from './addOnPoint'
import { MIRROR_PAIR_RULE, mirrorPairConstraint, mirrorPairDistances } from './mirrorPair'
import { confirmBodyCut, crossesBody } from './bodyCut'
import { snapsForItem } from './mating'
import { rotateVector } from './geometry'
import { own } from '../util/record'

/**
 * Runs a scene plan (`io/scenePlan.ts`) on a configurator, one step after
 * the other, with the commands the interface uses: a part lands where the
 * catalogue's rules seat it, or the step says why it does not. The run stops
 * at the first step that fails and is one undo entry.
 *
 * Steps are asynchronous because the scene loads the products they need
 * (`settle`): size, points and rules of a product come from its GLB.
 */
export interface SceneStepResult {
  action: SceneAction
  status: 'done' | 'failed' | 'skipped'
  /** Default (Italian) account of what the step did, or why it could not. */
  message: string
  /** Items the step created or acted on. */
  itemIds: string[]
}

export interface ScenePlanResult {
  steps: SceneStepResult[]
  /** Every step ran. */
  completed: boolean
  /** Whether the run changed the project (then one undo takes it back). */
  changed: boolean
  /** Item id of each name the plan gave. */
  refs: Record<string, string>
  /** Items the plan created. */
  created: string[]
  /** Validation errors of the scene the run leaves (default Italian text). */
  issues: string[]
}

export interface SceneNeeds {
  /** Catalogue ids whose size, points and rules must be loaded. */
  products: string[]
  /** Placed items whose live model must be in the scene. */
  items: string[]
}

export interface ScenePlanOptions {
  /** Products to register first (an object generated with the plan). */
  products?: CatalogItem[]
  /** Wait for the scene to load what a step needs; default `waitForScene`. */
  settle?: (store: ConfiguratorStore, needs: SceneNeeds) => Promise<void> | void
}

class StepError extends Error {}

type StepOutcome = { message: string; itemIds: string[] }

interface Run {
  store: ConfiguratorStore
  settle: NonNullable<ScenePlanOptions['settle']>
  refs: Map<string, string>
  /** Items a `rotate` step turned: an anchor step leaves them as they are. */
  turned: Set<string>
  created: string[]
}

const hydrated = (state: ConfiguratorState, catalogId: string) => !!own(state.itemSizes, catalogId) && Object.hasOwn(state.itemSnaps, catalogId)
const assetFailed = (state: ConfiguratorState, catalogId: string) => !!(own(state.assetErrors, `preload:${catalogId}`) || own(state.assetErrors, `product:${catalogId}`))
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })
const mm = (metres: number) => Math.round(metres * 10000) / 10
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/**
 * Default `settle`: asks the scene for the products (`preloadProducts`, read
 * by `CandidateLoaders`) and waits until they are loaded and the items have
 * their live model. A model that fails to load ends the wait; the step then
 * reports it.
 */
export async function waitForScene(store: ConfiguratorStore, needs: SceneNeeds, timeoutMs = 20000): Promise<void> {
  const waiting = () => {
    const state = store.getState()
    return needs.products.some((id) => !hydrated(state, id) && !assetFailed(state, id)) || needs.items.some((id) => {
      const item = state.project?.items.find((entry) => entry.id === id)
      return !!item && !state.itemRegistry.has(id) && !own(state.assetErrors, id) && !assetFailed(state, item.catalogId)
    })
  }
  const state = store.getState()
  const missing = needs.products.filter((id) => !hydrated(state, id))
  if (missing.length) state.setPreloadProducts([...new Set([...state.preloadProducts, ...missing])])
  const start = Date.now()
  while (waiting()) {
    if (Date.now() - start > timeoutMs) throw new StepError('I modelli non si sono caricati in tempo')
    await sleep(30)
  }
}

const live = (run: Run) => run.store.getState()

function itemOf(run: Run, name: string): PlacedItem {
  const id = run.refs.get(name) ?? name
  const item = live(run).project?.items.find((entry) => entry.id === id)
  if (!item) throw new StepError(`«${name}» non è nella scena`)
  return item
}

function productOf(run: Run, name: string): CatalogItem {
  const { catalog } = live(run)
  const direct = own(catalog, name)
  if (direct) return direct
  const code = normalizeProductCode(name)
  const found = Object.values(catalog).find((entry) => normalizeProductCode(entry.id) === code || (!!entry.code && normalizeProductCode(entry.code) === code))
  if (!found) throw new StepError(`Il prodotto «${name}» non è in catalogo`)
  return found
}

const labelOf = (run: Run, item: PlacedItem) => own(live(run).catalog, item.catalogId)?.label ?? item.catalogId

/** Load what a step needs and bring the live models to the saved poses; throws when a model is missing. */
async function ready(run: Run, products: string[], items: string[]): Promise<void> {
  const placed = items.flatMap((id) => live(run).project?.items.find((entry) => entry.id === id) ?? [])
  const needs = { products: [...new Set([...products, ...placed.map((item) => item.catalogId)])], items }
  await run.settle(run.store, needs)
  const state = live(run)
  const unloaded = needs.products.find((id) => !hydrated(state, id))
  if (unloaded) throw new StepError(`Il modello di «${own(state.catalog, unloaded)?.label ?? unloaded}» non è disponibile`)
  const absent = placed.find((item) => !state.itemRegistry.has(item.id))
  if (absent) throw new StepError(`Il modello di «${labelOf(run, absent)}» non è nella scena`)
  restoreLiveItems(state)
}

/** Outward direction of a product's front, from the points of its front face, in the item frame. */
function frontOf(points: ItemSnapPoint[]): Vec3 | null {
  const outer = points.find((point) => point.kind === 'frontale_est' && point.normal)?.normal
  if (outer) return outer
  const inner = points.find((point) => point.kind === 'frontale_int' && point.normal)?.normal
  return inner ? inner.map((value) => -value) as Vec3 : null
}

export type EnclosureWall = 'left' | 'right' | 'front' | 'rear'

/**
 * The wall of the enclosure nearest to `anchor` and the horizontal direction
 * from it into the enclosure, or null without bounds. Scene frame: +X is the
 * right side, -Z the cab.
 */
export function wallAt(state: Pick<ConfiguratorState, 'interiorBBox' | 'enclosureBBox'>, anchor: Anchor): { wall: EnclosureWall; inward: Vec3 } | null {
  const bounds = selectCollisionBounds(state)
  if (!bounds) return null
  const walls: Array<{ distance: number; wall: EnclosureWall; inward: Vec3 }> = [
    { distance: anchor.position[0] - bounds.min[0], wall: 'left', inward: [1, 0, 0] },
    { distance: bounds.max[0] - anchor.position[0], wall: 'right', inward: [-1, 0, 0] },
    { distance: anchor.position[2] - bounds.min[2], wall: 'front', inward: [0, 0, 1] },
    { distance: bounds.max[2] - anchor.position[2], wall: 'rear', inward: [0, 0, -1] },
  ]
  return walls.reduce((nearest, wall) => (wall.distance < nearest.distance ? wall : nearest))
}

const basePointsOf = (state: ConfiguratorState, item: PlacedItem) =>
  snapsForItem(item, state.itemSnaps, state.itemRules).filter((point) => isAnchorPoint(state, item.id, point.id))

function anchorOf(state: ConfiguratorState, name: string): Anchor {
  const anchors = selectEffectiveAnchors(state)
  const anchor = anchors.find((entry) => entry.id === name) ?? anchors.find((entry) => entry.id.toLowerCase() === name.toLowerCase())
  if (!anchor) throw new StepError(anchors.length ? `Ancoraggio «${name}» non trovato: il veicolo ha ${anchors.map((entry) => entry.id).join(', ')}` : 'Il veicolo non ha ancoraggi')
  return anchor
}

async function add(run: Run, action: Extract<SceneAction, { op: 'add' }>): Promise<StepOutcome> {
  const product = productOf(run, action.product)
  const id = addItemToScene(run.store, product, { select: false })
  run.refs.set(action.ref, id)
  run.created.push(id)
  await ready(run, [product.id], [id])
  return { message: `${product.label} aggiunto`, itemIds: [id] }
}

async function rotate(run: Run, action: Extract<SceneAction, { op: 'rotate' }>): Promise<StepOutcome> {
  const item = itemOf(run, action.item)
  await ready(run, [], [item.id])
  if (!selectCanMove(live(run), item.id)) throw new StepError(`${labelOf(run, item)} è bloccato o fissato al veicolo`)
  if (action.degrees % 360 !== 0) rotateAssembly(run.store, item.id, action.degrees * Math.PI / 180)
  run.turned.add(item.id)
  return { message: `${labelOf(run, item)} ruotato di ${action.degrees}°`, itemIds: [item.id] }
}

async function anchor(run: Run, action: Extract<SceneAction, { op: 'anchor' }>): Promise<StepOutcome> {
  const { store } = run
  const id = itemOf(run, action.item).id
  await ready(run, [], [id])
  const target = anchorOf(live(run), action.anchor)
  const label = labelOf(run, itemOf(run, id))
  if (!selectCanMove(live(run), id)) throw new StepError(`${label} è bloccato o fissato al veicolo`)
  if (basePointsOf(live(run), itemOf(run, id)).length === 0) {
    // No base point: the product is seated by its centre, as from the inspector.
    snapAssemblyToAnchor(store, id, target.id)
    if (anchorConstraintOf(itemOf(run, id))?.target !== target.id) throw new StepError(`${label} non può essere ancorato a ${target.id}`)
    return { message: `${label} ancorato a ${target.id}`, itemIds: [id] }
  }
  // The front looks into the vehicle, away from the wall the anchor is on.
  const front = frontOf(snapsForItem(itemOf(run, id), live(run).itemSnaps, live(run).itemRules))
  const inward = wallAt(live(run), target)?.inward
  let turned = false
  if (front && inward && !run.turned.has(id)) {
    const yaw = itemOf(run, id).rotation[1]
    const facing = (quarters: number) => dot(rotateVector(front, [0, yaw + quarters * Math.PI / 2, 0]), inward)
    const quarters = [1, 2, 3].reduce((best, candidate) => (facing(candidate) > facing(best) + 1e-6 ? candidate : best), 0)
    if (quarters) {
      rotateAssembly(store, id, quarters * Math.PI / 2)
      restoreLiveItems(live(run))
      turned = true
    }
  }
  const state = live(run)
  const item = itemOf(run, id)
  const rule = anchorOffsetRule(state, item.catalogId)
  const distance: Vec3 = [...(ruleAnchorOffset(rule) ?? [0, 0, 0])]
  const ignored: string[] = []
  for (const [axis, index, value] of [['x', 0, action.distanceX], ['z', 2, action.distanceZ]] as const) {
    if (value === undefined) continue
    if (rule?.[axis] !== undefined) distance[index] = value
    else ignored.push(axis.toUpperCase())
  }
  const points = basePointsOf(state, item)
  // Rear base point first: the product then stands from the anchor inwards.
  // The item's own points: a mirrored twin has its front on the other side.
  const ahead = frontOf(snapsForItem(item, state.itemSnaps, state.itemRules))
  const candidates = action.point
    ? points.filter((point) => point.id === action.point)
    : ahead ? [...points].sort((a, b) => dot(a.position, ahead) - dot(b.position, ahead)) : points
  if (!candidates.length) throw new StepError(`${label} non ha il punto di base «${action.point}»: ha ${points.map((point) => point.id).join(', ')}`)
  const placements = candidates.map((point) => ({ point, result: computeAnchorPlacement(state, id, point.id, target, distance) }))
  const chosen = placements.find((entry) => entry.result.valid && !entry.result.limited) ?? placements.find((entry) => entry.result.valid)
  if (!chosen) throw new StepError(`${label} non può stare su ${target.id}: ${placements[0].result.error ?? 'posizione non valida'}`)
  state.updateItems(chosen.result.patches)
  restoreLiveItems(live(run))
  const notes = [
    ...(turned ? ['girato con il fronte verso l’interno'] : []),
    ...(chosen.result.limited ? ['distanza ridotta per restare nel vano'] : []),
    ...(ignored.length ? [`distanza su ${ignored.join(' e ')} non regolabile per questo prodotto`] : []),
  ]
  return { message: `${label} ancorato a ${target.id} con «${chosen.point.label ?? chosen.point.id}»${notes.length ? ` (${notes.join('; ')})` : ''}`, itemIds: [id] }
}

async function mirror(run: Run, action: Extract<SceneAction, { op: 'mirror' }>): Promise<StepOutcome> {
  const { store } = run
  const id = itemOf(run, action.item).id
  await ready(run, [], [id])
  const item = itemOf(run, id)
  const label = labelOf(run, item)
  const rule = own(live(run).itemRules, item.catalogId)?.find((entry) => entry.rule === MIRROR_PAIR_RULE)
  if (!rule) throw new StepError(`${label} non prevede una coppia speculare`)
  const allowed = mirrorPairDistances(rule)
  const nearest = allowed.reduce((best, value) => (Math.abs(value - action.distance) < Math.abs(best - action.distance) ? value : best), allowed[0] ?? action.distance)
  // A length said in centimetres rounds the catalogue's millimetres.
  if (Math.abs(nearest - action.distance) > 0.0015) throw new StepError(`Distanza ${mm(action.distance)} mm non ammessa per ${label}: ${allowed.map(mm).join(', ')} mm`)
  const had = mirrorPairConstraint(item)?.target
  setMirrorPairDistance(store, id, nearest)
  const pair = mirrorPairConstraint(itemOf(run, id))
  if (!pair?.target || Math.abs((pair.distance ?? 0) - nearest) > 1e-9) throw new StepError(`La coppia di ${label} non può essere creata o spostata (componente bloccato)`)
  if (action.ref) run.refs.set(action.ref, pair.target)
  if (!had) run.created.push(pair.target)
  await ready(run, [], [id, pair.target])
  // A twin that lands outside takes the anchored pair back in, as one body.
  let limited = false
  const state = live(run)
  const held = anchorConstraintOf(itemOf(run, id))
  const seat = held?.point ? selectEffectiveAnchors(state).find((entry) => entry.id === held.target) : undefined
  if (held?.point && seat && selectCanMove(state, id)) {
    const placement = computeAnchorPlacement(state, id, held.point, seat, held.offset ?? [0, 0, 0])
    if (placement.valid && placement.limited) {
      state.updateItems(placement.patches)
      restoreLiveItems(live(run))
      limited = true
    }
  }
  return {
    message: `${had ? 'Coppia speculare portata' : 'Gemello speculare creato'} a ${mm(nearest)} mm${limited ? ' (coppia spostata dall’ancoraggio per restare nel vano)' : ''}`,
    itemIds: [id, pair.target],
  }
}

const naturally = new Intl.Collator('en', { numeric: true })

/** The holes of `host` that take `product`, lowest first, on the face asked for (inner by default). */
function holesFor(state: ConfiguratorState, host: PlacedItem, product: CatalogItem, side: HoleSide | undefined): HostPointState[] {
  const sides = hostHoleSides(state, host.id)
  const face = side ?? (sides.includes('inner') ? 'inner' : sides[0])
  return hostPointStates(state, host.id, face)
    .filter((entry) => productsForPoint(state, host, entry.point).includes(product.id))
    .sort((a, b) => (a.heightMm ?? Infinity) - (b.heightMm ?? Infinity) || naturally.compare(a.point.id, b.point.id))
}

type Placed = { ok: true; id: string; warning?: string } | { ok: false; reason: string; message: string }

/** A part may pass the end of its support by this much and still count as within it. */
const WITHIN_HOST = 0.002

/**
 * One new `product` on a point of `host`, seated as «add on a hole» seats it;
 * refused on a wheel arch and, with `inside`, where it would reach out of the
 * enclosure or past the top or the bottom of its support (a single part may:
 * the interface warns and allows it).
 */
async function placeOn(run: Run, host: PlacedItem, product: CatalogItem, pointId: string, inside = false): Promise<Placed> {
  const state = live(run)
  const id = nanoid(8)
  const fit = productFitsOnPoint(state, host.id, pointId, id).find((entry) => entry.catalogId === product.id)
  if (!fit) return { ok: false, reason: 'incompatible', message: 'il punto non prende questo prodotto' }
  const pose = fit.preview?.patches.find((entry) => entry.id === id)?.patch
  if (fit.status !== 'fits' || !fit.preview || !pose?.position || !pose.rotation) return { ok: false, reason: fit.status, message: fit.message }
  const part: PlacedItem = { id, catalogId: product.id, position: pose.position, rotation: pose.rotation }
  if (crossesBody({ ...state, project: { ...state.project!, items: [...state.project!.items, part] } }, id)) return { ok: false, reason: 'relief', message: 'urta il passaruota' }
  if (inside && fit.preview.warning) return { ok: false, reason: 'outside', message: 'esce dal vano' }
  const height = own(state.itemSizes, product.id)?.[1] ?? 0
  const hostHeight = own(state.itemSizes, host.catalogId)?.[1] ?? Infinity
  if (inside && (part.position[1] < host.position[1] - WITHIN_HOST || part.position[1] + height > host.position[1] + hostHeight + WITHIN_HOST)) {
    return { ok: false, reason: 'beyond', message: 'sporge oltre il supporto' }
  }
  state.insertItems([part], fit.preview.joints.filter((joint) => joint.sourceItemId === id || joint.targetItemId === id))
  run.created.push(id)
  await ready(run, [], [id])
  return { ok: true, id, ...(fit.preview.warning ? { warning: fit.preview.warning } : {}) }
}

async function hang(run: Run, action: Extract<SceneAction, { op: 'hang' }>): Promise<StepOutcome> {
  const product = productOf(run, action.product)
  const hostId = itemOf(run, action.host).id
  await ready(run, [product.id], [hostId])
  const host = itemOf(run, hostId)
  const holes = holesFor(live(run), host, product, action.side)
  if (!holes.length) throw new StepError(`${labelOf(run, host)} non ha fori per ${product.label}`)
  const entry = action.point ? holes.find((candidate) => candidate.point.id === action.point) : holes[(action.hole ?? 1) - 1]
  if (!entry) throw new StepError(action.point ? `Il punto «${action.point}» di ${labelOf(run, host)} non prende ${product.label}` : `Foro ${action.hole} inesistente: ${labelOf(run, host)} ne ha ${holes.length} per ${product.label}`)
  const number = holes.indexOf(entry) + 1
  const placed = entry.status === 'free' ? await placeOn(run, host, product, entry.point.id) : { ok: false as const, reason: entry.status, message: entry.message }
  if (!placed.ok) throw new StepError(`${product.label} non va sul foro ${number} di ${labelOf(run, host)}: ${placed.message}`)
  if (action.ref) run.refs.set(action.ref, placed.id)
  return { message: `${product.label} appeso al foro ${number} di ${labelOf(run, host)}${placed.warning ? ` (attenzione: ${placed.warning})` : ''}`, itemIds: [placed.id] }
}

async function fill(run: Run, action: Extract<SceneAction, { op: 'fill' }>): Promise<StepOutcome> {
  const product = productOf(run, action.product)
  const hostId = itemOf(run, action.host).id
  await ready(run, [product.id], [hostId])
  const host = itemOf(run, hostId)
  const holes = holesFor(live(run), host, product, action.side)
  if (!holes.length) throw new StepError(`${labelOf(run, host)} non ha fori per ${product.label}`)
  const placed: Array<{ id: string; hole: number }> = []
  const refused = new Map<string, string>()
  for (const entry of action.from === 'top' ? [...holes].reverse() : holes) {
    if (placed.length >= (action.count ?? Infinity)) break
    if (entry.status !== 'free') { refused.set(entry.status, entry.message); continue }
    const result = await placeOn(run, itemOf(run, hostId), product, entry.point.id, true)
    if (result.ok) placed.push({ id: result.id, hole: holes.indexOf(entry) + 1 })
    else refused.set(result.reason, result.message)
  }
  if (!placed.length) throw new StepError(`Nessun ${product.label} entra su ${labelOf(run, host)}: ${[...refused.values()].join(', ') || 'nessun foro libero'}`)
  const notes = [
    ...(action.count && placed.length < action.count ? [`ne erano chiesti ${action.count}`] : []),
    ...(refused.has('relief') ? ['i fori sopra il passaruota restano liberi'] : []),
  ]
  return {
    message: `${placed.length} × ${product.label} su ${labelOf(run, host)}, ai fori ${placed.map((entry) => entry.hole).sort((a, b) => a - b).join(', ')}${notes.length ? ` (${notes.join('; ')})` : ''}`,
    itemIds: placed.map((entry) => entry.id),
  }
}

async function attach(run: Run, action: Extract<SceneAction, { op: 'attach' }>): Promise<StepOutcome> {
  const id = itemOf(run, action.item).id
  const targetId = itemOf(run, action.target).id
  await ready(run, [], [id, targetId])
  const state = live(run)
  const preview = computeAttachmentPreview(state, id, action.point, targetId, action.targetPoint)
  if (!preview.valid) throw new StepError(`${labelOf(run, itemOf(run, id))} non si aggancia a ${labelOf(run, itemOf(run, targetId))}: ${preview.error ?? 'aggancio non valido'}`)
  state.commitJoints(preview.patches, preview.joints)
  restoreLiveItems(live(run))
  return { message: `${labelOf(run, itemOf(run, id))} agganciato a ${labelOf(run, itemOf(run, targetId))}`, itemIds: [id] }
}

async function cut(run: Run, action: Extract<SceneAction, { op: 'cut' }>): Promise<StepOutcome> {
  const item = itemOf(run, action.item)
  await ready(run, [], [item.id])
  const done = confirmBodyCut(run.store, item.id)
  return { message: done ? `${labelOf(run, item)} tagliato sul passaruota e bloccato` : `${labelOf(run, item)} non attraversa un passaruota: nessun taglio`, itemIds: [item.id] }
}

function remove(run: Run, action: Extract<SceneAction, { op: 'remove' }>): StepOutcome {
  const item = itemOf(run, action.item)
  const label = labelOf(run, item)
  live(run).removeItem(item.id)
  if (live(run).project?.items.some((entry) => entry.id === item.id)) throw new StepError(`${label} non può essere rimosso`)
  restoreLiveItems(live(run))
  return { message: `${label} rimosso`, itemIds: [] }
}

const STEPS = { add, rotate, anchor, mirror, hang, fill, attach, cut, remove } as {
  [K in SceneAction['op']]: (run: Run, action: SceneAction) => Promise<StepOutcome> | StepOutcome
}

const unable = (plan: ScenePlan, message: string): ScenePlanResult => ({
  steps: plan.map((action, index) => ({ action, status: index ? 'skipped' : 'failed', message: index ? 'Non eseguito' : message, itemIds: [] })),
  completed: false, changed: false, refs: {}, created: [], issues: [],
})

/** Run `plan` on the configurator of `store`. Never throws: each step reports its own outcome. */
export async function runScenePlan(store: ConfiguratorStore, plan: ScenePlan, options: ScenePlanOptions = {}): Promise<ScenePlanResult> {
  const initial = store.getState()
  if (!initial.project || initial.readOnly || initial.walkMode) return unable(plan, 'Il progetto non è modificabile')
  if (initial.attachment || initial.seriesDraft) return unable(plan, 'Concludi prima l’operazione in corso nella scena')
  const mark = { project: initial.project, past: initial.past }
  const run: Run = { store, settle: options.settle ?? waitForScene, refs: new Map(), turned: new Set(), created: [] }
  for (const product of options.products ?? []) initial.addCatalogItem(product)
  const steps: SceneStepResult[] = []
  let failed = false
  for (const action of plan) {
    if (failed) {
      steps.push({ action, status: 'skipped', message: 'Non eseguito: un passo precedente non è riuscito', itemIds: [] })
      continue
    }
    try {
      steps.push({ action, status: 'done', ...await STEPS[action.op](run, action) })
    } catch (error) {
      failed = true
      restoreLiveItems(live(run))
      steps.push({ action, status: 'failed', message: error instanceof StepError ? error.message : `Errore: ${(error as Error).message}`, itemIds: [] })
    }
  }
  const state = live(run)
  state.setPreloadProducts([])
  state.squashHistory(mark)
  const after = live(run)
  const placed = new Set(after.project?.items.map((item) => item.id))
  return {
    steps,
    completed: !failed,
    changed: after.past !== mark.past,
    refs: Object.fromEntries([...run.refs].filter(([, id]) => placed.has(id))),
    created: run.created.filter((id) => placed.has(id)),
    issues: [...new Set(validationForState(after).filter((issue) => issue.level === 'error').map((issue) => issue.message))],
  }
}
