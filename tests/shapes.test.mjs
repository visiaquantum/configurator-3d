import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { Box3, Vector3 } from 'three'
import {
  createConfiguratorStore, parseProject, parseShapeRecipe, serializeProject, shapeCatalogItem, shapeToGLB,
  validateConfiguration, configurationStatus, ShapeRecipeError,
} from '../src/lib/index.ts'
import * as commands from '../src/lib/scene/commands.ts'
import { converse, fromRecipe, handleGenerate, isAiEnabled, toRecipe, ASSISTANT_LIMITS, MODEL_OUTPUT_SCHEMA } from '../server/shapeGenerator.ts'

// Objects made of primitives: the recipe, its GLB, how a project carries it,
// and the backend that talks with a language model about them (with a fake provider).

const extinguisher = {
  id: 'shape-extinguisher',
  label: 'Estintore',
  parts: [
    { shape: 'lathe', profile: [[0, 0], [0.08, 0], [0.08, 0.4], [0.03, 0.47], [0, 0.47]], color: '#c8102e' },
    { shape: 'cylinder', radius: 0.02, height: 0.04, position: [0, 0.49, 0] },
    { shape: 'box', size: [0.12, 0.012, 0.03], position: [0.04, 0.52, 0], rotationDeg: [0, 0, 12], color: '#1c1c1e' },
  ],
}
const sphere = { id: 'shape-ball', label: 'Sfera', parts: [{ shape: 'sphere', radius: 0.25, position: [0, 0.25, 0] }] }

const load = (glb) => new Promise((resolve, reject) => new GLTFLoader().parse(glb.buffer, '', resolve, reject))

function setup() {
  const store = createConfiguratorStore()
  store.getState().setProject({ id: 'shapes', version: 1, enclosure: { glbUrl: '/van.glb' }, items: [], connections: [] })
  return store
}

test('a recipe is validated: unknown primitives, sizes out of range and foreign ids are refused', () => {
  assert.equal(parseShapeRecipe(JSON.stringify(extinguisher)).parts.length, 3)
  const bad = (change) => assert.throws(() => parseShapeRecipe({ ...sphere, ...change }), ShapeRecipeError)
  bad({ id: 'YSI03036' })
  bad({ parts: [] })
  bad({ parts: [{ shape: 'pyramid', radius: 1 }] })
  bad({ parts: [{ shape: 'sphere', radius: 50 }] })
  bad({ parts: [{ shape: 'sphere', radius: 0.1, color: 'red' }] })
  bad({ parts: [{ shape: 'lathe', profile: [[0, 0], [0, 1]] }] })
  assert.throws(() => parseShapeRecipe('{'), ShapeRecipeError)
})

test('the GLB of a recipe loads as glTF with one mesh per part, outward faces and the size the catalogue item states', async () => {
  const gltf = await load(shapeToGLB(extinguisher))
  const meshes = []
  gltf.scene.traverse((node) => { if (node.isMesh) meshes.push(node) })
  assert.equal(meshes.length, 3)
  gltf.scene.updateMatrixWorld(true)
  const size = new Box3().setFromObject(gltf.scene, true).getSize(new Vector3()).toArray()
  const item = shapeCatalogItem(extinguisher)
  item.size.forEach((value, axis) => assert.ok(Math.abs(value - size[axis]) < 1e-3, `axis ${axis}: ${value} vs ${size[axis]}`))
  // The body is 160 mm wide; the tilted handle reaches 20 mm past it on one side.
  assert.ok(Math.abs(item.size[0] - 0.18) < 2e-3 && Math.abs(item.size[2] - 0.16) < 1e-3 && item.size[1] > 0.5, item.size.join(' × '))
  // Every triangle of the body of revolution faces away from its axis or its caps.
  const body = meshes[0].geometry
  const position = body.getAttribute('position')
  const normal = body.getAttribute('normal')
  const index = body.getIndex()
  const [a, b, c, face] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()]
  const centre = new Vector3(0, 0.235, 0)
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(position, index.getX(i)); b.fromBufferAttribute(position, index.getX(i + 1)); c.fromBufferAttribute(position, index.getX(i + 2))
    face.crossVectors(b.clone().sub(a), c.clone().sub(a))
    assert.ok(face.length() > 1e-12, 'no degenerate triangle')
    assert.ok(face.dot(a.clone().add(b).add(c).divideScalar(3).sub(centre)) > 0, 'triangle faces outward')
    assert.ok(face.dot(new Vector3().fromBufferAttribute(normal, index.getX(i))) > 0, 'normal agrees with the face')
  }
  // The same profile listed top to bottom gives the same solid.
  const reversed = { ...extinguisher, parts: [{ ...extinguisher.parts[0], profile: [...extinguisher.parts[0].profile].reverse() }] }
  const flipped = (await load(shapeToGLB(reversed))).scene.getObjectByProperty('isMesh', true).geometry
  assert.deepEqual([...flipped.getAttribute('position').array], [...position.array])
  // Colours are written linear: sRGB #c8102e is not 0.78 red in the file.
  assert.ok(Math.abs(meshes[0].material.color.r - 0.578) < 0.01)
})

test('every primitive builds, and the same recipe gives the same catalogue item', async () => {
  const all = { id: 'shape-all', label: 'Tutte', parts: [
    { shape: 'box', size: [0.2, 0.1, 0.3] },
    { shape: 'sphere', radius: 0.1 },
    { shape: 'cylinder', radius: 0.1, height: 0.2, radiusTop: 0 },
    { shape: 'torus', radius: 0.2, tube: 0.02 },
    { shape: 'capsule', radius: 0.05, height: 0.3 },
    { shape: 'capsule', radius: 0.05, height: 0.05 },
    { shape: 'lathe', profile: [[0.1, 0], [0.1, 0.2]] },
  ] }
  const gltf = await load(shapeToGLB(all))
  const sizes = gltf.scene.children[0].children.map((mesh) => new Box3().setFromObject(mesh, true).getSize(new Vector3()).toArray().map((value) => +value.toFixed(3)))
  // The ring lies flat; the open tube is closed by its caps.
  assert.deepEqual(sizes[3], [0.44, 0.04, 0.44])
  assert.deepEqual(sizes[4], [0.1, 0.3, 0.1])
  assert.deepEqual(sizes[6], [0.2, 0.2, 0.2])
  assert.deepEqual(shapeCatalogItem(all), shapeCatalogItem(structuredClone(all)))
  assert.equal(shapeCatalogItem(all).shape, all)
})

test('a project saves the recipes its items use and rebuilds their catalogue items when reopened', () => {
  const store = setup()
  const id = commands.addItemToScene(store, shapeCatalogItem(extinguisher))
  commands.addItemToScene(store, shapeCatalogItem(extinguisher))
  const other = commands.addItemToScene(store, shapeCatalogItem(sphere))
  // The project in the store names the objects like any product.
  assert.equal(store.getState().project.shapes, undefined)
  const saved = store.getState().exportProject()
  assert.deepEqual(saved.shapes.map((shape) => shape.id), ['shape-extinguisher', 'shape-ball'])
  // A recipe nothing places any more is not saved; undo brings it back.
  store.getState().removeItem(other)
  assert.deepEqual(store.getState().exportProject().shapes.map((shape) => shape.id), ['shape-extinguisher'])
  store.getState().undo()
  assert.equal(store.getState().exportProject().shapes.length, 2)

  const text = serializeProject(saved)
  // The recipes travel with the file: no catalogue has to know them.
  assert.deepEqual(parseProject(text, { catalog: [] }).warnings, [])
  const reopened = createConfiguratorStore()
  reopened.getState().setProject(JSON.parse(text))
  const catalog = reopened.getState().catalog
  assert.deepEqual(Object.keys(catalog), ['shape-extinguisher', 'shape-ball'])
  assert.equal(catalog['shape-extinguisher'].glbUrl, shapeCatalogItem(extinguisher).glbUrl)
  assert.equal(reopened.getState().project.items.find((item) => item.id === id).catalogId, 'shape-extinguisher')
  assert.deepEqual(reopened.getState().exportProject(), saved)
  // The host's product list replaces the products, not the generated objects.
  reopened.getState().setCatalog([{ id: 'part', label: 'Part', glbUrl: '/part.glb' }])
  assert.deepEqual(Object.keys(reopened.getState().catalog).sort(), ['part', 'shape-ball', 'shape-extinguisher'])
  assert.throws(() => parseProject({ ...saved, shapes: [sphere, sphere] }), /schema/)
})

test('a generated object is not reported as missing from the manifest', () => {
  const store = setup()
  commands.addItemToScene(store, shapeCatalogItem(sphere))
  const { project, catalog } = store.getState()
  const manifest = { version: 2, products: [] }
  const reasons = (products) => validateConfiguration(project, products, manifest, {}).map((issue) => issue.reason)
  assert.ok(!reasons(catalog).includes('not-in-manifest'))
  assert.ok(reasons({ 'shape-ball': { ...catalog['shape-ball'], shape: undefined } }).includes('not-in-manifest'))
  // Nor does it hold the technical validation back once its model is loaded.
  store.setState({ assemblyManifest: manifest, captureRefs: {}, enclosureBBox: {}, itemSnaps: { 'shape-ball': [] }, itemSizes: { 'shape-ball': [0.5, 0.5, 0.5] } })
  for (const item of project.items) store.getState().itemRegistry.set(item.id, { id: item.id })
  assert.equal(configurationStatus(store.getState()).technical, true)
})

// --- Backend ---------------------------------------------------------------

const env = { OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'test-model' }
const flat = (part) => ({ x: 0, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0, width: null, height: null, depth: null, radius: null, radiusTop: null, tube: null, profile: null, color: '#ff0000', metalness: 0.2, roughness: 0.5, ...part })
const shapeOf = (parts) => ({ label: 'Cono', description: 'Un cono rosso.', parts })
const answer = (parts, reply = 'Ecco il cono.') => JSON.stringify({ reply, shape: parts ? shapeOf(parts) : null })
const completion = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
const user = (text, files) => ({ role: 'user', text, ...(files ? { files } : {}) })
const base64 = (text) => Buffer.from(text).toString('base64')
/** A provider that answers with `replies` in turn and records what it was sent. */
function provider(...replies) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return replies[calls.length - 1]()
  }
  return { calls, fetchImpl }
}

test('the model shape becomes a recipe and back: unused fields dropped, a cone is a cylinder closed at the top', () => {
  const recipe = toRecipe(shapeOf([
    flat({ shape: 'cone', radius: 0.1, height: 0.3, y: 0.15 }),
    flat({ shape: 'lathe', profile: [{ r: 0, y: 0 }, { r: 0.1, y: 0 }, { r: 0.1, y: 0.2 }] }),
    flat({ shape: 'box', width: 0.1, height: 0.2, depth: 0.3, rotY: 45 }),
    flat({ shape: 'torus', radius: 0.2, tube: 0.02 }),
    flat({ shape: 'capsule', radius: 0.05, height: 0.3 }),
    flat({ shape: 'sphere', radius: 0.1 }),
  ]), 'shape-test')
  assert.deepEqual(recipe.parts[0], { shape: 'cylinder', radius: 0.1, height: 0.3, radiusTop: 0, position: [0, 0.15, 0], rotationDeg: [0, 0, 0], color: '#ff0000', metalness: 0.2, roughness: 0.5 })
  assert.deepEqual(recipe.parts[1].profile, [[0, 0], [0.1, 0], [0.1, 0.2]])
  assert.deepEqual(recipe.parts[2].size, [0.1, 0.2, 0.3])
  assert.throws(() => toRecipe({ label: 'x', parts: [flat({ shape: 'box', width: 0.1 })] }, 'shape-test'), ShapeRecipeError)
  // What the model is shown of its earlier object reads back as the same recipe.
  assert.deepEqual(toRecipe(fromRecipe(recipe), 'shape-test'), recipe)
  assert.deepEqual(toRecipe(fromRecipe(extinguisher), extinguisher.id).parts[0].profile, extinguisher.parts[0].profile)
  // Every field is required, as strict structured output demands.
  const part = MODEL_OUTPUT_SCHEMA.properties.shape.anyOf[0].properties.parts.items
  assert.deepEqual(part.required, Object.keys(part.properties))
  assert.deepEqual(Object.keys(fromRecipe(recipe).parts[0]), part.required)
})

test('a message sends the key only to the provider and returns the reply with a validated recipe', async () => {
  const { calls, fetchImpl } = provider(() => completion(answer([flat({ shape: 'sphere', radius: 0.2, y: 0.2 })], ' Una sfera rossa di 40 cm. ')))
  const result = await handleGenerate({ method: 'POST', body: { messages: [user('una sfera rossa')] }, origin: 'https://demo.example', host: 'demo.example' }, env, fetchImpl)
  assert.equal(result.status, 200)
  assert.equal(result.body.reply, 'Una sfera rossa di 40 cm.')
  assert.match(result.body.recipe.id, /^shape-[0-9a-f]{8}$/)
  assert.equal(parseShapeRecipe(result.body.recipe).parts[0].shape, 'sphere')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions')
  assert.equal(calls[0].headers.Authorization, 'Bearer test-key')
  assert.equal(calls[0].body.model, 'test-model')
  assert.equal(calls[0].body.response_format.json_schema.strict, true)
  assert.deepEqual(calls[0].body.messages.map((message) => message.role), ['system', 'user'])
  assert.deepEqual(calls[0].body.messages[1], { role: 'user', content: 'una sfera rossa' })
  assert.ok(!JSON.stringify(result.body).includes('test-key'))
})

test('a conversation carries its earlier turns, and an answer in words has no recipe', async () => {
  const { calls, fetchImpl } = provider(() => completion(answer(null, 'È alto 47 cm.')))
  const history = [user('un estintore'), { role: 'assistant', text: 'Ecco un estintore.', recipe: extinguisher }, user('quanto è alto?')]
  const result = await converse(history, env, fetchImpl)
  assert.deepEqual(result, { reply: 'È alto 47 cm.' })
  const sent = calls[0].body.messages
  assert.deepEqual(sent.map((message) => message.role), ['system', 'user', 'assistant', 'user'])
  // The model reads its earlier object in the form it writes them.
  const earlier = JSON.parse(sent[2].content)
  assert.equal(earlier.reply, 'Ecco un estintore.')
  assert.deepEqual(earlier.shape.parts[0].profile[1], { r: 0.08, y: 0 })
  // Read back, it is the same solid, with the defaults of the look written out.
  assert.deepEqual([...shapeToGLB(toRecipe(earlier.shape, extinguisher.id))], [...shapeToGLB(extinguisher)])
})

test('the example the model is taught with is itself a valid object of the size it claims', async () => {
  const { calls, fetchImpl } = provider(() => completion(answer(null, 'ok')))
  await converse([user('x')], env, fetchImpl)
  const prompt = calls[0].body.messages[0].content
  const example = JSON.parse(prompt.slice(prompt.lastIndexOf('{"reply"')))
  assert.equal(example.actions, null)
  const recipe = toRecipe(example.shape, 'shape-example')
  assert.equal(recipe.parts.length, 7)
  const [width, height, depth] = shapeCatalogItem(recipe).size
  // 56 cm tall on a 16 cm body; the handle and the hose reach past it sideways.
  assert.ok(Math.abs(height - 0.56) < 0.01 && Math.abs(depth - 0.16) < 1e-3 && width > 0.2 && width < 0.23, `${width} × ${height} × ${depth}`)
})

test('attached documents reach the model as an image, a PDF or their text; other formats are refused', async () => {
  const { calls, fetchImpl } = provider(() => completion(answer([flat({ shape: 'sphere', radius: 0.2 })])))
  const files = [
    { name: 'foto.png', type: 'image/png', data: base64('png-bytes') },
    { name: 'scheda.pdf', type: 'application/pdf', data: base64('%PDF-1.7') },
    { name: 'misure.csv', type: '', data: base64('altezza;550\ndiametro;160') },
  ]
  assert.equal((await handleGenerate({ method: 'POST', body: { messages: [user('', files)] } }, env, fetchImpl)).status, 200)
  const content = calls[0].body.messages[1].content
  assert.deepEqual(content[0], { type: 'image_url', image_url: { url: `data:image/png;base64,${files[0].data}` } })
  assert.deepEqual(content[1], { type: 'file', file: { filename: 'scheda.pdf', file_data: `data:application/pdf;base64,${files[1].data}` } })
  assert.match(content[2].text, /«misure\.csv»:\naltezza;550\ndiametro;160$/)
  assert.equal(content[3].type, 'text')
  // A long text document is cut, and said to be.
  const long = provider(() => completion(answer(null, 'Letto.')))
  await converse([user('leggi', [{ name: 'lungo.txt', type: 'text/plain', data: base64('a'.repeat(ASSISTANT_LIMITS.documentText + 10)) }])], env, long.fetchImpl)
  const part = long.calls[0].body.messages[1].content[0].text
  assert.match(part, /\(truncated\)/)
  assert.ok(part.length < ASSISTANT_LIMITS.documentText + 100)

  const none = provider()
  const call = (messages) => handleGenerate({ method: 'POST', body: { messages } }, env, none.fetchImpl)
  const unsupported = await call([user('apri', [{ name: 'offerta.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: base64('zip') }])])
  assert.equal(unsupported.status, 415)
  assert.match(unsupported.body.error, /offerta\.docx/)
  assert.equal((await call([user('x', Array.from({ length: 5 }, (_, index) => ({ name: `${index}.txt`, type: 'text/plain', data: base64('x') })))])).status, 400)
  assert.equal((await call([user('x', [{ name: 'a.txt', type: 'text/plain', data: 'not base64!' }])])).status, 400)
  const big = { name: 'grande.pdf', type: 'application/pdf', data: 'A'.repeat(ASSISTANT_LIMITS.attachmentChars / 2 + 4) }
  assert.equal((await call([user('uno', [big]), { role: 'assistant', text: 'ok' }, user('due', [big])])).status, 413)
  assert.equal(none.calls.length, 0)
})

test('a model without structured output is asked for plain JSON, and an invalid answer is corrected once', async () => {
  const refused = () => new Response(JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }), { status: 400 })
  const good = answer([flat({ shape: 'sphere', radius: 0.2 })])
  const fallback = provider(refused, () => completion('```json\n' + good + '\n```'))
  assert.equal((await converse([user('sfera')], env, fallback.fetchImpl)).recipe.label, 'Cono')
  assert.deepEqual(fallback.calls[1].body.response_format, { type: 'json_object' })
  assert.match(fallback.calls[1].body.messages[0].content, /JSON Schema/)

  const invalid = answer([flat({ shape: 'sphere', radius: 900 })])
  const corrected = provider(() => completion(invalid), () => completion(good))
  assert.equal((await converse([user('sfera')], env, corrected.fetchImpl)).recipe.parts[0].radius, 0.2)
  assert.equal(corrected.calls[1].body.messages.length, 4)
  assert.match(corrected.calls[1].body.messages[3].content, /not valid: parts\.0\.radius/)
  const stubborn = provider(() => completion(invalid), () => completion('{}'))
  await assert.rejects(converse([user('sfera')], env, stubborn.fetchImpl), /non ha prodotto una risposta valida/)
  assert.equal(stubborn.calls.length, 2)
  // An object without words still gets a line to show.
  const silent = provider(() => completion(JSON.stringify({ reply: '', shape: shapeOf([flat({ shape: 'sphere', radius: 0.2 })]) })))
  assert.equal((await converse([user('sfera')], env, silent.fetchImpl)).reply, 'Ho modellato «Cono».')
})

test('requests that cannot be served are refused without calling the provider, and provider errors do not leak', async () => {
  const none = provider()
  const messages = [user('x')]
  const call = (request, settings = env, fetchImpl = none.fetchImpl) => handleGenerate({ method: 'POST', ...request }, settings, fetchImpl)
  assert.equal((await call({ method: 'GET', body: { messages } })).status, 405)
  assert.equal((await call({ body: { messages }, origin: 'https://evil.example', host: 'demo.example' })).status, 403)
  assert.equal((await call({ body: '{' })).status, 400)
  assert.equal((await call({ body: { prompt: 'x' } })).status, 400)
  assert.equal((await call({ body: { messages: [user('   ')] } })).status, 400)
  assert.equal((await call({ body: { messages: [user('x'), { role: 'assistant', text: 'y' }] } })).status, 400)
  assert.equal((await call({ body: { messages: [user('x'.repeat(ASSISTANT_LIMITS.text + 1))] } })).status, 400)
  assert.equal((await call({ body: { messages: Array.from({ length: ASSISTANT_LIMITS.turns + 1 }, () => user('x')) } })).status, 400)
  assert.equal((await call({ body: { messages: [{ role: 'assistant', text: 'y', recipe: { id: 'x', label: 'x', parts: [] } }, user('x')] } })).status, 400)
  for (const off of ['false', 'FALSE', '0', 'off', ' no ']) assert.equal((await call({ body: { messages } }, { ...env, AI_ENABLED: off })).status, 404)
  assert.equal(isAiEnabled({}), true)
  assert.equal(isAiEnabled({ AI_ENABLED: 'true' }), true)
  assert.equal((await call({ body: { messages } }, { OPENAI_MODEL: 'm' })).status, 503)
  assert.match((await call({ body: { messages } }, { OPENAI_API_KEY: 'k' })).body.error, /OPENAI_MODEL/)
  assert.equal(none.calls.length, 0)
  const denied = provider(() => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: test-key' } }), { status: 401 }))
  const result = await call({ body: JSON.stringify({ messages }) }, env, denied.fetchImpl)
  assert.equal(result.status, 502)
  assert.ok(!result.body.error.includes('test-key'))
  const refusal = provider(() => new Response(JSON.stringify({ choices: [{ message: { content: null, refusal: 'No.' } }] }), { status: 200 }))
  assert.equal((await call({ body: { messages } }, env, refusal.fetchImpl)).status, 422)
})
