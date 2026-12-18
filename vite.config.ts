import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import dts from 'vite-plugin-dts'
import { resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { handleGenerate, isAiEnabled } from './server/shapeGenerator.ts'
import type { ShapeGeneratorEnv } from './server/shapeGenerator.ts'

/**
 * `POST /api/generate` on the dev and preview servers: the same handler the
 * Vercel function runs (`api/generate.ts`), with the key read from `.env.local`.
 */
function shapeApi(env: ShapeGeneratorEnv): Plugin {
  // What a Vercel function accepts, so a conversation that fits here fits there.
  const MAX_BODY_BYTES = 4_500_000
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      size += (chunk as Buffer).length
      if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer)
    }
    const result = size > MAX_BODY_BYTES
      ? { status: 413, body: { error: 'Richiesta troppo grande.' } }
      : await handleGenerate({ method: request.method, body: Buffer.concat(chunks).toString('utf8'), origin: request.headers.origin, host: request.headers.host }, env)
    response.statusCode = result.status
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    response.end(JSON.stringify(result.body))
  }
  return {
    name: 'shape-api',
    configureServer(server) { server.middlewares.use('/api/generate', handle) },
    configurePreviewServer(server) { server.middlewares.use('/api/generate', handle) },
  }
}

// Match these as externals in lib mode. Includes the package name itself plus
// any subpath imports (e.g. `three/examples/jsm/exporters/GLTFExporter.js`).
const PEERS = [
  'react',
  'react-dom',
  'three',
  '@react-three/fiber',
  '@react-three/drei',
  'zustand',
  'zod',
  'nanoid',
  'jspdf',
]
const externalPattern = new RegExp(
  `^(${PEERS.map((p) => p.replace(/[/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|')})(\\/|$)`,
)

// Two modes:
//  - default (dev / build:demo): serves/builds demo host app
//  - --mode lib (build:lib): produces consumable library bundle
export default defineConfig(({ mode }) => {
  if (mode === 'lib') {
    return {
      plugins: [
        react(),
        // `tsconfigPath` is required: the root tsconfig.json is a solution file
        // (`files: []` + project references), so the plugin would find no input
        // files and emit an empty `index.d.ts`.
        dts({
          tsconfigPath: resolve(import.meta.dirname, 'tsconfig.lib.json'),
          include: ['src/lib/**/*'],
          insertTypesEntry: true,
        }),
      ],
      // Don't copy `public/` (25 MB HDR + customer GLBs) into the published
      // package. Demo-only assets; the host app serves its own.
      publicDir: false,
      build: {
        // ESM only: every peer is ESM-first, and a UMD/CJS build could not
        // resolve the dynamic `jspdf` / GLTFExporter imports anyway.
        lib: {
          entry: resolve(import.meta.dirname, 'src/lib/index.ts'),
          fileName: () => 'configurator-3d.js',
          formats: ['es'],
        },
        rollupOptions: {
          external: (id) => externalPattern.test(id),
        },
        sourcemap: true,
        emptyOutDir: true,
      },
    }
  }
  // Every variable, not only `VITE_*`: these stay on the server.
  const env = loadEnv(mode, import.meta.dirname, '')
  return {
    plugins: [react(), shapeApi(env)],
    // Only the on/off flag reaches the page (`AI_ENABLED=false` hides the assistant), never the key.
    define: { __AI_ENABLED__: JSON.stringify(isAiEnabled(env)) },
    // Demo output is kept out of `dist/`: that directory is the published
    // package (`files: ["dist"]`), and a demo build would otherwise overwrite
    // the library bundle with the SPA + all of `public/`.
    build: {
      outDir: 'dist-demo',
    },
  }
})
