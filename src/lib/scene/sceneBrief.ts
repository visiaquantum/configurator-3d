import type { ConfiguratorState } from '../state/store'
import type { Vec3 } from '../types'
import { selectCollisionBounds, selectEffectiveAnchors } from '../state/selectors'
import { validationForState } from '../state/readiness'
import { definitionFor } from '../assembly/manifest'
import { compatibleCatalogIds } from '../assembly/compatibility'
import { jointsOf } from '../assembly/graph'
import { anchorConstraintOf } from './itemMovement'
import { MIRROR_PAIR_RULE, mirrorPairConstraint, mirrorPairDistances } from './mirrorPair'
import { wallAt } from './scenePlan'
import type { EnclosureWall } from './scenePlan'
import { own } from '../util/record'

/**
 * What an author of scene plans (a language model) needs to know about a
 * configurator: the vehicle and its anchors, the products and how they go
 * together, what is placed. Plain data, metres unless the name says mm;
 * scene frame: Y up, +X the right side, -Z the cab.
 */
export interface SceneBrief {
  vehicle: {
    label?: string
    /** Inner space of the cargo area. */
    interior: { min: Vec3; max: Vec3 } | null
    anchors: Array<{ id: string; position: Vec3; wall: EnclosureWall | null }>
  }
  products: Array<{
    id: string
    code?: string
    label: string
    category?: string
    /** Width, height, depth. */
    sizeMm?: Vec3
    /** Seats on the vehicle's anchors by a base point. */
    anchorable?: true
    /** Comes in mirrored pairs; the spacings its model allows, once loaded. */
    mirrorPair?: true
    pairDistances?: number[]
    /** Spacings of the pair of supports it hangs between. */
    bays?: number[]
    /** Products it joins to. */
    joins?: string[]
    variantOf?: string
    /** A generated object, not a catalogue product. */
    generated?: true
  }>
  items: Array<{
    id: string
    product: string
    position: Vec3
    rotationDeg: number
    mirrored?: true
    locked?: true
    anchor?: string
    twin?: string
    joinedTo?: string[]
  }>
  /** Validation errors of the scene as it is (default Italian text). */
  issues: string[]
}

const rounded = (vector: Vec3) => vector.map((value) => Math.round(value * 1000) / 1000) as Vec3

export function sceneBrief(state: ConfiguratorState): SceneBrief {
  const manifest = state.assemblyManifest
  const bounds = selectCollisionBounds(state)
  const items = state.project?.items ?? []
  const joints = state.project ? jointsOf(state.project) : []
  return {
    vehicle: {
      ...(state.project?.metadata?.vehicle ? { label: state.project.metadata.vehicle } : {}),
      interior: bounds ? { min: rounded(bounds.min), max: rounded(bounds.max) } : null,
      anchors: selectEffectiveAnchors(state).map((anchor) => ({ id: anchor.id, position: rounded(anchor.position), wall: wallAt(state, anchor)?.wall ?? null })),
    },
    products: Object.values(state.catalog).map((product) => {
      const definition = definitionFor(manifest, product.id)
      const size = own(state.itemSizes, product.id) ?? product.size
      const distances = own(state.itemRules, product.id)?.filter((rule) => rule.rule === MIRROR_PAIR_RULE).flatMap(mirrorPairDistances)
      const joins = definition ? compatibleCatalogIds(manifest, product.id).filter((id) => id !== product.id && !!own(state.catalog, id)) : []
      return {
        id: product.id,
        ...(product.code ? { code: product.code } : {}),
        label: product.label,
        ...(product.category ? { category: product.category } : {}),
        ...(size ? { sizeMm: size.map((value) => Math.round(value * 1000)) as Vec3 } : {}),
        ...(definition?.anchorPoints?.length ? { anchorable: true as const } : {}),
        ...(definition?.mirrorPair ? { mirrorPair: true as const } : {}),
        ...(distances?.length ? { pairDistances: distances } : {}),
        ...(definition?.bays?.length ? { bays: definition.bays } : {}),
        ...(joins.length ? { joins } : {}),
        ...(product.variantOf ? { variantOf: product.variantOf } : {}),
        ...(product.shape ? { generated: true as const } : {}),
      }
    }),
    items: items.map((item) => {
      const joined = [...new Set(joints.flatMap((joint) => joint.sourceItemId === item.id ? [joint.targetItemId] : joint.targetItemId === item.id ? [joint.sourceItemId] : []))]
      const anchor = anchorConstraintOf(item)?.target
      const twin = mirrorPairConstraint(item)?.target
      return {
        id: item.id,
        product: item.catalogId,
        position: rounded(item.position),
        rotationDeg: Math.round(item.rotation[1] * 180 / Math.PI),
        ...(item.mirrored ? { mirrored: true as const } : {}),
        ...(item.locked ? { locked: true as const } : {}),
        ...(anchor ? { anchor } : {}),
        ...(twin ? { twin } : {}),
        ...(joined.length ? { joinedTo: joined } : {}),
      }
    }),
    issues: state.project ? [...new Set(validationForState(state).filter((issue) => issue.level === 'error').map((issue) => issue.message))].slice(0, 12) : [],
  }
}
