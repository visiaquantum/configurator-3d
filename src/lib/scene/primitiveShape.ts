import { Plane, Raycaster, Vector2, Vector3 } from 'three'
import type { ConfiguratorState, ConfiguratorStore } from '../state/store'
import type { Vec3 } from '../types'
import { SHAPE_ID_PREFIX } from '../io/shape'
import type { ShapeRecipe } from '../io/shape'
import { shapeCatalogItem } from '../io/shapeAsset'
import { selectCollisionBounds } from '../state/selectors'
import { reliefHeightAt } from './bodyRelief'
import { addItemToScene, nextItemPosition } from './commands'

/**
 * Classic objects made on the spot (⌘A / Ctrl+A over the scene): a box or a
 * sphere of the size typed in. Each is an ordinary shape recipe, so it is
 * saved, quoted and reopened like the objects the assistant generates.
 */

export type PrimitiveKind = 'box' | 'sphere'

export interface PrimitiveSpec {
  kind: PrimitiveKind
  /** Metres. A box uses X, Y, Z; a sphere uses `size[0]` as its diameter. */
  size: Vec3
  /** `#rrggbb`. Default: `PRIMITIVE_COLOR`. */
  color?: string
}

/** Bounds of each dimension (a sphere's diameter), metres. */
export const PRIMITIVE_LIMITS = { min: 0.005, max: 5 } as const

export const PRIMITIVE_COLOR = '#9aa7b8'

/** Catalogue ids of these objects: kept apart from the generated ones. */
export const PRIMITIVE_ID_PREFIX = `${SHAPE_ID_PREFIX}primitiva-`

export const isPrimitiveShapeId = (id: string) => id.startsWith(PRIMITIVE_ID_PREFIX)

const toMm = (metres: number) => Math.round(metres * 1000)
/** Centimetres the Italian way: one decimal at most, with a comma. */
const cmText = (mm: number) => String(+(mm / 10).toFixed(1)).replace('.', ',')

/** The dimensions a spec really uses, rounded to the millimetre. */
function specMm(spec: PrimitiveSpec): number[] {
  return spec.kind === 'sphere' ? [toMm(spec.size[0])] : spec.size.map(toMm)
}

/** Why a spec cannot be built, in Italian; null when it can. */
export function primitiveSpecError(spec: PrimitiveSpec): string | null {
  const values = spec.kind === 'sphere' ? [spec.size[0]] : spec.size
  if (values.some((value) => !Number.isFinite(value))) return 'Indica tutte le dimensioni.'
  if (values.some((value) => toMm(value) < PRIMITIVE_LIMITS.min * 1000 || toMm(value) > PRIMITIVE_LIMITS.max * 1000)) {
    return `Ogni dimensione va da ${cmText(PRIMITIVE_LIMITS.min * 1000)} a ${cmText(PRIMITIVE_LIMITS.max * 1000)} cm.`
  }
  if (spec.color !== undefined && !/^#[0-9a-f]{6}$/i.test(spec.color)) return 'Colore non valido.'
  return null
}

/** What the object is called in lists and in the quote. */
export function primitiveLabel(spec: PrimitiveSpec): string {
  const mm = specMm(spec)
  if (spec.kind === 'sphere') return `Sfera Ø ${cmText(mm[0])} cm`
  if (mm.every((value) => value === mm[0])) return `Cubo ${cmText(mm[0])} cm`
  return `Parallelepipedo ${mm.map(cmText).join(' × ')} cm`
}

/**
 * The recipe of a spec, standing on y = 0. The same size and colour give the
 * same id, so equal objects share one catalogue entry and one quote line.
 * Throws when `primitiveSpecError` refuses the spec.
 */
export function primitiveRecipe(spec: PrimitiveSpec): ShapeRecipe {
  const error = primitiveSpecError(spec)
  if (error) throw new Error(error)
  const color = (spec.color ?? PRIMITIVE_COLOR).toLowerCase()
  const mm = specMm(spec)
  const look = { color, metalness: 0.1, roughness: 0.6 }
  const id = `${PRIMITIVE_ID_PREFIX}${spec.kind === 'sphere' ? 'sfera' : 'cubo'}-${mm.join('x')}-${color.slice(1)}`
  if (spec.kind === 'sphere') {
    const radius = mm[0] / 2000
    return { id, label: primitiveLabel(spec), parts: [{ shape: 'sphere', radius, position: [0, radius, 0], ...look }] }
  }
  const size = mm.map((value) => value / 1000) as Vec3
  return { id, label: primitiveLabel(spec), parts: [{ shape: 'box', size, position: [0, size[1] / 2, 0], ...look }] }
}

/** Footprint half-extents on X and Z. */
function halfFootprint(spec: PrimitiveSpec): [number, number] {
  return spec.kind === 'sphere' ? [spec.size[0] / 2, spec.size[0] / 2] : [spec.size[0] / 2, spec.size[2] / 2]
}

/** Samples per side when reading the relief under a footprint. */
const RELIEF_SAMPLES = 16

/**
 * Where an object of `spec` stands when asked for at `point` (X/Z): inside the
 * cargo area, its base on the floor or on top of the wheel arch or step it
 * would land on. Returns the item position (base centre).
 */
export function primitivePlacement(
  state: Pick<ConfiguratorState, 'project' | 'interiorBBox' | 'enclosureBBox' | 'bodyRelief'>,
  spec: PrimitiveSpec,
  point: Vec3,
): Vec3 {
  const bounds = selectCollisionBounds(state)
  const [hx, hz] = halfFootprint(spec)
  const inside = (value: number, half: number, axis: 0 | 2) => {
    if (!bounds) return value
    const min = bounds.min[axis] + half
    const max = bounds.max[axis] - half
    return min > max ? (bounds.min[axis] + bounds.max[axis]) / 2 : Math.min(Math.max(value, min), max)
  }
  const x = inside(point[0], hx, 0)
  const z = inside(point[2], hz, 2)
  let y = nextItemPosition(state)[1]
  const relief = state.bodyRelief
  if (relief) {
    y = Math.max(y, relief.floor)
    for (let i = 0; i <= RELIEF_SAMPLES; i++) {
      for (let j = 0; j <= RELIEF_SAMPLES; j++) {
        const top = reliefHeightAt(relief, x - hx + (2 * hx * i) / RELIEF_SAMPLES, z - hz + (2 * hz * j) / RELIEF_SAMPLES)
        if (Number.isFinite(top) && top > y) y = top
      }
    }
  }
  return [x, y, z]
}

const raycaster = new Raycaster()
const pointer = new Vector2()
const floorPlane = new Plane(new Vector3(0, 1, 0), 0)
const hit = new Vector3()

/**
 * The point of the cargo floor under a screen position (client pixels), or the
 * centre of the cargo area when the ray does not reach the floor (looking up,
 * no live camera).
 */
export function floorPointAt(state: ConfiguratorState, clientX: number, clientY: number): Vec3 {
  const fallback = nextItemPosition(state)
  const refs = state.captureRefs
  if (!refs) return fallback
  const rect = refs.gl.domElement.getBoundingClientRect()
  if (!rect.width || !rect.height) return fallback
  pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
  raycaster.setFromCamera(pointer, refs.camera)
  floorPlane.constant = -fallback[1]
  const found = raycaster.ray.intersectPlane(floorPlane, hit)
  return found ? [found.x, found.y, found.z] : fallback
}

/** The keys that open the menu, as this platform writes them. */
export const PRIMITIVE_MENU_KEYS = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘A' : 'Ctrl+A'

/**
 * Keep where the pointer is over the scene (client pixels), or null when it is
 * over anything else: the canvas `element` decides. No notification.
 */
export function trackScenePointer(store: ConfiguratorStore, target: EventTarget | null, client: [number, number] | null): void {
  const pointer = store.getState().scenePointer
  pointer.client = client && target && target === store.getState().captureRefs?.gl.domElement ? client : null
}

/** Room the menu takes over the scene, pixels: it opens where it fits whole. */
const MENU_SIZE = [272, 380] as const

/**
 * Open the menu of a new object (⌘A / Ctrl+A) at a screen position, client
 * pixels: by default where the pointer is over the scene, the object going on
 * the floor under it; with the pointer off the scene, in the middle of the
 * view, the object going to the centre of the cargo area. Refused, returning
 * false, while the project is read-only, in walk mode or during another
 * operation.
 */
export function openPrimitiveMenu(store: ConfiguratorStore, client: [number, number] | null = store.getState().scenePointer.client): boolean {
  const state = store.getState()
  if (!state.project || state.readOnly || state.walkMode || state.attachment || state.seriesDraft) return false
  const rect = state.captureRefs?.gl.domElement.getBoundingClientRect()
  const fit = (value: number, size: number, room: number | undefined) => Math.max(12, room === undefined ? value : Math.min(value, room - size - 12))
  const at: [number, number] = client
    ? (rect ? [client[0] - rect.left, client[1] - rect.top] : client)
    : (rect ? [(rect.width - MENU_SIZE[0]) / 2, (rect.height - MENU_SIZE[1]) / 2] : [12, 12])
  const screen: [number, number] = [fit(at[0], MENU_SIZE[0], rect?.width), fit(at[1], MENU_SIZE[1], rect?.height)]
  state.setPrimitiveMenu({ screen, point: client ? floorPointAt(state, client[0], client[1]) : nextItemPosition(state) })
  return true
}

/**
 * Add an object of `spec` where the menu was opened (or at `point`), selected,
 * as one undo entry. Returns the new item id.
 */
export function createPrimitive(store: ConfiguratorStore, spec: PrimitiveSpec, point?: Vec3): string {
  const state = store.getState()
  const at = point ?? state.primitiveMenu?.point ?? nextItemPosition(state)
  const product = shapeCatalogItem(primitiveRecipe(spec))
  const position = primitivePlacement(state, spec, at)
  const id = addItemToScene(store, product, { position })
  store.setState({ primitiveMenu: null, interactionNotice: `${product.label} ${spec.kind === 'sphere' ? 'aggiunta' : 'aggiunto'} alla scena` })
  return id
}
