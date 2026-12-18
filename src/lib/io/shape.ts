import { z } from 'zod'

/**
 * A shape recipe: an object described as a composition of primitives, small
 * enough to be written by hand or by a language model and saved inside the
 * project. The configurator builds its GLB from it (`shapeCatalogItem`), so a
 * recipe is the whole asset: nothing else has to be stored or served.
 *
 * Frame: metres, Y up, the object standing on y = 0. Every primitive has its
 * axis on Y before `rotationDeg`, and `position` is its centre (for a lathe,
 * the origin its profile is measured from).
 *
 * This module only needs zod: a backend can validate a recipe with it.
 */

/** Catalogue ids of recipes: a prefix no published product uses. */
export const SHAPE_ID_PREFIX = 'shape-'

/** Bounds of a recipe; a generated one is refused beyond them. */
export const SHAPE_LIMITS = {
  /** Parts in one recipe. */
  parts: 32,
  /** Points in a lathe profile. */
  profilePoints: 32,
  /** Largest dimension of a part, and furthest a part may sit from the origin (m). */
  extent: 5,
  /** Smallest dimension of a part (m). */
  minimum: 0.001,
} as const

const Length = z.number().min(SHAPE_LIMITS.minimum).max(SHAPE_LIMITS.extent)
const Coordinate = z.number().min(-SHAPE_LIMITS.extent).max(SHAPE_LIMITS.extent)
const Vec3Schema = z.tuple([Coordinate, Coordinate, Coordinate])
const Unit = z.number().min(0).max(1)

const look = {
  /** Centre of the part. Default: the origin. */
  position: Vec3Schema.optional(),
  /** Rotation in degrees about X, Y, Z, applied in that order. Default: none. */
  rotationDeg: z.tuple([z.number(), z.number(), z.number()]).optional(),
  /** `#rrggbb`. Default: a neutral grey. */
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  metalness: Unit.optional(),
  roughness: Unit.optional(),
}

const ShapePartSchema = z.discriminatedUnion('shape', [
  z.object({ shape: z.literal('box'), size: z.tuple([Length, Length, Length]), ...look }),
  z.object({ shape: z.literal('sphere'), radius: Length, ...look }),
  // `radiusTop` narrows the top: 0 gives a cone.
  z.object({ shape: z.literal('cylinder'), radius: Length, height: Length, radiusTop: z.number().min(0).max(SHAPE_LIMITS.extent).optional(), ...look }),
  // A ring lying flat: `radius` to the centre of the tube, `tube` its radius.
  z.object({ shape: z.literal('torus'), radius: Length, tube: Length, ...look }),
  // `height` is the whole length, round ends included.
  z.object({ shape: z.literal('capsule'), radius: Length, height: Length, ...look }),
  // A body of revolution: `[distance from the axis, height]` points, bottom to top.
  z.object({
    shape: z.literal('lathe'),
    profile: z.array(z.tuple([z.number().min(0).max(SHAPE_LIMITS.extent), Coordinate])).min(2).max(SHAPE_LIMITS.profilePoints)
      .refine((points) => points.some(([radius]) => radius >= SHAPE_LIMITS.minimum), 'Profile lies on the axis'),
    ...look,
  }),
])

export const ShapeRecipeSchema = z.object({
  /** Catalogue id of the object: `shape-…`. */
  id: z.string().regex(/^shape-[\w-]{1,60}$/),
  label: z.string().trim().min(1).max(80),
  description: z.string().max(400).optional(),
  parts: z.array(ShapePartSchema).min(1).max(SHAPE_LIMITS.parts),
})

export type ShapePart = z.infer<typeof ShapePartSchema>
export type ShapeRecipe = z.infer<typeof ShapeRecipeSchema>

export class ShapeRecipeError extends Error {
  issues: string[]
  constructor(issues: string[]) {
    super(`Ricetta della forma non valida: ${issues.join('; ')}`)
    this.name = 'ShapeRecipeError'
    this.issues = issues
  }
}

/** Validate a recipe from JSON text or a parsed value. Throws `ShapeRecipeError`. */
export function parseShapeRecipe(raw: unknown): ShapeRecipe {
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch (error) { throw new ShapeRecipeError([(error as Error).message]) }
  }
  const result = ShapeRecipeSchema.safeParse(value)
  if (result.success) return result.data
  throw new ShapeRecipeError(result.error.issues.map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`))
}
