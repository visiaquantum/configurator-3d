import type { AssemblyView } from '../state/selectors'
import type { ItemConstraint, PlacedItem, ProjectData, ValidationIssue, Vec3 } from '../types'
import type { Joint } from '../assembly/graph'
import { assemblyMembers, dedupeJoints, isResolvedJoint, jointKey, jointsOf, pointUse, withJoints } from '../assembly/graph'
import { connectionsAtPose, connectorForSnap, definitionFor } from '../assembly/manifest'
import { validateConfiguration } from '../assembly/validation'
import { containmentStep, itemHeight } from './assemblyPlacement'
import { snapPointLabel, snapsForItem } from './mating'
import { transformedBounds, worldPoint } from './geometry'
import { holeRowStep, isHoleRowJoint } from './holeRows'
import { own } from '../util/record'

/**
 * Copies of parts already in the scene, shared by copy and paste and by the
 * series: which parts travel together, how a copy is hung a number of holes
 * away on the same supports, or set down next to the originals. Pure: the
 * callers commit the result.
 */
export type CopyState = Pick<AssemblyView, 'project' | 'catalog' | 'assemblyManifest' | 'itemSnaps' | 'itemRules' | 'itemSizes' | 'interiorBBox' | 'enclosureBBox'>

/** Parts to copy: their poses, the joints among them and the ones that hang them on support holes. */
export interface PartSet {
  items: PlacedItem[]
  joints: Joint[]
  /** Joints from a part of the set to a hole row of a support outside it. */
  hangers: Joint[]
}

/** New id of each copied part. */
export type Rename = (id: string) => string

export interface PlacedCopies {
  valid: boolean
  error?: string
  /** Specific finding when the validator refused the copies. */
  reason?: ValidationIssue['reason']
  items: PlacedItem[]
  /** New joints only: among the copies and from the copies to the rest. */
  joints: Joint[]
}

/**
 * The parts of `ids` as they are now. `twins` adds the other half of each
 * mirror pair, as a delete does; `assembly` also adds everything joined to
 * them other than through a hole row, as a step along the holes does. Joints
 * to parts left outside are dropped, except the ones hanging the set on holes.
 */
export function partSetOf(state: Pick<CopyState, 'project' | 'catalog' | 'itemSnaps' | 'itemRules' | 'itemSizes'>, ids: Iterable<string>, expand: 'twins' | 'assembly'): PartSet {
  const project = state.project
  if (!project) return { items: [], joints: [], hangers: [] }
  const current = jointsOf(project)
  const byId = new Map(project.items.map((item) => [item.id, item]))
  const members = new Set<string>()
  const carried = expand === 'assembly' ? current.filter((joint) => !isHoleRowJoint(state, joint)) : []
  for (const id of ids) {
    if (!byId.has(id) || members.has(id)) continue
    for (const member of assemblyMembers(project.items, carried, id)) members.add(member)
  }
  for (const id of [...members]) {
    const twin = byId.get(id)?.constraints?.find((constraint) => constraint.type === 'mirrorPair')?.target
    if (twin && byId.has(twin)) members.add(twin)
  }
  return {
    items: project.items.filter((item) => members.has(item.id)).map((item) => structuredClone(item)),
    joints: current.filter((joint) => members.has(joint.sourceItemId) && members.has(joint.targetItemId)),
    hangers: current.filter((joint) => members.has(joint.sourceItemId) !== members.has(joint.targetItemId) && isHoleRowJoint(state, joint)),
  }
}

/** A copy is free: no anchor, lock or axis lock; a mirror link stays when both halves are copied. */
function copiedConstraints(item: PlacedItem, renamed: Map<string, string>): ItemConstraint[] | undefined {
  const kept = (item.constraints ?? []).flatMap((constraint): ItemConstraint[] => {
    if (constraint.type !== 'mirrorPair') return []
    const target = renamed.get(constraint.target)
    return target ? [{ ...constraint, target }] : []
  })
  return kept.length ? kept : undefined
}

/** Copies of `items` moved by `delta`, renamed, with the joints among them. */
function instantiate(set: Pick<PartSet, 'items' | 'joints'>, delta: Vec3, rename: Rename) {
  const renamed = new Map(set.items.map((item) => [item.id, rename(item.id)]))
  const items: PlacedItem[] = set.items.map((item) => {
    const constraints = copiedConstraints(item, renamed)
    return {
      id: renamed.get(item.id)!,
      catalogId: item.catalogId,
      position: item.position.map((value, axis) => value + delta[axis]) as Vec3,
      rotation: [...item.rotation],
      ...(item.mirrored ? { mirrored: true } : {}),
      ...(constraints ? { constraints } : {}),
    }
  })
  const joints = set.joints.map((joint) => ({ ...joint, sourceItemId: renamed.get(joint.sourceItemId)!, targetItemId: renamed.get(joint.targetItemId)! }))
  return { items, joints, renamed }
}

/**
 * Validate `items` added to `project` with `joints`: what the copies also
 * touch at their poses is joined, as on any release, and every error naming a
 * copy refuses them. Out-of-bounds included: a copy is put exactly where it
 * fits, never left for the user to bring back in.
 */
function settleCopies(state: CopyState, project: ProjectData, items: PlacedItem[], joints: Joint[]): PlacedCopies {
  const all = [...project.items, ...items]
  const heightOf = (placed: PlacedItem) => itemHeight(state, placed)
  const discovered = items.flatMap((item) => connectionsAtPose(item, item, {
    items: all, itemSnaps: state.itemSnaps, itemRules: state.itemRules, manifest: state.assemblyManifest, heightOf,
  }))
  const current = jointsOf(project)
  const existing = new Set(current.map(jointKey))
  const byId = new Map(items.map((item) => [item.id, item]))
  const added = dedupeJoints([...joints, ...discovered]).filter((joint) => !existing.has(jointKey(joint))).map((joint) => {
    const source = byId.get(joint.sourceItemId)
    return isResolvedJoint(joint) && source ? { ...joint, resolvedTransform: { position: source.position, rotation: source.rotation } } : joint
  })
  const ids = new Set(items.map((item) => item.id))
  // A finding among copies alone is the originals' own, repeated: the copies
  // are a rigid replica. Only what a copy does to the rest refuses the place.
  const issue = validateConfiguration(withJoints(project, all, [...current, ...added]), state.catalog, state.assemblyManifest, {
    itemSnaps: state.itemSnaps, itemRules: state.itemRules, itemSizes: state.itemSizes, enclosureBounds: state.interiorBBox,
  }).find((entry) => entry.level === 'error' && entry.itemIds.some((id) => ids.has(id)) &&
    (entry.itemIds.some((id) => !ids.has(id)) || entry.code === 'out-of-bounds' || entry.itemIds.length === 1))
  return { valid: !issue, error: issue?.message, reason: issue?.reason, items, joints: added }
}

/**
 * Copies of `set` hung `steps` holes up (positive) or down from where its
 * hangers are, on the same supports, against `project` (which may already
 * hold earlier copies). Each copy point lands on the shifted hole of its
 * support; the holes must be free and every hanger must take the same step.
 */
export function copiesOnHoles(state: CopyState, project: ProjectData, set: PartSet, steps: number, rename: Rename): PlacedCopies {
  const refused = (error: string): PlacedCopies => ({ valid: false, error, items: [], joints: [] })
  if (!set.hangers.length) return refused('I componenti non sono appesi ai fori di un fianco')
  const occupied = jointsOf(project)
  const parts = new Map(set.items.map((item) => [item.id, item]))
  const rowState = { ...state, project }
  let delta: Vec3 | undefined
  const hangers: Joint[] = []
  for (const joint of set.hangers) {
    if (!isResolvedJoint(joint)) return refused('Attendi il caricamento degli agganci')
    const partIsSource = parts.has(joint.sourceItemId)
    const part = parts.get(partIsSource ? joint.sourceItemId : joint.targetItemId)!
    const partPointId = partIsSource ? joint.sourcePointId : joint.targetPointId
    const support = holeRowStep(rowState, partIsSource ? joint.targetItemId : joint.sourceItemId, partIsSource ? joint.targetPointId : joint.sourcePointId, steps)
    if (!support) return refused('Il fianco a cui sono appesi non è più nella scena')
    if ('error' in support) return refused(support.error)
    const connector = connectorForSnap(definitionFor(state.assemblyManifest, support.item.catalogId), support.after)
    if (pointUse(occupied, support.item.id, support.after.id) >= (connector?.capacity ?? 1)) return refused(`${snapPointLabel(support.after)} è occupato`)
    const point = snapsForItem(part, state.itemSnaps, state.itemRules).find((entry) => entry.id === partPointId)
    if (!point) return refused('Punto di aggancio non disponibile')
    const hole = worldPoint(support.item, support.after.position, itemHeight(state, support.item))
    const here = worldPoint(part, point.position, itemHeight(state, part))
    const change = hole.map((value, axis) => value - here[axis]) as Vec3
    // Seated parts agree to well under the joint tolerance; supports at other pitches do not.
    if (delta && change.some((value, axis) => Math.abs(value - delta![axis]) > 1e-3)) return refused('I fianchi hanno passi diversi')
    delta ??= change
    hangers.push({ ...joint, [partIsSource ? 'targetPointId' : 'sourcePointId']: support.after.id })
  }
  const { items, joints, renamed } = instantiate(set, delta!, rename)
  const hung = hangers.map((joint) => ({
    ...joint,
    sourceItemId: renamed.get(joint.sourceItemId) ?? joint.sourceItemId,
    targetItemId: renamed.get(joint.targetItemId) ?? joint.targetItemId,
  }))
  return settleCopies(state, project, items, [...joints, ...hung])
}

/** World box around the parts of a set, from their sizes. */
function setBounds(state: CopyState, items: PlacedItem[]) {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const item of items) {
    const product = own(state.catalog, item.catalogId)
    const size = own(state.itemSizes, item.catalogId) ?? product?.size?.map((value) => value * (product.scale ?? 1)) as Vec3 | undefined
    if (!size) continue
    const box = transformedBounds(item, size[1], [0, 0, 0], size)
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], box.min[axis])
      max[axis] = Math.max(max[axis], box.max[axis])
    }
  }
  return min.every(Number.isFinite) ? { min, max } : null
}

const FREE_GAP = 0.02

/**
 * Copies of `set` set down free next to the originals: along the van first,
 * then across it, one, two or three set widths away, at the first spot inside
 * the enclosure that touches nothing. Joints among the copies stay; none to
 * the rest. With no such spot, the nearest one is brought inside and reported.
 */
export function copiesNextTo(state: CopyState, project: ProjectData, set: PartSet, rename: Rename): PlacedCopies & { crowded: boolean } {
  const box = setBounds(state, set.items)
  const extent = box ? box.max.map((value, axis) => value - box.min[axis]) : [0.1, 0.1, 0.1]
  const candidates: Vec3[] = []
  for (const times of [1, 2, 3]) {
    const z = times * (extent[2] + FREE_GAP)
    const x = times * (extent[0] + FREE_GAP)
    candidates.push([0, 0, z], [0, 0, -z], [x, 0, 0], [-x, 0, 0])
  }
  let first: PlacedCopies | null = null
  for (const delta of candidates) {
    const { items, joints } = instantiate(set, delta, rename)
    const withCopies = { ...state, project: { ...project, items: [...project.items, ...items] } }
    const step = containmentStep(withCopies, items.map((item) => ({ id: item.id, patch: {} })))
    if (step) {
      if (!first) {
        const inside = instantiate(set, delta.map((value, axis) => value + step[axis]) as Vec3, rename)
        first = settleCopies(state, project, inside.items, inside.joints)
      }
      continue
    }
    const placed = settleCopies(state, project, items, joints)
    if (placed.valid) return { ...placed, crowded: false }
    first ??= placed
  }
  return { ...(first ?? settleCopies(state, project, instantiate(set, [0, 0, 0], rename).items, [])), crowded: true }
}

/** The same copies under other ids: previews use stable ids, commits fresh ones. */
export function renameCopies(items: PlacedItem[], joints: Joint[], rename: Rename): { items: PlacedItem[]; joints: Joint[] } {
  const renamed = new Map(items.map((item) => [item.id, rename(item.id)]))
  const to = (id: string) => renamed.get(id) ?? id
  return {
    items: items.map((item) => ({
      ...item,
      id: to(item.id),
      ...(item.constraints ? { constraints: item.constraints.map((constraint) => constraint.type === 'mirrorPair' ? { ...constraint, target: to(constraint.target) } : constraint) } : {}),
    })),
    joints: joints.map((joint) => ({ ...joint, sourceItemId: to(joint.sourceItemId), targetItemId: to(joint.targetItemId) })),
  }
}

/** The project once `copies` are in it, for the next copy of a series to be checked against. */
export const projectWithCopies = (project: ProjectData, copies: Pick<PlacedCopies, 'items' | 'joints'>): ProjectData =>
  withJoints(project, [...project.items, ...copies.items], [...jointsOf(project), ...copies.joints])
