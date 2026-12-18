import { BoxGeometry, BufferGeometry, CapsuleGeometry, Color, CylinderGeometry, Euler, Float32BufferAttribute, Matrix4, Quaternion, SphereGeometry, TorusGeometry, Vector3 } from 'three'
import type { CatalogItem, Vec3 } from '../types'
import type { ShapePart, ShapeRecipe } from './shape'

/**
 * The asset of a shape recipe: its geometry, written as a binary glTF the
 * configurator loads like any catalogue product. Pure and synchronous (no
 * WebGL, no exporter), so the same recipe always gives the same bytes.
 */

const RADIAL_SEGMENTS = 32
const DEFAULT_LOOK = { color: '#9aa3ad', metalness: 0.1, roughness: 0.6 }
// Two profile segments meeting under this angle share a smooth edge.
const SMOOTH_COS = Math.cos(40 * Math.PI / 180)
const DEGREES = Math.PI / 180

/**
 * Body of revolution about Y. Each profile segment gets its own two rings, so
 * a sharp corner (a flat bottom meeting the wall) stays sharp and a gentle
 * bend (a shoulder drawn with a few points) is shaded round.
 */
function latheGeometry(profile: [number, number][]): BufferGeometry {
  let points = profile.map(([radius, y]) => [Math.max(radius, 0), y] as [number, number])
  // Outward faces need the profile bottom to top.
  if (points[points.length - 1][1] < points[0][1]) points = points.reverse()
  // An end off the axis is closed with a flat cap.
  if (points[0][0] > 0) points = [[0, points[0][1]], ...points]
  if (points[points.length - 1][0] > 0) points = [...points, [0, points[points.length - 1][1]]]
  const segments = points.slice(0, -1)
    .map((start, index) => ({ start, end: points[index + 1] }))
    .map(({ start, end }) => ({ start, end, length: Math.hypot(end[0] - start[0], end[1] - start[1]) }))
    .filter((segment) => segment.length > 1e-9)
    .map(({ start, end, length }) => ({ start, end, normal: [(end[1] - start[1]) / length, -(end[0] - start[0]) / length] as [number, number] }))
  const blend = (own: [number, number], other: [number, number] | undefined): [number, number] => {
    if (!other || own[0] * other[0] + own[1] * other[1] < SMOOTH_COS) return own
    const sum = [own[0] + other[0], own[1] + other[1]]
    const length = Math.hypot(sum[0], sum[1])
    return [sum[0] / length, sum[1] / length]
  }
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  segments.forEach((segment, index) => {
    const base = positions.length / 3
    const rings: [[number, number], [number, number]][] = [
      [segment.start, blend(segment.normal, segments[index - 1]?.normal)],
      [segment.end, blend(segment.normal, segments[index + 1]?.normal)],
    ]
    for (const [[radius, y], [normalRadius, normalY]] of rings) {
      for (let step = 0; step <= RADIAL_SEGMENTS; step++) {
        const angle = step / RADIAL_SEGMENTS * Math.PI * 2
        positions.push(radius * Math.cos(angle), y, radius * Math.sin(angle))
        normals.push(normalRadius * Math.cos(angle), normalY, normalRadius * Math.sin(angle))
      }
    }
    for (let step = 0; step < RADIAL_SEGMENTS; step++) {
      const a = base + step
      const c = a + RADIAL_SEGMENTS + 1
      // A ring on the axis is one point: its triangle would have no area.
      if (segment.start[0] > 0) indices.push(a, c, a + 1)
      if (segment.end[0] > 0) indices.push(a + 1, c, c + 1)
    }
  })
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geometry.setIndex(indices)
  return geometry
}

function partGeometry(part: ShapePart): BufferGeometry {
  switch (part.shape) {
    case 'box': return new BoxGeometry(...part.size)
    case 'sphere': return new SphereGeometry(part.radius, RADIAL_SEGMENTS, RADIAL_SEGMENTS / 2)
    case 'cylinder': return new CylinderGeometry(part.radiusTop ?? part.radius, part.radius, part.height, RADIAL_SEGMENTS)
    // Three.js builds the ring upright; a recipe's ring lies flat, axis on Y.
    case 'torus': return new TorusGeometry(part.radius, part.tube, 12, RADIAL_SEGMENTS).rotateX(Math.PI / 2)
    case 'capsule': {
      const straight = part.height - 2 * part.radius
      return straight > 1e-6 ? new CapsuleGeometry(part.radius, straight, 6, RADIAL_SEGMENTS) : new SphereGeometry(part.radius, RADIAL_SEGMENTS, RADIAL_SEGMENTS / 2)
    }
    case 'lathe': return latheGeometry(part.profile)
  }
}

interface BuiltPart {
  positions: Float32Array
  normals: Float32Array
  indices: Uint16Array | Uint32Array
  translation: Vec3
  rotation: [number, number, number, number]
  look: typeof DEFAULT_LOOK
}

interface BuiltShape {
  parts: BuiltPart[]
  min: Vec3
  max: Vec3
}

function buildShape(recipe: ShapeRecipe): BuiltShape {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  const point = new Vector3()
  const parts = recipe.parts.map((part): BuiltPart => {
    const geometry = partGeometry(part)
    const positions = geometry.getAttribute('position').array as Float32Array
    const index = geometry.getIndex()!.array
    const translation = part.position ?? [0, 0, 0]
    const [x, y, z] = part.rotationDeg ?? [0, 0, 0]
    const quaternion = new Quaternion().setFromEuler(new Euler(x * DEGREES, y * DEGREES, z * DEGREES, 'XYZ'))
    const matrix = new Matrix4().compose(new Vector3(...translation), quaternion, new Vector3(1, 1, 1))
    for (let offset = 0; offset < positions.length; offset += 3) {
      point.fromArray(positions, offset).applyMatrix4(matrix).toArray().forEach((value, axis) => {
        min[axis] = Math.min(min[axis], value)
        max[axis] = Math.max(max[axis], value)
      })
    }
    const built: BuiltPart = {
      positions: new Float32Array(positions),
      normals: new Float32Array(geometry.getAttribute('normal').array),
      indices: positions.length / 3 > 65535 ? new Uint32Array(index) : new Uint16Array(index),
      translation,
      rotation: quaternion.toArray() as [number, number, number, number],
      look: { color: part.color ?? DEFAULT_LOOK.color, metalness: part.metalness ?? DEFAULT_LOOK.metalness, roughness: part.roughness ?? DEFAULT_LOOK.roughness },
    }
    geometry.dispose()
    return built
  })
  return { parts, min, max }
}

// glTF constants.
const FLOAT = 5126
const UNSIGNED_SHORT = 5123
const UNSIGNED_INT = 5125
const ARRAY_BUFFER = 34962
const ELEMENT_ARRAY_BUFFER = 34963
const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

function encodeGLB(shape: BuiltShape): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = []
  let byteLength = 0
  const bufferViews: object[] = []
  const accessors: object[] = []
  const view = (data: Float32Array | Uint16Array | Uint32Array, target: number) => {
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: data.byteLength, target })
    chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    byteLength += data.byteLength
    const padding = (4 - byteLength % 4) % 4
    if (padding) { chunks.push(new Uint8Array(padding)); byteLength += padding }
    return bufferViews.length - 1
  }
  const materials: object[] = []
  const materialIndex = new Map<string, number>()
  const meshes: object[] = []
  // No name a GLB convention reads (`SNAP_*`, `RULE_*`, `anchor_*`): a recipe declares no point.
  const nodes: object[] = [{ name: 'shape', children: shape.parts.map((_, index) => index + 1) }]
  shape.parts.forEach((part, index) => {
    const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    part.positions.forEach((value, at) => {
      bounds.min[at % 3] = Math.min(bounds.min[at % 3], value)
      bounds.max[at % 3] = Math.max(bounds.max[at % 3], value)
    })
    const POSITION = accessors.push({ bufferView: view(part.positions, ARRAY_BUFFER), componentType: FLOAT, count: part.positions.length / 3, type: 'VEC3', ...bounds }) - 1
    const NORMAL = accessors.push({ bufferView: view(part.normals, ARRAY_BUFFER), componentType: FLOAT, count: part.normals.length / 3, type: 'VEC3' }) - 1
    const indices = accessors.push({ bufferView: view(part.indices, ELEMENT_ARRAY_BUFFER), componentType: part.indices instanceof Uint32Array ? UNSIGNED_INT : UNSIGNED_SHORT, count: part.indices.length, type: 'SCALAR' }) - 1
    const key = JSON.stringify(part.look)
    if (!materialIndex.has(key)) {
      // glTF colours are linear; a recipe's are sRGB like CSS.
      const color = new Color(part.look.color)
      materialIndex.set(key, materials.push({ pbrMetallicRoughness: { baseColorFactor: [color.r, color.g, color.b, 1], metallicFactor: part.look.metalness, roughnessFactor: part.look.roughness } }) - 1)
    }
    meshes.push({ primitives: [{ attributes: { POSITION, NORMAL }, indices, material: materialIndex.get(key) }] })
    nodes.push({ name: `part-${index + 1}`, mesh: index, translation: part.translation, rotation: part.rotation })
  })
  const document = {
    asset: { version: '2.0', generator: 'configurator-3d shape recipe' },
    scene: 0, scenes: [{ nodes: [0] }], nodes, meshes, materials, accessors, bufferViews, buffers: [{ byteLength }],
  }
  let json = new TextEncoder().encode(JSON.stringify(document))
  if (json.length % 4) {
    const padded = new Uint8Array(json.length + 4 - json.length % 4).fill(0x20)
    padded.set(json)
    json = padded
  }
  const glb = new Uint8Array(12 + 8 + json.length + 8 + byteLength)
  const header = new DataView(glb.buffer)
  header.setUint32(0, GLB_MAGIC, true)
  header.setUint32(4, 2, true)
  header.setUint32(8, glb.length, true)
  header.setUint32(12, json.length, true)
  header.setUint32(16, CHUNK_JSON, true)
  glb.set(json, 20)
  let offset = 20 + json.length
  header.setUint32(offset, byteLength, true)
  header.setUint32(offset + 4, CHUNK_BIN, true)
  offset += 8
  for (const chunk of chunks) { glb.set(chunk, offset); offset += chunk.length }
  return glb
}

/** The recipe as a binary glTF: one node per part, no texture, no marker. */
export function shapeToGLB(recipe: ShapeRecipe): Uint8Array<ArrayBuffer> {
  return encodeGLB(buildShape(recipe))
}

// One object URL per geometry for the life of the page: the same recipe must
// give the same catalogue item, or the store would reload it at every call.
const assets = new Map<string, { glbUrl: string; size: Vec3 }>()

/**
 * The catalogue item of a recipe, ready for `addItem`: its GLB as an object
 * URL, its size, and the recipe itself in `shape`, which is what the project
 * saves. A project that uses it lists the recipe in `shapes` and rebuilds the
 * item when it is opened.
 */
export function shapeCatalogItem(recipe: ShapeRecipe): CatalogItem {
  const key = JSON.stringify(recipe.parts)
  let asset = assets.get(key)
  if (!asset) {
    const shape = buildShape(recipe)
    const size = shape.max.map((value, axis) => Math.max(+(value - shape.min[axis]).toFixed(4), 0.005)) as Vec3
    asset = { glbUrl: URL.createObjectURL(new Blob([encodeGLB(shape)], { type: 'model/gltf-binary' })), size }
    assets.set(key, asset)
  }
  return {
    id: recipe.id,
    label: recipe.label,
    glbUrl: asset.glbUrl,
    size: [...asset.size],
    ...(recipe.description ? { description: recipe.description } : {}),
    shape: recipe,
  }
}
