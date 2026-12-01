import type { ConfiguratorState } from '../state/store'
import type { ItemSnapPoint, PlacedItem, Vec3 } from '../types'
import type { Joint } from '../assembly/graph'
import { snapsForItem } from './mating'
import { rotateVector, worldPoint } from './geometry'
import { itemHeight } from './assemblyPlacement'
import { own } from '../util/record'

/**
 * Vertical hole rows of the supports (side panels): the steps a hung part
 * moves by, and the places a series or a pasted copy is hung at. A row is
 * either a detected series (`ItemSnapPoint.series`, ordered by height) or a
 * catalogue `snapRepeats` row (`<row>-<n>`).
 */
export type HoleRowState = Pick<ConfiguratorState, 'project' | 'catalog' | 'itemSnaps' | 'itemRules' | 'itemSizes'>

/** Products whose holes carry other parts. */
export function isHoleSupport(state: Pick<ConfiguratorState, 'catalog'>, catalogId: string): boolean {
  const product = own(state.catalog, catalogId)
  return !!(product?.snapRepeats?.length || product?.sideHoleSnaps)
}

interface RowPosition {
  /** Points of a detected series, bottom to top in the item's own frame. */
  ordered?: ItemSnapPoint[]
  rowId: string
  pitch: Vec3
  index: number
}

function rowPosition(state: HoleRowState, item: PlacedItem, pointId: string): RowPosition | null {
  const point = own(state.itemSnaps, item.catalogId)?.find((entry) => entry.id === pointId)
  if (point?.series) {
    const ordered = snapsForItem(item, state.itemSnaps, state.itemRules).filter((entry) => entry.series === point.series).sort((a, b) => a.position[1] - b.position[1])
    return { ordered, rowId: point.series, pitch: [0, 1, 0], index: ordered.findIndex((entry) => entry.id === pointId) }
  }
  const row = own(state.catalog, item.catalogId)?.snapRepeats?.find((entry) =>
    pointId.startsWith(`${entry.id}-`) && /^\d+$/.test(pointId.slice(entry.id.length + 1)))
  return row ? { rowId: row.id, pitch: row.pitch, index: Number(pointId.slice(row.id.length + 1)) } : null
}

/** True when the point belongs to a hole row of its item. */
export function onHoleRow(state: HoleRowState, itemId: string, pointId: string): boolean {
  const item = state.project?.items.find((entry) => entry.id === itemId)
  return !!item && !!rowPosition(state, item, pointId)
}

/** A joint that hangs a part on a hole row: the steps of a series and of a hung paste. */
export const isHoleRowJoint = (state: HoleRowState, joint: Joint): boolean =>
  onHoleRow(state, joint.sourceItemId, joint.sourcePointId) || onHoleRow(state, joint.targetItemId, joint.targetPointId)

export type HoleRowStep =
  | { item: PlacedItem; before: ItemSnapPoint; after: ItemSnapPoint; /** World step from `before` to `after`. */ change: Vec3 }
  | { error: string }

/**
 * The hole `steps` holes up (positive) or down the vertical row of `pointId`
 * on `itemId`, or null when the point is on no row. Refused past either end of
 * the row and on a row that is not vertical in the scene.
 */
export function holeRowStep(state: HoleRowState, itemId: string, pointId: string, steps: number): HoleRowStep | null {
  const item = state.project?.items.find((entry) => entry.id === itemId)
  const row = item && rowPosition(state, item, pointId)
  if (!item || !row) return null
  const pitch = rotateVector(row.pitch, item.rotation)
  if (Math.abs(pitch[0]) > 1e-6 || Math.abs(pitch[2]) > 1e-6 || Math.abs(pitch[1]) < 1e-6) return { error: 'La serie di fori non è verticale' }
  const points = row.ordered ? undefined : snapsForItem(item, state.itemSnaps, state.itemRules)
  const at = (index: number) => row.ordered ? row.ordered[index] : points!.find((point) => point.id === `${row.rowId}-${index}`)
  const before = at(row.index)
  const after = at(row.index + steps * Math.sign(pitch[1]))
  if (!before || !after) return { error: steps > 0 ? 'Ultimo foro superiore raggiunto' : 'Ultimo foro inferiore raggiunto' }
  const height = itemHeight(state, item)
  const a = worldPoint(item, before.position, height)
  const b = worldPoint(item, after.position, height)
  const change = b.map((value, axis) => value - a[axis]) as Vec3
  if (Math.abs(change[0]) > 1e-6 || Math.abs(change[2]) > 1e-6 || change[1] * steps < 0 || (steps !== 0 && change[1] === 0)) {
    return { error: 'La serie di fori non è verticale' }
  }
  return { item, before, after, change }
}
