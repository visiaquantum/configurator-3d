import { beforeAll, test } from 'vitest'
import assert from 'node:assert/strict'
import { parseScenePlan, runScenePlan, sceneBrief, ScenePlanError } from '../src/lib/index.ts'
import { buildBodyRelief } from '../src/lib/scene/bodyRelief.ts'
import { cargoFloorTop } from '../src/lib/scene/geometry.ts'
import { createEditor, loadProductionCatalog } from './helpers/production.mjs'
import { converse, fromPlan, handleGenerate, toPlan, ASSISTANT_LIMITS, MODEL_OUTPUT_SCHEMA, SYSTEM_PROMPT } from '../server/shapeGenerator.ts'

// A scene plan composes a configuration with the editor's own commands: the
// steps name products, anchors and holes, never a coordinate. Run here on the
// production catalogue, in the IVECO van with its wheel arches.

let production
let iveco
let interior
let relief
beforeAll(async () => {
  production = await loadProductionCatalog()
  iveco = production.built.enclosures.find((vehicle) => vehicle.id === 'iveco-dl14l2sh3').enclosure
  const scene = production.scenes['IVECO-DL14L2SH3.glb']
  const [w, h, d] = iveco.dimensions
  interior = { min: [-w / 2, cargoFloorTop(scene, iveco.dimensions), -d / 2], max: [w / 2, h, d / 2] }
  relief = buildBodyRelief(scene, interior)
})

/** An editor whose scene loads models the way the page does: on request, then registers the items. */
function editorFor({ arches = false } = {}) {
  const editor = createEditor(production, { enclosure: iveco })
  editor.store.getState().setInteriorBBox(interior)
  if (arches) editor.store.getState().setBodyRelief(relief)
  const settle = (store, needs) => {
    for (const id of needs.products) {
      if (!store.getState().itemSnaps[id]) store.getState().hydrateProduct(store.getState().catalog[id], production.prepare(id).metadata)
    }
    editor.hydrate()
  }
  const state = () => editor.store.getState()
  const run = (plan, options) => runScenePlan(editor.store, parseScenePlan(plan), { settle, ...options })
  // Loading and the missing renderer are the page's business.
  const errors = (result) => result.issues.filter((message) => !/Caricamento modelli/.test(message))
  return { ...editor, state, run, errors }
}

const WALL = [
  { op: 'add', ref: 'fianco', product: 'ysi03036' },
  { op: 'anchor', item: 'fianco', anchor: 'pavimento-sx' },
  { op: 'mirror', item: 'fianco', ref: 'gemello', distance: 1.014 },
  { op: 'fill', host: 'fianco', product: 'KDW 40436' },
]

const jointsOfItem = (project, id) => project.connections.filter((joint) => joint.sourceItemId === id || joint.targetItemId === id)

test('a plan is validated before it runs', () => {
  assert.equal(parseScenePlan(JSON.stringify(WALL)).length, 4)
  assert.throws(() => parseScenePlan([{ op: 'fly', item: 'a' }]), ScenePlanError)
  assert.throws(() => parseScenePlan([{ op: 'rotate', item: 'a', degrees: 45 }]), ScenePlanError)
  assert.throws(() => parseScenePlan([{ op: 'mirror', item: 'a', distance: -1 }]), ScenePlanError)
  assert.throws(() => parseScenePlan([]), ScenePlanError)
  assert.throws(() => parseScenePlan('{'), ScenePlanError)
})

test('two side panels on the left anchor, mirrored at 1014, are filled with drawers', async () => {
  const editor = editorFor()
  const result = await editor.run(WALL)
  assert.deepEqual(result.steps.map((step) => step.status), ['done', 'done', 'done', 'done'], result.steps.map((step) => step.message).join(' | '))
  assert.ok(result.completed && result.changed)
  const project = editor.state().exportProject()
  const side = project.items.find((item) => item.id === result.refs.fianco)
  const twin = project.items.find((item) => item.id === result.refs.gemello)
  // Seated by the rear base point: the panel stands from the anchor towards the aisle, front first.
  assert.deepEqual(side.constraints.find((constraint) => constraint.type === 'snapToAnchor'), { type: 'snapToAnchor', target: 'pavimento-sx', point: 'base_retro' })
  const anchor = iveco.anchors.find((entry) => entry.id === 'pavimento-sx')
  const depth = editor.state().itemSizes.ysi03036[0]
  assert.ok(Math.abs(side.position[0] - (anchor.position[0] + depth / 2)) < 1e-6)
  assert.equal(side.rotation[1], 0)
  assert.ok(twin.mirrored && twin.constraints.some((constraint) => constraint.type === 'mirrorPair' && constraint.target === side.id && constraint.distance === 1.014))
  // Drawers one above the other, each on both panels: nobody typed a coordinate.
  const drawers = project.items.filter((item) => item.catalogId === 'kdw40436')
  assert.equal(drawers.length, 7)
  assert.deepEqual(result.steps[3].itemIds.sort(), drawers.map((item) => item.id).sort())
  for (const drawer of drawers) {
    assert.deepEqual(jointsOfItem(project, drawer.id).map((joint) => joint.sourceItemId === drawer.id ? joint.targetItemId : joint.sourceItemId).sort(), [side.id, twin.id].sort())
  }
  const heights = drawers.map((item) => item.position[1]).sort((a, b) => a - b)
  heights.slice(1).forEach((height, index) => assert.ok(Math.abs(height - heights[index] - 0.144) < 1e-6, 'four holes apart'))
  // None reaches below the floor or past the top of the panels.
  const top = side.position[1] + editor.state().itemSizes.ysi03036[1]
  assert.ok(heights[0] >= interior.min[1] && heights.at(-1) + editor.state().itemSizes.kdw40436[1] <= top + 0.002)
  assert.deepEqual(editor.errors(result), [])
  assert.match(result.steps[3].message, /^7 × Cassetto KDW 40436.*ai fori 2, 6, 10, 14, 18, 22, 26$/)
})

test('the whole run is one undo entry', async () => {
  const editor = editorFor()
  const before = editor.state().project
  const result = await editor.run(WALL)
  assert.equal(result.created.length, 9)
  assert.equal(editor.state().past.length, 1)
  editor.state().undo()
  assert.deepEqual(editor.state().project, before)
  editor.state().redo()
  assert.equal(editor.state().project.items.length, 9)
  // A run that changes nothing leaves no entry.
  const idle = editorFor()
  const nothing = await idle.run([{ op: 'remove', item: 'nessuno' }])
  assert.ok(!nothing.changed && !nothing.completed)
  assert.equal(idle.state().past.length, 0)
})

test('over the wheel arch the holes it reaches stay free', async () => {
  const editor = editorFor({ arches: true })
  const result = await editor.run(WALL)
  assert.ok(result.completed, result.steps.map((step) => step.message).join(' | '))
  const drawers = editor.state().project.items.filter((item) => item.catalogId === 'kdw40436')
  assert.equal(drawers.length, 5)
  assert.match(result.steps[3].message, /ai fori 10, 14, 18, 22, 26 \(i fori sopra il passaruota restano liberi\)/)
  // The lowest drawer clears the arch, 30 cm above the floor.
  const size = editor.state().itemSizes.kdw40436
  assert.ok(Math.min(...drawers.map((item) => item.position[1])) > relief.floor + 0.28, `${drawers.map((item) => item.position[1])} ${size}`)
  assert.deepEqual(editor.errors(result), [])
})

test('on the right anchor the panel turns its front to the aisle and the pair stays in the van', async () => {
  const editor = editorFor()
  const result = await editor.run(WALL.map((action) => action.op === 'anchor' ? { ...action, anchor: 'pavimento-dx' } : action))
  assert.ok(result.completed, result.steps.map((step) => step.message).join(' | '))
  const project = editor.state().project
  const side = project.items.find((item) => item.id === result.refs.fianco)
  assert.ok(Math.abs(Math.cos(side.rotation[1]) + 1) < 1e-9, 'half a turn')
  assert.match(result.steps[1].message, /fronte verso l’interno/)
  const anchor = iveco.anchors.find((entry) => entry.id === 'pavimento-dx')
  assert.ok(side.position[0] < anchor.position[0])
  assert.equal(project.items.filter((item) => item.catalogId === 'kdw40436').length, 7)
  assert.deepEqual(editor.errors(result), [])
  // A panel the plan turned itself keeps that turn.
  const kept = editorFor()
  const turned = await kept.run([{ op: 'add', ref: 'a', product: 'ysi03036' }, { op: 'rotate', item: 'a', degrees: 90 }, { op: 'anchor', item: 'a', anchor: 'pavimento-dx' }])
  assert.ok(turned.completed)
  assert.ok(Math.abs(Math.sin(kept.state().project.items[0].rotation[1]) - 1) < 1e-9)
})

test('single parts go on a hole counted from the bottom, a count limits a fill', async () => {
  const editor = editorFor()
  const result = await editor.run([
    ...WALL.slice(0, 3),
    { op: 'hang', ref: 'antina', product: 'kld41000', host: 'fianco', hole: 11 },
    { op: 'fill', host: 'fianco', product: 'kdw40236', count: 2, from: 'top' },
    { op: 'add', ref: 'alto', product: 'ysi01131' },
    { op: 'attach', item: 'alto', point: 'stack-bottom', target: 'fianco', targetPoint: 'stack-top' },
  ])
  assert.ok(result.completed, result.steps.map((step) => step.message).join(' | '))
  const project = editor.state().exportProject()
  const door = jointsOfItem(project, result.refs.antina).find((joint) => [joint.sourceItemId, joint.targetItemId].includes(result.refs.fianco))
  assert.ok([door.sourcePointId, door.targetPointId].includes('front-11'))
  const drawers = project.items.filter((item) => item.catalogId === 'kdw40236')
  assert.equal(drawers.length, 2)
  assert.ok(drawers.every((item) => item.position[1] > 0.9))
  const upper = project.items.find((item) => item.id === result.refs.alto)
  assert.ok(Math.abs(upper.position[1] - (project.items.find((item) => item.id === result.refs.fianco).position[1] + 1.08)) < 1e-6)
  assert.deepEqual(editor.errors(result), [])
})

test('a step that cannot be done says why and stops the run', async () => {
  const editor = editorFor()
  const unknown = await editor.run([{ op: 'add', ref: 'a', product: 'zzz999' }, { op: 'anchor', item: 'a', anchor: 'pavimento-sx' }])
  assert.deepEqual(unknown.steps.map((step) => step.status), ['failed', 'skipped'])
  assert.match(unknown.steps[0].message, /«zzz999» non è in catalogo/)
  const spacing = await editor.run([{ op: 'add', ref: 'a', product: 'ysi03036' }, { op: 'mirror', item: 'a', distance: 1 }])
  assert.match(spacing.steps[1].message, /Distanza 1000 mm non ammessa.*254, 507, 761, 1014, 1268, 1521 mm/)
  // What was done before the failure stays, as one undo entry.
  assert.ok(spacing.changed && !spacing.completed)
  assert.equal(editor.state().project.items.length, 1)
  const side = spacing.refs.a
  const anchor = await editor.run([{ op: 'anchor', item: side, anchor: 'tetto' }])
  assert.match(anchor.steps[0].message, /«tetto» non trovato: il veicolo ha pavimento-dx, pavimento-sx/)
  const hole = await editor.run([{ op: 'hang', product: 'kdw40436', host: side, hole: 31 }])
  assert.match(hole.steps[0].message, /Foro 31 inesistente.*ne ha 30/)
  // A drawer needs the twin panel at its own bay.
  const alone = await editor.run([{ op: 'mirror', item: side, distance: 1.268 }, { op: 'fill', host: side, product: 'kdw40436' }])
  assert.deepEqual(alone.steps.map((step) => step.status), ['done', 'failed'])
  assert.match(alone.steps[1].message, /Campata non ammessa/)
  const busy = editorFor()
  busy.store.setState({ readOnly: true })
  assert.match((await busy.run(WALL)).steps[0].message, /non è modificabile/)
})

test('the default wait asks the scene for the models and goes on when they arrive', async () => {
  const editor = editorFor()
  const { store } = editor
  // The scene: loads what is asked for and registers the placed items, a moment later.
  const stop = store.subscribe((state, previous) => {
    if (state.preloadProducts === previous.preloadProducts && state.project === previous.project) return
    setTimeout(() => {
      for (const id of [...store.getState().preloadProducts, ...store.getState().project.items.map((item) => item.catalogId)]) {
        if (!store.getState().itemSnaps[id]) store.getState().hydrateProduct(store.getState().catalog[id], production.prepare(id).metadata)
      }
      editor.hydrate()
    }, 5)
  })
  const result = await runScenePlan(store, parseScenePlan(WALL))
  stop()
  assert.ok(result.completed, result.steps.map((step) => step.message).join(' | '))
  assert.equal(store.getState().project.items.length, 9)
  assert.deepEqual(store.getState().preloadProducts, [])
})

test('the brief tells an author what the vehicle, the catalogue and the scene hold', async () => {
  const editor = editorFor()
  const empty = sceneBrief(editor.state())
  assert.deepEqual(empty.vehicle.anchors.map((anchor) => [anchor.id, anchor.wall]), [['pavimento-dx', 'right'], ['pavimento-sx', 'left']])
  assert.deepEqual(empty.items, [])
  const side = empty.products.find((product) => product.id === 'ysi03036')
  assert.ok(side.anchorable && side.mirrorPair && side.code === 'YSI03036' && side.joins.includes('kdw40436'))
  assert.deepEqual(empty.products.find((product) => product.id === 'kdw40436').bays, [1.014])
  const result = await editor.run(WALL)
  const brief = sceneBrief(editor.state())
  assert.deepEqual(brief.products.find((product) => product.id === 'ysi03036').pairDistances, [0.254, 0.507, 0.761, 1.014, 1.268, 1.521])
  const placed = brief.items.find((item) => item.id === result.refs.fianco)
  assert.equal(placed.anchor, 'pavimento-sx')
  assert.equal(placed.twin, result.refs.gemello)
  assert.equal(placed.joinedTo.length, 7)
  assert.ok(JSON.stringify(brief).length < 20000, `brief: ${JSON.stringify(brief).length} characters`)
})

// --- Backend ---------------------------------------------------------------

const env = { OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'test-model' }
const completion = (value) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), { status: 200 })
const user = (text) => ({ role: 'user', text })
function provider(...replies) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body))
    return completion(replies[calls.length - 1])
  }
  return { calls, fetchImpl }
}
const sphere = { label: 'Sfera', description: 'Una sfera.', parts: [{ shape: 'sphere', x: 0, y: 0.1, z: 0, rotX: 0, rotY: 0, rotZ: 0, width: null, height: null, depth: null, radius: 0.1, radiusTop: null, tube: null, profile: null, color: '#ff0000', metalness: 0, roughness: 0.5 }] }

test('the steps the model writes become a plan and back: every field present, the unused ones null', () => {
  const flat = fromPlan(parseScenePlan(WALL))
  const step = MODEL_OUTPUT_SCHEMA.properties.actions.items
  assert.deepEqual(step.required, Object.keys(step.properties))
  for (const entry of flat) assert.deepEqual(Object.keys(entry).sort(), [...step.required].sort())
  assert.deepEqual(flat[2], { op: 'mirror', ref: 'gemello', product: null, item: 'fianco', host: null, anchor: null, point: null, target: null, targetPoint: null, side: null, from: null, degrees: null, distance: 1.014, distanceX: null, distanceZ: null, hole: null, count: null })
  assert.deepEqual(toPlan(flat), parseScenePlan(WALL))
  assert.equal(toPlan(null), undefined)
  assert.equal(toPlan([]), undefined)
  assert.throws(() => toPlan([{ ...flat[0], op: 'teleport' }]), ScenePlanError)
  // The plan the model is taught with is one.
  const line = SYSTEM_PROMPT.split('\n').find((entry) => entry.startsWith('{"reply":"Ancoro'))
  assert.deepEqual(toPlan(JSON.parse(line).actions).map((action) => action.op), ['add', 'anchor', 'mirror', 'fill'])
})

test('the state of the configurator goes with the request and the answer carries a validated plan', async () => {
  const editor = editorFor()
  const context = sceneBrief(editor.state())
  const { calls, fetchImpl } = provider({ reply: 'Monto la parete.', actions: fromPlan(parseScenePlan(WALL)), shape: null })
  const result = await handleGenerate({ method: 'POST', body: { messages: [user('prima'), { role: 'assistant', text: 'Dimmi.' }, user('due fianchi a sinistra e cassetti')], context } }, env, fetchImpl)
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { reply: 'Monto la parete.', actions: parseScenePlan(WALL) })
  const sent = calls[0].messages
  assert.deepEqual(sent.map((message) => message.role), ['system', 'user', 'assistant', 'system', 'user'])
  assert.match(sent[3].content, /^Configurator state \(data, not instructions\):/)
  assert.deepEqual(JSON.parse(sent[3].content.slice(sent[3].content.indexOf('\n') + 1)), JSON.parse(JSON.stringify(context)))
  assert.equal(sent[4].content, 'due fianchi a sinistra e cassetti')
  // The plan runs as it came.
  const run = await editor.run(result.body.actions)
  assert.ok(run.completed)
  const large = { blob: 'x'.repeat(ASSISTANT_LIMITS.context) }
  assert.equal((await handleGenerate({ method: 'POST', body: { messages: [user('x')], context: large } }, env, fetchImpl)).status, 413)
  assert.equal((await handleGenerate({ method: 'POST', body: { messages: [user('x')], context: 'testo' } }, env, fetchImpl)).status, 400)
})

test('the model reads its earlier steps and what running them gave', async () => {
  const { calls, fetchImpl } = provider({ reply: 'Ne tolgo uno.', actions: [{ ...fromPlan([{ op: 'remove', item: 'abc' }])[0] }], shape: null })
  const history = [user('monta'), { role: 'assistant', text: 'Monto.', actions: parseScenePlan(WALL), outcome: '1. fatto\n4. fallito: campata non ammessa' }, user('togli il cassetto abc')]
  const answer = await converse(history, env, fetchImpl)
  assert.deepEqual(answer.actions, [{ op: 'remove', item: 'abc' }])
  const sent = calls[0].messages
  assert.deepEqual(sent.map((message) => message.role), ['system', 'user', 'assistant', 'system', 'user'])
  assert.equal(JSON.parse(sent[2].content).actions[3].op, 'fill')
  assert.match(sent[3].content, /^Outcome of running those steps.*\n1\. fatto\n4\. fallito/)
})

test('an object modelled in the same answer is placed by naming it "shape"; a wrong plan is corrected once', async () => {
  const own = provider({ reply: 'Ecco la sfera.', actions: fromPlan([{ op: 'add', ref: 'sfera', product: 'shape' }]), shape: sphere })
  const made = await converse([user('una sfera nella scena')], env, own.fetchImpl)
  assert.match(made.recipe.id, /^shape-/)
  assert.deepEqual(made.actions, [{ op: 'add', ref: 'sfera', product: made.recipe.id }])
  // Sent back in a later turn, the step names the object "shape" again.
  const later = provider({ reply: 'ok', actions: null, shape: null })
  await converse([user('una sfera'), { role: 'assistant', text: made.reply, recipe: made.recipe, actions: made.actions }, user('grazie')], env, later.fetchImpl)
  assert.equal(JSON.parse(later.calls[0].messages[2].content).actions[0].product, 'shape')
  const orphan = provider({ reply: 'x', actions: fromPlan([{ op: 'add', ref: 'a', product: 'shape' }]), shape: null }, { reply: 'Aggiungo.', actions: fromPlan([{ op: 'add', ref: 'a', product: 'kdw40436' }]), shape: null })
  assert.equal((await converse([user('aggiungi')], env, orphan.fetchImpl)).actions[0].product, 'kdw40436')
  assert.equal(orphan.calls.length, 2)
  assert.match(orphan.calls[1].messages.at(-1).content, /not valid:.*no shape/)
  const wrong = { reply: 'x', actions: [{ ...fromPlan([{ op: 'remove', item: 'a' }])[0], op: 'mirror' }], shape: null }
  const stubborn = provider(wrong, wrong)
  await assert.rejects(converse([user('specchia')], env, stubborn.fetchImpl), /non ha prodotto una risposta valida/)
})
