import { beforeAll, test } from 'vitest'
import assert from 'node:assert/strict'
import {
  AssemblyManifestError,
  beginAttachment,
  buildProjectBom,
  checkCatalog,
  chooseAttachmentPoint,
  chooseAttachmentTarget,
  parseAssemblyManifest,
  parseProject,
  serializeProject,
  setItemVariant,
  validateConfiguration,
  variantFamily,
  variantName,
  variantPreview,
} from '../src/lib/index.ts'
import { addItemToScene } from '../src/lib/scene/commands.ts'
import { worldPoint } from '../src/lib/scene/geometry.ts'
import { variantsToLoad } from '../src/lib/scene/variants.ts'
import { createEditor, loadProductionCatalog } from './helpers/production.mjs'

// Product variants: the same product in another state (PTBM-31 loaded with
// its spray cans), a catalogue entry of its own that inherits the base's
// rules, and an item that changes variant in place.

let production
beforeAll(async () => { production = await loadProductionCatalog() })

const connector = (id, snapKind) => ({ id, snapKind, compatibleWith: ['hole'], capacity: 1 })
const manifestOf = (...products) => ({ version: 2, products })

test('a variant inherits what it leaves out from its base product, and is quoted as the base', () => {
  const base = {
    catalogId: 'holder', code: 'HOLDER', label: 'Portabombolette', description: 'Vuoto', category: 'Accessori', variantLabel: 'Vuoto',
    instructions: ['Appendere ai fori'], connectors: [connector('face', 'frontale')], bays: [1.014],
    colliders: [{ id: 'body', center: [0, 0, 0], size: [0.3, 0.14, 0.09] }],
    assetCorrections: [{ asset: 'a'.repeat(12), reason: 'vecchio file', scale: 0.001 }],
    bom: { code: 'HOLDER', label: 'Portabombolette' }, review: { confirmed: true, by: 'cliente' },
  }
  const manifest = parseAssemblyManifest(manifestOf(base,
    { catalogId: 'holder1', code: 'HOLDER-1', variantOf: 'holder', variantLabel: 'Con bombolette' },
    { catalogId: 'holder2', variantOf: 'holder', label: 'Portabombolette aperto', description: 'Aperto',
      connectors: [connector('face', 'frontale_est')], bom: { code: 'HOLDER-OPEN' } }))
  const [, loaded, open] = manifest.products
  assert.deepEqual(loaded.connectors, base.connectors)
  assert.equal(loaded.label, 'Portabombolette · Con bombolette')
  assert.deepEqual(loaded.bom, base.bom)
  assert.deepEqual([loaded.description, loaded.category, loaded.instructions, loaded.bays, loaded.review],
    [base.description, base.category, base.instructions, base.bays, base.review])
  // One GLB's data stays with that GLB.
  assert.equal(loaded.colliders, undefined)
  assert.equal(loaded.assetCorrections, undefined)
  // What a variant declares wins.
  assert.equal(open.connectors[0].snapKind, 'frontale_est')
  assert.deepEqual([open.label, open.description, open.bom], ['Portabombolette aperto', 'Aperto', { code: 'HOLDER-OPEN' }])
  // The resolved manifest reads back the same.
  assert.deepEqual(parseAssemblyManifest(JSON.parse(JSON.stringify(manifest))), manifest)
})

test('a manifest refuses a variant of nothing, of itself or of another variant, and a product without connectors', () => {
  const base = { catalogId: 'holder', connectors: [connector('face', 'frontale')] }
  const refused = (products, path, text) => assert.throws(() => parseAssemblyManifest(manifestOf(...products)), (error) => {
    assert.ok(error instanceof AssemblyManifestError)
    assert.ok(error.issues.some((issue) => issue.path === path && text.test(issue.message)), JSON.stringify(error.issues))
    return true
  })
  refused([base, { catalogId: 'v', variantOf: 'missing' }], '$.products.1.variantOf', /not a product/)
  refused([{ catalogId: 'v', variantOf: 'v' }], '$.products.0.variantOf', /itself/)
  refused([base, { catalogId: 'v', variantOf: 'holder' }, { catalogId: 'w', variantOf: 'v' }], '$.products.2.variantOf', /base product/)
  refused([{ catalogId: 'plain' }], '$.products.0.connectors', /connectors/)
})

test('the catalogue lists PTBM-31 with its loaded variant: same quote line, taller body', () => {
  const catalog = Object.fromEntries(production.built.items.map((item) => [item.id, item]))
  const family = variantFamily(catalog, 'ptbm311')
  assert.deepEqual(family.map((item) => item.id), ['ptbm31', 'ptbm311'])
  assert.deepEqual(variantFamily(catalog, 'ptbm31'), family)
  assert.deepEqual(family.map(variantName), ['Vuoto', 'Con bombolette'])
  assert.deepEqual(variantFamily(catalog, 'ptbm26'), [])
  assert.equal(catalog.ptbm311.label, 'PTBM-31 · Con bombolette')
  const [empty, loaded] = family.map((item) => production.prepare(item.id).metadata.size)
  // Same footprint (the turned cans widen the box by a couple of millimetres), 60 mm taller.
  assert.ok(Math.abs(empty[0] - loaded[0]) < 1e-6 && Math.abs(empty[2] - loaded[2]) < 0.003, `${empty} → ${loaded}`)
  assert.ok(loaded[1] - empty[1] > 0.05, `${empty[1]} → ${loaded[1]}`)
  const items = [{ id: 'a', catalogId: 'ptbm31', position: [0, 0, 0], rotation: [0, 0, 0] }, { id: 'b', catalogId: 'ptbm311', position: [1, 0, 0], rotation: [0, 0, 0] }]
  assert.deepEqual(buildProjectBom({ id: 'p', version: 1, enclosure: { glbUrl: 'x' }, items }, production.built.items, production.manifest),
    [{ code: 'PTBM-31', label: 'Accessorio PTBM-31', quantity: 2 }])
})

function setup(holes = [14]) {
  const editor = createEditor(production)
  const { store } = editor
  const state = () => store.getState()
  const add = (catalogId) => { const id = addItemToScene(store, state().catalog[catalogId]); editor.hydrate(); return id }
  const side = add('ysi03036')
  const parts = holes.map((hole) => {
    const part = add('ptbm31')
    assert.equal(beginAttachment(store, part), true)
    assert.equal(chooseAttachmentPoint(store, 'frontale'), true)
    assert.equal(chooseAttachmentTarget(store, side), true)
    assert.equal(chooseAttachmentPoint(store, `lateral-ext-${hole}`), true, state().attachment?.error)
    editor.hydrate()
    return part
  })
  const loadVariant = () => state().hydrateProduct(state().catalog.ptbm311, production.prepare('ptbm311').metadata)
  const item = (id) => state().project.items.find((entry) => entry.id === id)
  const hook = (id) => {
    const joint = state().project.connections.find((entry) => entry.sourceItemId === id)
    const point = state().itemSnaps[item(id).catalogId].find((entry) => entry.id === joint.sourcePointId)
    return { joint, world: worldPoint(item(id), point.position, state().itemSizes[item(id).catalogId][1]) }
  }
  const errors = () => validateConfiguration(state().project, state().catalog, state().assemblyManifest,
    { itemSnaps: state().itemSnaps, itemRules: state().itemRules, itemSizes: state().itemSizes }).filter((issue) => issue.level === 'error')
  return { ...editor, state, side, parts, part: parts[0], loadVariant, item, hook, errors }
}

test('an item changes variant in place: the hook stays on its hole, the joint follows the renamed marker, one undo entry', () => {
  const e = setup()
  e.state().select(e.part)
  // The other variant is loaded by the scene before it can be chosen.
  assert.deepEqual(variantsToLoad(e.state()), ['ptbm311'])
  assert.deepEqual(variantPreview(e.state(), e.part, 'ptbm311'), { status: 'loading' })
  assert.equal(setItemVariant(e.store, e.part, 'ptbm311'), false)
  e.loadVariant()
  assert.deepEqual(variantsToLoad(e.state()), [])
  assert.deepEqual(variantPreview(e.state(), e.part, 'ptbm31'), { status: 'current' })
  assert.equal(variantPreview(e.state(), e.part, 'ysi03036').status, 'refused')

  const before = e.state().exportProject(), history = e.state().past.length, hung = e.hook(e.part)
  assert.equal(hung.joint.sourcePointId, 'frontale')
  const preview = variantPreview(e.state(), e.part, 'ptbm311')
  assert.equal(preview.status, 'ready')
  assert.equal(preview.change.released, 0)
  assert.equal(setItemVariant(e.store, e.part, 'ptbm311'), true)
  e.hydrate()
  assert.equal(e.state().past.length, history + 1)
  assert.equal(e.state().selectedId, e.part)
  const after = e.hook(e.part)
  assert.equal(e.item(e.part).catalogId, 'ptbm311')
  assert.deepEqual(e.item(e.part).rotation, before.items.find((entry) => entry.id === e.part).rotation)
  // The loaded GLB names the marker SNAP_FRONTALE_EST: same connector, same hole.
  assert.deepEqual([after.joint.sourcePointId, after.joint.sourceConnectorId, after.joint.targetPointId, after.joint.targetConnectorId],
    ['frontale_est', 'accessory-face', hung.joint.targetPointId, hung.joint.targetConnectorId])
  after.world.forEach((value, axis) => assert.ok(Math.abs(value - hung.world[axis]) < 1e-6, `axis ${axis}: ${value} ≠ ${hung.world[axis]}`))
  assert.deepEqual(e.item(e.side), e.state().project.items.find((entry) => entry.id === e.side))
  assert.deepEqual(e.errors(), [])
  const saved = serializeProject(e.state().exportProject())
  assert.equal(serializeProject(parseProject(saved, { catalog: production.built.items }).project), saved)

  e.state().undo()
  assert.deepEqual(e.state().exportProject(), before)
  e.state().redo()
  assert.equal(setItemVariant(e.store, e.part, 'ptbm31'), true)
  e.hydrate()
  const back = e.state().exportProject()
  assert.equal(back.connections[0].sourcePointId, 'frontale')
  back.items.find((entry) => entry.id === e.part).position.forEach((value, axis) =>
    assert.ok(Math.abs(value - before.items.find((entry) => entry.id === e.part).position[axis]) < 1e-6))
})

test('the loaded variant takes the room it needs: what fitted above the empty one now collides', () => {
  // Four holes apart (144 mm): two empty holders (140 mm) clear each other.
  const e = setup([14, 10])
  e.loadVariant()
  assert.deepEqual(e.errors(), [])
  assert.equal(setItemVariant(e.store, e.parts[1], 'ptbm311'), true)
  e.hydrate()
  const collisions = e.errors().filter((issue) => issue.code === 'collision')
  assert.equal(collisions.length, 1, JSON.stringify(e.errors()))
  assert.deepEqual([...collisions[0].itemIds].sort(), [...e.parts].sort())
  // Back to empty, it fits again.
  assert.equal(setItemVariant(e.store, e.parts[1], 'ptbm31'), true)
  assert.deepEqual(e.errors(), [])
})

test('a locked or read-only item keeps its variant', () => {
  const e = setup()
  e.loadVariant()
  e.state().updateItem(e.part, { locked: true })
  const before = e.state().exportProject()
  assert.match(variantPreview(e.state(), e.part, 'ptbm311').reason, /Sblocca/)
  assert.equal(setItemVariant(e.store, e.part, 'ptbm311'), false)
  e.state().updateItem(e.part, { locked: false })
  e.store.setState({ readOnly: true })
  assert.equal(variantPreview(e.state(), e.part, 'ptbm311').status, 'refused')
  assert.equal(setItemVariant(e.store, e.part, 'ptbm311'), false)
  assert.deepEqual(e.state().exportProject().items, before.items.map((item) => item.id === e.part ? { ...item, locked: false } : item))
})

test('the catalogue check reports a variant whose connectors or markers left the base', () => {
  const run = (edit) => {
    const manifest = structuredClone(production.manifest)
    edit(manifest.products.find((product) => product.catalogId === 'ptbm311'))
    return checkCatalog({ index: production.index, manifest, models: production.scenes }).issues.filter((issue) => issue.code === 'variant-mismatch')
  }
  assert.deepEqual(run(() => {}), [])
  const renamed = run((variant) => { variant.connectors[0].id = 'other-face' })
  assert.equal(renamed.length, 1)
  assert.deepEqual([renamed[0].severity, renamed[0].product, renamed[0].point], ['warning', 'ptbm311', 'accessory-face'])
})
