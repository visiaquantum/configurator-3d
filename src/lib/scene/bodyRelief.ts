import { Euler, Matrix4, Vector3 } from 'three'
import type { Object3D } from 'three'
import type { BodyRelief, ItemCut, PlacedItem, Vec3 } from '../types'
import { transformedBounds, visibleBodyMeshes, worldPoint } from './geometry'

/**
 * The relief of the cargo floor (wheel arches, steps) and the cuts products
 * get to clear it. The relief is a height map read from the enclosure GLB at
 * load: no catalogue data, so a new vehicle brings its wheel arches with it.
 */

export interface Bounds {
  min: Vec3
  max: Vec3
}

/** Height-map cell, metres. */
export const RELIEF_CELL = 0.01
/** Closer than this to the floor is the floor itself (an uneven survey floor included). */
export const RELIEF_MIN_HEIGHT = 0.04
/** Higher than this above the floor is wall lining, shelving or roof: wheel arches stay well below. */
export const RELIEF_MAX_HEIGHT = 0.55
/** A product grazing the relief by less than this does not cross it. */
export const RELIEF_TOLERANCE = 0.003
/** Faces steeper than this (|normal.y| below it, normal unit) are sides, not tops. */
const MIN_UP = 0.35
/** The floor is looked for this close to the bottom of the cargo area. */
const FLOOR_SEARCH = 0.1

/**
 * Height map of what rises from the cargo floor inside `interior`: for each
 * cell, the highest upward-facing surface above it, up to
 * `RELIEF_MAX_HEIGHT` over the floor. The floor level is the median of the
 * surfaces found near the bottom of the cargo area (the bottom itself when the
 * model draws no floor); cells less than `RELIEF_MIN_HEIGHT` above it are clear.
 */
export function buildBodyRelief(root: Object3D, interior: Bounds, cell = RELIEF_CELL): BodyRelief {
  root.updateWorldMatrix(true, true)
  const origin: [number, number] = [interior.min[0], interior.min[2]]
  const columns = Math.max(1, Math.ceil((interior.max[0] - interior.min[0]) / cell - 1e-9))
  const rows = Math.max(1, Math.ceil((interior.max[2] - interior.min[2]) / cell - 1e-9))
  const tops = new Float32Array(columns * rows).fill(-Infinity)
  const low = interior.min[1] - FLOOR_SEARCH
  const high = interior.min[1] + FLOOR_SEARCH + RELIEF_MAX_HEIGHT
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()

  // Every cell centre the triangle covers in plan takes the triangle's height there.
  const rasterize = () => {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z
    const ny = uz * vx - ux * vz
    const length = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx)
    if (length < 1e-12 || Math.abs(ny) < MIN_UP * length) return
    if (Math.max(a.y, b.y, c.y) < low || Math.min(a.y, b.y, c.y) > high) return
    const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z)
    if (Math.abs(d) < 1e-14) return
    const i0 = Math.max(0, Math.ceil((Math.min(a.x, b.x, c.x) - origin[0]) / cell - 0.5))
    const i1 = Math.min(columns - 1, Math.floor((Math.max(a.x, b.x, c.x) - origin[0]) / cell - 0.5))
    const j0 = Math.max(0, Math.ceil((Math.min(a.z, b.z, c.z) - origin[1]) / cell - 0.5))
    const j1 = Math.min(rows - 1, Math.floor((Math.max(a.z, b.z, c.z) - origin[1]) / cell - 0.5))
    for (let j = j0; j <= j1; j++) {
      const z = origin[1] + (j + 0.5) * cell
      for (let i = i0; i <= i1; i++) {
        const x = origin[0] + (i + 0.5) * cell
        const w1 = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d
        const w2 = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d
        const w3 = 1 - w1 - w2
        if (w1 < -1e-7 || w2 < -1e-7 || w3 < -1e-7) continue
        const y = w1 * a.y + w2 * b.y + w3 * c.y
        if (y < low || y > high) continue
        const k = j * columns + i
        if (y > tops[k]) tops[k] = y
      }
    }
  }

  for (const mesh of visibleBodyMeshes(root)) {
    const position = mesh.geometry.getAttribute('position')
    if (!position) continue
    const index = mesh.geometry.getIndex()
    const count = index ? index.count : position.count
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld)
      b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld)
      c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld)
      rasterize()
    }
  }

  const nearFloor = tops.filter((top) => top >= low && top <= interior.min[1] + FLOOR_SEARCH).sort()
  const floor = nearFloor.length > 0 ? nearFloor[Math.floor(nearFloor.length / 2)] : interior.min[1]
  const heights = new Float32Array(columns * rows).fill(NaN)
  let count = 0
  tops.forEach((top, k) => {
    if (top <= floor + RELIEF_MIN_HEIGHT || top > floor + RELIEF_MAX_HEIGHT) return
    heights[k] = top
    count += 1
  })
  return { origin, cell, columns, rows, floor, heights, count }
}

/** Cells whose centre lies inside [lo, hi] on one axis; a span thinner than a cell keeps the cell under its middle. */
function cellSpan(lo: number, hi: number, origin: number, cell: number, cells: number): [number, number] {
  let first = Math.floor((lo - origin) / cell - 0.5) + 1
  let last = Math.ceil((hi - origin) / cell - 0.5) - 1
  if (last < first) first = last = Math.floor(((lo + hi) / 2 - origin) / cell)
  return [Math.max(0, first), Math.min(cells - 1, last)]
}

/** Whether a relief cell (centre `x`/`z`, top `h`, world) is already cleared, by a confirmed cut. */
export type ReliefCleared = (x: number, z: number, h: number) => boolean

/**
 * Where the relief rises into `box` (world AABB): the footprint of the cells
 * that do, clipped to the box, from its bottom up to the highest of them; null
 * when none does. Cells `cleared` says a cut already clears are left out.
 */
export function reliefCrossing(relief: BodyRelief, box: Bounds, cleared?: ReliefCleared | null): Bounds | null {
  if (relief.count === 0) return null
  const { origin, cell, columns, rows, heights } = relief
  const [i0, i1] = cellSpan(box.min[0], box.max[0], origin[0], cell, columns)
  const [j0, j1] = cellSpan(box.min[2], box.max[2], origin[1], cell, rows)
  let top = -Infinity
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let j = j0; j <= j1; j++) {
    const z = origin[1] + (j + 0.5) * cell
    for (let i = i0; i <= i1; i++) {
      const h = heights[j * columns + i]
      if (!(h > box.min[1] + RELIEF_TOLERANCE)) continue
      const x = origin[0] + (i + 0.5) * cell
      if (cleared?.(x, z, h)) continue
      top = Math.max(top, h)
      minX = Math.min(minX, x - cell / 2); maxX = Math.max(maxX, x + cell / 2)
      minZ = Math.min(minZ, z - cell / 2); maxZ = Math.max(maxZ, z + cell / 2)
    }
  }
  if (top === -Infinity) return null
  return {
    min: [Math.max(box.min[0], minX), box.min[1], Math.max(box.min[2], minZ)],
    max: [Math.min(box.max[0], maxX), Math.min(box.max[1], top), Math.min(box.max[2], maxZ)],
  }
}

/** Height of the relief at the cell under world `x`/`z`, NaN where the floor is clear or outside the map. */
export function reliefHeightAt(relief: BodyRelief, x: number, z: number): number {
  const i = Math.floor((x - relief.origin[0]) / relief.cell)
  const j = Math.floor((z - relief.origin[1]) / relief.cell)
  if (i < 0 || j < 0 || i >= relief.columns || j >= relief.rows) return NaN
  return relief.heights[j * relief.columns + i]
}

/** World AABB of an item's body (centred box of `size`). */
export function bodyBounds(item: PlacedItem, size: Vec3): Bounds {
  return transformedBounds(item, size[1], [0, 0, 0], size)
}

/** The item's frame: world point → item's centred frame, and back. */
function itemFrame(item: PlacedItem, size: Vec3) {
  const centre = new Vector3(...worldPoint(item, [0, 0, 0], size[1]))
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(...item.rotation))
  const inverse = rotation.clone().invert()
  return {
    toLocal: (point: Vector3) => point.sub(centre).applyMatrix4(inverse),
    toWorld: (point: Vector3) => point.applyMatrix4(rotation).add(centre),
  }
}

const round = (value: number) => Math.round(value * 1e4) / 1e4

/**
 * The cut that clears the relief from an item of body `size` across `notch`
 * (its world crossing): the box it spans, in the item's centred frame and
 * clipped to the body, and the shape of the arch over it, sampled on the
 * relief's cell. Heights to a tenth of a millimetre.
 */
export function cutFromRelief(item: PlacedItem, relief: BodyRelief, notch: Bounds, size: Vec3): ItemCut | null {
  const frame = itemFrame(item, size)
  const lo = new Vector3(Infinity, Infinity, Infinity)
  const hi = new Vector3(-Infinity, -Infinity, -Infinity)
  const corner = new Vector3()
  for (let k = 0; k < 8; k++) {
    frame.toLocal(corner.set(k & 1 ? notch.max[0] : notch.min[0], k & 2 ? notch.max[1] : notch.min[1], k & 4 ? notch.max[2] : notch.min[2]))
    lo.min(corner)
    hi.max(corner)
  }
  const min = [0, 1, 2].map((axis) => round(Math.max(lo.getComponent(axis), -size[axis] / 2))) as Vec3
  const max = [0, 1, 2].map((axis) => round(Math.min(hi.getComponent(axis), size[axis] / 2))) as Vec3
  if (!min.every((value, axis) => value < max[axis])) return null
  const cell = relief.cell
  const columns = Math.max(1, Math.ceil((max[0] - min[0]) / cell - 1e-6))
  const rows = Math.max(1, Math.ceil((max[2] - min[2]) / cell - 1e-6))
  const heights: Array<number | null> = []
  const point = new Vector3()
  let top = -Infinity
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      // The relief under the middle of the cell, brought into the item's frame.
      frame.toWorld(point.set(Math.min(min[0] + (i + 0.5) * cell, max[0]), 0, Math.min(min[2] + (j + 0.5) * cell, max[2])))
      const h = reliefHeightAt(relief, point.x, point.z)
      const y = Number.isFinite(h) ? frame.toLocal(point.setY(h)).y : NaN
      if (!(y > min[1] + RELIEF_TOLERANCE)) { heights.push(null); continue }
      const height = round(Math.min(y, max[1]))
      heights.push(height)
      top = Math.max(top, height)
    }
  }
  if (top === -Infinity) return null
  return { kind: 'wheel-arch', min, max: [max[0], top, max[2]], profile: { origin: [min[0], min[2]], cell, columns, rows, heights } }
}

/**
 * The removed volume of a cut as a grid of heights over the item's X/Z
 * (item frame), NaN where nothing is removed. A cut without a profile
 * removes its whole box: one cell at its top.
 */
export function cutGrid(cut: ItemCut): { origin: [number, number]; cell: [number, number]; columns: number; rows: number; heights: Float32Array } {
  if (cut.profile) {
    const { origin, cell, columns, rows, heights } = cut.profile
    return { origin, cell: [cell, cell], columns, rows, heights: Float32Array.from(heights, (value) => value ?? NaN) }
  }
  return {
    origin: [cut.min[0], cut.min[2]],
    cell: [cut.max[0] - cut.min[0], cut.max[2] - cut.min[2]],
    columns: 1,
    rows: 1,
    heights: Float32Array.of(cut.max[1]),
  }
}

/**
 * What a cut clears: a relief cell (world centre and top) is cleared when the
 * cut, around that point in the item's frame, reaches the top. One cell of
 * slack each way absorbs the resampling between the two grids.
 */
export function cutClears(item: PlacedItem, cut: ItemCut, size: Vec3): ReliefCleared {
  const frame = itemFrame(item, size)
  const grid = cutGrid(cut)
  const point = new Vector3()
  return (x, z, h) => {
    frame.toLocal(point.set(x, h, z))
    const i = Math.floor((point.x - grid.origin[0]) / grid.cell[0])
    const j = Math.floor((point.z - grid.origin[1]) / grid.cell[1])
    if (i < -1 || j < -1 || i > grid.columns || j > grid.rows) return false
    let top = -Infinity
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const ci = i + di, cj = j + dj
        if (ci < 0 || cj < 0 || ci >= grid.columns || cj >= grid.rows) continue
        const height = grid.heights[cj * grid.columns + ci]
        if (height > top) top = height
      }
    }
    return point.y <= top + RELIEF_TOLERANCE
  }
}
