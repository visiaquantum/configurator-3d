import { useConfiguratorStoreApi } from '../state/store'
import { handleShortcutKey } from '../state/shortcuts'
import type { OperationPanelProps } from '../types'
import { AttachmentPanel } from './AttachmentOverlay'
import { SeriesPanel } from './SeriesPanel'

/**
 * The guide of the operation in progress (`selectOperation`): attachment,
 * anchoring, adding on a hole, series. Floating over the scene inside the
 * configurator; `variant="embedded"` renders it flat for a host panel (with
 * `showOperationPanel={false}` on the configurator), so the scene stays clear.
 * Renders nothing while no operation is open.
 */
export function OperationPanel({ variant = 'floating', theme = 'light' }: OperationPanelProps) {
  const storeApi = useConfiguratorStoreApi()
  if (variant === 'floating') return <><AttachmentPanel /><SeriesPanel /></>
  // Focus stays in the host panel after a click: Esc still reaches the configurator.
  return <div className="cfg-ui cfg-operation-embedded" data-theme={theme} onKeyDown={(event) => handleShortcutKey(event, storeApi)}>
    <AttachmentPanel /><SeriesPanel />
  </div>
}
