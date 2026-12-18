import { parseProject } from '../io/serialize'
import { shapeCatalogItem } from '../io/shapeAsset'
import { own } from '../util/record'
import { resolvePendingJoints } from '../assembly/resolveJoints'
import { dedupeJoints, jointsOf, pendingJoints, toEditableProject, toPersistedProject, withJoints } from '../assembly/graph'
import type { Joint } from '../assembly/graph'
import type { PlacedItem, ProjectData } from '../types'
import { applyItemPatch, removeProjectItems } from './projectGraph'
import { endAttachment, enclosureChangeReset, historyStepReset, projectChangeReset, seriesReset } from './reset'
import type { GetState, ItemPatches, ProjectCommands, ProjectState, SetState } from './storeTypes'

const HISTORY_LIMIT = 50

// A lock holds the pose: its own flag and a cut, which leaves the pose alone, stay editable.
const LOCK_FREE_KEYS = new Set(['locked', 'cut'])

function canPatchItem(item: PlacedItem, patch: Partial<PlacedItem>): boolean {
  if (patch.id !== undefined && patch.id !== item.id) throw new Error('L’ID item non può cambiare')
  if (item.locked && !Object.keys(patch).every((key) => LOCK_FREE_KEYS.has(key))) return false
  return !(item.constraints ?? []).some((constraint) => {
    if (constraint.type !== 'lockAxis' || !constraint.axis) return false
    const index = constraint.axis === 'x' ? 0 : constraint.axis === 'y' ? 1 : 2
    return (patch.position && patch.position[index] !== item.position[index]) || (patch.rotation && patch.rotation[index] !== item.rotation[index])
  })
}

// An empty constraint list and no list at all are the same item.
const canonical = (project: ProjectData) => JSON.stringify(project, (key, value) =>
  key === 'constraints' && Array.isArray(value) && value.length === 0 ? undefined : value)
const sameProject = (a: ProjectData, b: ProjectData) => a === b || canonical(a) === canonical(b)

/** Replace one item's position outside history; unchanged or non-finite input is ignored. */
function withItemPosition(project: ProjectData, id: string, position: [number, number, number], release: boolean): ProjectData | null {
  const item = project.items.find((entry) => entry.id === id)
  if (!item || !position.every(Number.isFinite) || item.position.every((value, index) => Math.abs(value - position[index]) < 1e-6)) return null
  return {
    ...project,
    items: project.items.map((entry) => entry.id !== id ? entry : release
      ? applyItemPatch(entry, { position: [...position] })
      : { ...entry, position: [...position] }),
  }
}

/** Persistent project and its history. The only slice undo/redo walks. */
export function createProjectSlice(set: SetState, get: GetState): ProjectState & ProjectCommands {
  // Validate before publishing anything: observers see the edit, its undo entry
  // and attachment cleanup together, or see no change at all on failure.
  // `selection`: one primary item (or none), or several with the first as primary.
  const commitProject = (next: ProjectData, selection?: string | null | string[]) => {
    const state = get()
    if (!state.project || state.readOnly) return
    const selected = selection === undefined ? {} : Array.isArray(selection)
      ? { selectedId: selection[0] ?? null, selectedIds: selection }
      : { selectedId: selection, selectedIds: selection ? [selection] : [] }
    // A gesture that changed nothing (a click on the gizmo, a drop back in
    // place) must not leave an undo step behind.
    if (sameProject(next, state.project)) {
      if (selection !== undefined && selected.selectedId !== state.selectedId) set(selected)
      return
    }
    const project = resolvePendingJoints(parseProject(next).project, state)!
    set({
      project,
      past: [...state.past, state.project].slice(-HISTORY_LIMIT),
      future: [],
      ...endAttachment(state),
      ...seriesReset,
      ...selected,
    })
  }

  // Callers that only know resolved joints must not drop the links still pending.
  const keepPending = (project: ProjectData, joints: Joint[]) => dedupeJoints([...joints, ...pendingJoints(project)])

  // Patches move and lock items; only `joints` changes the graph.
  const commitPatches = (patches: ItemPatches, joints?: Joint[]) => {
    const state = get()
    if (!state.project || state.readOnly || (patches.length === 0 && joints === undefined)) return
    const itemsById = new Map(state.project.items.map((item) => [item.id, item]))
    if (patches.some(({ id, patch }) => {
      const item = itemsById.get(id)
      return !item || !canPatchItem(item, patch)
    })) return
    const byId = new Map(patches.map(({ id, patch }) => [id, patch]))
    const items = state.project.items.map((item) => {
      const patch = byId.get(item.id)
      return patch ? applyItemPatch(item, patch) : item
    })
    commitProject(withJoints(state.project, items, joints ?? jointsOf(state.project)))
  }

  const stepHistory = (direction: 'undo' | 'redo') => {
    const state = get()
    const { past, future, project } = state
    if (state.readOnly || !project || (direction === 'undo' ? past.length === 0 : future.length === 0)) return
    const target = direction === 'undo' ? past[past.length - 1] : future[0]
    set({
      ...historyStepReset(state),
      project: resolvePendingJoints(target, state),
      past: direction === 'undo' ? past.slice(0, -1) : [...past, project].slice(-HISTORY_LIMIT),
      future: direction === 'undo' ? [project, ...future].slice(0, HISTORY_LIMIT) : future.slice(1),
    })
  }

  return {
    project: null,
    past: [],
    future: [],

    setProject: (p) => {
      // The recipes of generated objects become catalogue items; the project
      // in the store only names them, like any product (`exportProject`).
      const { shapes, ...loaded } = parseProject(p).project
      if (shapes?.length) {
        const ids = new Set(shapes.map((shape) => shape.id))
        get().setCatalog([...Object.values(get().catalog).filter((item) => !ids.has(item.id)), ...shapes.map(shapeCatalogItem)])
      }
      const state = get()
      const project = resolvePendingJoints(toEditableProject(loaded), state)!
      const previous = state.project?.enclosure
      const sameAsset = previous?.glbUrl === project.enclosure.glbUrl &&
        (previous?.scale ?? 1) === (project.enclosure.scale ?? 1) &&
        JSON.stringify(previous?.dimensions) === JSON.stringify(project.enclosure.dimensions)
      set({
        ...projectChangeReset(state),
        ...(sameAsset ? {} : enclosureChangeReset),
        project,
        past: [],
        future: [],
      })
    },

    addItem: (item) => {
      const s = get()
      if (!s.project || s.readOnly) return
      if (s.project.items.some((existing) => existing.id === item.id)) throw new Error('ID item duplicato')
      commitProject({ ...s.project, items: [...s.project.items, item] })
    },

    removeItem: (id) => get().removeItems([id]),

    removeItems: (ids) => {
      const s = get()
      if (!s.project || s.readOnly) return
      const byId = new Map(s.project.items.map((item) => [item.id, item]))
      const removed = new Set<string>()
      for (const id of ids) {
        const item = byId.get(id)
        if (!item || item.locked) continue
        // One half of a mirror pair takes its twin along, unless that one is locked.
        const partnerId = item.constraints?.find((c) => c.type === 'mirrorPair')?.target
        if (partnerId && byId.get(partnerId)?.locked) continue
        removed.add(id)
        if (partnerId && byId.has(partnerId)) removed.add(partnerId)
      }
      if (removed.size === 0) return
      commitProject(removeProjectItems(s.project, removed),
        s.selectedId && removed.has(s.selectedId) ? null : undefined)
    },

    insertItems: (items, joints, selection) => {
      const s = get()
      if (!s.project || s.readOnly || items.length === 0) return
      const ids = new Set(s.project.items.map((item) => item.id))
      for (const item of items) {
        if (ids.has(item.id)) throw new Error('ID item duplicato')
        ids.add(item.id)
      }
      commitProject(withJoints(s.project, [...s.project.items, ...items], dedupeJoints([...jointsOf(s.project), ...joints])), selection)
    },

    updateItem: (id, patch) => commitPatches([{ id, patch }]),
    updateItems: (patches) => commitPatches(patches),
    commitJoints: (patches, joints) => commitPatches(patches, joints),
    commitAssembly: (patches, connections) => {
      const project = get().project
      if (project) commitPatches(patches, keepPending(project, connections))
    },

    createMirrorPair: (sourceId, twin, distance, joints) => {
      const s = get()
      if (!s.project) return
      const source = s.project.items.find((it) => it.id === sourceId)
      if (!source || source.locked || s.readOnly || source.constraints?.some((constraint) => constraint.type === 'mirrorPair') || s.project.items.some((item) => item.id === twin.id)) return
      if (!Number.isFinite(distance) || distance <= 0) throw new Error('Distanza coppia non valida')
      const link = (target: string) => ({ type: 'mirrorPair' as const, target, distance })
      const withLink = (item: PlacedItem, target: string): PlacedItem => ({
        ...item,
        constraints: [...(item.constraints?.filter((c) => c.type !== 'mirrorPair') ?? []), link(target)],
      })
      const items = [...s.project.items.map((it) => it.id === sourceId ? withLink(it, twin.id) : it), withLink(twin, sourceId)]
      commitProject(withJoints(s.project, items, joints ? keepPending(s.project, joints) : jointsOf(s.project)))
    },

    removeMirrorPair: (id) => {
      const s = get()
      const item = s.project?.items.find((entry) => entry.id === id)
      const partnerId = item?.constraints?.find((c) => c.type === 'mirrorPair')?.target
      const partner = s.project?.items.find((entry) => entry.id === partnerId)
      if (!s.project || s.readOnly || !item || !partner || item.locked || partner.locked) return
      const removeId = partner.mirrored ? partner.id : item.mirrored ? item.id : partner.id
      commitProject(removeProjectItems(s.project, new Set([removeId])),
        s.selectedId === removeId ? null : s.selectedId)
    },

    hydrateItemPosition: (id, position) => set((s) => {
      const project = s.project && withItemPosition(s.project, id, position, false)
      return project ? { project } : s
    }),

    settleItemPosition: (id, position) => set((s) => {
      const project = s.project && !s.readOnly && withItemPosition(s.project, id, position, true)
      return project ? { project } : s
    }),

    exportProject: () => {
      const { project, catalog } = get()
      if (!project) return null
      // A saved project carries the recipe of each generated object it places.
      const shapes = [...new Set(project.items.map((item) => item.catalogId))].flatMap((id) => own(catalog, id)?.shape ?? [])
      return structuredClone({ ...toPersistedProject(project), ...(shapes.length ? { shapes } : {}) })
    },

    undo: () => stepHistory('undo'),
    redo: () => stepHistory('redo'),
    squashHistory: (mark) => {
      const s = get()
      // Every commit replaces `past`: the same array means nothing was committed.
      if (!s.project || s.past === mark.past || sameProject(s.project, mark.project)) {
        if (s.past !== mark.past) set({ past: mark.past })
        return
      }
      set({ past: [...mark.past, mark.project].slice(-HISTORY_LIMIT), future: [] })
    },
    canUndo: () => get().past.length > 0,
    canRedo: () => get().future.length > 0,
  }
}
