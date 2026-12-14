import type { AssemblyView } from '../state/selectors'
import type { ConfiguratorStore } from '../state/store'
import type { PlacedItem, Vec3 } from '../types'
import type { Joint } from '../assembly/graph'
import { assemblyMembers, dedupeJoints, isResolvedJoint, jointsOf, pointUse, withJoints } from '../assembly/graph'
import { connectionsAtPose, connectorForSnap, definitionFor } from '../assembly/manifest'
import { validateConfiguration } from '../assembly/validation'
import { itemHeight } from './assemblyPlacement'
import { restoreLiveItems } from './itemMovement'
import { holeColumnStep, holeRowStep, isHoleRowJoint, isHoleSupport } from './holeRows'

/**
 * `row`: one hole up or down the rows the part hangs on. `across`: one row
 * sideways on the outer face of the side panel (towards its front flange for
 * a positive direction), at the same height.
 */
export type SnapStepAxis = 'row' | 'across'

/**
 * Move the mounted part along its support rows, leaving the supporting frame
 * fixed. Null when the part offers no such step: it hangs on no hole row, or,
 * sideways, on holes with no row beside them.
 */
export function snapStepPreview(state: AssemblyView, id: string, direction: -1 | 1, axis: SnapStepAxis = 'row') {
  const project = state.project
  if (!project || isHoleSupport(state, project.items.find((item) => item.id === id)?.catalogId ?? '')) return null
  const current = jointsOf(project)
  const supports = current.filter((joint) => isHoleRowJoint(state, joint))
  const members = assemblyMembers(project.items, current.filter((joint) => !supports.includes(joint)), id)
  const boundary = current.filter((joint) => members.has(joint.sourceItemId) !== members.has(joint.targetItemId))
  if (!boundary.length) return null
  const fixedEnd = (joint: Joint) => members.has(joint.sourceItemId)
    ? { itemId: joint.targetItemId, pointId: joint.targetPointId } : { itemId: joint.sourceItemId, pointId: joint.sourcePointId }
  const stepOf = (joint: Joint, steps: number) => {
    const end = fixedEnd(joint)
    return (axis === 'across' ? holeColumnStep : holeRowStep)(state, end.itemId, end.pointId, steps)
  }
  if (axis === 'across' && boundary.some((joint) => !stepOf(joint, 0))) return null
  const rejected = (error: string) => ({ valid: false as const, error, patches: [], joints: current, step: 0 })
  if (state.readOnly || state.walkMode || state.attachment || state.seriesDraft) return rejected('Il componente non è modificabile')
  const moving = project.items.filter((item) => members.has(item.id))
  if (moving.some((item) => item.locked || item.constraints?.some((c) => c.type === 'lockAxis' || c.type === 'snapToAnchor') || isHoleSupport(state, item.catalogId))) return rejected('Un componente da spostare è bloccato o vincolato')
  let delta: Vec3 | undefined
  const replacements = new Map<Joint, Joint>()
  for (const joint of boundary) {
    if (!isResolvedJoint(joint)) return rejected('Attendi il caricamento degli agganci')
    const sourceFixed = !members.has(joint.sourceItemId)
    const support = stepOf(joint, direction)
    if (!support) return rejected('Gli agganci non consentono lo scorrimento sul fianco')
    if ('error' in support) return rejected(support.error)
    const { item, after, change } = support
    const connector = connectorForSnap(definitionFor(state.assemblyManifest, item.catalogId), after)
    if (pointUse(current.filter((entry) => !boundary.includes(entry)), item.id, after.id) >= (connector?.capacity ?? 1)) return rejected('Il foro adiacente è occupato')
    if (delta && change.some((value, axis) => Math.abs(value - delta![axis]) > 1e-6)) return rejected('I fianchi hanno passi diversi')
    delta = change
    replacements.set(joint, { ...joint, [sourceFixed ? 'sourcePointId' : 'targetPointId']: after.id })
  }
  if (!delta) return null
  const patches = moving.map((item) => ({ id: item.id, patch: { position: item.position.map((value, axis) => value + delta![axis]) as Vec3 } }))
  const items = project.items.map((item) => ({ ...item, ...patches.find((entry) => entry.id === item.id)?.patch }))
  const moved = new Map(items.map((item) => [item.id, item]))
  const updated = current.map((joint) => {
    const next = replacements.get(joint) ?? joint
    const source = moved.get(next.sourceItemId) as PlacedItem
    return isResolvedJoint(next) && (members.has(next.sourceItemId) || members.has(next.targetItemId))
      ? { ...next, resolvedTransform: { position: source.position, rotation: source.rotation } } : next
  })
  const joints = dedupeJoints([...updated, ...moving.flatMap((item) => connectionsAtPose(moved.get(item.id)!, moved.get(item.id)!, {
    items, itemSnaps: state.itemSnaps, itemRules: state.itemRules, manifest: state.assemblyManifest, heightOf: (placed) => itemHeight(state, placed),
  }))])
  const issue = validateConfiguration(withJoints(project, items, joints), state.catalog, state.assemblyManifest, {
    itemSnaps: state.itemSnaps, itemRules: state.itemRules, itemSizes: state.itemSizes, enclosureBounds: state.interiorBBox,
  }).find((entry) => entry.level === 'error' && entry.itemIds.some((itemId) => members.has(itemId)))
  return { valid: !issue, error: issue?.message, patches, joints, step: Math.hypot(...delta) }
}

export function stepItemSnap(store: ConfiguratorStore, id: string, direction: -1 | 1, axis: SnapStepAxis = 'row'): boolean {
  const result = snapStepPreview(store.getState(), id, direction, axis)
  if (!result?.valid) return false
  store.getState().commitJoints(result.patches, result.joints)
  restoreLiveItems(store.getState())
  store.setState({ interactionNotice: axis === 'across'
    ? `Spostato di ${Math.round(result.step * 1000)} mm verso ${direction > 0 ? 'il fronte' : 'il retro'} del fianco`
    : `Spostato di un foro verso ${direction > 0 ? 'l’alto' : 'il basso'}` })
  return true
}
