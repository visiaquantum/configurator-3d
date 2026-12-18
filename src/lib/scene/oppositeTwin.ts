import { nanoid } from 'nanoid'
import type { ConfiguratorStore } from '../state/store'
import type { AssemblyView } from '../state/selectors'
import type { ItemSnapPoint, OppositeTwinRule, PlacedItem, Vec3 } from '../types'
import type { Joint } from '../assembly/graph'
import { jointsOf } from '../assembly/graph'
import { definitionFor } from '../assembly/manifest'
import { attachmentPointStates, computeAttachmentPreview } from './attachment'
import { withNewPart } from './addOnPoint'
import { snapsForItem } from './mating'

/**
 * The `oppositeTwin` manifest rule: a product that comes in facing pairs on
 * its support. A cross rail hung on the front holes of a side panel gets a
 * mirrored twin on the back holes at the same height, so the two angles face
 * each other and carry what goes between them. The twin is a part like any
 * other once created: its own joint, no link to the first one.
 */

/** Id of the virtual part a preview is worked out on. */
const PREVIEW_ID = 'opposite-twin-preview'
/** Two host points face each other below this dot product of their directions. */
const FACING_MAX_DOT = -0.9
/** How far from straight across the facing hole may be, metres. */
const FACING_TOLERANCE = 0.005

/** Where the mirrored twin of a part goes, or why it cannot be created. */
export interface OppositeTwinPlan {
  valid: boolean
  /** Default (Italian) explanation when it cannot be created. */
  error?: string
  /** The support the part hangs on. */
  hostId?: string
  /** The support's point the twin goes on. */
  pointId?: string
  /** The twin, placed and mirrored. */
  twin?: PlacedItem
  /** The joints the twin forms there. */
  joints: Joint[]
}

/** The rule of a product, if its manifest declares it. */
export function oppositeTwinRule(state: Pick<AssemblyView, 'assemblyManifest'>, catalogId: string): OppositeTwinRule | undefined {
  return definitionFor(state.assemblyManifest, catalogId)?.oppositeTwin
}

const refused = (error: string, extra: Partial<OppositeTwinPlan> = {}): OppositeTwinPlan => ({ valid: false, error, joints: [], ...extra })
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Distance between two points of a part, leaving out what lies along `normal`. */
function distanceAcross(a: ItemSnapPoint, b: ItemSnapPoint, normal: Vec3): number {
  const delta = a.position.map((value, axis) => value - b.position[axis]) as Vec3
  const along = dot(delta, normal)
  return Math.hypot(...delta.map((value, axis) => value - along * normal[axis]))
}

/**
 * The mirrored twin of `itemId` on the opposite face of its support: null for
 * a product without the rule, else the placed twin with its joints, or the
 * reason there is none (not hung yet, no facing hole, hole taken, collision).
 * The facing hole is the one the twin's connector may go on whose direction
 * opposes the hole in use, straight across from it. Pure.
 */
export function oppositeTwinPlan(state: AssemblyView, itemId: string, newItemId: string = PREVIEW_ID): OppositeTwinPlan | null {
  const project = state.project
  const item = project?.items.find((entry) => entry.id === itemId)
  const rule = item && oppositeTwinRule(state, item.catalogId)
  if (!project || !item || !rule) return null
  const hung = jointsOf(project).flatMap((joint) =>
    joint.sourceItemId === itemId && joint.sourceConnectorId === rule.connector ? [{ pointId: joint.sourcePointId, hostId: joint.targetItemId, hostPointId: joint.targetPointId }]
      : joint.targetItemId === itemId && joint.targetConnectorId === rule.connector ? [{ pointId: joint.targetPointId, hostId: joint.sourceItemId, hostPointId: joint.sourcePointId }]
        : [])[0]
  if (!hung) return refused('Aggancia prima il componente ai fori di un fianco')
  const host = project.items.find((entry) => entry.id === hung.hostId)
  const used = host && snapsForItem(host, state.itemSnaps, state.itemRules).find((point) => point.id === hung.hostPointId)
  if (!host || !used?.normal) return refused('Il punto di aggancio non ha una direzione', { hostId: hung.hostId })
  const direction = used.normal

  const twin: PlacedItem = { id: newItemId, catalogId: item.catalogId, position: [...item.position], rotation: [...item.rotation], ...(item.mirrored ? {} : { mirrored: true }) }
  const view = withNewPart(state, twin)
  const source = { itemId: newItemId, pointId: hung.pointId }
  const facing = attachmentPointStates(view, host.id, source)
    .filter((entry) => entry.status !== 'incompatible' && entry.point.id !== used.id && !!entry.point.normal && dot(entry.point.normal, direction) <= FACING_MAX_DOT)
    .map((entry) => ({ entry, distance: distanceAcross(entry.point, used, direction) }))
    .filter((candidate) => candidate.distance <= FACING_TOLERANCE)
    .sort((a, b) => a.distance - b.distance)[0]?.entry
  if (!facing) return refused('Nessun foro corrispondente sul lato opposto', { hostId: host.id })
  const there = { hostId: host.id, pointId: facing.point.id }
  if (facing.status !== 'free') return refused(facing.status === 'occupied' ? 'Il lato opposto è già occupato' : facing.message, there)

  const preview = computeAttachmentPreview(view, newItemId, hung.pointId, host.id, facing.point.id)
  const pose = preview.patches.find((entry) => entry.id === newItemId)?.patch
  if (!preview.valid || !pose?.position || !pose.rotation) {
    return refused(preview.reason === 'collision' ? 'Non entra sul lato opposto: urta un altro pezzo' : preview.error ?? 'Non entra sul lato opposto', there)
  }
  return {
    valid: true, ...there,
    twin: { ...twin, position: pose.position, rotation: pose.rotation },
    joints: preview.joints.filter((joint) => joint.sourceItemId === newItemId || joint.targetItemId === newItemId),
  }
}

/** Create the mirrored twin of `itemId` on the opposite face of its support, joined, as one undo entry. Returns its id. */
export function createOppositeTwin(store: ConfiguratorStore, itemId: string): string | null {
  const state = store.getState()
  if (state.readOnly || state.walkMode) return null
  const plan = oppositeTwinPlan(state, itemId, nanoid(8))
  if (!plan) return null
  if (!plan.valid || !plan.twin) {
    store.setState({ interactionNotice: plan.error ?? 'Componente specchiato non disponibile' })
    return null
  }
  state.insertItems([plan.twin], plan.joints, [plan.twin.id])
  store.setState({ interactionNotice: 'Componente specchiato creato sul lato opposto' })
  return plan.twin.id
}
