import { useEffect, useMemo, useRef } from 'react'
import { Box3, BoxGeometry, Color, DoubleSide, EdgesGeometry, Mesh, MeshPhysicalMaterial, MathUtils, Vector3 } from 'three'
import type { Material, Object3D } from 'three'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { useGLTF } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import type { EnclosureData, EnclosureDoor } from '../types'
import { cargoFloorTop, visibleBodyBounds } from './geometry'
import { buildBodyRelief } from './bodyRelief'
import type { EnclosureBBox } from '../state/storeTypes'
import { createEnclosureCutaway } from './enclosureCutaway'
import { hydrateAnchorsAndHide } from '../io/anchors'
import { useConfiguratorStore, useConfiguratorStoreApi } from '../state/store'

interface Props {
  data: EnclosureData
}

// Glossy car-paint material. Reflects the Environment preset for realism.
const BODY_COLOR = '#b8babd'
const BODY_METALNESS = 0.5
const BODY_ROUGHNESS = 0.35
const BODY_CLEARCOAT = 0.9
const BODY_CLEARCOAT_ROUGHNESS = 0.05
const XRAY_OPACITY = 0.18

/**
 * Renders the enclosure GLB and extracts any embedded `anchor_*` nodes into
 * the configurator store. No physics — items are kinematic and overlap is
 * handled manually via AABB push-out, so floor/wall colliders aren't needed.
 */
export function Enclosure({ data }: Props) {
  const storeApi = useConfiguratorStoreApi()
  const gltf = useGLTF(data.glbUrl)
  const scene = useMemo(() => cloneSkeleton(gltf.scene), [gltf.scene])
  const dimensionsKey = data.dimensions?.join(',')
  const floor = data.floor
  const empty = useMemo(() => visibleBodyBounds(scene).isEmpty(), [scene])
  const setRuntimeAnchors = useConfiguratorStore((s) => s.setRuntimeAnchors)
  const setEnclosureBBox = useConfiguratorStore((s) => s.setEnclosureBBox)
  const setInteriorBBox = useConfiguratorStore((s) => s.setInteriorBBox)
  const setBodyRelief = useConfiguratorStore((s) => s.setBodyRelief)
  const xrayEnabled = useConfiguratorStore((s) => s.xrayEnabled)
  const doorsOpen = useConfiguratorStore((s) => s.doorsOpen)
  // All scene materials we mutate for xray (kept originals + freshly created
  // paint). Kept across renders so the xray effect can flip them in place.
  const materialsRef = useRef<Material[]>([])
  // Door nodes captured at scene-load and animated by the useFrame hook below.
  // basePos lets slide doors return to their original local position when closed.
  const doorsRef = useRef<
    { node: Object3D; rig: EnclosureDoor; basePos: [number, number, number]; baseRotation: number }[]
  >([])
  const targetOpenRef = useRef(0)
  const cutawayRef = useRef<ReturnType<typeof createEnclosureCutaway> | null>(null)

  // Materials: if the GLB already ships its own materials (a textured PBR
  // export), keep them and only force DoubleSide. If it has none
  // (ACIS exports with no material chunk), replace every mesh material with
  // glossy paint so the interior walls render. Either way, every material is
  // collected for the xray toggle. Old paint mats we created are disposed.
  useEffect(() => {
    type GLTFParserLike = { json?: { materials?: unknown[] } }
    const parser = (gltf as unknown as { parser?: GLTFParserLike }).parser
    const hasGltfMaterials = !!parser?.json?.materials?.length

    const createdPaints: MeshPhysicalMaterial[] = []
    const kept = new Set<Material>()
    const clonedMaterials = new Map<Material, Material>()
    const replaced = new Map<Material, MeshPhysicalMaterial>()

    const makePaint = () =>
      new MeshPhysicalMaterial({
        color: new Color(BODY_COLOR),
        metalness: BODY_METALNESS,
        roughness: BODY_ROUGHNESS,
        clearcoat: BODY_CLEARCOAT,
        clearcoatRoughness: BODY_CLEARCOAT_ROUGHNESS,
        side: DoubleSide,
      })

    const swapToPaint = (m: Material): MeshPhysicalMaterial => {
      const cached = replaced.get(m)
      if (cached) return cached
      const next = makePaint()
      replaced.set(m, next)
      createdPaints.push(next)
      return next
    }

    scene.traverse((obj) => {
      if (!(obj instanceof Mesh)) return
      if (!obj.geometry.attributes.normal) {
        obj.geometry.computeVertexNormals()
      }
      if (hasGltfMaterials) {
        const apply = (m: Material) => {
          const cached = clonedMaterials.get(m)
          if (cached) return cached
          const clone = m.clone()
          clonedMaterials.set(m, clone)
          clone.side = DoubleSide
          clone.userData.configuratorMaterial = { transparent: clone.transparent, opacity: clone.opacity, depthWrite: clone.depthWrite }
          clone.needsUpdate = true
          kept.add(clone)
          return clone
        }
        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map(apply)
        } else {
          obj.material = apply(obj.material)
        }
      } else if (Array.isArray(obj.material)) {
        obj.material = obj.material.map(swapToPaint)
      } else {
        obj.material = swapToPaint(obj.material)
      }
    })

    materialsRef.current = hasGltfMaterials ? Array.from(kept) : createdPaints

    return () => {
      for (const p of [...createdPaints, ...kept]) p.dispose()
      materialsRef.current = []
    }
    // `gltf` is stable per URL (useGLTF caches it); we only need to re-run
    // when the loaded scene changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene])

  // Apply X-ray opacity reactively without recreating materials. The
  // immutability rule fires because we're mutating values reached through
  // a ref, but Three.js materials are intentionally mutable scene-graph
  // resources — that's the supported way to retune them at runtime.
  /* eslint-disable react-hooks/immutability */
  useEffect(() => {
    for (const m of materialsRef.current) {
      const original = m.userData.configuratorMaterial ?? { transparent: false, opacity: 1, depthWrite: true }
      m.transparent = xrayEnabled || original.transparent
      m.opacity = xrayEnabled ? XRAY_OPACITY : original.opacity
      m.depthWrite = xrayEnabled ? false : original.depthWrite
      m.needsUpdate = true
    }
  }, [xrayEnabled, scene])
  /* eslint-enable react-hooks/immutability */

  // Find door nodes once per GLB load. They are animated via useFrame below.
  useEffect(() => {
    const found: { node: Object3D; rig: EnclosureDoor; basePos: [number, number, number]; baseRotation: number }[] = []
    const rigs = data.doors ?? {}
    scene.traverse((obj) => {
      const rig = Object.hasOwn(rigs, obj.name) ? rigs[obj.name] : undefined
      if (rig) {
        found.push({
          node: obj,
          rig,
          basePos: [obj.position.x, obj.position.y, obj.position.z],
          baseRotation: rig.kind === 'rotate' ? obj.rotation[rig.axis] : 0,
        })
      }
    })
    doorsRef.current = found
  }, [scene, data.doors])

  // Apply the optional scale to the loaded GLB, then lift it so the lowest
  // point sits on Y=0 — many vehicle GLBs are modeled with the body origin
  // at floor level, leaving the wheels below ground. Mutates the cached
  // scene clone owned by this configurator; the shared loader cache stays untouched.
  //
  // Anchor extraction (nodes named `anchor_*` or with `extras.kind ===
  // 'anchor'`) happens HERE, after scale + lift, so the anchor world
  // positions include both. Marker nodes are hidden after extraction.
  /* eslint-disable react-hooks/immutability */
  useEffect(() => {
    const s = data.scale ?? 1
    scene.scale.setScalar(s)
    scene.position.y = 0
    scene.updateMatrixWorld(true)
    const probe = visibleBodyBounds(scene)
    if (isFinite(probe.min.y)) {
      scene.position.y = -probe.min.y
      scene.updateMatrixWorld(true)
    }
    // Extract (and hide) GLB anchor markers. Anchors declared in the project
    // data take priority over these (see selectEffectiveAnchors).
    setRuntimeAnchors(hydrateAnchorsAndHide(scene))
    // A change of `dimensions` alone keeps this model mounted, but the store
    // dropped the anchors with the old enclosure: publish them again.
  }, [scene, data.scale, dimensionsKey, setRuntimeAnchors])
  /* eslint-enable react-hooks/immutability */

  // Compute and publish enclosure world-space AABB once per GLB. Also tries
  // to locate `Body_interior` and publish its bbox as the inner cargo area.
  // When the GLB ships no native anchors, synthesize a handful on the
  // interior floor so the demo can showcase snap-to-anchor behaviour.
  useEffect(() => {
    const box = visibleBodyBounds(scene)
    // A GLB without geometry (a survey whose mesh did not export) is usable
    // only through its declared volume, which then stands in for the body.
    if (box.isEmpty() && data.dimensions) {
      const [w, h, d] = data.dimensions
      box.set(new Vector3(-w / 2, 0, -d / 2), new Vector3(w / 2, h, d / 2))
    }
    if (box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) throw new Error('Il vano non contiene geometria visibile valida')
    setEnclosureBBox({
      min: [box.min.x, box.min.y, box.min.z],
      max: [box.max.x, box.max.y, box.max.z],
    })
    const interior = floor ? null : scene.getObjectByName('Body_interior')
    // The cargo area, and what rises from its floor (wheel arches) read from
    // the same model: products crossing it are reported, side panels can be
    // cut to clear it.
    const publishInterior = (cargo: EnclosureBBox) => {
      setInteriorBBox(cargo)
      setBodyRelief(buildBodyRelief(scene, cargo))
    }
    if (data.dimensions) {
      // The cargo volume rests on the floor the model draws (a 12 mm plate in
      // the IVECO GLB), not on its lowest point: from Y = 0 products sank
      // into the floor.
      const [w, h, d] = data.dimensions
      const base = cargoFloorTop(scene, data.dimensions)
      publishInterior({ min: [-w / 2, base, -d / 2], max: [w / 2, Math.max(base, h), d / 2] })
    } else if (floor) {
      // A declared cargo floor bounds the cargo area: its footprint, from its
      // top up to the top of the model. Products stay above the floor and
      // inside the body outline instead of clipping through it.
      publishInterior({
        min: [-floor.size[0] / 2, floor.y + floor.size[1] / 2, -floor.size[2] / 2],
        max: [floor.size[0] / 2, box.max.y, floor.size[2] / 2],
      })
    } else if (interior) {
      const ibox = new Box3().setFromObject(interior)
      // `Body_interior` is a marker solid, not body: keep it out of the relief.
      const shown = interior.visible
      interior.visible = false
      publishInterior({
        min: [ibox.min.x, ibox.min.y, ibox.min.z],
        max: [ibox.max.x, ibox.max.y, ibox.max.z],
      })
      interior.visible = shown
      const existing = storeApi.getState().runtimeAnchors
      if (existing.length === 0) {
        const inset = 0.15
        const wallInset = 0.05
        const xL = ibox.min.x + inset
        const xR = ibox.max.x - inset
        const zF = ibox.max.z - inset
        const zB = ibox.min.z + inset
        const cx = (ibox.min.x + ibox.max.x) / 2
        const cz = (ibox.min.z + ibox.max.z) / 2
        const fy = ibox.min.y
        // Wall anchors: stand-off from the wall by `wallInset` so a snapped
        // item sits flush against the wall instead of clipping through it.
        const xWallL = ibox.min.x + wallInset
        const xWallR = ibox.max.x - wallInset
        const zWallB = ibox.min.z + wallInset
        const yMid = (ibox.min.y + ibox.max.y) / 2
        const yHigh = ibox.min.y + (ibox.max.y - ibox.min.y) * 0.75
        const zFrontMid = (ibox.max.z + cz) / 2
        const zBackMid = (ibox.min.z + cz) / 2
        setRuntimeAnchors([
          // Floor
          { id: 'floor-front-left', position: [xL, fy, zF], normal: [0, 1, 0] },
          { id: 'floor-front-right', position: [xR, fy, zF], normal: [0, 1, 0] },
          { id: 'floor-back-left', position: [xL, fy, zB], normal: [0, 1, 0] },
          { id: 'floor-back-right', position: [xR, fy, zB], normal: [0, 1, 0] },
          { id: 'floor-center', position: [cx, fy, cz], normal: [0, 1, 0] },
          // Left wall — normal points into the cabin (+X)
          { id: 'wall-left-front-mid', position: [xWallL, yMid, zFrontMid], normal: [1, 0, 0] },
          { id: 'wall-left-center-mid', position: [xWallL, yMid, cz], normal: [1, 0, 0] },
          { id: 'wall-left-back-mid', position: [xWallL, yMid, zBackMid], normal: [1, 0, 0] },
          { id: 'wall-left-center-high', position: [xWallL, yHigh, cz], normal: [1, 0, 0] },
          // Right wall — normal points into the cabin (-X)
          { id: 'wall-right-front-mid', position: [xWallR, yMid, zFrontMid], normal: [-1, 0, 0] },
          { id: 'wall-right-center-mid', position: [xWallR, yMid, cz], normal: [-1, 0, 0] },
          { id: 'wall-right-back-mid', position: [xWallR, yMid, zBackMid], normal: [-1, 0, 0] },
          { id: 'wall-right-center-high', position: [xWallR, yHigh, cz], normal: [-1, 0, 0] },
          // Back wall — normal points forward (+Z)
          { id: 'wall-back-left-mid', position: [(xL + cx) / 2, yMid, zWallB], normal: [0, 0, 1] },
          { id: 'wall-back-right-mid', position: [(xR + cx) / 2, yMid, zWallB], normal: [0, 0, 1] },
        ])
      }
    } else {
      setInteriorBBox(null)
      setBodyRelief(null)
    }
    return () => {
      setEnclosureBBox(null)
      setInteriorBBox(null)
      setBodyRelief(null)
    }
  }, [scene, data.scale, floor, setEnclosureBBox, setInteriorBBox, setBodyRelief, setRuntimeAnchors, data.dimensions, storeApi])

  // Build view-only wall indices after scale, lift, markers and bounds are ready.
  useEffect(() => {
    const cutaway = createEnclosureCutaway(scene, visibleBodyBounds(scene))
    cutawayRef.current = cutaway
    return () => {
      cutaway.dispose()
      cutawayRef.current = null
    }
  }, [scene, data.scale])

  // Target tracks `doorsOpen` as 0/1; the useFrame loop lerps the actual
  // rotation toward it so the swing is smooth and reversible mid-animation.
  useEffect(() => {
    targetOpenRef.current = doorsOpen ? 1 : 0
  }, [doorsOpen])

  // Three.js scene-graph nodes are intentionally mutable; useFrame is the
  // supported way to drive per-frame transforms.
  /* eslint-disable react-hooks/immutability */
  useFrame(({ camera }, dt) => {
    const { cutawayEnabled, walkMode } = storeApi.getState()
    cutawayRef.current?.update(camera, cutawayEnabled && !walkMode)
    const doors = doorsRef.current
    if (doors.length === 0) return
    // Critically damped-ish lerp. dt is seconds; rate chosen for ~0.5s travel.
    const rate = Math.min(1, dt * 5)
    const t = targetOpenRef.current
    for (const { node, rig, basePos, baseRotation } of doors) {
      if (rig.kind === 'rotate') {
        const current = rig.axis === 'y' ? node.rotation.y : node.rotation.z
        const target = baseRotation + t * rig.openAngle
        const next = MathUtils.lerp(current, target, rate)
        if (rig.axis === 'y') node.rotation.y = next
        else node.rotation.z = next
      } else {
        const axisIdx = rig.axis === 'x' ? 0 : rig.axis === 'y' ? 1 : 2
        const base = basePos[axisIdx]
        const target = base + t * rig.distance
        const current =
          rig.axis === 'x' ? node.position.x : rig.axis === 'y' ? node.position.y : node.position.z
        const next = MathUtils.lerp(current, target, rate)
        if (rig.axis === 'x') node.position.x = next
        else if (rig.axis === 'y') node.position.y = next
        else node.position.z = next
      }
    }
  })
  /* eslint-enable react-hooks/immutability */

  return (
    <group userData={{ exportable: true }}>
      <primitive object={scene} dispose={null} />
      {floor && <CargoFloor floor={floor} xrayEnabled={xrayEnabled} />}
      {empty && data.dimensions && <VolumeOutline dimensions={data.dimensions} />}
    </group>
  )
}

/** Edges of the declared cargo volume, drawn when the GLB has no geometry. */
function VolumeOutline({ dimensions }: { dimensions: NonNullable<EnclosureData['dimensions']> }) {
  const [w, h, d] = dimensions
  const edges = useMemo(() => {
    const box = new BoxGeometry(w, h, d)
    const geometry = new EdgesGeometry(box)
    box.dispose()
    return geometry
  }, [w, h, d])
  useEffect(() => () => edges.dispose(), [edges])
  return (
    <lineSegments geometry={edges} position={[0, h / 2, 0]}>
      <lineBasicMaterial color="#8a9099" />
    </lineSegments>
  )
}

/** The cargo floor declared by the enclosure data, drawn inside the model. */
function CargoFloor({ floor, xrayEnabled }: { floor: NonNullable<EnclosureData['floor']>; xrayEnabled: boolean }) {
  return (
    <mesh position={[0, floor.y, 0]}>
      <boxGeometry args={floor.size} />
      <meshPhysicalMaterial
        color={floor.color ?? '#6f7378'}
        metalness={0.15}
        roughness={0.55}
        clearcoat={0.35}
        transparent={xrayEnabled}
        opacity={xrayEnabled ? XRAY_OPACITY : 1}
        depthWrite={!xrayEnabled}
      />
    </mesh>
  )
}
