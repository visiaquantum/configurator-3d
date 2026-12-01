import { Euler, Matrix4, Plane, Vector3 } from 'three'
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

/**
 * Where the relief rises into `box` (world AABB): the footprint of the cells
 * that do, clipped to the box, from its bottom up to the highest of them; null
 * when none does. Cells inside `cleared` (the world box of a confirmed cut)
 * are left out.
 */
export function reliefCrossing(relief: BodyRelief, box: Bounds, cleared?: Bounds | null): Bounds | null {
  if (relief.count === 0) return null
  const { origin, cell, columns, rows, heights } = relief
  const [i0, i1] = cellSpan(box.min[0], box.max[0], origin[0], cell, columns)
  const [j0, j1] = cellSpan(box.min[2], box.max[2], origin[1], cell, rows)
  const half = cell / 2 + 1e-6
  let top = -Infinity
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let j = j0; j <= j1; j++) {
    const z = origin[1] + (j + 0.5) * cell
    for (let i = i0; i <= i1; i++) {
      const h = heights[j * columns + i]
      if (!(h > box.min[1] + RELIEF_TOLERANCE)) continue
      const x = origin[0] + (i + 0.5) * cell
      if (cleared && h <= cleared.max[1] + RELIEF_TOLERANCE &&
        x >= cleared.min[0] - half && x <= cleared.max[0] + half &&
        z >= cleared.min[2] - half && z <= cleared.max[2] + half) continue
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

/** World AABB of an item's body (centred box of `size`). */
export function bodyBounds(item: PlacedItem, size: Vec3): Bounds {
  return transformedBounds(item, size[1], [0, 0, 0], size)
}

const round = (value: number) => Math.round(value * 1e4) / 1e4

/**
 * The cut that removes `notch` (world AABB) from an item of body `size`, in the
 * item's centred frame and clipped to its body, to a tenth of a millimetre.
 */
export function cutFromCrossing(item: PlacedItem, notch: Bounds, size: Vec3): ItemCut | null {
  const centre = new Vector3(...worldPoint(item, [0, 0, 0], size[1]))
  const inverse = new Matrix4().makeRotationFromEuler(new Euler(...item.rotation)).invert()
  const min = new Vector3(Infinity, Infinity, Infinity)
  const max = new Vector3(-Infinity, -Infinity, -Infinity)
  const corner = new Vector3()
  for (let k = 0; k < 8; k++) {
    corner.set(k & 1 ? notch.max[0] : notch.min[0], k & 2 ? notch.max[1] : notch.min[1], k & 4 ? notch.max[2] : notch.min[2])
      .sub(centre).applyMatrix4(inverse)
    min.min(corner)
    max.max(corner)
  }
  const cut: ItemCut = {
    kind: 'wheel-arch',
    min: [0, 1, 2].map((axis) => round(Math.max(min.getComponent(axis), -size[axis] / 2))) as Vec3,
    max: [0, 1, 2].map((axis) => round(Math.min(max.getComponent(axis), size[axis] / 2))) as Vec3,
  }
  return cut.min.every((value, axis) => value < cut.max[axis]) ? cut : null
}

/** World AABB of a cut on its item. */
export function cutWorldBounds(item: PlacedItem, cut: ItemCut, size: Vec3): Bounds {
  const centre = cut.min.map((value, axis) => (value + cut.max[axis]) / 2) as Vec3
  const extent = cut.max.map((value, axis) => value - cut.min[axis]) as Vec3
  return transformedBounds(item, size[1], centre, extent)
}

/**
 * Clipping planes, in the item's centred frame, whose common clipped side is
 * the cut (for `clipIntersection`). A face of the cut within a cell of the
 * body's own face is left open, so the cut never leaves a sliver at the edge
 * and never fights the body's faces.
 */
export function cutClippingPlanes(cut: ItemCut, size: Vec3, margin = RELIEF_CELL + 0.001): Plane[] {
  const planes: Plane[] = []
  for (const axis of [0, 1, 2]) {
    const half = size[axis] / 2
    const normal = new Vector3()
    if (cut.min[axis] > -half + margin) planes.push(new Plane(normal.clone().setComponent(axis, -1), cut.min[axis]))
    if (cut.max[axis] < half - margin) planes.push(new Plane(normal.clone().setComponent(axis, 1), -cut.max[axis]))
  }
  // A cut through the whole body hides all of it.
  return planes.length > 0 ? planes : [new Plane(new Vector3(0, 1, 0), -1e9)]
}
