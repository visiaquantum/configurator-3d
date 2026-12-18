import { test } from 'vitest'
import assert from 'node:assert/strict'
import { PerspectiveCamera } from 'three'
import { createConfiguratorStore, parseShapeRecipe } from '../src/lib/index.ts'
import {
  PRIMITIVE_COLOR, createPrimitive, isPrimitiveShapeId, openPrimitiveMenu, primitiveLabel, primitivePlacement, primitiveRecipe, primitiveSpecError, trackScenePointer,
} from '../src/lib/scene/primitiveShape.ts'
import { shortcutFor } from '../src/lib/state/shortcuts.ts'
import { selectSelectionIds } from '../src/lib/state/selectors.ts'

// Boxes and spheres made with ⌘A / Ctrl+A over the scene: their recipe, where
// they land, and the menu's place among the other interactions.

const interior = { min: [-1, 0.2, -2], max: [1, 1.8, 2] }

function setup() {
  const store = createConfiguratorStore()
  store.getState().setProject({ id: 'primitives', version: 1, enclosure: { glbUrl: '/van.glb' }, items: [], connections: [] })
  store.setState({ interiorBBox: interior })
  return store
}

const box = (x, y, z, color) => ({ kind: 'box', size: [x, y, z], ...(color ? { color } : {}) })
const sphere = (diameter) => ({ kind: 'sphere', size: [diameter, diameter, diameter] })

test('a box or a sphere is a valid shape recipe standing on y = 0, named by its size in centimetres', () => {
  const cube = primitiveRecipe(box(0.3, 0.3, 0.3))
  assert.equal(parseShapeRecipe(cube).id, cube.id)
  assert.ok(isPrimitiveShapeId(cube.id))
  assert.equal(cube.label, 'Cubo 30 cm')
  assert.deepEqual(cube.parts[0].size, [0.3, 0.3, 0.3])
  assert.deepEqual(cube.parts[0].position, [0, 0.15, 0])
  assert.equal(cube.parts[0].color, PRIMITIVE_COLOR)

  const slab = primitiveRecipe(box(0.6, 0.125, 0.4))
  assert.equal(slab.label, 'Parallelepipedo 60 × 12,5 × 40 cm')
  assert.deepEqual(slab.parts[0].position, [0, 0.0625, 0])

  const ball = primitiveRecipe(sphere(0.25))
  assert.equal(parseShapeRecipe(ball).parts[0].shape, 'sphere')
  assert.equal(ball.label, 'Sfera Ø 25 cm')
  assert.equal(ball.parts[0].radius, 0.125)
  assert.deepEqual(ball.parts[0].position, [0, 0.125, 0])
  assert.equal(primitiveLabel(sphere(0.25)), ball.label)
})

test('the same size and colour give the same catalogue id; another colour or size another one', () => {
  assert.equal(primitiveRecipe(box(0.3, 0.3, 0.3)).id, primitiveRecipe(box(0.3001, 0.2999, 0.3)).id)
  assert.notEqual(primitiveRecipe(box(0.3, 0.3, 0.3)).id, primitiveRecipe(box(0.3, 0.3, 0.3, '#ff0000')).id)
  assert.notEqual(primitiveRecipe(box(0.3, 0.3, 0.3)).id, primitiveRecipe(box(0.3, 0.3, 0.31)).id)
  assert.notEqual(primitiveRecipe(sphere(0.3)).id, primitiveRecipe(box(0.3, 0.3, 0.3)).id)
})

test('sizes missing or out of range and bad colours are refused with a reason', () => {
  assert.equal(primitiveSpecError(box(0.3, 0.3, 0.3)), null)
  assert.match(primitiveSpecError(box(0.3, Number.NaN, 0.3)), /dimensioni/)
  assert.match(primitiveSpecError(box(0.3, 0.001, 0.3)), /da 0,5 a 500 cm/)
  assert.match(primitiveSpecError(sphere(5.5)), /da 0,5 a 500 cm/)
  assert.equal(primitiveSpecError(sphere(5)), null)
  assert.match(primitiveSpecError(box(0.3, 0.3, 0.3, 'red')), /Colore/)
  assert.throws(() => primitiveRecipe(box(0, 0.3, 0.3)))
  // A sphere reads its diameter only.
  assert.equal(primitiveSpecError({ kind: 'sphere', size: [0.3, Number.NaN, Number.NaN] }), null)
})

test('an object lands where it was asked for, inside the cargo area, on the floor or on the relief under it', () => {
  const store = setup()
  assert.deepEqual(primitivePlacement(store.getState(), box(0.4, 0.4, 0.4), [0.2, 0, 0.5]), [0.2, 0.2, 0.5])
  // Past a wall: pushed back in by its half width.
  assert.deepEqual(primitivePlacement(store.getState(), box(0.4, 0.4, 0.6), [3, 0, -5]), [0.8, 0.2, -1.7])
  // Wider than the cargo area: centred.
  assert.equal(primitivePlacement(store.getState(), box(2.4, 0.4, 0.4), [0.9, 0, 0])[0], 0)
  // A wheel arch 30 cm high (from x = 0.5) under part of the footprint lifts the object on top of it.
  const heights = new Float32Array(200 * 400).fill(Number.NaN)
  for (let j = 0; j < 400; j++) for (let i = 150; i < 200; i++) heights[j * 200 + i] = 0.5
  store.setState({ bodyRelief: { origin: [-1, -2], cell: 0.01, columns: 200, rows: 400, floor: 0.2, heights, count: 50 * 400 } })
  assert.deepEqual(primitivePlacement(store.getState(), sphere(0.2), [0.45, 0, 0]), [0.45, 0.5, 0])
  assert.deepEqual(primitivePlacement(store.getState(), sphere(0.2), [-0.5, 0, 0]), [-0.5, 0.2, 0])
})

test('the menu opens and closes with the other operations; creating places, selects and saves the object', () => {
  const store = setup()
  assert.equal(openPrimitiveMenu(store, [100, 100]), true)
  const menu = store.getState().primitiveMenu
  // No live camera: the floor point falls back to the centre of the cargo area.
  assert.deepEqual(menu.point, [0, 0.2, 0])
  assert.ok(menu.screen.every((value) => value >= 12))

  const id = createPrimitive(store, box(0.5, 0.3, 0.4, '#336699'))
  const state = store.getState()
  assert.equal(state.primitiveMenu, null)
  assert.equal(state.selectedId, id)
  assert.match(state.interactionNotice, /Parallelepipedo 50 × 30 × 40 cm aggiunto/)
  const item = state.project.items.find((entry) => entry.id === id)
  assert.deepEqual(item.position, [0, 0.2, 0])
  assert.ok(isPrimitiveShapeId(item.catalogId))
  assert.equal(state.catalog[item.catalogId].shape.parts[0].color, '#336699')
  assert.deepEqual(state.catalog[item.catalogId].size, [0.5, 0.3, 0.4])
  assert.equal(state.past.length, 1)
  assert.deepEqual(state.exportProject().shapes.map((shape) => shape.id), [item.catalogId])

  state.undo()
  assert.equal(store.getState().project.items.length, 0)

  // An attachment, walk mode or read-only closes it, and the last two refuse to open it.
  openPrimitiveMenu(store, [10, 10])
  store.getState().setAttachment({ stage: 'menu', sourceItemId: 'x' })
  assert.equal(store.getState().primitiveMenu, null)
  store.getState().setAttachment(null)
  openPrimitiveMenu(store, [10, 10])
  store.getState().setWalkMode(true)
  assert.equal(store.getState().primitiveMenu, null)
  assert.equal(openPrimitiveMenu(store, [10, 10]), false)
  store.getState().setWalkMode(false)
  openPrimitiveMenu(store, [10, 10])
  store.getState().setReadOnly(true)
  assert.equal(store.getState().primitiveMenu, null)
  assert.equal(openPrimitiveMenu(store, [10, 10]), false)
})

test('while the menu is open the keyboard only closes it', () => {
  const state = { attachment: null, walkMode: false, selectedId: 'a', primitiveMenu: { screen: [0, 0], point: [0, 0, 0] } }
  assert.equal(shortcutFor({ key: 'Delete' }, state), null)
  assert.equal(shortcutFor({ key: 'z', metaKey: true }, state), null)
  const store = setup()
  openPrimitiveMenu(store, [10, 10])
  shortcutFor({ key: 'Escape' }, state).run(store.getState(), store)
  assert.equal(store.getState().primitiveMenu, null)
})

const key = (k, extra = {}) => ({ key: k, metaKey: true, ctrlKey: false, shiftKey: false, ...extra })

test('⌘A opens the menu under the pointer over the scene, the object going on the floor under it; ⌘⇧A selects everything', () => {
  const store = setup()
  // A canvas 800 × 600 at (100, 50), a camera 3 m above (0.5, ·, -1) looking straight down.
  const canvas = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }) }
  const camera = new PerspectiveCamera(45, 800 / 600, 0.05, 150)
  camera.position.set(0.5, 3, -1)
  camera.rotation.set(-Math.PI / 2, 0, 0)
  camera.updateMatrixWorld()
  store.setState({ captureRefs: { gl: { domElement: canvas }, scene: null, camera } })

  // Over a panel, or after leaving the scene, the pointer does not count.
  trackScenePointer(store, {}, [500, 350])
  assert.equal(store.getState().scenePointer.client, null)
  trackScenePointer(store, canvas, [500, 350])
  assert.deepEqual(store.getState().scenePointer.client, [500, 350])

  shortcutFor(key('a'), store.getState()).run(store.getState(), store)
  const menu = store.getState().primitiveMenu
  // At the pointer, raised to fit whole in the view (600 − 380 − 12).
  assert.deepEqual(menu.screen, [400, 208])
  assert.ok(Math.abs(menu.point[0] - 0.5) < 1e-9 && Math.abs(menu.point[1] - 0.2) < 1e-9 && Math.abs(menu.point[2] + 1) < 1e-9, menu.point.join(', '))
  store.getState().setPrimitiveMenu(null)

  // Off the scene: the menu in the middle of the view, the object at the centre of the cargo area.
  trackScenePointer(store, null, null)
  shortcutFor(key('a', { metaKey: false, ctrlKey: true }), store.getState()).run(store.getState(), store)
  assert.deepEqual(store.getState().primitiveMenu.screen, [264, 110])
  assert.deepEqual(store.getState().primitiveMenu.point, [0, 0.2, 0])
  store.getState().setPrimitiveMenu(null)

  createPrimitive(store, sphere(0.3))
  createPrimitive(store, box(0.3, 0.3, 0.3))
  shortcutFor(key('a', { shiftKey: true }), store.getState()).run(store.getState(), store)
  assert.equal(store.getState().primitiveMenu, null)
  assert.equal(selectSelectionIds(store.getState()).length, 2)
})
