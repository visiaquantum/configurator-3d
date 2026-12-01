import { beforeAll, test } from 'vitest'
import assert from 'node:assert/strict'
import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three'
import {
  beginAttachment,
  chooseAttachmentAnchor,
  chooseAttachmentPoint,
  confirmAttachment,
  parseProject,
  serializeProject,
  validateConfiguration,
} from '../src/lib/index.ts'
import { addItemToScene, assemblyLock, setAnchorOffset, setAssemblyLocked } from '../src/lib/scene/commands.ts'
import { bodyBounds, buildBodyRelief, cutClears, cutFromRelief, cutGrid, reliefCrossing, reliefHeightAt } from '../src/lib/scene/bodyRelief.ts'
import { bodyCutPlan, confirmBodyCut, crossesBody, removeBodyCut } from '../src/lib/scene/bodyCut.ts'
import { cargoFloorTop } from '../src/lib/scene/geometry.ts'
import { createEditor, loadProductionCatalog } from './helpers/production.mjs'

// A side panel may stand across a wheel arch: the arch is read from the van
// model, the crossing is an error until the cut is confirmed, the cut follows
// the arch, locks the panel and goes away when the panel moves.

let production
let iveco
let relief
let interior
beforeAll(async () => {
  production = await loadProductionCatalog()
  iveco = production.built.enclosures.find((vehicle) => vehicle.id === 'iveco-dl14l2sh3').enclosure
  const scene = production.scenes['IVECO-DL14L2SH3.glb']
  const [w, h, d] = iveco.dimensions
  const base = cargoFloorTop(scene, iveco.dimensions)
  interior = { min: [-w / 2, base, -d / 2], max: [w / 2, h, d / 2] }
  relief = buildBodyRelief(scene, interior)
})

const close = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} not within ${tolerance} of ${expected}`)

test('the IVECO wheel arches are read from the van model', () => {
  assert.ok(relief.count > 1000, `relief cells: ${relief.count}`)
  close(relief.floor, 0.012, 0.005, 'floor')
  // Both arches, 30 cm high at their top, against the side walls.
  for (const x of [-0.8, 0.8]) close(reliefHeightAt(relief, x, 0.7), 0.30, 0.02, `arch at x ${x}`)
  // Lower towards their ends, clear floor in the middle and past them.
  assert.ok(reliefHeightAt(relief, 0.8, 0.35) < reliefHeightAt(relief, 0.8, 0.7))
  for (const [x, z] of [[0, 0.7], [0.8, -0.5], [0.8, 1.3], [0.5, 0.7]]) assert.ok(Number.isNaN(reliefHeightAt(relief, x, z)), `clear at ${x}, ${z}`)
})

test('a relief is read from upward faces only, above an uneven floor', () => {
  // A 2 × 4 m van whose floor plate sits 5 cm above the cargo bottom, with an
  // 8 cm-high wall lining strip, an arch and a wall.
  const root = new Group()
  const box = ([x0, y0, z0], [x1, y1, z1]) => {
    const mesh = new Mesh(new BoxGeometry(x1 - x0, y1 - y0, z1 - z0), new MeshBasicMaterial())
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    root.add(mesh)
  }
  box([-1, 0.03, -2], [1, 0.05, 2])
  box([0.6, 0.05, 0.5], [1, 0.35, 1.2])
  box([0.98, 0, -2], [1, 2, 2])
  box([-1, 0.6, -2], [-0.95, 0.9, 2])
  const map = buildBodyRelief(root, { min: [-1, 0, -2], max: [1, 2, 2] })
  close(map.floor, 0.05, 0.001, 'floor')
  close(reliefHeightAt(map, 0.8, 0.8), 0.35, 0.001, 'arch')
  assert.ok(Number.isNaN(reliefHeightAt(map, 0, 0)), 'the floor plate is floor')
  assert.ok(Number.isNaN(reliefHeightAt(map, -0.97, 0)), 'a ledge 55 cm up is wall, not relief')
  // A panel standing across the arch's edge crosses it there only.
  const crossing = reliefCrossing(map, { min: [0.4, 0.05, 0.79], max: [0.8, 1.05, 0.82] })
  assert.ok(crossing)
  close(crossing.min[0], 0.6, 0.011, 'crossing starts at the arch')
  close(crossing.max[1], 0.35, 0.001, 'up to the arch top')
  assert.equal(reliefCrossing(map, { min: [0.4, 0.36, 0.79], max: [0.8, 1.36, 0.82] }), null, 'above the arch')
  assert.equal(reliefCrossing(map, { min: [-0.5, 0.05, 0.79], max: [0.3, 1.05, 0.82] }), null, 'beside the arch')
})

test('a cut follows the arch in the item frame, turned or not', () => {
  const size = [0.36, 1, 0.03]
  for (const rotation of [[0, 0, 0], [0, Math.PI / 2, 0]]) {
    // Standing along the van (turned) or across it, over the arch's front slope.
    const item = { id: 'p', catalogId: 'x', position: [rotation[1] ? 0.8 : 0.72, 0.012, 0.45], rotation }
    const notch = reliefCrossing(relief, bodyBounds(item, size))
    assert.ok(notch)
    const cut = cutFromRelief(item, relief, notch, size)
    assert.ok(cut?.profile, 'the cut has a shape')
    const grid = cutGrid(cut)
    const heights = [...grid.heights].filter(Number.isFinite)
    // Along the van the arch rises: the cut is not a box.
    if (rotation[1]) assert.ok(Math.max(...heights) - Math.min(...heights) > 0.05, `profile spread ${Math.min(...heights)}..${Math.max(...heights)}`)
    // Every relief cell under the body is cleared by the cut, and nothing above it.
    const clears = cutClears(item, cut, size)
    assert.equal(reliefCrossing(relief, notch, clears), null)
    assert.equal(clears(0.78, 0.45, 0.6), false, 'the cut stops at the arch')
  }
})

/** A side panel seated on the right floor anchor, `z` metres along the van from it. */
function panelOnArch(z) {
  const editor = createEditor(production, { enclosure: iveco })
  const { store, hydrate } = editor
  const state = () => store.getState()
  state().setInteriorBBox(interior)
  state().setBodyRelief(relief)
  const side = addItemToScene(store, state().catalog.ysi03036)
  hydrate()
  const [base] = production.manifest.products.find((entry) => entry.catalogId === 'ysi03036').anchorPoints
  assert.ok(beginAttachment(store, side))
  assert.ok(chooseAttachmentPoint(store, base))
  assert.ok(chooseAttachmentAnchor(store, 'pavimento-dx'))
  assert.ok(confirmAttachment(store), state().attachment?.error)
  hydrate()
  setAnchorOffset(store, side, { z })
  hydrate()
  const item = () => state().project.items.find((entry) => entry.id === side)
  const issues = () => validateConfiguration(state().project, state().catalog, state().assemblyManifest, {
    itemSnaps: state().itemSnaps, itemRules: state().itemRules, itemSizes: state().itemSizes,
    enclosureBounds: state().interiorBBox, bodyRelief: state().bodyRelief,
  }).filter((issue) => issue.reason.startsWith('body-relief'))
  return { store, hydrate, state, side, item, issues }
}

test('a side panel across the arch is an error until its cut is confirmed', () => {
  const e = panelOnArch(-0.5)
  assert.deepEqual(e.issues().map((issue) => [issue.reason, issue.level, issue.itemIds]), [['body-relief-cut', 'error', [e.side]]])
  assert.ok(crossesBody(e.state(), e.side))
  const plan = bodyCutPlan(e.state(), e.side)
  assert.deepEqual(plan.cuts.map((entry) => entry.id), [e.side])
  const history = e.state().past.length
  assert.ok(confirmBodyCut(e.store, e.side))
  assert.equal(e.state().past.length, history + 1, 'one undo entry')
  const { cut, locked } = e.item()
  assert.equal(locked, true)
  assert.equal(assemblyLock(e.state(), e.side), 'vehicle')
  // The panel loses its outer end up to the arch top, through its thickness.
  close(cut.max[1] - cut.min[1], 0.288, 0.01, 'cut height')
  // From the arch's inner edge (x ≈ 0.69) to the panel's outer end.
  close(cut.max[0] - cut.min[0], 0.2, 0.05, 'cut depth')
  close(cut.min[1], -0.54, 0.001, 'from the panel bottom')
  assert.equal(cut.profile.heights.length, cut.profile.columns * cut.profile.rows)
  assert.deepEqual(e.issues(), [])
  assert.equal(crossesBody(e.state(), e.side), false)
  assert.equal(bodyCutPlan(e.state(), e.side), null)
  e.state().undo()
  assert.equal(e.item().cut, undefined)
  assert.equal(e.item().locked, undefined)
  e.state().redo()
  assert.deepEqual(e.item().cut, cut)
})

test('moving a cut panel drops the cut; the cut can be given back', () => {
  const e = panelOnArch(-0.5)
  confirmBodyCut(e.store, e.side)
  const cut = e.item().cut
  // Unlocked, it keeps its cut where it stands.
  setAssemblyLocked(e.state(), e.side, false)
  assert.deepEqual(e.item().cut, cut)
  assert.deepEqual(e.issues(), [])
  // Moved along the van, the cut no longer fits: it goes, the crossing is back.
  setAnchorOffset(e.store, e.side, { z: -0.45 })
  e.hydrate()
  assert.equal(e.item().cut, undefined)
  assert.equal(e.issues().length, 1)
  // Cut again; giving the part back keeps the lock.
  assert.ok(confirmBodyCut(e.store, e.side))
  removeBodyCut(e.store, e.side)
  assert.equal(e.item().cut, undefined)
  assert.equal(e.item().locked, true)
  assert.equal(e.issues().length, 1)
})

test('off the arch nothing is reported; a product that cannot be cut is told to move', () => {
  const clear = panelOnArch(0)
  assert.deepEqual(clear.issues(), [])
  assert.equal(bodyCutPlan(clear.state(), clear.side), null)
  const drawer = addItemToScene(clear.store, clear.state().catalog.kdw40236, { position: [0.55, 0.012, -0.7] })
  clear.hydrate()
  // A drawer on the floor over the left arch's mirror spot is clear; on the arch it is not.
  clear.state().updateItem(drawer, { position: [0.4, 0.012, 0.7], rotation: [0, 0, 0] })
  clear.hydrate()
  const issue = clear.issues().find((entry) => entry.itemIds.includes(drawer))
  assert.equal(issue?.reason, 'body-relief')
  assert.equal(bodyCutPlan(clear.state(), drawer), null)
  assert.equal(confirmBodyCut(clear.store, drawer), false)
})

test('the cut is saved and read back', () => {
  const e = panelOnArch(-0.5)
  confirmBodyCut(e.store, e.side)
  const saved = e.state().exportProject()
  const reopened = parseProject(serializeProject(saved)).project
  assert.deepEqual(reopened.items.find((entry) => entry.id === e.side).cut, e.item().cut)
  // A file whose profile does not match its grid is refused.
  const broken = structuredClone(saved)
  broken.items.find((entry) => entry.id === e.side).cut.profile.heights.pop()
  assert.throws(() => parseProject(broken))
})
