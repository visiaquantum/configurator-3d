import { DataTexture, FloatType, Material, Matrix4, Mesh, NearestFilter, RedFormat, Vector2, Vector4 } from 'three'
import type { Object3D } from 'three'
import type { ItemCut } from '../types'
import { cutGrid } from './bodyRelief'

/**
 * Drawing a cut product: every fragment of the item that lies below the cut's
 * height grid (item frame, bilinear between cells) is discarded, so the side
 * panel follows the wheel arch. The same uniforms serve the live materials
 * and the copies the technical drawings make; only the item's world matrix
 * changes, every frame.
 */
export interface CutUniforms {
  /** World → item's centred frame. */
  uCutInverse: { value: Matrix4 }
  uCutMap: { value: DataTexture }
  /** Item frame X/Z of the grid's corner, cell size on X/Z, columns/rows. */
  uCutOrigin: { value: Vector2 }
  uCutCell: { value: Vector2 }
  uCutGrid: { value: Vector2 }
  /** Item frame X/Z span the cut acts on: minX, minZ, maxX, maxZ. */
  uCutBounds: { value: Vector4 }
}

export function createCutUniforms(cut: ItemCut): CutUniforms {
  const grid = cutGrid(cut)
  // Cells that remove nothing go down to the bottom of the cut, so the
  // interpolation runs off the arch's edge instead of stepping.
  const bottom = cut.min[1] - 0.001
  const map = new DataTexture(grid.heights.map((value) => Number.isFinite(value) ? value : bottom), grid.columns, grid.rows, RedFormat, FloatType)
  map.minFilter = NearestFilter
  map.magFilter = NearestFilter
  map.generateMipmaps = false
  map.needsUpdate = true
  const slack = 0.0005
  return {
    uCutInverse: { value: new Matrix4() },
    uCutMap: { value: map },
    uCutOrigin: { value: new Vector2(...grid.origin) },
    uCutCell: { value: new Vector2(...grid.cell) },
    uCutGrid: { value: new Vector2(grid.columns, grid.rows) },
    uCutBounds: { value: new Vector4(cut.min[0] - slack, cut.min[2] - slack, cut.max[0] + slack, cut.max[2] + slack) },
  }
}

/** Follow the item: `matrixWorld` is its centred frame (the item group). */
export function placeCutUniforms(uniforms: CutUniforms, matrixWorld: Matrix4) {
  uniforms.uCutInverse.value.copy(matrixWorld).invert()
}

export function disposeCutUniforms(uniforms: CutUniforms) {
  uniforms.uCutMap.value.dispose()
}

const CUT_FRAGMENT_PARS = /* glsl */`
varying vec3 vCutWorld;
uniform mat4 uCutInverse;
uniform sampler2D uCutMap;
uniform vec2 uCutOrigin;
uniform vec2 uCutCell;
uniform vec2 uCutGrid;
uniform vec4 uCutBounds;
`

const CUT_FRAGMENT = /* glsl */`
{
  vec3 cutLocal = ( uCutInverse * vec4( vCutWorld, 1.0 ) ).xyz;
  if ( cutLocal.x >= uCutBounds.x && cutLocal.x <= uCutBounds.z && cutLocal.z >= uCutBounds.y && cutLocal.z <= uCutBounds.w ) {
    vec2 cutCell = ( cutLocal.xz - uCutOrigin ) / uCutCell - 0.5;
    vec2 cutMix = clamp( cutCell - floor( cutCell ), 0.0, 1.0 );
    ivec2 cutLast = ivec2( uCutGrid ) - 1;
    ivec2 cutA = clamp( ivec2( floor( cutCell ) ), ivec2( 0 ), cutLast );
    ivec2 cutB = clamp( cutA + 1, ivec2( 0 ), cutLast );
    float cutTop = mix(
      mix( texelFetch( uCutMap, cutA, 0 ).r, texelFetch( uCutMap, ivec2( cutB.x, cutA.y ), 0 ).r, cutMix.x ),
      mix( texelFetch( uCutMap, ivec2( cutA.x, cutB.y ), 0 ).r, texelFetch( uCutMap, cutB, 0 ).r, cutMix.x ),
      cutMix.y );
    if ( cutLocal.y < cutTop ) discard;
  }
}
`

// Mesh materials: the world position of the vertex, after skinning, morphs and instancing.
const MESH_VERTEX = /* glsl */`
#include <project_vertex>
{
  vec4 cutWorld = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    cutWorld = batchingMatrix * cutWorld;
  #endif
  #ifdef USE_INSTANCING
    cutWorld = instanceMatrix * cutWorld;
  #endif
  vCutWorld = ( modelMatrix * cutWorld ).xyz;
}
`

// Fat lines (LineMaterial): each quad corner is its segment's start or end.
const LINE_VERTEX = /* glsl */`
vCutWorld = ( modelMatrix * vec4( ( position.y < 0.5 ) ? instanceStart : instanceEnd, 1.0 ) ).xyz;
#include <clipping_planes_vertex>
`

function injectCut(shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, unknown> }, uniforms: CutUniforms) {
  Object.assign(shader.uniforms, uniforms)
  const line = shader.vertexShader.includes('attribute vec3 instanceStart')
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vCutWorld;')
    .replace(line ? '#include <clipping_planes_vertex>' : '#include <project_vertex>', line ? LINE_VERTEX : MESH_VERTEX)
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${CUT_FRAGMENT_PARS}`)
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${CUT_FRAGMENT}`)
}

const CUT_PROGRAM_KEY = 'item-cut'
const uncut = Material.prototype
// Not in `userData`: a material clone deep-copies that as JSON.
const appliedCuts = new WeakMap<Material, CutUniforms>()

/**
 * Draw `material` with the cut, or whole again with `null`. Every cut
 * material shares one program per material kind; the uniforms are its own.
 */
export function applyCutToMaterial(material: Material, uniforms: CutUniforms | null) {
  if (appliedCuts.get(material) === (uniforms ?? undefined)) return
  if (uniforms) {
    material.onBeforeCompile = (shader) => injectCut(shader, uniforms)
    material.customProgramCacheKey = () => CUT_PROGRAM_KEY
    appliedCuts.set(material, uniforms)
  } else {
    material.onBeforeCompile = uncut.onBeforeCompile
    material.customProgramCacheKey = uncut.customProgramCacheKey
    appliedCuts.delete(material)
  }
  material.needsUpdate = true
}

// The cut of each live item group, for the technical drawings.
const itemCuts = new WeakMap<Object3D, CutUniforms>()

/** Record the cut drawn on an item group (its centred frame), or none. */
export function setGroupCut(group: Object3D, uniforms: CutUniforms | null) {
  if (uniforms) itemCuts.set(group, uniforms)
  else itemCuts.delete(group)
}

/** The cut drawn on an item group, if any. */
export const groupCut = (group: Object3D): CutUniforms | undefined => itemCuts.get(group)

/** Apply a cut to every material of an item's own (cloned) materials. */
export function setItemCut(root: Object3D, uniforms: CutUniforms | null) {
  root.traverse((obj) => {
    if (!(obj instanceof Mesh)) return
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) applyCutToMaterial(material as Material, uniforms)
  })
}
