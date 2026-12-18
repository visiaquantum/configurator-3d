import { z } from 'zod'
import type { CatalogItem } from '../types'
import { SnapRepeatsSchema } from './snapRepeats'
import { ShapeRecipeSchema } from './shape'

export const CATALOG_SCHEMA_VERSION = 1

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()])
const NonZeroVec3Schema = Vec3Schema.refine((v) => Math.hypot(...v) > 0, { message: 'Vector must not be zero' })
const AutoSnapGridOptionsSchema = z.object({
  normal: NonZeroVec3Schema.optional(),
  normals: z.array(NonZeroVec3Schema).min(1).optional(),
  faces: z.literal('primary').optional(),
  meshNameIncludes: z.array(z.string().min(1)).min(1).optional(),
  minHoleSize: z.number().positive().optional(),
  maxHoleSize: z.number().positive().optional(),
  planeTolerance: z.number().positive().optional(),
  vertexTolerance: z.number().positive().optional(),
}).refine((value) => !value.minHoleSize || !value.maxHoleSize || value.minHoleSize <= value.maxHoleSize, { message: 'minHoleSize must not exceed maxHoleSize' })
const SnapPointSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).optional(),
  series: z.string().min(1).optional(),
  kind: z.string().min(1),
  position: Vec3Schema,
  normal: Vec3Schema.optional(),
})

const MirrorPairOptionsSchema = z.object({
  axis: NonZeroVec3Schema.optional(),
  distances: z.array(z.number().positive()).min(1).optional(),
})

// Every CatalogItem field must be listed here: zod strips unknown keys, so
// anything missing from the schema is silently dropped when a catalog is
// loaded from JSON — a product exported at 0.1× would come back at 1×.
const CatalogItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  glbUrl: z.string().min(1),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).optional(),
  scale: z.number().positive().optional(),
  autoSnapGrid: z.union([z.boolean(), AutoSnapGridOptionsSchema]).optional(),
  snapPoints: z.array(SnapPointSchema).optional(),
  snapRepeats: SnapRepeatsSchema.optional(),
  sideHoleSnaps: z.boolean().optional(),
  mirrorPair: MirrorPairOptionsSchema.optional(),
  replaceSnapKinds: z.array(z.string().min(1)).optional(),
  snapDirections: z.record(z.string().min(1), NonZeroVec3Schema).optional(),
  code: z.string().min(1).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  instructions: z.array(z.string().min(1)).optional(),
  previewUrl: z.string().min(1).optional(),
  assetHash: z.string().min(1).optional(),
  variantOf: z.string().min(1).optional(),
  variantLabel: z.string().min(1).optional(),
  shape: ShapeRecipeSchema.optional(),
})

const CatalogMetadataSchema = z
  .object({
    name: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .catchall(z.unknown())

// Wrapper form: { version, items, metadata? }. Used for versioned external files.
const CatalogDataSchema = z.object({
  version: z.literal(CATALOG_SCHEMA_VERSION),
  items: z.array(CatalogItemSchema),
  metadata: CatalogMetadataSchema.optional(),
})

// Bare array form: [...items]. Accepted for convenience.
const CatalogArraySchema = z.array(CatalogItemSchema)

export interface CatalogIssue {
  level: 'error' | 'warning'
  path: string
  message: string
}

export class CatalogParseError extends Error {
  issues: CatalogIssue[]
  constructor(message: string, issues: CatalogIssue[]) {
    super(message)
    this.name = 'CatalogParseError'
    this.issues = issues
  }
}

/**
 * Parse a catalog JSON payload. Accepts either:
 *   - bare array:    [{ id, label, glbUrl, size? }, ...]
 *   - wrapped form:  { version, items: [...], metadata? }
 *
 * Returns a normalized CatalogItem[].
 */
export function parseCatalog(raw: string | unknown): CatalogItem[] {
  const obj = typeof raw === 'string' ? safeJsonParse(raw) : raw

  // Pick schema by shape of input so errors come from the form the caller
  // actually used. Array → bare; object → wrapped.
  const isArray = Array.isArray(obj)
  const schema = isArray ? CatalogArraySchema : CatalogDataSchema
  const result = schema.safeParse(obj)
  if (result.success) {
    const items = (isArray ? result.data : (result.data as { items: CatalogItem[] }).items) as CatalogItem[]
    const ids = new Set<string>()
    for (const item of items) {
      if (ids.has(item.id)) throw new CatalogParseError('Duplicate catalog id', [{ level: 'error', path: '$.items', message: item.id }])
      ids.add(item.id)
      const snaps = new Set<string>()
      for (const point of item.snapPoints ?? []) {
        if (snaps.has(point.id)) throw new CatalogParseError('Duplicate snap id', [{ level: 'error', path: '$.items.snapPoints', message: point.id }])
        snaps.add(point.id)
      }
    }
    return items
  }

  const issues = result.error.issues.map<CatalogIssue>((iss) => ({
    level: 'error',
    path: '$' + (iss.path.length ? '.' + iss.path.join('.') : ''),
    message: iss.message,
  }))
  throw new CatalogParseError('Catalog failed schema validation', issues)
}

/**
 * Resolve a catalog source to a CatalogItem[]. Accepts an array directly,
 * or a URL string to fetch + parse.
 */
export async function loadCatalog(source: CatalogItem[] | string, signal?: AbortSignal): Promise<CatalogItem[]> {
  if (Array.isArray(source)) return parseCatalog(source)
  const res = await fetch(source, { signal })
  if (!res.ok) {
    throw new CatalogParseError(`Catalog fetch failed: ${res.status} ${res.statusText}`, [
      { level: 'error', path: '$', message: `HTTP ${res.status}` },
    ])
  }
  const text = await res.text()
  return parseCatalog(text)
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch (e) {
    throw new CatalogParseError('Catalog JSON is malformed', [
      { level: 'error', path: '$', message: (e as Error).message },
    ])
  }
}

export { CatalogDataSchema, CatalogItemSchema }
