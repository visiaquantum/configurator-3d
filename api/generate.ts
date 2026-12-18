import type { IncomingMessage, ServerResponse } from 'node:http'
import { handleGenerate } from '../server/shapeGenerator.js'

/**
 * Vercel function `POST /api/generate` of the demo: `{ prompt }` → `{ recipe }`.
 * Set `OPENAI_API_KEY` and `OPENAI_MODEL` in the project's environment.
 */
export default async function handler(request: IncomingMessage & { body?: unknown }, response: ServerResponse): Promise<void> {
  const result = await handleGenerate({
    method: request.method,
    body: request.body,
    origin: request.headers.origin,
    host: request.headers.host,
  }, process.env)
  response.statusCode = result.status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify(result.body))
}
