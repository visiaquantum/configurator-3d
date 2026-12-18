import { test } from 'vitest'
import assert from 'node:assert/strict'
import { Group, Mesh, MeshBasicMaterial, BoxGeometry, BufferGeometry, Float32BufferAttribute, Shape, Path, ShapeGeometry, Vector3, Euler, Box3, PerspectiveCamera, OrthographicCamera } from 'three'
import {
  createConfiguratorStore, parseProject, serializeProject, parseCatalog,
  parseAssemblyManifest, validateConfiguration, connectionsAtPose,
  connectorForSnap, connectorsCanMate,
  extractAutoSnapGridFromObject, AUTO_SNAP_GRID_RULE, configurationStatus,
  positionForItemSnap, assemblyPosePatches, exportProjectPDF, exportSceneGLB,
  beginAttachment, chooseAttachmentPoint, chooseAttachmentTarget, backAttachment, attachmentPoints, computeAttachmentPreview,
  createEnclosureCutaway, assemblyGroup, canMate, snapsForItem, buildProjectBom, extractRulesFromObject,
} from '../src/lib/index.ts'

const item = (id, extra = {}) => ({ id, catalogId: 'part', position: [0, 0, 0], rotation: [0, 0, 0], ...extra })
const project = (items = [], extra = {}) => ({ id: 'regression', version: 1, enclosure: { glbUrl: '/van.glb', scale: 10 }, items, connections: [], ...extra })
const catalog = { part: { id: 'part', label: 'Part', glbUrl: '/part.glb', size: [1, 1, 1] } }
const bounds = { min: [-10, -10, -10], max: [10, 10, 10] }
const connection = (source = 'a', target = 'b') => ({ sourceItemId: source, sourcePointId: 'face', sourceConnectorId: 'seat', targetItemId: target, targetPointId: 'face', targetConnectorId: 'seat' })
const manifest = parseAssemblyManifest({ version: 1, products: [{ catalogId: 'part', connectors: [{ id: 'seat', snapKind: 'laterale', snapTolerance: 0.001 }] }] })
const snap = { id: 'face', kind: 'laterale', position: [0, 0, 0] }
const context = { itemSnaps: { part: [snap] }, enclosureBounds: bounds }
const errors = (p, cats = catalog, m = manifest, ctx = context) => validateConfiguration(p, cats, m, ctx).filter((issue) => issue.level === 'error')

function mockFileReader() {
  // GLTFExporter uses the browser FileReader interface for binary buffers.
  const previous = globalThis.FileReader
  globalThis.FileReader = class {
    readAsArrayBuffer(blob) { blob.arrayBuffer().then((result) => { this.result = result; this.onloadend?.() }) }
    readAsDataURL(blob) { blob.arrayBuffer().then((buffer) => { this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`; this.onloadend?.() }) }
  }
  return () => { globalThis.FileReader = previous }
}

// Keep models apart vertically without separating their snap positions.
const joined = () => project([item('a'), item('b', { position: [0, 0, 0], catalogId: 'other' })], { connections: [connection()] })
const pairCatalog = { ...catalog, other: { ...catalog.part, id: 'other' } }
const pairManifest = () => parseAssemblyManifest({ version: 1, products: [manifest.products[0], { catalogId: 'other', connectors: [{ id: 'seat', snapKind: 'laterale', snapTolerance: 0.01 }] }] })
const pairContext = { itemSnaps: { part: [snap], other: [snap] }, enclosureBounds: bounds }

for (const [name, mutate] of [
  ['duplicate item IDs', (p) => { p.items.push(item('a')) }],
  ['nonpositive enclosure scale', (p) => { p.enclosure.scale = 0 }],
  ['invalid locked axis', (p) => { p.items[0].constraints = [{ type: 'lockAxis' }] }],
  ['incomplete legacy link', (p) => { p.items[0].constraints = [{ type: 'snapToItem', target: 'b' }] }],
  ['future project version', (p) => { p.version = 999 }],
  ['non-numeric project version', (p) => { p.version = '1' }],
]) test(`import rejects ${name}`, () => {
  const p = project([item('a')]); mutate(p); assert.throws(() => parseProject(p))
})

test('serialization preserves scale, constraints and connection transforms', () => {
  const p = project([item('a'), item('b', { constraints: [{ type: 'lockAxis', axis: 'z' }] })], { connections: [{ ...connection(), resolvedTransform: { position: [1, 2, 3], rotation: [0.1, 0.2, 0.3] } }] })
  assert.deepEqual(parseProject(serializeProject(p)).project, p)
})

test('catalog rejects future versions, duplicate products, duplicate snaps and inverted hole ranges', () => {
  assert.throws(() => parseCatalog({ version: 999, items: [] }))
  assert.throws(() => parseCatalog([catalog.part, catalog.part]))
  assert.throws(() => parseCatalog([{ ...catalog.part, snapPoints: [snap, snap] }]))
  assert.throws(() => parseCatalog([{ ...catalog.part, autoSnapGrid: { minHoleSize: 0.03, maxHoleSize: 0.01 } }]))
})

test('manifest rejects a future version and ambiguous product IDs', () => {
  assert.throws(() => parseAssemblyManifest({ ...manifest, version: 999 }))
  assert.throws(() => parseAssemblyManifest({ version: 1, products: [manifest.products[0], manifest.products[0]] }))
})

test('new configurators own independent project, history and live item registries', () => {
  const a = createConfiguratorStore(), b = createConfiguratorStore()
  a.getState().setProject(project([item('same')])); b.getState().setProject(project([item('same')]))
  a.getState().updateItem('same', { position: [3, 0, 0] })
  a.getState().itemRegistry.set('same', { group: new Group() })
  assert.equal(b.getState().project.items[0].position[0], 0)
  assert.equal(b.getState().past.length, 0)
  assert.equal(b.getState().itemRegistry.size, 0)
})

test('reset using the same enclosure preserves anchors and floor bounds', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project())
  store.getState().setRuntimeAnchors([{ id: 'floor', position: [0, 0.038, 0] }])
  store.getState().setEnclosureBBox(bounds); store.getState().setInteriorBBox(bounds)
  store.getState().setProject(project())
  assert.deepEqual(store.getState().enclosureBBox, bounds)
  assert.equal(store.getState().runtimeAnchors[0].id, 'floor')
  store.getState().setProject(project([], { enclosure: { glbUrl: '/another.glb' } }))
  assert.equal(store.getState().enclosureBBox, null)
  assert.deepEqual(store.getState().runtimeAnchors, [])
})

test('isometric views preserve project data and remain local to each configurator', () => {
  const a = createConfiguratorStore(), b = createConfiguratorStore()
  a.getState().setProject(project([item('a')]))
  const before = serializeProject(a.getState().project)
  for (const preset of ['iso', 'iso-front-left', 'iso-back-right', 'iso-back-left']) {
    a.getState().setCameraPreset(preset)
    a.getState().setCameraPreset(null)
    assert.equal(a.getState().cameraProjection, 'orthographic')
  }
  assert.equal(b.getState().cameraProjection, 'perspective')
  assert.equal(serializeProject(a.getState().project), before)
  assert.equal(a.getState().past.length, 0)
  for (const preset of ['perspective', 'front', 'side', 'top']) {
    a.getState().setCameraPreset(preset)
    assert.equal(a.getState().cameraProjection, 'perspective')
  }
})

test('Walk and changing enclosure leave no pending isometric camera request', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project())
  store.getState().setCameraPreset('iso')
  store.getState().setWalkMode(true)
  assert.equal(store.getState().cameraProjection, 'perspective')
  assert.equal(store.getState().cameraPreset, null)
  store.getState().setWalkMode(false)
  assert.equal(store.getState().cameraProjection, 'perspective')
  store.getState().setCameraPreset('iso-back-left')
  store.getState().setProject(project([], { enclosure: { glbUrl: '/other.glb' } }))
  assert.equal(store.getState().cameraProjection, 'perspective')
  assert.equal(store.getState().cameraPreset, null)
})

test('cutaway follows either camera projection, keeps the floor and restores shared geometry', () => {
  const root = new Group()
  const original = new BoxGeometry(4, 2, 2)
  const mesh = new Mesh(original, new MeshBasicMaterial())
  const otherSceneMesh = new Mesh(original, new MeshBasicMaterial())
  root.add(mesh)
  const cutaway = createEnclosureCutaway(root, new Box3().setFromObject(root))
  const views = []
  for (const camera of [new PerspectiveCamera(), new OrthographicCamera()]) {
    camera.position.set(5, 5, 5)
    camera.lookAt(0, 0, 0)
    cutaway.update(camera, true)
    assert.equal(mesh.geometry.index.count, 24)
    views.push(Array.from(mesh.geometry.index.array))
    assert.equal(mesh.geometry.groups.filter((group) => [2, 3].includes(group.materialIndex)).reduce((count, group) => count + group.count, 0), 12)
    assert.equal(otherSceneMesh.geometry, original)
    assert.equal(original.index.count, 36)
    camera.position.set(-5, 5, -5)
    camera.lookAt(0, 0, 0)
    cutaway.update(camera, true)
    assert.equal(mesh.geometry.index.count, 24)
    assert.notDeepEqual(Array.from(mesh.geometry.index.array), views[0])
    cutaway.update(camera, false)
    assert.equal(mesh.geometry, original)
  }
  assert.deepEqual(views[0], views[1])
  cutaway.dispose()
  assert.equal(mesh.geometry, original)
})

test('cutaway hides door jambs and wall shoulders with their wall, keeps floor and wheel arches', () => {
  // A 2 × 2 × 4 m van: side walls at x = ±1, end walls at z = ±2, roof on top.
  const root = new Group()
  const box = (name, [x0, y0, z0], [x1, y1, z1]) => {
    const mesh = new Mesh(new BoxGeometry(x1 - x0, y1 - y0, z1 - z0), new MeshBasicMaterial())
    mesh.name = name
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    root.add(mesh)
    return mesh
  }
  box('wall+x', [0.98, 0, -2], [1, 2, 2]); box('wall-x', [-1, 0, -2], [-0.98, 2, 2])
  box('wall+z', [-1, 0, 1.98], [1, 2, 2]); box('wall-z', [-1, 0, -2], [1, 2, -1.98])
  box('roof', [-1, 1.98, -2], [1, 2, 2])
  const floor = box('floor', [-1, 0, -2], [1, 0.02, 2])
  // The jamb of a side door: its faces look along Z but belong to the +X wall.
  const jamb = box('jamb', [0.95, 0.4, -0.3], [1, 1.2, -0.25])
  // A step along the top of each side wall, below the roof.
  const shoulder = box('shoulder+x', [0.8, 1.6, -1], [0.95, 1.65, 1])
  const farShoulder = box('shoulder-x', [-0.95, 1.6, -1], [-0.8, 1.65, 1])
  const arch = box('arch', [0.6, 0, 0.8], [0.98, 0.3, 1.4])
  const cutaway = createEnclosureCutaway(root, new Box3().setFromObject(root))
  const camera = new PerspectiveCamera()
  camera.position.set(5, 5, 5)
  camera.lookAt(0, 1, 0)
  camera.updateMatrixWorld()
  cutaway.update(camera, true)
  assert.equal(jamb.geometry.index.count, 0)
  assert.equal(shoulder.geometry.index.count, 0)
  assert.equal(farShoulder.geometry.index.count, 36, 'the shoulder of a visible wall stays')
  assert.ok(floor.geometry.index.count >= 6, 'the floor stays')
  assert.ok(arch.geometry.index.count >= 6, 'the wheel arch stays')
  // Technical drawings cut the roof: its horizontal faces still go with it.
  cutaway.update(camera, true, true)
  assert.equal(farShoulder.geometry.index.count, 24)
  cutaway.dispose()
})

test('GLB export preserves every wall while a cutaway is active', async () => {
  const root = new Group()
  const original = new BoxGeometry(4, 2, 2)
  const mesh = new Mesh(original, new MeshBasicMaterial())
  root.add(mesh)
  const cutaway = createEnclosureCutaway(root, new Box3().setFromObject(root))
  const camera = new PerspectiveCamera()
  camera.position.set(5, 5, 5)
  camera.lookAt(0, 0, 0)
  cutaway.update(camera, true)
  const restoreFileReader = mockFileReader()
  try {
    const blob = await exportSceneGLB([root])
    const buffer = await blob.arrayBuffer()
    const view = new DataView(buffer)
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, view.getUint32(12, true))))
    const exportedIndexCount = json.meshes[0].primitives.reduce((count, primitive) => count + json.accessors[primitive.indices].count, 0)
    assert.equal(exportedIndexCount, 36)
    assert.equal(mesh.geometry.index.count, 24)
  } finally {
    cutaway.dispose()
    restoreFileReader()
  }
})

test('readonly blocks mutation, undo, redo and mirror creation', () => {
  const store = createConfiguratorStore(); store.getState().setProject(project([item('a')]))
  store.getState().updateItem('a', { position: [1, 0, 0] }); store.getState().undo()
  store.getState().setReadOnly(true)
  const before = structuredClone(store.getState().project)
  store.getState().redo(); store.getState().updateItem('a', { position: [2, 0, 0] })
  store.getState().removeItem('a'); store.getState().createMirrorPair('a', item('twin'), 1)
  store.getState().addItem(item('other')); store.getState().undo()
  assert.deepEqual(store.getState().project, before)
})

test('locked items and axes are enforced by the command API', () => {
  const store = createConfiguratorStore(); store.getState().setProject(project([item('a', { locked: true }), item('b', { constraints: [{ type: 'lockAxis', axis: 'x' }] })]))
  store.getState().updateItem('a', { position: [1, 0, 0] }); store.getState().removeItem('a')
  store.getState().updateItem('b', { position: [1, 0, 0] })
  assert.equal(store.getState().past.length, 0)
  store.getState().updateItem('b', { position: [0, 2, 0] })
  assert.deepEqual(store.getState().project.items[1].position, [0, 2, 0])
  store.getState().updateItem('a', { locked: false }); store.getState().removeItem('a')
  assert.equal(store.getState().project.items.length, 1)
})

test('removing a mirrored twin also removes its joints and survivor constraints', () => {
  const store = createConfiguratorStore(); store.getState().setProject(project([item('a'), item('child')]))
  store.getState().createMirrorPair('a', item('twin', { mirrored: true }), 1)
  store.getState().commitAssembly([], [connection('child', 'twin')])
  store.getState().removeMirrorPair('a')
  assert.equal(store.getState().project.items.length, 2)
  assert.deepEqual(store.getState().project.connections, [])
  assert.ok(store.getState().project.items.every((it) => !it.constraints?.some((c) => c.target === 'twin')))
  store.getState().undo(); assert.equal(store.getState().project.items.length, 3)
  assert.equal(store.getState().project.connections.length, 1)
})

test('normal deletion cleans legacy followers even without an explicit graph', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project([item('a'), item('b', { constraints: [{ type: 'snapToItem', target: 'a', point: 'face', targetPoint: 'face' }] })], { connections: undefined }))
  store.getState().removeItem('a')
  assert.deepEqual(store.getState().project.items[0].constraints, [])
})

test('exported project snapshots cannot mutate state or undo history', () => {
  const store = createConfiguratorStore(); store.getState().setProject(project([item('a')]))
  const output = store.getState().exportProject(); output.items[0].position[0] = 100
  assert.equal(store.getState().project.items[0].position[0], 0)
})

test('invalid updates do not change state or create history', () => {
  const store = createConfiguratorStore(); store.getState().setProject(project([item('a')]))
  assert.throws(() => store.getState().updateItems([{ id: 'a', patch: { position: [NaN, 0, 0] } }]))
  assert.equal(store.getState().past.length, 0)
  assert.throws(() => store.getState().updateItem('a', { id: 'changed' }))
})

test('changing a catalog model invalidates only its hydrated metadata', () => {
  const store = createConfiguratorStore(); store.getState().setCatalog([catalog.part, pairCatalog.other])
  store.getState().setItemSnaps('part', [snap]); store.getState().setItemSnaps('other', [snap])
  store.getState().setItemSize('part', [1, 1, 1])
  store.getState().setCatalog([{ ...catalog.part, scale: 2 }, pairCatalog.other])
  assert.equal(store.getState().itemSnaps.part, undefined)
  assert.equal(store.getState().itemSizes.part, undefined)
  assert.deepEqual(store.getState().itemSnaps.other, [snap])
})

test('missing point IDs are blocking even for nonintersecting parts', () => {
  const p = project([item('a'), item('b', { position: [4, 0, 0] })], { connections: [{ ...connection(), sourcePointId: 'missing' }] })
  assert.ok(errors(p).some((issue) => issue.message.includes('snap assente')))
})

test('a connector cannot claim a point outside its declared interface', () => {
  const wrong = { id: 'fixed', snapId: 'different', compatibleWith: ['laterale'] }
  assert.equal(connectorsCanMate(wrong, snap, manifest.products[0].connectors[0], snap), false)
  assert.equal(connectorForSnap({ connectors: [wrong] }, snap), undefined)
})

test('validation and discovery both respect the stricter tolerance', () => {
  const p = joined(); p.items[1].position[0] = 0.005
  assert.ok(errors(p, pairCatalog, pairManifest(), pairContext).some((issue) => issue.message.includes('Snap non allineati')))
  assert.deepEqual(connectionsAtPose(p.items[0], p.items[0], { items: p.items, itemSnaps: pairContext.itemSnaps, manifest: pairManifest(), heightOf: () => 1 }), [])
})

test('same-facing normals are rejected by validation and connection discovery', () => {
  const p = joined(); const ctx = { ...pairContext, itemSnaps: { part: [{ ...snap, normal: [1, 0, 0] }], other: [{ ...snap, normal: [1, 0, 0] }] } }
  assert.ok(errors(p, pairCatalog, pairManifest(), ctx).some((issue) => issue.message.includes('Normali')))
  assert.deepEqual(connectionsAtPose(p.items[0], p.items[0], { items: p.items, itemSnaps: ctx.itemSnaps, manifest: pairManifest(), heightOf: () => 1 }), [])
})

test('fallback collision dimensions apply catalog scale exactly once', () => {
  const p = project([item('a')])
  const ctx = { ...context, enclosureBounds: { min: [-1.05, 0, -1.05], max: [1.05, 2.1, 1.05] } }
  assert.deepEqual(errors(p, { part: { ...catalog.part, scale: 2 } }, null, ctx), [])
})

test('runtime body height is the snap datum, not a partial collider height', () => {
  const p = joined()
  const m = pairManifest(); m.products[0].colliders = [{ id: 'small', center: [0, 0, 0], size: [0.1, 0.1, 0.1] }]
  const issues = errors(p, pairCatalog, m, { ...pairContext, itemSizes: { part: [1, 1, 1], other: [1, 1, 1] } })
  assert.ok(!issues.some((issue) => issue.message.includes('Snap non allineati')))
})

test('pitch and roll affect containment and snap coordinates', () => {
  const p = project([item('a', { rotation: [0, 0, Math.PI / 2] })])
  const cats = { part: { ...catalog.part, size: [0.1, 2, 0.1] } }
  const ctx = { ...context, enclosureBounds: { min: [-0.2, -2, -0.2], max: [0.2, 3, 0.2] } }
  assert.ok(errors(p, cats, null, ctx).some((issue) => issue.code === 'out-of-bounds'))
  const rotation = [0.4, 0.6, 0.8], point = [0.1, 0.3, 0.2], target = [1, 2, 3]
  const base = positionForItemSnap(point, rotation, 2, target)
  const world = new Vector3(...point).applyEuler(new Euler(...rotation)).add(new Vector3(base[0], base[1] + 1, base[2]))
  assert.ok(world.distanceTo(new Vector3(...target)) < 1e-10)
})

test('unknown catalog and manifest products cannot be certified', () => {
  assert.ok(errors(project([item('a')]), {}).some((issue) => issue.code === 'unknown-product'))
  assert.ok(errors(project([item('a')]), catalog, { version: 1, products: [] }).some((issue) => issue.code === 'unknown-product'))
})

const autoRules = [{ rule: AUTO_SNAP_GRID_RULE, position: [0, 0, 0], axis: [0, 0, 1], params: { normals: [[0, 0, 1]], minHoleSize: 0.004, maxHoleSize: 0.03 } }]

test('a solid small triangle is not a drilling hole', () => {
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3))
  assert.deepEqual(extractAutoSnapGridFromObject(new Mesh(geometry), autoRules), [])
})

test('a closed inner contour is detected, a hidden ancestor is ignored', () => {
  const shape = new Shape(); shape.moveTo(-0.1, -0.1); shape.lineTo(0.1, -0.1); shape.lineTo(0.1, 0.1); shape.lineTo(-0.1, 0.1); shape.closePath()
  const hole = new Path(); hole.moveTo(-0.005, -0.005); hole.lineTo(-0.005, 0.005); hole.lineTo(0.005, 0.005); hole.lineTo(0.005, -0.005); hole.closePath(); shape.holes.push(hole)
  const root = new Group(); root.add(new Mesh(new ShapeGeometry(shape)))
  const points = extractAutoSnapGridFromObject(root, autoRules)
  assert.equal(points.length, 1); assert.ok(Math.hypot(...points[0].position) < 1e-8)
  root.visible = false; assert.deepEqual(extractAutoSnapGridFromObject(root, autoRules), [])
})

test('readiness never certifies absent manifests, unloaded models or failed assets', () => {
  const store = createConfiguratorStore(); store.getState().setProject(project())
  assert.equal(configurationStatus(store.getState()).ready, false)
  store.setState({ captureRefs: {}, enclosureBBox: bounds })
  assert.equal(configurationStatus(store.getState()).ready, true)
  assert.equal(configurationStatus(store.getState()).technical, false)
  store.getState().setAssemblyManifest(manifest)
  assert.equal(configurationStatus(store.getState()).technical, true)
  store.getState().setAssetError('enclosure', 'failed')
  assert.equal(configurationStatus(store.getState()).ready, false)
})

test('host telemetry exceptions never break an editing command', () => {
  const store = createConfiguratorStore(); store.getState().setTelemetryListener(() => { throw new Error('host failure') })
  assert.doesNotThrow(() => store.getState().reportTelemetry({ type: 'export', outcome: 'success' }))
})

test('PDF pagination wraps long metadata and BOM descriptions', async () => {
  const parts = Array.from({ length: 80 }, (_, index) => ({ ...catalog.part, id: `code-${index}`, label: 'Descrizione componente molto lunga '.repeat(8) }))
  const p = project(parts.map((part, index) => item(`id-${index}`, { catalogId: part.id })), { metadata: { name: 'Titolo lungo '.repeat(30), customer: 'Cliente '.repeat(60) } })
  const blob = await exportProjectPDF({ project: p, catalog: parts, date: new Date('2026-09-30T12:00:00Z') })
  const content = await blob.text()
  assert.ok(content.startsWith('%PDF'))
  assert.ok((content.match(/\/Type \/Page\b/g) ?? []).length > 5)
  assert.ok(content.includes('verifica tecnica non eseguita'))
})

test('GLB export excludes descendant helpers and preserves world transforms and materials', async () => {
  const restoreFileReader = mockFileReader()
  try {
    const parent = new Group(); parent.position.x = 3
    const root = new Group(); root.name = 'product'; root.position.x = 2; parent.add(root)
    const body = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ transparent: true, opacity: 0.5 })); body.name = 'body'; root.add(body)
    const helper = new Mesh(new BoxGeometry(), new MeshBasicMaterial()); helper.name = 'collision-helper'; helper.userData.configuratorHelper = true; root.add(helper)
    const blob = await exportSceneGLB([root]); const buffer = await blob.arrayBuffer(); const view = new DataView(buffer)
    assert.equal(view.getUint32(0, true), 0x46546c67)
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, view.getUint32(12, true))))
    assert.ok(!json.nodes.some((node) => node.name === 'collision-helper'))
    assert.deepEqual(json.nodes.find((node) => node.name === 'product').matrix.slice(12, 15), [5, 0, 0])
    assert.equal(body.material.opacity, 0.5); assert.equal(root.children.length, 2)
  } finally { restoreFileReader() }
})

test('scale is applied once to clearance offsets, box sizes and insertion depths', () => {
  const cats = { part: { ...catalog.part, scale: 2 } }
  const m = parseAssemblyManifest({ version: 1, products: [{ catalogId: 'part', connectors: [
    { id: 'right', snapId: 'right', compatibleWith: ['laterale'], insertionDepth: 0.06, clearance: [{ id: 'seat', center: [0, 0, 0], size: [0.06, 1.1, 1.1] }] },
    { id: 'left', snapId: 'left', compatibleWith: ['laterale'], insertionDepth: 0.06, clearance: [{ id: 'seat', center: [0, 0, 0], size: [0.06, 1.1, 1.1] }] },
  ] }] })
  const p = project([item('a'), item('b', { position: [1.9, 0, 0] })], { connections: [{ ...connection(), sourceConnectorId: 'right', sourcePointId: 'right', targetConnectorId: 'left', targetPointId: 'left' }] })
  const ctx = { enclosureBounds: bounds, itemSnaps: { part: [
    { id: 'right', kind: 'laterale', position: [0.95, 0, 0], normal: [1, 0, 0] },
    { id: 'left', kind: 'laterale', position: [-0.95, 0, 0], normal: [-1, 0, 0] },
  ] } }
  assert.deepEqual(errors(p, cats, m, ctx), [])
})

test('asymmetric collider centers follow the mirrored body', () => {
  const m = parseAssemblyManifest({ version: 1, products: [{ catalogId: 'part', connectors: [], colliders: [{ id: 'offset', center: [0.5, 0, 0], size: [0.2, 0.2, 0.2] }] }] })
  const p = project([item('a', { mirrored: true })])
  assert.deepEqual(errors(p, catalog, m, { enclosureBounds: { min: [-0.7, 0, -1], max: [-0.3, 1, 1] } }), [])
})

test('import rejects dangling graph references and duplicate joints', () => {
  assert.throws(() => parseProject(project([item('a')], { connections: [connection()] })))
  assert.throws(() => parseProject(project([item('a'), item('b')], { connections: [connection(), connection()] })))
})

test('untrusted marker extras cannot crash snap extraction or inflate body bounds', async () => {
  const { extractItemSnapsFromObject } = await import('../src/lib/index.ts')
  const root = new Group(); root.add(new Mesh(new BoxGeometry(1, 1, 1)))
  const marker = new Mesh(new BoxGeometry(10, 10, 10)); marker.name = 'marker'; marker.userData = { kind: 'snap', id: 42 }; marker.position.x = 0.5; root.add(marker)
  assert.doesNotThrow(() => extractItemSnapsFromObject(root))
  // Explicit direction and identity are stable and independent of the silhouette.
  marker.userData = { kind: 'snap', id: 'stable-face', snapKind: 'frontale', normal: [1, 0, 0] }
  const extracted = extractItemSnapsFromObject(root)[0].extracted
  assert.equal(extracted.id, 'stable-face'); assert.equal(extracted.kind, 'frontale')
  assert.deepEqual(extracted.normal, [1, 0, 0])
  // A label in the extras names the point for the user; anything but text is ignored.
  assert.equal('label' in extracted, false)
  marker.userData.label = 'Base · retro'
  assert.equal(extractItemSnapsFromObject(root)[0].extracted.label, 'Base · retro')
  marker.userData.label = 7
  assert.equal('label' in extractItemSnapsFromObject(root)[0].extracted, false)
})

test('the measured cargo floor is rounded so an anchor declared on it is not left under it', async () => {
  const { cargoFloorTop } = await import('../src/lib/scene/geometry.ts')
  // A 12 mm floor plate whose mesh tops out 2.5 microns high, as in the IVECO model.
  const top = 0.0120025
  const plate = new Mesh(new BoxGeometry(2, top, 4), new MeshBasicMaterial())
  plate.position.y = top / 2
  const van = new Group().add(plate)
  assert.equal(cargoFloorTop(van, [1.8, 2, 3.2]), 0.012)
})

test('moving an anchored item releases its old anchor and undo restores it', () => {
  const store = createConfiguratorStore()
  const constraints = [{ type: 'snapToAnchor', target: 'floor', point: 'base' }]
  store.getState().setProject(project([item('a', { constraints })]))
  store.getState().updateItem('a', { position: [1, 0, 0] })
  assert.deepEqual(store.getState().project.items[0].constraints, [])
  store.getState().undo()
  assert.deepEqual(store.getState().project.items[0].constraints, constraints)
  store.getState().updateItem('a', { position: [2, 0, 0], constraints: [{ type: 'snapToAnchor', target: 'other', point: 'base' }] })
  assert.equal(store.getState().project.items[0].constraints[0].target, 'other')
})

test('resolved anchor positions become serialized data without editing history', () => {
  const store = createConfiguratorStore()
  const constraints = [{ type: 'snapToAnchor', target: 'floor', point: 'base' }]
  store.getState().setProject(project([item('a', { constraints })]))
  store.getState().setReadOnly(true)
  store.getState().hydrateItemPosition('a', [0, 0.038, 0])
  assert.deepEqual(store.getState().exportProject().items[0].position, [0, 0.038, 0])
  assert.deepEqual(store.getState().project.items[0].constraints, constraints)
  assert.equal(store.getState().past.length, 0)
  store.getState().hydrateItemPosition('a', [NaN, 0, 0])
  assert.equal(store.getState().project.items[0].position[1], 0.038)
})

test('assembly placement rotates and translates every member without mutating its input', () => {
  const items = [item('a'), item('b', { position: [1, 0, 0] }), item('outside')]
  const before = structuredClone(items)
  const patches = assemblyPosePatches(items, new Set(['a', 'b']), items[0], { position: [2, 3, 4], rotation: [0, Math.PI / 2, 0] })
  assert.equal(patches.length, 2)
  assert.deepEqual(patches[0].patch.position, [2, 3, 4])
  assert.ok(Math.abs(patches[1].patch.position[0] - 2) < 1e-10)
  assert.deepEqual(patches[1].patch.position.slice(1), [3, 3])
  assert.deepEqual(patches[1].patch.rotation, [0, Math.PI / 2, 0])
  assert.deepEqual(items, before)
})

function attachmentStore() {
  const store = createConfiguratorStore()
  const points = [
    { id: 'left', kind: 'laterale', position: [-0.5, 0, 0], normal: [-1, 0, 0] },
    { id: 'right', kind: 'laterale', position: [0.5, 0, 0], normal: [1, 0, 0] },
  ]
  store.getState().setCatalog([{ ...catalog.part, snapPoints: points }])
  store.getState().setAssemblyManifest(parseAssemblyManifest({ version: 1, products: [{ catalogId: 'part', connectors: [
    { id: 'left', snapId: 'left', compatibleWith: ['right'], capacity: 1 },
    { id: 'right', snapId: 'right', compatibleWith: ['left'], capacity: 1 },
  ] }] }))
  store.getState().setProject(project([item('source', { position: [3, 0, 0] }), item('target')]))
  store.getState().setItemSnaps('part', points)
  store.getState().setItemSize('part', [1, 1, 1])
  for (const id of ['source', 'target']) store.getState().itemRegistry.set(id, { id, group: new Group(), localCorners: [] })
  return store
}

test('visual attachment preview does not mutate persisted or live poses', () => {
  const store = attachmentStore(), state = store.getState()
  const before = structuredClone(state.project)
  const result = computeAttachmentPreview(state, 'source', 'left', 'target', 'right')
  assert.equal(result.valid, true)
  assert.deepEqual(result.patches[0].patch.position, [1, 0, 0])
  assert.deepEqual(state.project, before)
  assert.deepEqual(state.itemRegistry.get('source').group.position.toArray(), [0, 0, 0])
  assert.equal(state.past.length, 0)
})

test('visual attachment steps, back and cancel preserve the project and original xray', () => {
  const store = attachmentStore(), before = structuredClone(store.getState().project)
  assert.equal(beginAttachment(store, 'source', [20, 30]), true)
  assert.equal(store.getState().attachment.stage, 'menu')
  assert.equal(store.getState().xrayEnabled, false)
  backAttachment(store)
  assert.equal(store.getState().attachment.stage, 'source')
  assert.equal(store.getState().xrayEnabled, true)
  assert.equal(chooseAttachmentPoint(store, 'left'), true)
  assert.equal(chooseAttachmentTarget(store, 'source'), false)
  assert.equal(chooseAttachmentTarget(store, 'target'), true)
  backAttachment(store)
  assert.equal(store.getState().attachment.stage, 'target')
  backAttachment(store)
  assert.equal(store.getState().attachment.sourcePointId, undefined)
  store.getState().setAttachment(null)
  assert.equal(store.getState().xrayEnabled, false)
  assert.deepEqual(store.getState().project, before)
})

test('confirmed visual attachment creates one undo step and excludes occupied points', () => {
  const store = attachmentStore()
  beginAttachment(store, 'source')
  chooseAttachmentPoint(store, 'left'); chooseAttachmentTarget(store, 'target')
  assert.equal(chooseAttachmentPoint(store, 'right'), true)
  assert.equal(store.getState().attachment, null)
  assert.equal(store.getState().xrayEnabled, false)
  assert.equal(store.getState().project.connections.length, 1)
  assert.equal(store.getState().past.length, 1)
  assert.deepEqual(store.getState().project.items[0].position, [1, 0, 0])
  assert.ok(!attachmentPoints(store.getState(), 'target').some((point) => point.id === 'right'))
  store.getState().undo()
  assert.equal(store.getState().project.connections.length, 0)
  assert.deepEqual(store.getState().project.items[0].position, [3, 0, 0])
})

test('incompatible, occupied, locked and readonly attachments never move components', () => {
  const store = attachmentStore(), before = structuredClone(store.getState().project)
  assert.equal(computeAttachmentPreview(store.getState(), 'source', 'left', 'target', 'left').valid, false)
  beginAttachment(store, 'source'); chooseAttachmentPoint(store, 'left'); chooseAttachmentTarget(store, 'target')
  assert.equal(chooseAttachmentPoint(store, 'missing'), false)
  assert.deepEqual(store.getState().project, before)
  assert.equal(store.getState().past.length, 0)
  store.getState().setReadOnly(true)
  assert.equal(store.getState().attachment, null)
  assert.equal(beginAttachment(store, 'source'), false)
  store.getState().setReadOnly(false)
  store.getState().updateItem('source', { locked: true })
  assert.equal(beginAttachment(store, 'source'), false)
})

test('attachment sessions are local to each configurator and reset with project changes', () => {
  const a = attachmentStore(), b = attachmentStore()
  beginAttachment(a, 'source')
  assert.equal(b.getState().attachment, null)
  a.getState().setProject(project())
  assert.equal(a.getState().attachment, null)
  assert.equal(a.getState().xrayEnabled, false)
})

test('catalog snap labels survive validation without changing stable IDs', () => {
  const parsed = parseCatalog([{ ...catalog.part, snapPoints: [{ ...snap, label: 'Ripiano superiore' }] }])
  assert.equal(parsed[0].snapPoints[0].id, 'face')
  assert.equal(parsed[0].snapPoints[0].label, 'Ripiano superiore')
})

test('project edits publish project, history and attachment cleanup in one notification', () => {
  const store = attachmentStore()
  beginAttachment(store, 'source')
  const before = store.getState().project
  const observed = []
  const unsubscribe = store.subscribe((state) => observed.push({ project: state.project, past: state.past, attachment: state.attachment, xray: state.xrayEnabled }))
  store.getState().updateItem('source', { position: [4, 0, 0] })
  unsubscribe()
  assert.equal(observed.length, 1)
  assert.deepEqual(observed[0].project.items[0].position, [4, 0, 0])
  assert.deepEqual(observed[0].past, [before])
  assert.equal(observed[0].attachment, null)
  assert.equal(observed[0].xray, false)
})

test('invalid mirror creation preserves attachment, project and redo history', () => {
  const store = attachmentStore()
  store.getState().updateItem('source', { position: [4, 0, 0] })
  store.getState().undo()
  beginAttachment(store, 'source')
  const before = store.getState()
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications += 1 })
  assert.throws(() => store.getState().createMirrorPair('source', item('twin', { position: [NaN, 0, 0] }), 1))
  unsubscribe()
  assert.equal(notifications, 0)
  assert.equal(store.getState(), before)
})

test('multi-item edits reject the whole change when one member is locked', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project([item('a'), item('b', { locked: true })]))
  const before = store.getState()
  store.getState().updateItems([{ id: 'a', patch: { position: [1, 0, 0] } }, { id: 'b', patch: { position: [2, 0, 0] } }])
  assert.equal(store.getState(), before)
})

const legacyLink = (target) => ({ type: 'snapToItem', target, point: 'face', targetPoint: 'face' })
const pairLink = (target) => ({ type: 'mirrorPair', target, distance: 0.5 })
const links = (p, id) => p.items.find((it) => it.id === id).constraints?.filter((c) => c.type === 'snapToItem') ?? []

test('a graph edit keeps the links the graph never held', () => {
  // Without a manifest, guided attachment records the join only as `snapToItem`.
  const store = createConfiguratorStore()
  store.getState().setProject(project([
    item('a', { constraints: [legacyLink('b')] }), item('b', { position: [1, 0, 0] }),
    item('c', { position: [3, 0, 0], constraints: [pairLink('d')] }),
    item('d', { position: [4, 0, 0], mirrored: true, constraints: [pairLink('c')] }),
  ]))
  store.getState().commitAssembly([{ id: 'd', patch: { position: [5, 0, 0] } }], [])
  assert.deepEqual(links(store.getState().project, 'a'), [legacyLink('b')])
  // A link the graph did derive still goes when its joint is dropped.
  store.getState().setProject(project([item('a', { constraints: [legacyLink('b')] }), item('b')], { connections: [connection('a', 'b')] }))
  store.getState().commitAssembly([], [])
  assert.deepEqual(links(store.getState().project, 'a'), [])
})

test('graph edits on an unresolved legacy project keep every pending link', () => {
  const store = createConfiguratorStore()
  const legacy = project([item('a', { constraints: [legacyLink('b')] }), item('b'), item('c', { position: [3, 0, 0] })], { connections: undefined })
  store.getState().setProject(legacy)
  const before = structuredClone(store.getState().project)
  store.getState().commitAssembly([{ id: 'c', patch: { position: [2, 0, 0] } }], [connection('c', 'b')])
  assert.deepEqual(store.getState().project.connections, [connection('c', 'b')])
  assert.deepEqual(links(store.getState().project, 'a'), [legacyLink('b')])
  store.getState().undo()
  assert.deepEqual(store.getState().project, before)

  store.getState().createMirrorPair('c', item('twin', { position: [4, 0, 0], mirrored: true }), 0.5, [connection('twin', 'b')])
  let p = store.getState().project
  assert.deepEqual(links(p, 'a'), [legacyLink('b')])
  assert.deepEqual(p.connections, [connection('twin', 'b')])
  // Once metadata hydrates, the pending link upgrades next to the resolved one.
  store.getState().setItemSnaps('part', [snap])
  store.getState().setItemRules('part', [])
  store.getState().setAssemblyManifest(manifest)
  p = store.getState().project
  assert.deepEqual(p.connections.map((c) => [c.sourceItemId, c.targetItemId]).sort(), [['a', 'b'], ['twin', 'b']])
  assert.deepEqual(links(p, 'a'), [])
})

test('editing state holds each joint once; export adds the legacy view and import strips it', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project([item('a'), item('b', { position: [1, 0, 0] })]))
  store.getState().createMirrorPair('a', item('twin', { position: [2, 0, 0], mirrored: true }), 0.5, [connection('twin', 'b')])
  assert.deepEqual(links(store.getState().project, 'twin'), [])
  const exported = store.getState().exportProject()
  assert.equal(exported.connections.length, 1)
  assert.deepEqual(links(exported, 'twin'), [legacyLink('b')])
  store.getState().setProject(parseProject(serializeProject(exported)).project)
  assert.deepEqual(links(store.getState().project, 'twin'), [])
  assert.equal(serializeProject(store.getState().exportProject()), serializeProject(exported))
})

test('pending joints never block editing and are reported once a manifest cannot resolve them', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project([item('a', { constraints: [{ ...legacyLink('b'), point: 'missing' }] }), item('b')]))
  store.getState().setItemSnaps('part', [snap]); store.getState().setItemRules('part', [])
  assert.equal(validateConfiguration(store.getState().project, catalog, null, context).filter((issue) => issue.code === 'connection').length, 0)
  store.getState().setAssemblyManifest(manifest)
  assert.equal(links(store.getState().project, 'a').length, 1)
  assert.ok(errors(store.getState().project).some((issue) => issue.message === 'Collegamento non riconosciuto dal manifest tecnico'))
  // The joint still moves its assembly and is removed by unjoining.
  assert.deepEqual([...assemblyGroup('a', store.getState().project.items, store.getState().project.connections)].sort(), ['a', 'b'])
  store.getState().commitJoints([], [])
  assert.deepEqual(links(store.getState().project, 'a'), [])
})

test('a part with several joints keeps all of them through export, import, undo and redo', () => {
  const store = createConfiguratorStore()
  const joint = (target, point, targetPoint = 'face') => ({ ...connection('hub', target), sourcePointId: point, targetPointId: targetPoint })
  const points = [snap, { ...snap, id: 'left' }, { ...snap, id: 'right' }]
  store.getState().setProject(project([item('hub'), item('l'), item('r')], { connections: [joint('l', 'left'), joint('r', 'right')] }))
  store.getState().setItemSnaps('part', points); store.getState().setItemRules('part', [])
  const exported = store.getState().exportProject()
  assert.equal(links(exported, 'hub').length, 1)
  store.getState().setProject(parseProject(serializeProject(exported)).project)
  assert.equal(store.getState().project.connections.length, 2)
  store.getState().updateItems([{ id: 'hub', patch: { position: [1, 0, 0] } }, { id: 'l', patch: { position: [1, 0, 0] } }, { id: 'r', patch: { position: [1, 0, 0] } }])
  store.getState().undo(); store.getState().redo()
  assert.equal(store.getState().project.connections.length, 2)
  // Two pending links on the same legacy part both upgrade.
  store.getState().setProject(project([item('hub', { constraints: [{ ...legacyLink('l'), point: 'left' }, { ...legacyLink('r'), point: 'right' }] }), item('l'), item('r')], { connections: undefined }))
  store.getState().setAssemblyManifest(manifest)
  assert.deepEqual(store.getState().project.connections.map((c) => c.targetItemId).sort(), ['l', 'r'])
})

test('interaction, scene resources and load-time corrections never enter history or the saved project', () => {
  const store = attachmentStore(), state = store.getState()
  const saved = serializeProject(state.exportProject())
  state.select('source'); state.setGizmoMode('rotate'); state.setXrayEnabled(true); state.setDraggingItemId('source')
  state.setDragClearance({ itemId: 'source', left: 0, right: 0, front: 0, back: 0, bottom: 0, top: 0 })
  state.setEnclosureBBox(bounds); state.setAssetError('enclosure', 'x'); state.setAssetError('enclosure', null)
  beginAttachment(store, 'source'); store.getState().setAttachment(null)
  assert.equal(serializeProject(store.getState().exportProject()), saved)
  store.getState().settleItemPosition('source', [2, 0, 0])
  store.getState().hydrateItemPosition('target', [0, 0, 1])
  assert.equal(store.getState().past.length, 0)
  assert.deepEqual(store.getState().project.items.map((it) => it.position), [[2, 0, 0], [0, 0, 1]])
  store.getState().setReadOnly(true)
  store.getState().settleItemPosition('source', [1, 0, 0])
  assert.deepEqual(store.getState().project.items[0].position, [2, 0, 0])
})

test('each kind of change resets only what belongs to it', () => {
  const store = attachmentStore()
  store.getState().setEnclosureBBox(bounds)
  store.getState().select('source')
  store.getState().setDraggingItemId('source')
  beginAttachment(store, 'source')
  store.getState().setReadOnly(true)
  assert.equal(store.getState().attachment, null)
  assert.equal(store.getState().draggingItemId, null)
  assert.equal(store.getState().selectedId, 'source')
  store.getState().setReadOnly(false)
  beginAttachment(store, 'source')
  store.getState().setCatalog([{ ...catalog.part, label: 'Renamed' }])
  assert.equal(store.getState().attachment, null)
  store.getState().updateItem('source', { position: [4, 0, 0] })
  store.getState().undo()
  assert.equal(store.getState().selectedId, null)
  store.getState().select('source')
  store.getState().setProject(project([item('source')]))
  assert.equal(store.getState().selectedId, null)
  assert.deepEqual(store.getState().enclosureBBox, bounds)
  store.getState().setProject(project([], { enclosure: { glbUrl: '/other.glb' } }))
  assert.equal(store.getState().enclosureBBox, null)
})

test('the collision tint follows each validation report in the same notification', () => {
  const store = createConfiguratorStore()
  let published = 0
  store.subscribe(() => { published += 1 })
  const report = [{ level: 'error', code: 'collision', message: 'x', itemIds: ['a', 'b'] }, { level: 'warning', code: 'out-of-bounds', message: 'y', itemIds: ['c'] }]
  store.getState().setValidationIssues(report)
  assert.equal(published, 1)
  assert.deepEqual([...store.getState().overlappingIds].sort(), ['a', 'b'])
  const tint = store.getState().overlappingIds
  store.getState().setValidationIssues([...report])
  assert.equal(store.getState().overlappingIds, tint)
})

test('ids, kinds and catalog ids named like Object.prototype members read as missing', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(canMate(name, 'foro'), false)
    assert.equal(canMate('frontale', name), false)
    const p = parseProject(project([item('a', { catalogId: name, mirrored: true }), item(name, { position: [3, 0, 0] })], {
      connections: [{ ...connection('a', name) }],
    })).project
    assert.doesNotThrow(() => validateConfiguration(p, catalog, manifest, context))
    assert.deepEqual(snapsForItem(p.items[0], {}, {}), [])
    const store = createConfiguratorStore()
    store.getState().setProject(p)
    store.setState({ captureRefs: {}, enclosureBBox: bounds })
    assert.doesNotMatch(configurationStatus(store.getState()).message, /Errore modello/)
  }
  const rule = new Group(); rule.name = 'RULE_CONSTRUCTOR'
  const root = new Group(); root.add(rule)
  assert.deepEqual(extractRulesFromObject(root), [])
})

test('joint hardware is counted once per joint, whichever end was moved last', () => {
  const screwManifest = parseAssemblyManifest({ version: 1, products: [
    { catalogId: 'part', connectors: [{ id: 'seat', snapKind: 'laterale' }] },
    { catalogId: 'other', connectors: [{ id: 'seat', snapKind: 'laterale', bomComponents: [{ code: 'SCREW', label: 'Vite', quantity: 2 }] }] },
  ] })
  const items = [item('a'), item('b', { catalogId: 'other' })]
  const screws = (connections) => buildProjectBom(project(items, { connections }), Object.values(pairCatalog), screwManifest).find((line) => line.code === 'SCREW')?.quantity
  assert.equal(screws([connection('a', 'b')]), 2)
  assert.equal(screws([connection('b', 'a')]), 2)
})

test('a connector naming the point by snapId wins over one covering its kind, in any order', () => {
  const definition = { catalogId: 'part', connectors: [{ id: 'generic', snapKind: 'frontale' }, { id: 'special', snapId: 'frontale-3', capacity: 2 }] }
  assert.equal(connectorForSnap(definition, { id: 'frontale-3', kind: 'frontale', position: [0, 0, 0] }).id, 'special')
  assert.equal(connectorForSnap(definition, { id: 'frontale-1', kind: 'frontale', position: [0, 0, 0] }).id, 'generic')
})

test('catalog hole detection keeps its face options and rejects a zero normal', () => {
  const [parsed] = parseCatalog([{ ...catalog.part, autoSnapGrid: { faces: 'primary', normal: [0, 0, 1] } }])
  assert.deepEqual(parsed.autoSnapGrid, { faces: 'primary', normal: [0, 0, 1] })
  assert.throws(() => parseCatalog([{ ...catalog.part, autoSnapGrid: { normal: [0, 0, 0] } }]))
})

test('an explicit mirror-pair axis is normalised; a zero one falls back to the node orientation', () => {
  const ruleNode = (axis) => {
    const node = new Group()
    node.userData = { kind: 'rule', rule: 'mirror-pair', params: { axis } }
    const root = new Group(); root.add(node)
    return extractRulesFromObject(root)[0].extracted.axis
  }
  assert.deepEqual(ruleNode([0, 0, -5]), [0, 0, -1])
  assert.deepEqual(ruleNode([0, 0, 0]), [1, 0, 0])
})

test('cutaway views share the enclosure vertex data and are built once per view', () => {
  const root = new Group()
  const original = new BoxGeometry(4, 2, 2)
  const mesh = new Mesh(original, new MeshBasicMaterial())
  root.add(mesh)
  const cutaway = createEnclosureCutaway(root, new Box3().setFromObject(root))
  const camera = new PerspectiveCamera()
  const look = (x, z) => { camera.position.set(x, 5, z); camera.lookAt(0, 0, 0); cutaway.update(camera, true) }
  look(5, 5)
  const first = mesh.geometry
  assert.notEqual(first, original)
  for (const name of Object.keys(original.attributes)) assert.equal(first.getAttribute(name), original.getAttribute(name))
  look(-5, -5)
  look(5, 5)
  assert.equal(mesh.geometry, first)
  let disposedOriginal = false
  original.addEventListener('dispose', () => { disposedOriginal = true })
  cutaway.dispose()
  assert.equal(disposedOriginal, false)
  assert.ok(original.getAttribute('position'))
})

test('an edit that changes nothing adds no undo step', () => {
  const store = createConfiguratorStore()
  store.getState().setProject(project([item('a', { position: [1, 0, 0] })]))
  store.getState().updateItem('a', { position: [1, 0, 0], rotation: [0, 0, 0], constraints: [] })
  store.getState().commitJoints([], [])
  assert.equal(store.getState().past.length, 0)
  store.getState().updateItem('a', { position: [2, 0, 0] })
  assert.equal(store.getState().past.length, 1)
})

test('hole detection on a large perforated plate finds every hole, nested loops included', () => {
  const plate = (K, cell = 0.01) => {
    const positions = []
    for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) {
      if (i % 2 === 1 && j % 2 === 1 && i < K - 1 && j < K - 1) continue
      const x0 = i * cell, x1 = x0 + cell, y0 = j * cell, y1 = y0 + cell
      positions.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0)
    }
    const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    const root = new Group(); root.add(new Mesh(geometry)); return root
  }
  const holes = extractAutoSnapGridFromObject(plate(81), [{ rule: AUTO_SNAP_GRID_RULE, position: [0, 0, 0], axis: [1, 0, 0], params: { normal: [0, 0, 1] } }])
  assert.equal(holes.length, 1600)
  assert.equal(new Set(holes.map((hole) => hole.id)).size, 1600)
})

test('each constraint type requires its own fields; the inert noOverlap is dropped on import', () => {
  const withConstraint = (constraint) => project([item('a', { constraints: [constraint] }), item('b')])
  assert.throws(() => parseProject(withConstraint({ type: 'snapToAnchor' })))
  assert.throws(() => parseProject(withConstraint({ type: 'lockAxis' })))
  assert.throws(() => parseProject(withConstraint({ type: 'snapToItem', target: 'b', point: 'face' })))
  assert.throws(() => parseProject(withConstraint({ type: 'teleport', target: 'b' })))
  assert.deepEqual(parseProject(withConstraint({ type: 'noOverlap' })).project.items[0].constraints, [])
  assert.deepEqual(parseProject(withConstraint({ type: 'lockAxis', axis: 'y' })).project.items[0].constraints, [{ type: 'lockAxis', axis: 'y' }])
})

test('validation issues carry a stable reason and the values their message uses', () => {
  const p = project([item('a', { catalogId: 'ghost', position: [50, 0, 0] })])
  const issues = validateConfiguration(p, catalog, manifest, context)
  const unknown = issues.find((issue) => issue.reason === 'not-in-catalog')
  assert.deepEqual(unknown.params, { catalogId: 'ghost' })
  assert.equal(unknown.message, 'Prodotto ghost non presente nel catalogo corrente')
  assert.ok(issues.every((issue) => typeof issue.reason === 'string' && issue.message))
})

test('enclosure floor and doors are project data, validated on import', () => {
  const enclosure = { glbUrl: '/van.glb', floor: { size: [3, 0.03, 1.8], y: 0.02 }, doors: { Back: { kind: 'rotate', axis: 'y', openAngle: 1.5 } } }
  assert.deepEqual(parseProject(project([], { enclosure })).project.enclosure, enclosure)
  assert.throws(() => parseProject(project([], { enclosure: { ...enclosure, floor: { size: [0, 1, 1], y: 0 } } })))
  assert.throws(() => parseProject(project([], { enclosure: { ...enclosure, doors: { Back: { kind: 'swing' } } } })))
})

test("the target connector's insertion axis turns with the target, not with the source", () => {
  const axisManifest = parseAssemblyManifest({ version: 1, products: [{ catalogId: 'part', connectors: [
    { id: 'tab', snapId: 'tab' },
    { id: 'slot', snapId: 'slot', insertionAxis: [1, 0, 0], insertionDepth: 0.06, clearance: [{ id: 'slot-void', center: [0, 0, 0], size: [0.2, 1.2, 1.2] }] },
  ] }] })
  const points = [{ id: 'tab', kind: 'laterale', position: [0, 0, 0.475] }, { id: 'slot', kind: 'laterale', position: [-0.475, 0, 0] }]
  // The source is turned a quarter: its tab faces +X, into the target's slot along X.
  const p = project([item('a', { rotation: [0, Math.PI / 2, 0] }), item('b', { position: [0.95, 0, 0] })], {
    connections: [{ sourceItemId: 'a', sourcePointId: 'tab', sourceConnectorId: 'tab', targetItemId: 'b', targetPointId: 'slot', targetConnectorId: 'slot' }],
  })
  const issues = errors(p, catalog, axisManifest, { itemSnaps: { part: points }, enclosureBounds: bounds })
  assert.deepEqual(issues.map((issue) => issue.reason), [])
})

test('GLB grid parameters are sanitised: a zero or negative tolerance falls back to the default', () => {
  const plate = () => {
    const positions = []
    for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) {
      if (i % 2 === 1 && j % 2 === 1 && i < 8 && j < 8) continue
      const x0 = i * 0.01, x1 = x0 + 0.01, y0 = j * 0.01, y1 = y0 + 0.01
      positions.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0)
    }
    const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    const root = new Group(); root.add(new Mesh(geometry)); return root
  }
  const rule = (params) => [{ rule: AUTO_SNAP_GRID_RULE, position: [0, 0, 0], axis: [1, 0, 0], params: { normal: [0, 0, 1], ...params } }]
  const reference = extractAutoSnapGridFromObject(plate(), rule({})).length
  assert.equal(reference, 16)
  assert.equal(extractAutoSnapGridFromObject(plate(), rule({ vertexTolerance: 0 })).length, reference)
  assert.equal(extractAutoSnapGridFromObject(plate(), rule({ vertexTolerance: -1e-5, minHoleSize: -1 })).length, reference)
  assert.equal(extractAutoSnapGridFromObject(plate(), rule({ normal: [0, 0, 0] })).length > 0, true)
})

test('a manifest error lists every problem with its path', () => {
  try {
    parseAssemblyManifest({ version: 1, products: [{ catalogId: '', connectors: [{ id: 'x' }] }] })
    assert.fail('expected a failure')
  } catch (error) {
    assert.ok(error.issues.length >= 2)
    assert.ok(error.issues.every((issue) => issue.path.startsWith('$.products.0')))
  }
})

test('GLB export shares one material per live material and drops editor bookkeeping', async () => {
  const restoreFileReader = mockFileReader()
  try {
    const root = new Group(); root.name = 'product'; root.userData = { exportable: true, sku: 'X1' }
    const shared = new MeshBasicMaterial(); shared.userData = { originalColor: 0xffffff, finish: 'matte' }
    for (const name of ['left', 'right']) { const mesh = new Mesh(new BoxGeometry(), shared); mesh.name = name; root.add(mesh) }
    const buffer = await (await exportSceneGLB([root])).arrayBuffer()
    const view = new DataView(buffer)
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, view.getUint32(12, true))))
    assert.equal(json.materials.length, 1)
    assert.deepEqual(json.nodes.find((node) => node.name === 'product').extras, { sku: 'X1' })
    assert.deepEqual(json.materials[0].extras, { finish: 'matte' })
    assert.equal(root.userData.exportable, true)
  } finally { restoreFileReader() }
})

test('locked parts are drawn in their own colour, and captured images leave it out', async () => {
  const { MeshStandardMaterial } = await import('three')
  const { applyItemTint, withoutLockTint } = await import('../src/lib/scene/itemMaterials.ts')
  const material = new MeshStandardMaterial({ color: 0x808040 })
  const root = new Group()
  for (let i = 0; i < 2; i++) root.add(new Mesh(new BoxGeometry(), material))
  const originals = new Map()
  applyItemTint(root, originals, 'locked')
  const locked = material.color.getHex()
  assert.notEqual(locked, 0x808040)
  let captured
  withoutLockTint(root, () => { captured = material.color.getHex() })
  assert.equal(captured, 0x808040)
  assert.equal(material.color.getHex(), locked)
  // A collision is a finding, not an editing aid: it stays in the image.
  applyItemTint(root, originals, 'collision')
  const collision = material.color.getHex()
  withoutLockTint(root, () => { captured = material.color.getHex() })
  assert.equal(captured, collision)
  applyItemTint(root, originals, null)
  assert.equal(material.color.getHex(), 0x808040)
})

test('BOM lines keep different parts apart even when their codes coincide', () => {
  const bomManifest = parseAssemblyManifest({ version: 1, products: [
    { catalogId: 'part', connectors: [], bom: { code: 'P-1', label: 'Montante' } },
    { catalogId: 'other', connectors: [], bom: { code: 'P-1', label: 'Ripiano' } },
  ] })
  const lines = buildProjectBom(project([item('a'), item('b'), item('c', { catalogId: 'other' })]), Object.values(pairCatalog), bomManifest)
  assert.deepEqual(lines.map((line) => [line.label, line.quantity]).sort(), [['Montante', 2], ['Ripiano', 1]])
})
