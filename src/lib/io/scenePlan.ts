import { z } from 'zod'

/**
 * A scene plan: the steps that compose a configuration, written by a person
 * or by a language model and run by `runScenePlan` with the editor's own
 * commands, so every placement obeys the catalogue's rules. A step never
 * carries a coordinate of a part: parts are seated on anchors, holes and
 * points. Zod only, so a backend can validate a plan without the scene.
 *
 * Parts are named: a step that creates one gives it a `ref`, later steps use
 * that name (or the id of an item already in the scene). Lengths are metres.
 */
export const SCENE_PLAN_LIMITS = { actions: 40, name: 80 } as const

const name = z.string().min(1).max(SCENE_PLAN_LIMITS.name)
const metres = z.number().finite().min(-20).max(20)
const side = z.enum(['inner', 'outer'])

export const SceneActionSchema = z.discriminatedUnion('op', [
  /** Place one product, free in the scene. `product`: catalogue id or code. */
  z.object({ op: z.literal('add'), ref: name, product: name }),
  /** Turn a part and what travels with it about the vertical, by quarter turns. */
  z.object({ op: z.literal('rotate'), item: name, degrees: z.number().finite().multipleOf(90).min(-270).max(270) }),
  /**
   * Seat a part on an anchor of the vehicle. A product with base points is
   * turned to face the inside of the vehicle (unless a `rotate` step turned
   * it) and seated by `point`, or by the base point that leaves it where the
   * anchor puts it. `distanceX` / `distanceZ`: distance from the anchor on
   * the scene axes, where the product allows one.
   */
  z.object({ op: z.literal('anchor'), item: name, anchor: name, point: name.optional(), distanceX: metres.optional(), distanceZ: metres.optional() }),
  /** Create the mirrored twin of a part at `distance`, or move the one it has. `ref` names the twin. */
  z.object({ op: z.literal('mirror'), item: name, ref: name.optional(), distance: z.number().finite().positive().max(20) }),
  /**
   * Hang one new `product` on a hole of `host`: `point` by id, or `hole`
   * counted from the bottom (1 = lowest) among the holes that take the product.
   */
  z.object({ op: z.literal('hang'), ref: name.optional(), product: name, host: name, hole: z.number().int().min(1).max(200).optional(), point: name.optional(), side: side.optional() }),
  /** Hang as many `product` as fit on the holes of `host`, one above the other, within its height; at most `count`. */
  z.object({ op: z.literal('fill'), product: name, host: name, count: z.number().int().min(1).max(60).optional(), from: z.enum(['bottom', 'top']).optional(), side: side.optional() }),
  /** Join a part already in the scene by one of its points to a point of another part. */
  z.object({ op: z.literal('attach'), item: name, point: name, target: name, targetPoint: name }),
  /** Confirm the cut of a side panel on the wheel arch it crosses, and lock it there. */
  z.object({ op: z.literal('cut'), item: name }),
  z.object({ op: z.literal('remove'), item: name }),
])

export const ScenePlanSchema = z.array(SceneActionSchema).min(1).max(SCENE_PLAN_LIMITS.actions)

export type SceneAction = z.infer<typeof SceneActionSchema>
export type ScenePlan = SceneAction[]

/** The operations, for a backend that asks a model for a flat object. */
export const SCENE_ACTION_OPS = ['add', 'rotate', 'anchor', 'mirror', 'hang', 'fill', 'attach', 'cut', 'remove'] as const

export class ScenePlanError extends Error {
  issues: string[]
  constructor(issues: string[]) {
    super(`Piano non valido: ${issues.join('; ')}`)
    this.name = 'ScenePlanError'
    this.issues = issues
  }
}

/** A plan from JSON text or a parsed value; throws `ScenePlanError`. */
export function parseScenePlan(raw: unknown): ScenePlan {
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { throw new ScenePlanError(['JSON non valido']) }
  }
  const parsed = ScenePlanSchema.safeParse(value)
  if (!parsed.success) throw new ScenePlanError(parsed.error.issues.map((issue) => `${issue.path.join('.') || 'piano'}: ${issue.message}`))
  return parsed.data
}
