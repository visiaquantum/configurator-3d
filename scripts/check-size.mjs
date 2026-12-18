import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

// Gzip budget for the published bundle. Raise it deliberately, in the same
// change that explains why the library grew. 60 → 72 kB: the catalogue
// builder and check (`buildCatalogFromIndex`, `checkCatalog`) ship with the
// library so the backend, the CLI and the client apply the same rules; an app
// that does not import them drops them when it bundles (`sideEffects: false`).
// 72 → 74 kB: validated stepping between support holes and the shared
// mouse/touch attachment preview and confirmation flow.
// 74 → 76 kB: seating a product on the vehicle's anchors, by its base points
// and at a distance from them (anchor stage of the guided attachment, its
// preview and containment, the distance fields).
// 76 → 86 kB: editing tools — multiple selection, copy/paste/duplicate (hung
// parts re-hung on the nearest free holes), series along the side-panel
// holes with their ghosts, adding a part from the hole it goes on (products
// filtered by the rules and checked for fit), and attachment points dimmed
// where the part's footprint would collide.
// 86 → 87 kB: adding a part on a side panel starts from its inner or outer
// holes («Aggancia internamente / esternamente»), with the face switch in
// the hole stage.
// 87 → 92 kB: the bundle had already grown to 90.0 kB without a raise; side
// panels cut on a wheel arch add 1.5 kB (relief read from the van model, the
// cut following the arch with its discard shader, the inspector confirmation).
// 92 → 93 kB: sideways step of a part hung on the outer face of a side panel,
// one row of holes (50 mm) at a time, with its inspector buttons (0.5 kB).
// 93 → 94 kB: search over the lists of a guided operation (points, target
// components, products to add), 484 points on a side panel (0.9 kB).
// 94 → 95 kB: mirrored twin of a part on the opposite face of its support
// (`oppositeTwin` manifest rule, its plan and the inspector button, 1.0 kB).
// 95 → 97 kB: product variants (`variantOf` in the manifest with its
// inheritance, the change of variant in place with its joints, the inspector
// section and the catalogue check, about 2 kB).
// 97 → 100 kB: objects made of primitives (`shapeCatalogItem`): the recipe
// schema, the geometry of each primitive with the body of revolution, the
// GLB writer and the recipes a project saves and reopens with (2.8 kB).
// 100 → 106 kB: the bundle had already grown to 103.1 kB without a raise
// (measured with the next item's exports left out); scene plans add 1.8 kB:
// the plan schema, `runScenePlan` (anchor, mirror, fill, hang, attach, cut
// with the editor's commands, one undo entry) and `sceneBrief`.
// 106 → 108 kB: boxes and spheres made from the scene's right-click menu
// (size in cm and colour, placed on the floor or the wheel arch where the
// menu was opened, saved as shape recipes), 2.6 kB with the menu and styles.
// 108 → 109 kB: each face of a side panel narrowed to one family of holes
// (inner front/back/lateral, outer front/lateral) from the right-click
// submenu, the Inspector and the hole stage's switch, with the context menu
// kept inside the scene as it grows (1.2 kB).
const BUDGET_KB = 109
const bundle = new URL('../dist/configurator-3d.js', import.meta.url)
const size = gzipSync(await readFile(bundle)).length / 1024
console.log(`dist/configurator-3d.js: ${size.toFixed(1)} kB gzip (budget ${BUDGET_KB} kB)`)
if (size > BUDGET_KB) {
  console.error('Bundle over budget')
  process.exit(1)
}
