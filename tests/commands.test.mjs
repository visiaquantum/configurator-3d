import { test } from 'vitest'
import assert from 'node:assert/strict'
import { Group, Ray, Vector3 } from 'three'
import { createConfiguratorStore, connectorsCanMate, attachmentPoints, parseAssemblyManifest, parseProject, selectCanMove, serializeProject, AssemblyManifestError } from '../src/lib/index.ts'
import * as commands from '../src/lib/scene/commands.ts'
import * as shortcuts from '../src/lib/state/shortcuts.ts'
import * as spacing from '../src/lib/assembly/pairSpacing.ts'
import * as movement from '../src/lib/scene/itemMovement.ts'
import * as registry from '../src/lib/scene/itemRegistry.ts'
import * as liveDrag from '../src/lib/scene/liveDrag.ts'

// Domain commands and rules run against a plain store: no React, no WebGL.
const part = (id, position = [0, 0, 0], extra = {}) => ({ id, catalogId: 'part', position, rotation: [0, 0, 0], ...extra })
const joint = (a, b) => ({ sourceItemId: a, targetItemId: b, sourcePointId: 'left', targetPointId: 'right', sourceConnectorId: 'left', targetConnectorId: 'right' })
function setup(items, connections = [], anchors) {
  const store = createConfiguratorStore()
  store.getState().setProject({ id: 'cmd', version: 1, enclosure: { glbUrl: '/van.glb', ...(anchors ? { anchors } : {}) }, items, connections })
  store.getState().setCatalog([{ id: 'part', label: 'Part', glbUrl: '/part.glb', size: [1, 1, 1] }])
  store.getState().setItemSize('part', [1, 1, 1])
  for (const item of items) store.getState().itemRegistry.set(item.id, { id: item.id, group: new Group(), localCorners: registry.buildLocalCorners([1, 1, 1]) })
  movement.restoreLiveItems(store.getState())
  return store
}

test('the key map maps each shortcut to one store command and stays out of attachment and walk mode', () => {
  const key = (k, mod = {}) => ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, ...mod })
  const idle = { attachment: null, walkMode: false, selectedId: 'a' }
  assert.equal(shortcuts.shortcutFor(key('z', { metaKey: true }), idle).preventDefault, true)
  assert.equal(shortcuts.shortcutFor(key('t', { ctrlKey: true }), idle), null)
  assert.equal(shortcuts.shortcutFor(key('w'), { ...idle, walkMode: true }), null)
  assert.equal(shortcuts.shortcutFor(key('Delete'), { ...idle, selectedId: null }), null)
  assert.equal(shortcuts.shortcutFor(key('r'), { ...idle, attachment: { stage: 'source' } }), null)
  const store = setup([part('a'), part('b', [3, 0, 0])])
  store.getState().select('a')
  shortcuts.shortcutFor(key('Backspace'), store.getState()).run(store.getState())
  assert.deepEqual(store.getState().project.items.map((it) => it.id), ['b'])
  shortcuts.shortcutFor(key('Z', { ctrlKey: true }), store.getState()).run(store.getState())
  assert.equal(store.getState().project.items.length, 2)
})

test('a key pressed in a panel outside the scene runs its shortcut, a key typed in a field does not', () => {
  const store = setup([part('a'), part('b', [3, 0, 0])])
  store.getState().select('a')
  const press = (k, target, mod = {}) => {
    let prevented = false
    shortcuts.handleShortcutKey({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, ...mod, target, preventDefault: () => { prevented = true } }, store)
    return prevented
  }
  press('Delete', { tagName: 'INPUT' })
  press('Delete', { tagName: 'DIV', isContentEditable: true })
  assert.equal(store.getState().project.items.length, 2)
  press('Delete', { tagName: 'BUTTON' })
  assert.deepEqual(store.getState().project.items.map((it) => it.id), ['b'])
  assert.equal(press('z', { tagName: 'BUTTON' }, { metaKey: true }), true)
  assert.equal(store.getState().project.items.length, 2)
})

test('inspector rotation of a free part follows the gesture rules: push-out, one undo entry', () => {
  const store = setup([part('a'), part('b', [1.2, 0, 0])])
  // A long part turned towards its neighbour is pushed clear of it, as on a gesture release.
  store.getState().itemRegistry.get('a').localCorners = registry.buildLocalCorners([1, 1, 3])
  movement.rotateAssembly(store, 'a', Math.PI / 2)
  const a = store.getState().project.items[0]
  assert.deepEqual(a.rotation, [0, Math.PI / 2, 0])
  assert.ok(a.position[0] <= 1.2 - 0.5 - 1.5 + 1e-6, `pushed to ${a.position[0]}`)
  assert.equal(store.getState().past.length, 1)
  // Joined parts still turn rigidly about the part acted on.
  const frame = setup([part('a'), part('b', [1, 0, 0])], [joint('b', 'a')])
  movement.rotateAssembly(frame, 'a', Math.PI / 2)
  const b = frame.getState().project.items[1]
  assert.ok(Math.abs(b.position[0]) < 1e-9 && Math.abs(b.position[2] + 1) < 1e-9)
  assert.equal(frame.getState().project.connections.length, 1)
})

test('adding, anchoring and unjoining are plain store commands with one undo entry each', () => {
  const store = setup([part('a'), part('b', [1, 0, 0])], [joint('b', 'a')], [{ id: 'bay', position: [5, 0, 5] }])
  const id = commands.addItemToScene(store, { id: 'part', label: 'Part', glbUrl: '/part.glb', size: [1, 1, 1] })
  assert.deepEqual(store.getState().project.items.find((it) => it.id === id).position, [0, 0, 0])
  assert.equal(store.getState().selectedId, id)
  commands.snapAssemblyToAnchor(store, 'a', 'bay')
  assert.deepEqual(store.getState().project.items.slice(0, 2).map((it) => it.position), [[5, 0, 5], [6, 0, 5]])
  assert.equal(store.getState().project.items[0].constraints.at(-1).target, 'bay')
  commands.unjoinItem(store, 'b')
  assert.deepEqual(store.getState().project.connections, [])
  assert.equal(store.getState().past.length, 3)
})

test('new products use the centre and floor of the cargo area, independently of existing products', () => {
  const store = setup([part('high', [8, 3, -2])])
  store.getState().setEnclosureBBox({ min: [-8, -0.4, -9], max: [6, 4, 7] })
  store.getState().setInteriorBBox({ min: [-2, 0.12, 1], max: [4, 2.5, 5] })
  const product = { id: 'large', label: 'Large', glbUrl: '/large.glb', size: [1, 0.8, 1.5], scale: 2 }
  for (let n = 0; n < 2; n++) {
    const id = commands.addItemToScene(store, product)
    assert.deepEqual(store.getState().project.items.find((item) => item.id === id).position, [1, 0.12, 3])
  }
  const explicit = commands.addItemToScene(store, product, { position: [2, 0.5, 4], select: false })
  assert.deepEqual(store.getState().project.items.find((item) => item.id === explicit).position, [2, 0.5, 4])
  store.getState().setInteriorBBox(null)
  assert.deepEqual(commands.nextItemPosition(store.getState()), [-1, -0.4, -1])
  store.getState().setProject({ id: 'floor', version: 1, enclosure: { glbUrl: '/floor.glb', floor: { size: [3, 0.04, 4], y: 0.02 } }, items: [] })
  store.getState().setInteriorBBox(null)
  store.getState().setEnclosureBBox(null)
  assert.deepEqual(commands.nextItemPosition(store.getState()), [0, 0.04, 0])
})

test('mirror pair spacing: the command creates then moves the twin; options come from catalogue seats', () => {
  const rule = { rule: 'mirror-pair', position: [0.5, 0, 0], axis: [1, 0, 0], params: { distances: [0.8] } }
  const store = setup([part('a')])
  store.getState().setItemRules('part', [rule])
  commands.setMirrorPairDistance(store, 'a', 0.8)
  const twin = store.getState().project.items[1]
  assert.equal(twin.mirrored, true)
  assert.deepEqual(twin.position, [1.8, 0, 0])
  commands.setMirrorPairDistance(store, 'a', 1)
  assert.deepEqual(store.getState().project.items[1].position, [2, 0, 0])
  assert.ok(store.getState().project.items.every((it) => it.constraints.find((c) => c.type === 'mirrorPair').distance === 1))
  assert.equal(store.getState().past.length, 2)

  const seat = { id: 'seat', kind: 'laterale', position: [0.5, 0, 0] }
  const shelfPoints = [{ id: 'l', kind: 'laterale', position: [-0.6, 0, 0] }, { id: 'r', kind: 'laterale', position: [0.6, 0, 0] }]
  const options = spacing.pairSpacingOptions('upright', {
    catalog: { upright: { id: 'upright', label: 'U', glbUrl: '/u.glb', snapPoints: [seat] }, shelf: { id: 'shelf', label: 'Shelf', glbUrl: '/s.glb', snapPoints: shelfPoints } },
    itemSnaps: {}, itemRules: { upright: [rule] },
    manifest: { version: 1, products: [
      { catalogId: 'upright', connectors: [{ id: 'seat', snapKind: 'laterale', compatibleWith: ['end'] }] },
      { catalogId: 'shelf', connectors: [{ id: 'end', snapKind: 'laterale' }] },
    ] },
  })
  assert.deepEqual(options, [{ distance: 0.8, fits: [] }, { distance: 1.2, fits: ['Shelf'] }])
})

test('the manifest decides compatibility; the kind table only applies when connectors declare none', () => {
  const hook = { id: 'hook', kind: 'gancio', position: [0, 0, 0] }
  const rail = { id: 'rail', kind: 'binario', position: [0, 0, 0] }
  assert.equal(connectorsCanMate({ id: 'h', snapKind: 'gancio', compatibleWith: ['r'] }, hook, { id: 'r', snapKind: 'binario' }, rail), true)
  assert.equal(connectorsCanMate({ id: 'h', snapKind: 'gancio' }, hook, { id: 'r', snapKind: 'binario' }, rail), false)
  assert.equal(connectorsCanMate({ id: 'a', snapKind: 'laterale' }, { ...hook, kind: 'laterale' }, { id: 'b', snapKind: 'laterale' }, { ...rail, kind: 'laterale' }), true)
  assert.equal(connectorsCanMate({ id: 'h', snapKind: 'gancio', compatibleWith: ['other'] }, hook, { id: 'r', snapKind: 'binario' }, rail), false)
  parseAssemblyManifest({ version: 1, products: [{ catalogId: 'x', connectors: [{ id: 'h', snapKind: 'gancio', compatibleWith: ['r'] }] }] })

  // Without a manifest, only points of a kind that can mate are offered.
  const store = setup([part('a')])
  store.getState().setItemSnaps('part', [{ id: 'origin', kind: 'origine', position: [0, 0, 0] }, { id: 'side', kind: 'laterale', position: [0.5, 0, 0] }])
  assert.deepEqual(attachmentPoints(store.getState(), 'a').map((p) => p.id), ['side'])
})

test('anchoring an assembly keeps its mirror pair and joints, and a frozen assembly stays put', () => {
  const pair = (target) => ({ type: 'mirrorPair', target, distance: 1 })
  const store = setup([part('a', [0, 0, 0], { constraints: [pair('b')] }), part('b', [1, 0, 0], { mirrored: true, constraints: [pair('a')] })], [], [{ id: 'bay', position: [5, 0, 5] }])
  commands.snapAssemblyToAnchor(store, 'a', 'bay')
  const [a, b] = store.getState().project.items
  assert.deepEqual([a.position, b.position], [[5, 0, 5], [6, 0, 5]])
  assert.ok(a.constraints.some((c) => c.type === 'mirrorPair') && b.constraints.some((c) => c.type === 'mirrorPair'))
  const frozen = setup([part('a'), part('b', [1, 0, 0], { locked: true })], [joint('a', 'b')], [{ id: 'bay', position: [5, 0, 5] }])
  commands.snapAssemblyToAnchor(frozen, 'a', 'bay')
  assert.deepEqual(frozen.getState().project.items[0].position, [0, 0, 0])
  assert.equal(frozen.getState().past.length, 0)
})

test('the distance from an anchor follows the product rule: listed axes only, the assembly as one body, inside the van', () => {
  const pair = (target) => ({ type: 'mirrorPair', target, distance: 1 })
  const store = setup([part('a', [0, 0, 0], { constraints: [pair('b')] }), part('b', [1, 0, 0], { mirrored: true, constraints: [pair('a')] }), part('free', [9, 0, 9])], [], [{ id: 'bay', position: [5, 0, 5] }])
  // The twin is placed by a step from its own position: compare to the nanometre.
  const positions = () => store.getState().project.items.slice(0, 2).map((item) => item.position.map((value) => Math.round(value * 1e9) / 1e9))
  const held = () => store.getState().project.items[0].constraints.find((constraint) => constraint.type === 'snapToAnchor')
  // A product without the rule sits on the anchor and takes no distance.
  commands.snapAssemblyToAnchor(store, 'a', 'bay')
  commands.setAnchorOffset(store, 'a', { z: 0.2 })
  assert.deepEqual(positions(), [[5, 0, 5], [6, 0, 5]])
  assert.deepEqual(held(), { type: 'snapToAnchor', target: 'bay' })
  commands.snapAssemblyToAnchor(store, 'a', null)
  // With the rule a new snap starts from its distance.
  store.getState().setAssemblyManifest({ version: 2, products: [{ catalogId: 'part', connectors: [], anchorOffset: { z: 0.3 } }] })
  commands.snapAssemblyToAnchor(store, 'a', 'bay')
  assert.deepEqual(positions(), [[5, 0, 5.3], [6, 0, 5.3]])
  assert.deepEqual(held(), { type: 'snapToAnchor', target: 'bay', offset: [0, 0, 0.3] })
  // Only the axis the rule lists moves; the twin comes along and the pair holds.
  const history = store.getState().past.length
  commands.setAnchorOffset(store, 'a', { y: 0.2, z: -0.5 })
  assert.deepEqual(positions(), [[5, 0, 4.5], [6, 0, 4.5]])
  assert.deepEqual(held().offset, [0, 0, -0.5])
  assert.ok(store.getState().project.items.slice(0, 2).every((item) => item.constraints.some((constraint) => constraint.type === 'mirrorPair')))
  assert.equal(store.getState().past.length, history + 1)
  // Past the wall the distance is the one that fits.
  store.getState().setInteriorBBox({ min: [0, 0, 0], max: [10, 3, 6] })
  commands.setAnchorOffset(store, 'a', { z: 2 })
  assert.deepEqual(positions(), [[5, 0, 5.5], [6, 0, 5.5]])
  assert.deepEqual(held().offset, [0, 0, 0.5])
  store.getState().undo()
  assert.deepEqual(held().offset, [0, 0, -0.5])
  // Nothing to do: no rule axis, not a number, a part no anchor holds.
  const before = store.getState().past.length
  commands.setAnchorOffset(store, 'a', { y: 1 })
  commands.setAnchorOffset(store, 'a', { z: NaN })
  commands.setAnchorOffset(store, 'free', { z: 1 })
  assert.equal(store.getState().past.length, before)
  // Zero is on the anchor: the constraint carries no distance.
  commands.setAnchorOffset(store, 'a', { z: 0 })
  assert.deepEqual(positions(), [[5, 0, 5], [6, 0, 5]])
  assert.deepEqual(held(), { type: 'snapToAnchor', target: 'bay' })
})

test('the anchor-offset rule and the distance saved on a constraint are validated', () => {
  const manifest = (anchorOffset) => ({ version: 2, products: [{ catalogId: 'side', connectors: [], anchorOffset }] })
  assert.deepEqual(parseAssemblyManifest(manifest({ y: 0, z: 0.12 })).products[0].anchorOffset, { y: 0, z: 0.12 })
  assert.deepEqual(parseAssemblyManifest(manifest({ x: 0.05 })).products[0].anchorOffset, { x: 0.05 })
  for (const bad of [{}, { w: 0.1 }, { y: '1' }]) assert.throws(() => parseAssemblyManifest(manifest(bad)), AssemblyManifestError)
  const based = (anchorPoints) => ({ version: 2, products: [{ catalogId: 'side', connectors: [], anchorPoints }] })
  assert.deepEqual(parseAssemblyManifest(based(['front', 'back'])).products[0].anchorPoints, ['front', 'back'])
  for (const bad of [[], ['front', 'front'], ['']]) assert.throws(() => parseAssemblyManifest(based(bad)), AssemblyManifestError)
  const anchored = (offset) => ({ id: 'p', version: 1, enclosure: { glbUrl: '/van.glb' }, items: [{ id: 'a', catalogId: 'side', position: [0, 0, 0], rotation: [0, 0, 0], constraints: [{ type: 'snapToAnchor', target: 'floor', point: 'base', offset }] }] })
  const saved = serializeProject(parseProject(anchored([0, 0.1, 0.25])).project)
  assert.deepEqual(parseProject(saved).project.items[0].constraints, [{ type: 'snapToAnchor', target: 'floor', point: 'base', offset: [0, 0.1, 0.25] }])
  assert.throws(() => parseProject(anchored([0, 1])))
})

test('the inspector still turns a part whose model is not mounted', () => {
  const store = setup([part('a')])
  store.getState().itemRegistry.delete('a')
  movement.rotateAssembly(store, 'a', Math.PI / 2)
  assert.deepEqual(store.getState().project.items[0].rotation, [0, Math.PI / 2, 0])
})

test('the vertex magnet ignores the parts travelling with the dragged one', () => {
  const store = setup([part('a'), part('b', [1.01, 0, 0]), part('c', [-1.01, 0, 0])])
  const lock = liveDrag.placeDraggedItem(store.getState(), 'a', 0, 0, null, new Set(['b']))
  assert.equal(lock?.otherId, 'c')
  assert.equal(liveDrag.placeDraggedItem(store.getState(), 'a', 0, 0, null, new Set(['b', 'c'])), null)
})

test('locking takes a lone part alone and an assembly whole, in one undo entry; L toggles it', () => {
  const store = setup([part('a'), part('b', [1, 0, 0]), part('c', [5, 0, 0])], [joint('a', 'b')])
  const locked = () => store.getState().project.items.filter((item) => item.locked).map((item) => item.id)
  commands.setAssemblyLocked(store.getState(), 'a', true)
  assert.deepEqual(locked(), ['a', 'b'])
  assert.equal(store.getState().past.length, 1)
  assert.equal(commands.assemblyLock(store.getState(), 'b'), 'held')
  assert.equal(selectCanMove(store.getState(), 'b'), false)
  store.getState().removeItem('b')
  assert.equal(store.getState().project.items.length, 3)
  // L on any member unlocks every member, so no stray lock keeps the assembly frozen.
  const L = { key: 'l', metaKey: false, ctrlKey: false, shiftKey: false }
  store.getState().select('b')
  shortcuts.shortcutFor(L, store.getState()).run(store.getState())
  assert.deepEqual(locked(), [])
  store.getState().select('c')
  shortcuts.shortcutFor(L, store.getState()).run(store.getState())
  assert.deepEqual(locked(), ['c'])
  assert.equal(selectCanMove(store.getState(), 'a'), true)
  store.getState().undo()
  assert.deepEqual(locked(), [])
  store.getState().updateItem('c', { constraints: [{ type: 'lockAxis', axis: 'x' }] })
  assert.equal(commands.assemblyLock(store.getState(), 'c'), 'axis')
})

test('a drag seen side-on follows a plane facing the camera, so a few pixels never throw the part across the van', () => {
  const item = new Vector3(0.6, 1.56, 0.7)
  // Lato view: camera at eye height, looking almost level at a part just above it.
  const camera = new Vector3(5.1, 1.3, 0)
  const toward = (target) => new Ray(camera, target.clone().sub(camera).normalize())
  const plane = liveDrag.dragPlaneFor(toward(item), item)
  assert.ok(Math.abs(plane.normal.y) < 1e-9, 'vertical plane')
  // The pointer a hair lower: the floor plane would land metres away; this one keeps the depth.
  const hit = liveDrag.dragPlaneHit(toward(new Vector3(0.6, 1.5, 0.75)), plane, new Vector3())
  assert.ok(hit && Math.abs(hit.x - item.x) < 0.01 && Math.abs(hit.z - 0.75) < 0.05)
  // From above the floor plane stays, and a ray grazing it is ignored rather than followed.
  const fromAbove = liveDrag.dragPlaneFor(new Ray(new Vector3(4, 4, 4), new Vector3(-1, -1, -1).normalize()), item)
  assert.equal(fromAbove.normal.y, 1)
  assert.equal(liveDrag.dragPlaneHit(new Ray(new Vector3(4, 1.6, 4), new Vector3(-1, -0.01, -1).normalize()), fromAbove, new Vector3()), null)
})

test('pair spacing follows manifest compatibility for kinds the built-in table does not know', () => {
  const rule = { rule: 'mirror-pair', position: [0.5, 0, 0], axis: [1, 0, 0], params: {} }
  const options = spacing.pairSpacingOptions('upright', {
    catalog: {
      upright: { id: 'upright', label: 'U', glbUrl: '/u.glb', snapPoints: [{ id: 'hook', kind: 'gancio', position: [0.5, 0, 0] }] },
      rail: { id: 'rail', label: 'Rail', glbUrl: '/r.glb', snapPoints: [{ id: 'l', kind: 'binario', position: [-0.6, 0, 0] }, { id: 'r', kind: 'binario', position: [0.6, 0, 0] }] },
    },
    itemSnaps: {}, itemRules: { upright: [rule] },
    manifest: { version: 1, products: [
      { catalogId: 'upright', connectors: [{ id: 'hook', snapKind: 'gancio', compatibleWith: ['rail-end'] }] },
      { catalogId: 'rail', connectors: [{ id: 'rail-end', snapKind: 'binario' }] },
    ] },
  })
  assert.deepEqual(options, [{ distance: 1.2, fits: ['Rail'] }])
})

test('the neighbour gap skips touching parts and the own assembly, and measures the next product', async () => {
  const { computeNeighborGap } = await import('../src/lib/scene/neighborGap.ts')
  const store = setup([part('a'), part('touching', [1, 0, 0]), part('member', [-1.2, 0, 0]), part('next', [1.8, 0, 0])])
  const registryOf = store.getState().itemRegistry
  const gap = computeNeighborGap('a', registryOf, new Set(['member']))
  assert.equal(gap?.otherId, 'next')
  assert.ok(Math.abs(gap.distance - 0.8) < 1e-9)
  assert.equal(computeNeighborGap('a', registryOf).otherId, 'member')
})

test('a Shift-drag turns the part about the vertical axis only, in quarter turns', () => {
  assert.deepEqual(movement.pointerTurn([0, 0, 0], 0), [0, 0, 0])
  assert.deepEqual(movement.pointerTurn([0, 0, 0], 160), [0, Math.PI / 2, 0])
  assert.deepEqual(movement.pointerTurn([0, Math.PI / 2, 0], -320), [0, -Math.PI / 2, 0])
  // Pitch and roll are whatever the part already had: pointer travel never tips it.
  assert.deepEqual(movement.pointerTurn([Math.PI / 2, 0, Math.PI], 160), [Math.PI / 2, Math.PI / 2, Math.PI])
})
