import { beforeAll, test } from 'vitest'
import assert from 'node:assert/strict'
import {
  checkCatalog,
  computeAttachmentPreview,
  createOppositeTwin,
  oppositeTwinPlan,
  parseAssemblyManifest,
  selectSelectionIds,
  setMirrorPairDistance,
  snapsForItem,
  validateConfiguration,
} from '../src/lib/index.ts'
import { addItemToScene } from '../src/lib/scene/commands.ts'
import { rotateAssembly } from '../src/lib/scene/itemMovement.ts'
import { createEditor, loadProductionCatalog } from './helpers/production.mjs'

// The `oppositeTwin` rule of the cross rail XHA 40100 on the production
// catalogue: hung on the front holes of a side panel, it gets a mirrored twin
// on the back holes at the same height, and the other way round.

let production
beforeAll(async () => { production = await loadProductionCatalog() })

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol
const SIDES = ['ysi03036', 'ysi02436', 'ysi01436', 'ysi01131']

function setup(sideId) {
  const editor = createEditor(production)
  const { store } = editor
  const add = (catalogId) => { const id = addItemToScene(store, store.getState().catalog[catalogId]); editor.hydrate(); return id }
  const side = add(sideId)
  setMirrorPairDistance(store, side, 1.014)
  editor.hydrate()
  const rail = add('xha40100')
  const state = () => store.getState()
  const item = (id) => state().project.items.find((entry) => entry.id === id)
  const holes = (kind) => snapsForItem(item(side), state().itemSnaps, state().itemRules).filter((point) => point.kind === kind)
  const hang = (id, pointId) => {
    const preview = computeAttachmentPreview(state(), id, 'frontale_est', side, pointId)
    assert.equal(preview.valid, true, preview.error)
    state().commitJoints(preview.patches, preview.joints)
    editor.hydrate()
  }
  const errors = () => validateConfiguration(state().project, state().catalog, production.manifest, state()).filter((issue) => issue.level === 'error')
  return { editor, store, side, rail, state, item, holes, hang, errors }
}

test('the manifest declares the rule on the cross rail, and its connector goes on the back holes too', () => {
  const rail = production.manifest.products.find((product) => product.catalogId === 'xha40100')
  assert.deepEqual(rail.oppositeTwin, { connector: 'rail-face' })
  assert.ok(rail.connectors.find((connector) => connector.id === 'rail-face').compatibleWith.includes('side-back-hole'))
  for (const product of production.manifest.products) {
    const back = product.connectors.find((connector) => connector.id === 'side-back-hole')
    if (back) assert.ok(back.compatibleWith.includes('rail-face'), product.catalogId)
  }
  const manifest = (oppositeTwin) => ({ version: 2, products: [{ catalogId: 'rail', connectors: [], oppositeTwin }] })
  assert.deepEqual(parseAssemblyManifest(manifest({ connector: 'face' })).products[0].oppositeTwin, { connector: 'face' })
  assert.throws(() => parseAssemblyManifest(manifest({ connector: '' })))
  assert.throws(() => parseAssemblyManifest(manifest({ connector: 'face', axis: 'x' })))
})

test('a rule naming a connector the product does not have is a blocking catalogue error', () => {
  const broken = { ...production.manifest, products: production.manifest.products.map((product) =>
    product.catalogId === 'xha40100' ? { ...product, oppositeTwin: { connector: 'missing' } } : product) }
  const report = checkCatalog({ index: production.index, manifest: broken, models: production.scenes })
  assert.ok(report.issues.some((issue) => issue.severity === 'error' && issue.code === 'reference-unknown' && issue.product === 'xha40100' && issue.point === 'missing'))
  const clean = checkCatalog({ index: production.index, manifest: production.manifest, models: production.scenes })
  assert.ok(!clean.issues.some((issue) => issue.code === 'reference-unknown'))
})

test('a rail hung on the front holes gets a mirrored twin on the facing back hole, in one undo entry', () => {
  for (const sideId of SIDES) {
    const e = setup(sideId)
    assert.equal(oppositeTwinPlan(e.state(), e.side), null, 'a product without the rule has no plan')
    const loose = oppositeTwinPlan(e.state(), e.rail)
    assert.equal(loose.valid, false)
    assert.match(loose.error, /Aggancia prima/)
    assert.equal(createOppositeTwin(e.store, e.rail), null)

    const front = e.holes('frontale_int')
    const hole = front[Math.floor(front.length / 2)]
    e.hang(e.rail, hole.id)
    const expected = hole.id.replace('front-', 'back-')
    const plan = oppositeTwinPlan(e.state(), e.rail)
    assert.equal(plan.valid, true, `${sideId}: ${plan.error}`)
    assert.equal(plan.hostId, e.side)
    assert.equal(plan.pointId, expected)
    assert.equal(e.state().project.items.length, 3, 'the plan adds nothing')

    const history = e.state().past.length
    const twinId = createOppositeTwin(e.store, e.rail)
    e.editor.hydrate()
    assert.ok(twinId)
    assert.equal(e.state().past.length, history + 1)
    assert.deepEqual(selectSelectionIds(e.state()), [twinId])
    const [host, rail, twin] = [e.side, e.rail, twinId].map(e.item)
    assert.equal(twin.catalogId, 'xha40100')
    assert.equal(twin.mirrored, true)
    assert.equal(rail.mirrored, undefined)
    assert.deepEqual(twin.rotation, rail.rotation)
    // Mirror image of the first rail across the mid-depth plane of the side panel.
    assert.ok(near(twin.position[0] - host.position[0], -(rail.position[0] - host.position[0])), sideId)
    assert.ok(near(twin.position[1], rail.position[1]) && near(twin.position[2], rail.position[2]), sideId)
    assert.ok(e.state().project.connections.some((joint) => joint.sourceItemId === twinId && joint.sourceConnectorId === 'rail-face' &&
      joint.targetItemId === e.side && joint.targetConnectorId === 'side-back-hole' && joint.targetPointId === expected))
    assert.deepEqual(e.errors().map((issue) => issue.message), [], sideId)

    // Both faces are taken now, from either rail.
    for (const id of [e.rail, twinId]) {
      const again = oppositeTwinPlan(e.state(), id)
      assert.equal(again.valid, false)
      assert.match(again.error, /occupato/)
    }
    assert.equal(createOppositeTwin(e.store, e.rail), null)
    assert.equal(e.state().project.items.length, 4)

    e.state().undo()
    e.editor.hydrate()
    assert.equal(e.state().project.items.length, 3)
    assert.ok(!e.item(twinId))
  }
})

test('from the back the twin goes to the front and is the plain part again', () => {
  const e = setup('ysi02436')
  e.hang(e.rail, 'front-9')
  const back = createOppositeTwin(e.store, e.rail)
  e.editor.hydrate()
  e.state().removeItem(e.rail)
  e.editor.hydrate()
  const plan = oppositeTwinPlan(e.state(), back)
  assert.equal(plan.valid, true, plan.error)
  assert.equal(plan.pointId, 'front-9')
  const front = createOppositeTwin(e.store, back)
  e.editor.hydrate()
  assert.equal(e.item(front).mirrored, undefined)
  assert.ok(near(e.item(front).position[0], -e.item(back).position[0]))
  assert.deepEqual(e.errors().map((issue) => issue.message), [])
})

test('the twin follows a turned assembly, and nothing is created in read-only', () => {
  const e = setup('ysi02436')
  e.hang(e.rail, 'front-12')
  rotateAssembly(e.store, e.side, Math.PI / 2)
  e.editor.hydrate()
  e.store.setState({ readOnly: true })
  assert.equal(createOppositeTwin(e.store, e.rail), null)
  e.store.setState({ readOnly: false })
  const twinId = createOppositeTwin(e.store, e.rail)
  e.editor.hydrate()
  const [host, rail, twin] = [e.side, e.rail, twinId].map(e.item)
  assert.deepEqual(twin.rotation, rail.rotation)
  // A quarter turn puts the depth of the side panel along Z.
  assert.ok(near(twin.position[2] - host.position[2], -(rail.position[2] - host.position[2])))
  assert.ok(near(twin.position[0], rail.position[0]) && near(twin.position[1], rail.position[1]))
  assert.deepEqual(e.errors().map((issue) => issue.message), [])
})
