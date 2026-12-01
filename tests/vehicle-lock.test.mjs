import { beforeAll, test } from 'vitest'
import assert from 'node:assert/strict'
import {
  backAttachment,
  beginAddOnPoint,
  beginAttachment,
  chooseAddProduct,
  chooseAttachmentAnchor,
  chooseAttachmentPoint,
  chooseAttachmentTarget,
  chooseHostPoint,
  confirmAddOnPoint,
  confirmAttachment,
  selectCanMove,
  setMirrorPairDistance,
} from '../src/lib/index.ts'
import { addItemToScene, assemblyLock, lockScope, setAssemblyLocked } from '../src/lib/scene/commands.ts'
import { finishItemMovement } from '../src/lib/scene/itemMovement.ts'
import { stepItemSnap } from '../src/lib/scene/snapStep.ts'
import { shortcutFor } from '../src/lib/state/shortcuts.ts'
import { createEditor, loadProductionCatalog } from './helpers/production.mjs'

// A side panel locked on its anchor belongs to the vehicle: it stays put,
// and keeps taking shelves and drawers that stay free to move, step along
// the holes, come off and be removed. Production catalogue, plain store.

let production
let iveco
beforeAll(async () => {
  production = await loadProductionCatalog()
  iveco = production.built.enclosures.find((vehicle) => vehicle.id === 'iveco-dl14l2sh3').enclosure
})

const L = { key: 'l', metaKey: false, ctrlKey: false, shiftKey: false }

/** A pair of side panels seated on the van floor by the base point, as the guided attachment does. */
function anchoredPair() {
  const editor = createEditor(production, { enclosure: iveco })
  const { store, hydrate } = editor
  const state = () => store.getState()
  const add = (catalogId) => { const id = addItemToScene(store, state().catalog[catalogId]); hydrate(); return id }
  const side = add('ysi03036')
  setMirrorPairDistance(store, side, 1.014)
  hydrate()
  const twin = state().project.items.find((item) => item.constraints?.some((c) => c.type === 'mirrorPair' && c.target === side)).id
  const [base] = production.manifest.products.find((entry) => entry.catalogId === 'ysi03036').anchorPoints
  assert.ok(beginAttachment(store, side))
  assert.ok(chooseAttachmentPoint(store, base))
  assert.ok(chooseAttachmentAnchor(store, 'pavimento-dx'))
  assert.ok(confirmAttachment(store), state().attachment?.error)
  hydrate()
  const item = (id) => state().project.items.find((entry) => entry.id === id)
  const holesOf = (id) => state().project.connections
    .filter((joint) => joint.sourceItemId === id || joint.targetItemId === id)
    .map((joint) => joint.sourceItemId === id ? joint.targetPointId : joint.sourcePointId).sort()
  const hang = (catalogId, hole) => {
    const id = add(catalogId)
    assert.ok(beginAttachment(store, id), `${catalogId} can start an attachment`)
    assert.ok(chooseAttachmentPoint(store, 'end-a'))
    assert.ok(chooseAttachmentTarget(store, side), `${catalogId} → locked side`)
    assert.ok(chooseAttachmentPoint(store, hole), state().attachment?.error)
    hydrate()
    return id
  }
  return { store, hydrate, state, add, side, twin, item, holesOf, hang }
}

test('a side panel on its anchor locks with its twin and becomes the vehicle’s', () => {
  const e = anchoredPair()
  assert.equal(assemblyLock(e.state(), e.side), 'free')
  assert.deepEqual(lockScope(e.state(), e.side), { ids: [e.side, e.twin], vehicle: true })
  // The twin, held through its pair, locks the same two.
  assert.deepEqual(new Set(lockScope(e.state(), e.twin).ids), new Set([e.side, e.twin]))
  const history = e.state().past.length
  setAssemblyLocked(e.state(), e.side, true)
  assert.equal(e.state().past.length, history + 1)
  for (const id of [e.side, e.twin]) {
    assert.equal(e.item(id).locked, true)
    assert.equal(assemblyLock(e.state(), id), 'vehicle')
    assert.equal(selectCanMove(e.state(), id), false)
  }
  // The guided attachment does not start from it, its menu still opens (to add on its holes).
  assert.equal(beginAttachment(e.store, e.side), false)
  assert.equal(beginAttachment(e.store, e.side, [10, 10]), true)
  backAttachment(e.store)
  assert.equal(e.state().attachment.stage, 'menu')
  e.state().setAttachment(null)
  // Saved and reopened, it is still fixed.
  e.state().setProject(e.state().exportProject())
  e.hydrate()
  assert.equal(assemblyLock(e.state(), e.side), 'vehicle')
  // L on either half frees both.
  e.state().select(e.twin)
  shortcutFor(L, e.state()).run(e.state())
  assert.ok(!e.item(e.side).locked && !e.item(e.twin).locked)
  assert.equal(selectCanMove(e.state(), e.side), true)
})

test('parts joined to a locked side panel stay free: added, moved along the holes, pulled off, hung again, removed', () => {
  const e = anchoredPair()
  setAssemblyLocked(e.state(), e.side, true)
  const fixed = () => [e.item(e.side).position, e.item(e.twin).position].map((position) => [...position])
  const before = fixed()
  // Hung by the guided attachment, on both panels of the pair.
  const drawer = e.hang('kdw40236', 'front-14')
  assert.deepEqual(e.holesOf(drawer), ['front-14', 'front-14'])
  assert.equal(selectCanMove(e.state(), drawer), true)
  assert.equal(assemblyLock(e.state(), drawer), 'free')
  // Added from the hole it goes on.
  assert.ok(beginAddOnPoint(e.store, e.side))
  assert.ok(chooseHostPoint(e.store, 'front-20'))
  e.state().hydrateProduct(e.state().catalog.kdw40236, production.prepare('kdw40236').metadata)
  chooseAddProduct(e.store, 'kdw40236')
  const added = confirmAddOnPoint(e.store)
  e.hydrate()
  assert.ok(added, e.state().attachment?.error)
  assert.equal(selectCanMove(e.state(), added), true)
  // One hole up, along the panels.
  assert.ok(stepItemSnap(e.store, drawer, 1))
  assert.deepEqual(e.holesOf(drawer), ['front-15', 'front-15'])
  // Pulled away, it comes off the panels alone.
  const y = e.item(drawer).position[1]
  const group = e.state().itemRegistry.get(drawer).group
  group.position.set(e.item(drawer).position[0], y + 0.5, e.item(drawer).position[2] - 1.2)
  finishItemMovement(e.store, drawer, 'translate', e.item(drawer).rotation, [], [])
  e.hydrate()
  assert.deepEqual(e.holesOf(drawer), [])
  assert.notEqual(e.item(drawer).position[1], y)
  // Hung again on the same locked panel: it is a destination, no longer part of what travels.
  assert.ok(beginAttachment(e.store, drawer))
  assert.ok(chooseAttachmentPoint(e.store, 'end-a'))
  assert.ok(chooseAttachmentTarget(e.store, e.side), 'the locked panel is a destination, not the same assembly')
  assert.ok(chooseAttachmentPoint(e.store, 'front-18'), e.state().attachment?.error)
  e.hydrate()
  assert.deepEqual(e.holesOf(drawer), ['front-18', 'front-18'])
  // Removed.
  e.state().removeItem(drawer)
  assert.equal(e.item(drawer), undefined)
  // Through all of it the panels never moved, and are still locked.
  assert.deepEqual(fixed(), before)
  assert.equal(assemblyLock(e.state(), e.side), 'vehicle')
  assert.deepEqual(e.holesOf(added), ['front-20', 'front-20'])
})

test('locking a part hung on a locked panel takes what moves with it, never the panels', () => {
  const e = anchoredPair()
  setAssemblyLocked(e.state(), e.side, true)
  const low = e.hang('kdw40236', 'front-14')
  const high = e.hang('kdw40236', 'front-20')
  setAssemblyLocked(e.state(), low, true)
  assert.equal(assemblyLock(e.state(), low), 'held')
  assert.equal(selectCanMove(e.state(), low), false)
  assert.equal(selectCanMove(e.state(), high), true)
  setAssemblyLocked(e.state(), low, false)
  assert.ok(!e.item(low).locked)
  assert.equal(assemblyLock(e.state(), e.side), 'vehicle')
})

test('on a wall left free, a lock from a hung part still holds the whole wall and any member frees it', () => {
  const e = anchoredPair()
  const drawer = e.hang('kdw40236', 'front-14')
  assert.deepEqual(lockScope(e.state(), drawer), { ids: [drawer], vehicle: false })
  setAssemblyLocked(e.state(), drawer, true)
  // The panels are not flagged, so they never become the vehicle’s behind the user’s back.
  assert.ok(!e.item(e.side).locked && !e.item(e.twin).locked)
  for (const id of [e.side, e.twin, drawer]) {
    assert.equal(selectCanMove(e.state(), id), false)
    assert.equal(assemblyLock(e.state(), id), 'held')
  }
  e.state().select(e.side)
  shortcutFor(L, e.state()).run(e.state())
  assert.ok(!e.item(drawer).locked)
  assert.equal(selectCanMove(e.state(), e.side), true)
})
