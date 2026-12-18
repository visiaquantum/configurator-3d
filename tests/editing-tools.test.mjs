import { beforeAll, test } from 'vitest'
import assert from 'node:assert/strict'
import {
  attachmentDestinationStates,
  attachmentMarkers,
  backAttachment,
  beginAddOnPoint,
  beginAttachment,
  beginSeries,
  chooseAddProduct,
  chooseAttachmentPoint,
  chooseAttachmentTarget,
  chooseHostPoint,
  confirmAddOnPoint,
  copySelection,
  createSeries,
  duplicateSelection,
  canAddOnPoints,
  HOLE_FAMILIES,
  holeFamilyOf,
  holeSideOf,
  hostHoleSides,
  hostPointStates,
  pasteClipboard,
  previewSeries,
  productFitsOnPoint,
  selectAssembly,
  searchMatcher,
  selectAttachmentPoint,
  selectOperation,
  selectSelectionIds,
  seriesCapacity,
  seriesParts,
  setHoleSide,
  setMirrorPairDistance,
  updateSeries,
  validateConfiguration,
} from '../src/lib/index.ts'
import { addItemToScene } from '../src/lib/scene/commands.ts'
import { shortcutFor } from '../src/lib/state/shortcuts.ts'
import { createEditor, loadProductionCatalog } from './helpers/production.mjs'

// Editing tools on the production catalogue: multiple selection, copy and
// paste, series along the side-panel holes, adding a part from the hole it
// goes on, and the attachment points dimmed where the part would not fit.

let production
beforeAll(async () => { production = await loadProductionCatalog() })

const PITCH = 0.036
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol

function setup({ pair = true } = {}) {
  const editor = createEditor(production)
  const { store } = editor
  const add = (catalogId) => { const id = addItemToScene(store, store.getState().catalog[catalogId]); editor.hydrate(); return id }
  const side = add('ysi03036')
  let twin
  if (pair) {
    setMirrorPairDistance(store, side, 1.014)
    editor.hydrate()
    twin = store.getState().project.items.find((item) => item.constraints?.some((c) => c.type === 'mirrorPair' && c.target === side)).id
  }
  const hang = (catalogId, hole, point = 'end-a') => {
    const id = add(catalogId)
    assert.equal(beginAttachment(store, id), true)
    assert.equal(chooseAttachmentPoint(store, point), true)
    assert.equal(chooseAttachmentTarget(store, side), true)
    assert.equal(chooseAttachmentPoint(store, hole), true, store.getState().attachment?.error)
    editor.hydrate()
    return id
  }
  const state = () => store.getState()
  const item = (id) => state().project.items.find((entry) => entry.id === id)
  const jointsOf = (id) => state().project.connections.filter((joint) => joint.sourceItemId === id || joint.targetItemId === id)
  const holesOf = (id) => jointsOf(id).map((joint) => joint.sourceItemId === id ? joint.targetPointId : joint.sourcePointId).sort()
  const errors = () => validateConfiguration(state().project, state().catalog, state().assemblyManifest, {
    itemSnaps: state().itemSnaps, itemRules: state().itemRules, itemSizes: state().itemSizes, enclosureBounds: state().interiorBBox,
  }).filter((issue) => issue.level === 'error')
  const hydrateProduct = (catalogId) => state().hydrateProduct(state().catalog[catalogId], production.prepare(catalogId).metadata)
  return { ...editor, add, hang, side, twin, state, item, jointsOf, holesOf, errors, hydrateProduct }
}

test('Ctrl/Cmd+click builds a selection; delete removes it in one undo entry', () => {
  const e = setup()
  const a = e.hang('kdw40236', 'front-5')
  const b = e.hang('kdw40236', 'front-14')
  e.state().select(a)
  e.state().toggleSelected(b)
  assert.deepEqual(selectSelectionIds(e.state()), [a, b])
  assert.equal(e.state().selectedId, b)
  e.state().toggleSelected(b)
  assert.deepEqual(selectSelectionIds(e.state()), [a])
  e.state().toggleSelected(b)
  // A plain selection change sets the group aside.
  e.store.setState({ selectedId: e.side })
  assert.deepEqual(selectSelectionIds(e.state()), [e.side])
  e.state().selectMany([a, b])
  const before = e.state().exportProject()
  const history = e.state().past.length
  shortcutFor({ key: 'Delete', metaKey: false, ctrlKey: false, shiftKey: false }, e.state()).run(e.state(), e.store)
  assert.equal(e.state().past.length, history + 1)
  assert.ok(!e.state().project.items.some((entry) => entry.id === a || entry.id === b))
  assert.deepEqual(selectSelectionIds(e.state()), [])
  e.state().undo()
  assert.deepEqual(e.state().exportProject(), before)
  // ⌘⇧A selects everything (⌘A alone makes a new box or sphere).
  shortcutFor({ key: 'a', metaKey: true, ctrlKey: false, shiftKey: true }, e.state()).run(e.state(), e.store)
  assert.equal(selectSelectionIds(e.state()).length, e.state().project.items.length)
})

test('a copied drawer is pasted on the nearest free holes of the same panels, both ends joined', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-14')
  e.state().select(drawer)
  assert.equal(copySelection(e.store), 1)
  const history = e.state().past.length
  const [copy] = pasteClipboard(e.store)
  e.hydrate()
  assert.ok(copy)
  assert.equal(e.state().past.length, history + 1)
  assert.deepEqual(selectSelectionIds(e.state()), [copy])
  // Both ends hang on the shifted hole, one on each panel of the pair.
  const holes = e.holesOf(copy)
  assert.equal(holes.length, 2)
  assert.equal(holes[0], holes[1])
  const shift = Number(holes[0].split('-')[1]) - 14
  assert.notEqual(shift, 0)
  assert.ok(near(e.item(copy).position[1] - e.item(drawer).position[1], shift * PITCH))
  assert.ok(near(e.item(copy).position[0], e.item(drawer).position[0]) && near(e.item(copy).position[2], e.item(drawer).position[2]))
  assert.deepEqual(e.errors().filter((issue) => issue.code !== 'out-of-bounds'), [])
  // A second paste finds the next free place, never the same holes.
  const [again] = pasteClipboard(e.store)
  e.hydrate()
  assert.notDeepEqual(e.holesOf(again), holes)
  assert.deepEqual(e.errors().filter((issue) => issue.code !== 'out-of-bounds'), [])
  // ⌘V runs the same command.
  const count = e.state().project.items.length
  shortcutFor({ key: 'v', metaKey: true, ctrlKey: false, shiftKey: false }, e.state()).run(e.state(), e.store)
  assert.equal(e.state().project.items.length, count + 1)
})

test('a copied pair of panels is pasted free next to the originals, the pair kept', () => {
  const e = setup()
  e.state().select(e.side)
  // One half copies its twin too.
  assert.equal(copySelection(e.store), 2)
  const ids = pasteClipboard(e.store)
  e.hydrate()
  assert.equal(ids.length, 2)
  const [a, b] = ids.map(e.item)
  assert.equal(a.constraints.find((c) => c.type === 'mirrorPair').target, b.id)
  assert.equal(b.constraints.find((c) => c.type === 'mirrorPair').target, a.id)
  assert.equal(a.constraints.find((c) => c.type === 'mirrorPair').distance, 1.014)
  assert.ok(ids.map(e.item).some((entry) => entry.mirrored))
  assert.ok(!ids.map(e.item).some((entry) => entry.locked || entry.constraints?.some((c) => c.type === 'snapToAnchor')))
  // Inside the van, touching nothing.
  assert.deepEqual(e.errors(), [])
})

test('copies of parts that already overlap each other still find a free place', () => {
  const e = setup({ pair: false })
  const other = e.add('ysi03036')
  e.state().selectMany([e.side, other])
  const ids = duplicateSelection(e.store)
  e.hydrate()
  assert.equal(ids.length, 2)
  // Only the overlap the originals already had, now twice: nothing against the rest.
  for (const issue of e.errors()) assert.ok(issue.itemIds.every((id) => ids.includes(id)) || issue.itemIds.every((id) => !ids.includes(id)), issue.message)
  assert.match(e.state().interactionNotice, /accanto agli originali$/)
})

test('duplicate pastes at once and leaves the clipboard as it was', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-14')
  e.state().select(e.side)
  copySelection(e.store)
  const clip = e.state().clipboard
  e.state().select(drawer)
  const [copy] = duplicateSelection(e.store)
  e.hydrate()
  assert.equal(e.holesOf(copy).length, 2)
  assert.equal(e.state().clipboard, clip)
})

test('a series repeats the drawer every N holes on both panels, in one undo entry', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-5')
  e.state().select(drawer)
  assert.equal(beginSeries(e.store), true)
  const draft = e.state().seriesDraft
  assert.deepEqual(draft.ids, [drawer])
  assert.equal(draft.direction, 1)
  // The first step that fits: the drawer is about two holes tall.
  assert.ok(draft.step >= 1 && draft.step <= 4, `step ${draft.step}`)
  updateSeries(e.store, { step: 4, count: 3 })
  const preview = previewSeries(e.state(), e.state().seriesDraft)
  assert.equal(preview.valid, true, preview.error)
  assert.deepEqual(preview.copies.map((copy) => copy.steps), [4, 8, 12])
  assert.ok(near(preview.pitch, PITCH))
  const history = e.state().past.length
  assert.equal(createSeries(e.store), 3)
  e.hydrate()
  assert.equal(e.state().past.length, history + 1)
  assert.equal(e.state().seriesDraft, null)
  const drawers = e.state().project.items.filter((entry) => entry.catalogId === 'kdw40236')
  assert.equal(drawers.length, 4)
  const rows = drawers.map((entry) => e.holesOf(entry.id)).map(([a, b]) => { assert.equal(a, b); return Number(a.split('-')[1]) }).sort((a, b) => a - b)
  assert.deepEqual(rows, [5, 9, 13, 17])
  for (const entry of drawers) assert.ok(near(entry.position[1] - e.item(drawer).position[1], (e.holesOf(entry.id)[0].split('-')[1] - 5) * PITCH))
  assert.deepEqual(e.errors().filter((issue) => issue.code !== 'out-of-bounds'), [])
  e.state().undo()
  assert.equal(e.state().project.items.filter((entry) => entry.catalogId === 'kdw40236').length, 1)
})

test('a series stops at the first copy that does not fit and says why', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-5')
  e.hang('kdw40636', 'front-15')
  const preview = previewSeries(e.state(), { ids: [drawer], direction: 1, step: 4, count: 5 })
  assert.equal(preview.copies.filter((copy) => copy.valid).length, 1)
  assert.equal(preview.copies.at(-1).valid, false)
  assert.ok(preview.error)
  // Downwards the row ends: hole 1 is the last one.
  const down = previewSeries(e.state(), { ids: [drawer], direction: -1, step: 4, count: 3 })
  assert.equal(down.copies.filter((copy) => copy.valid).length, 1)
  assert.match(down.error, /Ultimo foro inferiore/)
  assert.equal(seriesCapacity(e.state(), { ids: [drawer], direction: -1, step: 4 }), 1)
})

test('a series of several selected parts moves them together; panels are refused', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-5')
  const door = e.hang('kdw40336', 'front-8')
  assert.match(seriesParts(e.state(), [e.side]).error, /non i fianchi/)
  const free = e.add('kdw40236')
  assert.match(seriesParts(e.state(), [free]).error, /non sono appesi/)
  e.state().removeItem(free)
  e.hydrate()
  e.state().selectMany([drawer, door])
  assert.equal(beginSeries(e.store), true)
  updateSeries(e.store, { step: 8, count: 1 })
  const preview = previewSeries(e.state(), e.state().seriesDraft)
  assert.equal(preview.valid, true, preview.error)
  assert.equal(preview.items.length, 2)
  assert.equal(createSeries(e.store), 1)
  e.hydrate()
  assert.deepEqual(e.errors().filter((issue) => issue.code !== 'out-of-bounds'), [])
})

test('select assembly picks every joined part', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-5')
  selectAssembly(e.store, drawer)
  assert.deepEqual(new Set(selectSelectionIds(e.state())), new Set([drawer, e.side, e.twin]))
  assert.equal(e.state().selectedId, drawer)
})

test('a part is added from the hole it goes on: point, product, confirm', () => {
  const e = setup()
  assert.equal(beginAddOnPoint(e.store, e.side), true)
  assert.equal(e.state().attachment.stage, 'hole')
  const points = hostPointStates(e.state(), e.side)
  const hole = points.find((entry) => entry.point.id === 'front-14')
  assert.equal(hole.status, 'free')
  assert.ok(hole.products.includes('kdw40236') && hole.products.includes('kld41000'))
  assert.ok(!hole.products.includes('ysi03036'))
  // The scene draws the same points.
  assert.equal(attachmentMarkers(e.state(), e.side).length, points.length)
  assert.equal(chooseHostPoint(e.store, 'front-14'), true)
  const { newItemId } = e.state().attachment
  // Products not loaded yet are checked once their model is in.
  assert.equal(productFitsOnPoint(e.state(), e.side, 'front-14', newItemId).find((entry) => entry.catalogId === 'kdw40236').status, 'loading')
  e.hydrateProduct('kdw40236')
  const fit = productFitsOnPoint(e.state(), e.side, 'front-14', newItemId).find((entry) => entry.catalogId === 'kdw40236')
  assert.equal(fit.status, 'fits', fit.message)
  assert.equal(fit.joints, 2)
  chooseAddProduct(e.store, 'kdw40236')
  const history = e.state().past.length
  const id = confirmAddOnPoint(e.store)
  e.hydrate()
  assert.equal(id, newItemId)
  assert.equal(e.state().past.length, history + 1)
  assert.equal(e.state().attachment, null)
  assert.deepEqual(e.holesOf(id), ['front-14', 'front-14'])
  // Exactly where the guided attachment puts the same drawer.
  const manual = setup()
  const reference = manual.hang('kdw40236', 'front-14')
  e.item(id).position.forEach((value, axis) => assert.ok(near(value, manual.item(reference).position[axis]), `axis ${axis}`))
  assert.deepEqual(e.errors().filter((issue) => issue.code !== 'out-of-bounds'), [])
})

test('adding on a side panel starts from the inner or the outer holes', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-5')
  // A side panel has holes on both faces; a drawer has none to choose between.
  assert.deepEqual(hostHoleSides(e.state(), e.side), ['inner', 'outer'])
  assert.deepEqual(hostHoleSides(e.state(), drawer), [])
  assert.equal(beginAddOnPoint(e.store, e.side, 'outer'), true)
  assert.equal(e.state().attachment.holeSide, 'outer')
  const all = hostPointStates(e.state(), e.side)
  const outer = hostPointStates(e.state(), e.side, 'outer')
  const inner = hostPointStates(e.state(), e.side, 'inner')
  const sides = (entries) => new Set(entries.map((entry) => holeSideOf(entry.point)))
  // Each face keeps its own holes and the points on neither face (the head of the panel).
  assert.deepEqual(sides(outer), new Set(['outer', null]))
  assert.deepEqual(sides(inner), new Set(['inner', null]))
  const neither = all.filter((entry) => holeSideOf(entry.point) === null).length
  assert.ok(neither > 0)
  assert.equal(inner.length + outer.length - neither, all.length)
  // Fit-out parts hang inside, accessories outside.
  assert.ok(inner.find((entry) => entry.point.id === 'front-14').products.includes('kdw40236'))
  assert.ok(outer.every((entry) => !entry.products.includes('kdw40236')))
  // The scene draws the face chosen; a hole of the other face is not offered.
  assert.equal(attachmentMarkers(e.state(), e.side).length, outer.length)
  assert.equal(chooseHostPoint(e.store, 'front-14'), false)
  assert.equal(e.state().attachment.stage, 'hole')
  assert.equal(setHoleSide(e.store, 'inner'), true)
  assert.equal(attachmentMarkers(e.state(), e.side).length, inner.length)
  // An occupied hole of the face is still drawn, dimmed.
  assert.equal(inner.find((entry) => entry.point.id === 'front-5').status, 'occupied')
  assert.equal(chooseHostPoint(e.store, 'front-14'), true)
  // Back from the product keeps the face.
  backAttachment(e.store)
  assert.equal(e.state().attachment.stage, 'hole')
  assert.equal(e.state().attachment.holeSide, 'inner')
  // The face is switched only while the point is being chosen.
  chooseHostPoint(e.store, 'front-14')
  assert.equal(setHoleSide(e.store, 'outer'), false)
  assert.equal(e.state().attachment.holeSide, 'inner')
})

test('a face of a side panel is narrowed to its front, back or lateral holes', () => {
  const e = setup()
  e.hang('kdw40236', 'front-5')
  assert.deepEqual(HOLE_FAMILIES, { inner: ['front', 'back', 'lateral'], outer: ['front', 'lateral'] })
  assert.equal(holeFamilyOf({ id: 'a', kind: 'frontale_seat_int', position: [0, 0, 0] }), 'front')
  assert.equal(holeFamilyOf({ id: 'b', kind: 'posteriore_est', position: [0, 0, 0] }), 'back')
  assert.equal(holeFamilyOf({ id: 'c', kind: 'laterale', position: [0, 0, 0] }), null)
  const all = hostPointStates(e.state(), e.side)
  const familyOf = (entries) => new Set(entries.map((entry) => `${holeSideOf(entry.point)}:${holeFamilyOf(entry.point)}`))
  // Each choice keeps the holes of that face and family only: not the head of the panel.
  for (const [side, families] of Object.entries(HOLE_FAMILIES)) {
    for (const family of families) {
      const entries = hostPointStates(e.state(), e.side, side, family)
      if (entries.length) assert.deepEqual(familyOf(entries), new Set([`${side}:${family}`]))
      assert.equal(entries.length, all.filter((entry) => holeSideOf(entry.point) === side && holeFamilyOf(entry.point) === family).length)
    }
  }
  const front = hostPointStates(e.state(), e.side, 'inner', 'front')
  const back = hostPointStates(e.state(), e.side, 'inner', 'back')
  assert.ok(front.length > 0 && back.length > 0)
  assert.ok(front.find((entry) => entry.point.id === 'front-14').products.includes('kdw40236'))
  // The menu starts on the choice; the scene draws its holes only.
  assert.equal(canAddOnPoints(e.state(), e.side, 'inner', 'front'), true)
  assert.equal(beginAddOnPoint(e.store, e.side, 'inner', 'front'), true)
  assert.equal(e.state().attachment.holeSide, 'inner')
  assert.equal(e.state().attachment.holeFamily, 'front')
  assert.equal(attachmentMarkers(e.state(), e.side).length, front.length)
  // A hole of another family is not offered.
  assert.equal(setHoleSide(e.store, 'inner', 'back'), true)
  assert.equal(attachmentMarkers(e.state(), e.side).length, back.length)
  assert.equal(chooseHostPoint(e.store, 'front-14'), false)
  // The other face keeps the family when it has it, else its first family with a free hole.
  setHoleSide(e.store, 'outer')
  assert.equal(e.state().attachment.holeSide, 'outer')
  const outerFirst = HOLE_FAMILIES.outer.find((family) => canAddOnPoints(e.state(), e.side, 'outer', family))
  assert.equal(e.state().attachment.holeFamily, outerFirst)
  setHoleSide(e.store, 'inner', 'lateral')
  setHoleSide(e.store, 'outer')
  assert.equal(e.state().attachment.holeFamily, 'lateral')
  // `null` offers the whole face again.
  setHoleSide(e.store, 'outer', null)
  assert.equal(e.state().attachment.holeFamily, undefined)
  setHoleSide(e.store, 'inner', 'front')
  // Back from the product keeps the choice.
  assert.equal(chooseHostPoint(e.store, 'front-14'), true)
  backAttachment(e.store)
  assert.equal(e.state().attachment.stage, 'hole')
  assert.equal(e.state().attachment.holeFamily, 'front')
  // A family without a free hole that takes a product cannot be started.
  const empty = Object.entries(HOLE_FAMILIES).flatMap(([side, families]) => families.map((family) => [side, family]))
    .find(([side, family]) => !canAddOnPoints(e.state(), e.side, side, family))
  if (empty) assert.equal(beginAddOnPoint(e.store, e.side, ...empty), false)
})

test('adding on a hole reports products that would collide there', () => {
  const e = setup()
  e.hang('kdw40236', 'front-14')
  for (const id of ['kdw40636', 'kdw40236']) e.hydrateProduct(id)
  assert.equal(beginAddOnPoint(e.store, e.side), true)
  // The drawer's own hole is occupied and dimmed.
  assert.equal(hostPointStates(e.state(), e.side).find((entry) => entry.point.id === 'front-14').status, 'occupied')
  assert.equal(chooseHostPoint(e.store, 'front-14'), false)
  assert.equal(chooseHostPoint(e.store, 'front-13'), true)
  const fits = productFitsOnPoint(e.state(), e.side, 'front-13', e.state().attachment.newItemId)
  const tall = fits.find((entry) => entry.catalogId === 'kdw40636')
  assert.equal(tall.status, 'blocked')
  chooseAddProduct(e.store, 'kdw40636')
  assert.equal(confirmAddOnPoint(e.store), null)
  assert.ok(e.state().attachment.error)
})

test('destination points where the part would collide are dimmed with the reason', () => {
  const e = setup()
  e.hang('kdw40236', 'front-14')
  const drawer = e.add('kdw40236')
  const states = attachmentDestinationStates(e.state(), e.side, { itemId: drawer, pointId: 'end-a' })
  assert.equal(states.find((entry) => entry.point.id === 'front-14').status, 'occupied')
  const blocked = states.find((entry) => entry.point.id === 'front-15')
  assert.equal(blocked.status, 'blocked')
  assert.match(blocked.message, /urta/)
  assert.equal(states.find((entry) => entry.point.id === 'front-2').status, 'free')
  // In the scene: the target's points, the blocked ones not usable.
  beginAttachment(e.store, drawer)
  chooseAttachmentPoint(e.store, 'end-a')
  chooseAttachmentTarget(e.store, e.side)
  const markers = attachmentMarkers(e.state(), e.side)
  assert.equal(markers.find((entry) => entry.point.id === 'front-15').usable, false)
  assert.equal(markers.find((entry) => entry.point.id === 'front-2').usable, true)
  // Picking a dimmed point explains instead of selecting it.
  selectAttachmentPoint(e.store, 'front-15')
  assert.equal(e.state().attachment.selectedPointId, undefined)
  assert.match(e.state().attachment.error, /urta/)
  selectAttachmentPoint(e.store, 'front-2')
  assert.equal(e.state().attachment.selectedPointId, 'front-2')
})

test('the operation in progress is named for the panel that guides it; the right-click menu is none', () => {
  const e = setup()
  const drawer = e.hang('kdw40236', 'front-5')
  const free = e.add('kdw40236')
  assert.equal(selectOperation(e.state()), null)
  assert.equal(beginAttachment(e.store, free, [10, 10]), true)
  assert.equal(e.state().attachment.stage, 'menu')
  assert.equal(selectOperation(e.state()), null)
  assert.equal(beginAttachment(e.store, free), true)
  assert.equal(selectOperation(e.state()), 'attach')
  assert.equal(selectOperation({ attachment: { ...e.state().attachment, stage: 'anchor' }, seriesDraft: null }), 'anchor')
  e.state().setAttachment(null)
  assert.equal(beginAddOnPoint(e.store, e.side), true)
  assert.equal(selectOperation(e.state()), 'add')
  e.state().setAttachment(null)
  e.state().select(drawer)
  assert.equal(beginSeries(e.store), true)
  assert.equal(selectOperation(e.state()), 'series')
  e.state().setSeriesDraft(null)
  assert.equal(selectOperation(e.state()), null)
})

test('a list search finds every word typed, in any order, whatever the case and the accents', () => {
  const found = searchMatcher('  INTERNO 4 ')
  assert.equal(found('Frontale interno 4 h 126 mm Libero'), true)
  assert.equal(found('Frontale interno 14 h 486 mm Libero'), true)
  assert.equal(found('Frontale esterno 4 h 126 mm Libero'), false)
  assert.equal(searchMatcher('estremita sinistra')('Estremità sinistra'), true)
  assert.equal(searchMatcher('126 frontale')('Frontale interno 4 h 126 mm'), true)
  assert.equal(searchMatcher('   ')('qualsiasi'), true)
})
