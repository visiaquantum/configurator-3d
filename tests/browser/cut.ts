import { BoxGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, AmbientLight, OrthographicCamera, Scene, Vector2, WebGLRenderer } from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { ItemCut } from '../../src/lib'
import { applyCutToMaterial, createCutUniforms, placeCutUniforms } from '../../src/lib/scene/cutMaterial'

// A 1 m box seen from the front, cut by a known profile: four 25 cm columns
// rising -0.3, -0.1, 0.1 m, then nothing. The pixels say what was discarded,
// for the editor's materials (standard, basic) and for the drawings' fat lines.
const SIZE = 200
const renderer = new WebGLRenderer({ preserveDrawingBuffer: true })
renderer.setSize(SIZE, SIZE)
renderer.setPixelRatio(1)
document.body.appendChild(renderer.domElement)

const scene = new Scene()
scene.background = new Color('#000000')
scene.add(new AmbientLight('#ffffff', 3))
// The item frame sits away from the origin and turned, as a placed item does.
const item = new Group()
item.position.set(2, 1, -1)
item.rotation.y = Math.PI
scene.add(item)
item.updateMatrixWorld(true)

const cut: ItemCut = {
  kind: 'wheel-arch',
  min: [-0.5, -0.5, -0.05],
  max: [0.5, 0.1, 0.05],
  profile: { origin: [-0.5, -0.05], cell: 0.25, columns: 4, rows: 1, heights: [-0.3, -0.1, 0.1, null] },
}
const uniforms = createCutUniforms(cut)
placeCutUniforms(uniforms, item.matrixWorld)

const standard = new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff' })
const basic = new MeshBasicMaterial({ color: '#ffffff' })
applyCutToMaterial(standard, uniforms)
applyCutToMaterial(basic, uniforms)
const standardBox = new Mesh(new BoxGeometry(1, 1, 0.1), standard)
const basicBox = new Mesh(new BoxGeometry(1, 1, 0.1), basic)

// A red line down column 0, inside the cut's thickness as a drawn edge is.
const line = new LineMaterial({ color: new Color('#ff0000'), linewidth: 6, worldUnits: false, resolution: new Vector2(SIZE, SIZE) })
applyCutToMaterial(line, uniforms)
const segments = new LineSegments2(new LineSegmentsGeometry().setPositions([-0.375, -0.5, 0, -0.375, 0.5, 0]), line)

// The camera looks at the item's front (+Z of the item frame).
const camera = new OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.01, 10)
const front = item.localToWorld(item.position.clone().set(0, 0, 3))
camera.position.copy(front)
camera.lookAt(item.getWorldPosition(item.position.clone()))
camera.updateMatrixWorld()

const gl = renderer.getContext()
const pixel = (x: number, y: number) => {
  // Item frame (x right as seen from the front, y up) → canvas pixel.
  const px = Math.round((x + 0.5) * SIZE)
  const py = Math.round((y + 0.5) * SIZE)
  const out = new Uint8Array(4)
  gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out)
  return out
}
const lit = (x: number, y: number) => pixel(x, y)[1] > 128
const red = (x: number, y: number) => { const [r, g] = pixel(x, y); return r > 128 && g < 80 }

const checks: Array<[string, boolean]> = []
const only = (object: Mesh | LineSegments2) => {
  item.clear()
  item.add(object)
  renderer.render(scene, camera)
}
for (const [label, box] of [['standard', standardBox], ['basic', basicBox]] as const) {
  only(box)
  checks.push(
    [`${label}: col0 under -0.3 removed`, !lit(-0.375, -0.45)],
    [`${label}: col0 over -0.3 kept`, lit(-0.375, -0.2)],
    // Between the middles of columns 0 and 1 the height runs from -0.3 to -0.1.
    [`${label}: interpolated under -0.2 removed`, !lit(-0.25, -0.23)],
    [`${label}: interpolated over -0.2 kept`, lit(-0.25, -0.15)],
    [`${label}: col2 under 0.1 removed`, !lit(0.125, 0.0)],
    [`${label}: col2 over 0.1 kept`, lit(0.125, 0.25)],
    [`${label}: col3 kept`, lit(0.47, -0.45)],
  )
}
only(segments)
checks.push(['line under the cut removed', !red(-0.375, -0.45)], ['line over the cut kept', red(-0.375, 0.3)])
// Uncut again: the whole box is back.
applyCutToMaterial(basic, null)
only(basicBox)
checks.push(['uncut box whole', lit(-0.375, -0.45) && lit(0.125, 0.0)])

const failed = checks.filter(([, ok]) => !ok).map(([label]) => label)
document.getElementById('result')!.textContent = failed.length ? `FAIL: ${failed.join('; ')}` : `PASS: ${checks.length} controlli`
