import { toggleAssemblyLock } from '../scene/commands'
import { copySelection, duplicateSelection, pasteClipboard } from '../scene/clipboard'
import { openPrimitiveMenu } from '../scene/primitiveShape'
import { selectSelectionIds } from './selectors'
import type { ConfiguratorState, ConfiguratorStore } from './store'

export interface ShortcutKey {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
}

export interface Shortcut {
  /** `store` is needed by the commands that publish a notice or open a menu (copy, paste, new object). */
  run: (state: ConfiguratorState, store?: ConfiguratorStore) => void
  /** True when the browser's own handling of the key must be suppressed. */
  preventDefault: boolean
}

/**
 * Runs the shortcut of a key press that reached the configurator or one of its
 * panels. Keys typed into a field stay with the field.
 */
export function handleShortcutKey(event: ShortcutKey & { target: EventTarget | null; preventDefault(): void }, store: ConfiguratorStore): void {
  const target = event.target as HTMLElement | null
  if (target?.isContentEditable) return
  const tag = target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  const shortcut = shortcutFor(event, store.getState())
  if (!shortcut) return
  if (shortcut.preventDefault) event.preventDefault()
  shortcut.run(store.getState(), store)
}

/**
 * The command a key press runs, or null. Pure, so the key map can be checked
 * without a DOM; the same store actions back the toolbar, inspector and ref.
 * An open attachment, series or new-object menu only listens to Esc; walk mode owns the keyboard.
 */
export function shortcutFor(key: ShortcutKey, state: Pick<ConfiguratorState, 'attachment' | 'walkMode' | 'selectedId'> & Partial<Pick<ConfiguratorState, 'seriesDraft' | 'primitiveMenu'>>): Shortcut | null {
  const mod = key.metaKey || key.ctrlKey
  const k = key.key.toLowerCase()
  if (state.attachment) return key.key === 'Escape' ? { run: (s) => s.setAttachment(null), preventDefault: true } : null
  if (state.seriesDraft) return key.key === 'Escape' ? { run: (s) => s.setSeriesDraft(null), preventDefault: true } : null
  if (state.primitiveMenu) return key.key === 'Escape' ? { run: (s) => s.setPrimitiveMenu(null), preventDefault: true } : null
  if (state.walkMode) return null
  if (mod && k === 'z') return { run: (s) => (key.shiftKey ? s.redo() : s.undo()), preventDefault: true }
  if (mod && k === 'y') return { run: (s) => s.redo(), preventDefault: true }
  if (mod && k === 'v') return { run: (_, store) => { if (store) pasteClipboard(store) }, preventDefault: true }
  // ⌘A makes a box or a sphere under the pointer; with Shift it selects everything.
  if (mod && k === 'a') return key.shiftKey
    ? { run: (s) => s.selectMany(s.project?.items.map((item) => item.id) ?? []), preventDefault: true }
    : { run: (_, store) => { if (store) openPrimitiveMenu(store) }, preventDefault: true }
  if (mod && state.selectedId && k === 'c') return { run: (_, store) => { if (store) copySelection(store) }, preventDefault: true }
  if (mod && state.selectedId && k === 'd') return { run: (_, store) => { if (store) duplicateSelection(store) }, preventDefault: true }
  if (mod) return null
  if (key.key === 'Escape') return { run: (s) => s.select(null), preventDefault: false }
  if (k === 't') return { run: (s) => s.setGizmoMode('translate'), preventDefault: false }
  if (k === 'r') return { run: (s) => s.setGizmoMode('rotate'), preventDefault: false }
  const selected = state.selectedId
  if (!selected) return null
  if (k === 'f') return { run: (s) => s.requestFocusSelected(), preventDefault: false }
  if (k === 'l') return { run: (s) => toggleAssemblyLock(s, selected), preventDefault: false }
  if (key.key === 'Delete' || key.key === 'Backspace') return { run: (s) => s.removeItems(selectSelectionIds(s)), preventDefault: false }
  return null
}
