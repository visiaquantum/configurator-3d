import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useConfiguratorStore, useConfiguratorStoreApi } from '../state/store'
import { selectAssemblyView, selectCanMove, selectEffectiveAnchors, selectJoints, selectSelectedItem, selectSelectionIds, selectTravellingMembers } from '../state/selectors'
import type { AssemblyView } from '../state/selectors'
import { copySelection, duplicateSelection, pasteClipboard, selectAssembly } from '../scene/clipboard'
import { beginSeries, seriesParts } from '../scene/series'
import { canAddOnPoints } from '../scene/addOnPoint'
import { AddOnHoleActions } from './AddOnHoleActions'
import { mirrorPairConstraint } from '../scene/mirrorPair'
import { assemblyMembers } from '../assembly/graph'
import { pairSpacingOptions } from '../assembly/pairSpacing'
import { attachmentPoints, beginAttachment } from '../scene/attachment'
import { anchorConstraintOf, anchorOffsetRule, rotateAssembly } from '../scene/itemMovement'
import { assemblyLock, lockScope, setAnchorOffset, setAssemblyLocked, setMirrorPairDistance, snapAssemblyToAnchor, unjoinItem } from '../scene/commands'
import type { LockState } from '../scene/commands'
import { Icon } from './Icon'
import { own } from '../util/record'
import { snapStepPreview, stepItemSnap } from '../scene/snapStep'
import { createOppositeTwin, oppositeTwinPlan } from '../scene/oppositeTwin'
import { DistanceField } from './DistanceField'
import { anchorAxisFields, formatCm } from './anchorDistance'
import { handleShortcutKey } from '../state/shortcuts'
import type { InspectorProps, PlacedItem } from '../types'
import { bodyCutPlan, confirmBodyCut, crossesBody, removeBodyCut } from '../scene/bodyCut'
import { setItemVariant, variantFamily, variantName, variantPreview } from '../scene/variants'

/**
 * Properties and actions of the selection. Floating over the scene inside the
 * configurator; `variant="embedded"` renders it flat for a host panel (with
 * `showInspector={false}` on the configurator). It reads the nearest
 * configurator's store and uses the styles that configurator embeds.
 */
export function Inspector({ readOnly, variant = 'floating', theme = 'light' }: InspectorProps) {
  const storeApi = useConfiguratorStoreApi()
  if (variant === 'floating') return <InspectorPanel readOnly={readOnly} />
  // Focus stays in the host panel after a click: its keys still reach the configurator.
  return <div className="cfg-ui cfg-inspector-embedded" data-theme={theme} onKeyDown={(event) => handleShortcutKey(event, storeApi)}>
    <InspectorPanel readOnly={readOnly} />
  </div>
}

function InspectorPanel({ readOnly: readOnlyProp }: { readOnly?: boolean }) {
  const storeApi = useConfiguratorStoreApi()
  // Project and metadata only: a drag elsewhere in the scene must not re-render the panel.
  const state = useConfiguratorStore(useShallow(selectAssemblyView))
  const hostReadOnly = readOnlyProp || state.readOnly
  const selectedId = useConfiguratorStore((value) => value.selectedId)
  const anchors = useConfiguratorStore(selectEffectiveAnchors)
  const graph = useConfiguratorStore(selectJoints)
  const { project, catalog, itemRules, itemSnaps, assemblyManifest } = state
  const item = project?.items.find((entry) => entry.id === selectedId)
  const catalogId = useConfiguratorStore((value) => selectSelectedItem(value)?.catalogId)
  const spacings = useMemo(() => catalogId ? pairSpacingOptions(catalogId, { catalog, itemSnaps, itemRules, manifest: assemblyManifest }) : [],
    [catalogId, catalog, itemSnaps, itemRules, assemblyManifest])
  const selection = useConfiguratorStore(useShallow(selectSelectionIds))
  const hasClipboard = useConfiguratorStore((value) => !!value.clipboard?.items.length)
  if (!item || !project || state.attachment || state.seriesDraft) return null
  if (selection.length > 1) return <SelectionInspector view={state} ids={selection} readOnly={hostReadOnly} hasClipboard={hasClipboard} />
  const { removeMirrorPair, removeItem, select } = storeApi.getState()
  const members = assemblyMembers(project.items, graph, item.id)
  // What moves with it: the parts locked on the vehicle stay behind.
  const travelling = selectTravellingMembers(state, item.id)
  const readOnly = hostReadOnly || !selectCanMove(state, item.id)
  // The lock stays reachable on a locked part: it is the way back.
  const lock = assemblyLock(state, item.id)
  const scope = lockScope(state, item.id)
  const canLock = !hostReadOnly && !state.readOnly && !state.walkMode && lock !== 'axis' && scope.ids.length > 0
  const cat = own(catalog, item.catalogId)
  const [x, y, z] = item.position
  const size = own(state.itemSizes, item.catalogId) ?? cat?.size
  const held = anchorConstraintOf(item)
  const snapTarget = held?.target
  // Only products whose manifest declares the rule, and only once an anchor holds them.
  const offsetRule = held ? anchorOffsetRule(state, item.catalogId) : undefined
  const offsetAxes = anchorAxisFields(offsetRule)
  const joints = graph.filter((joint) => joint.sourceItemId === item.id || joint.targetItemId === item.id)
  const canAttach = attachmentPoints(state, item.id).length > 0
  const pair = mirrorPairConstraint(item)
  const up = snapStepPreview(state, item.id, 1)
  const down = snapStepPreview(state, item.id, -1)
  // Sideways on the outer face of the side panel, one row of holes at a time.
  const forward = snapStepPreview(state, item.id, 1, 'across')
  const back = snapStepPreview(state, item.id, -1, 'across')
  const sideStep = Math.round((forward?.step || back?.step || 0) * 1000)
  const editable = !hostReadOnly && !state.readOnly && !state.walkMode
  const series = editable ? seriesParts(state, [item.id]) : { error: 'Sola lettura' }
  const canAddHere = editable && canAddOnPoints(state, item.id)
  // Products that come in facing pairs on their support (cross rails): the mirrored one on the other face.
  const twin = oppositeTwinPlan(state, item.id)

  return (
    <section className="cfg-inspector" aria-label="Proprietà componente">
      <div className="cfg-inspector-title" style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <div><span className="cfg-eyebrow">COMPONENTE SELEZIONATO</span><h3>{cat?.label ?? item.catalogId}</h3></div>
        <button className="cfg-icon-button" onClick={() => select(null)} aria-label="Deseleziona componente"><Icon name="close" size={16} /></button>
      </div>
      <div className="cfg-inspector-body">
        <VariantSection view={state} item={item} editable={editable} />
        <BodyCutSection key={item.id} view={state} item={item} editable={editable} />
        {(up || down) && <div className="cfg-snap-step">
          <span className="cfg-property-label">Scorri sui fori del fianco</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="cfg-button" disabled={hostReadOnly || !down?.valid} title={down?.error ?? 'Sposta al foro inferiore'} onClick={() => stepItemSnap(storeApi, item.id, -1)}>↓ Sposta giù</button>
            <button className="cfg-button" disabled={hostReadOnly || !up?.valid} title={up?.error ?? 'Sposta al foro superiore'} onClick={() => stepItemSnap(storeApi, item.id, 1)}>↑ Sposta su</button>
          </div>
          {(!down?.valid || !up?.valid) && <small>{!down?.valid ? `Giù: ${down?.error ?? 'Non disponibile'}. ` : ''}{!up?.valid ? `Su: ${up?.error ?? 'Non disponibile'}` : ''}</small>}
        </div>}
        {(forward || back) && <div className="cfg-snap-step">
          <span className="cfg-property-label">Scorri di lato sui fori esterni{sideStep ? ` · passo ${sideStep} mm` : ''}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="cfg-button" disabled={hostReadOnly || !back?.valid} title={back?.error ?? 'Sposta alla fila di fori verso il retro del fianco'} onClick={() => stepItemSnap(storeApi, item.id, -1, 'across')}>← Retro</button>
            <button className="cfg-button" disabled={hostReadOnly || !forward?.valid} title={forward?.error ?? 'Sposta alla fila di fori verso il fronte del fianco'} onClick={() => stepItemSnap(storeApi, item.id, 1, 'across')}>Fronte →</button>
          </div>
          {(!back?.valid || !forward?.valid) && <small>{!back?.valid ? `Retro: ${back?.error ?? 'Non disponibile'}. ` : ''}{!forward?.valid ? `Fronte: ${forward?.error ?? 'Non disponibile'}` : ''}</small>}
        </div>}
        {twin && <div className="cfg-snap-step" style={{ marginBottom: 10 }}>
          <span className="cfg-property-label">Lato opposto del fianco</span>
          <button className="cfg-button" style={{ width: '100%' }} disabled={!editable || !twin.valid} title={twin.error ?? 'Crea lo stesso componente, specchiato, sui fori di fronte a questi, alla stessa altezza'} onClick={() => createOppositeTwin(storeApi, item.id)}><Icon name="copy" size={15} />Crea specchiato sul lato opposto</button>
          {!twin.valid && <small>{twin.error}</small>}
        </div>}
        <button className="cfg-button cfg-primary" disabled={readOnly || !canAttach} onClick={() => beginAttachment(storeApi, item.id)} title={canAttach ? 'Scegli i punti di snap direttamente nella scena' : 'Nessun punto di snap disponibile'}><Icon name="link" size={16} />Aggancia nella scena<Icon name="arrow" size={15} /></button>
        {canAddHere && <AddOnHoleActions view={state} hostId={item.id} />}
        <EditActions readOnly={!editable} hasClipboard={hasClipboard} seriesError={'error' in series ? series.error : undefined} />
        <span className="cfg-property-label">Posizione · metri</span>
        <div className="cfg-coordinates">{[x, y, z].map((value, index) => <span key={index}><b>{['X', 'Y', 'Z'][index]}</b>{value.toFixed(3)}</span>)}</div>
        {offsetAxes.length > 0 && <>
          <span className="cfg-property-label">Distanza dall’ancoraggio {snapTarget} · cm</span>
          <div className="cfg-anchor-offset">{offsetAxes.map(({ axis, index, label }) =>
            <DistanceField key={`${item.id}:${axis}`} label={label} metres={held?.offset?.[index] ?? 0} disabled={readOnly} onCommit={(metres) => setAnchorOffset(storeApi, item.id, { [axis]: metres })} />)}
          </div>
        </>}

        {size && <small style={{ display: 'block', color: 'var(--cfg-text-muted)', fontSize: 11, marginTop: 10 }}>Dimensioni {(size[0] * 100).toFixed(1)} × {(size[1] * 100).toFixed(1)} × {(size[2] * 100).toFixed(1)} cm</small>}
        <span className="cfg-property-label">Rotazione</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="cfg-button" style={{ flex: 1 }} disabled={readOnly} onClick={() => rotateAssembly(storeApi, item.id, -Math.PI / 2)} aria-label="Ruota di -90 gradi"><Icon name="rotate" size={16} />−90°</button>
          <button className="cfg-button" style={{ flex: 1 }} disabled={readOnly} onClick={() => rotateAssembly(storeApi, item.id, Math.PI / 2)} aria-label="Ruota di +90 gradi"><Icon name="rotate" size={16} style={{ transform: 'scaleX(-1)' }} />+90°</button>
        </div>
        <span className="cfg-property-label">Blocco</span>
        <button className="cfg-button" style={{ width: '100%' }} disabled={!canLock} aria-pressed={lock !== 'free'} onClick={() => setAssemblyLocked(storeApi.getState(), item.id, lock !== 'held' && lock !== 'vehicle')}
          title={lock === 'axis' ? 'Bloccato da un vincolo d’asse del progetto' : scope.vehicle ? 'Resta fermo nel vano; i componenti che ci agganci restano liberi · L' : travelling.size > 1 ? 'Vale per tutti i componenti agganciati · L' : 'L'}>
          <Icon name={lock === 'free' ? 'unlock' : 'lock'} size={16} />{lockLabel(lock, scope, travelling.size)}
        </button>
        {lock === 'vehicle' && <small style={{ display: 'block', color: 'var(--cfg-text-muted)', fontSize: 11, marginTop: 6, lineHeight: 1.5 }}>Resta fermo nel vano. Puoi continuare ad agganciarci componenti: restano liberi e, spostandoli, si sganciano.</small>}
        {joints.length > 0 && <details><summary>{joints.length} {joints.length === 1 ? 'aggancio' : 'agganci'} in questo componente</summary><p style={{ color: 'var(--cfg-text-muted)', lineHeight: 1.6 }}>{assemblyHint(lock, members.size, travelling.size)}</p><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button className="cfg-button" onClick={() => selectAssembly(storeApi, item.id)} title="Seleziona tutti i componenti agganciati, per copiarli o ripeterli">Seleziona assieme ({members.size})</button><button className="cfg-button" disabled={readOnly} onClick={() => unjoinItem(storeApi, item.id)}>Sgancia componente</button></div></details>}
        {spacings.length > 0 && <details open={!!pair}><summary>Coppia specchiata {pair ? '· attiva' : ''}</summary><div className="cfg-pair-options">
          {spacings.map(({ distance, fits }) => <button key={distance} disabled={readOnly} aria-pressed={pair?.distance === distance} onClick={() => setMirrorPairDistance(storeApi, item.id, distance)}><span>{formatCm(distance)} cm</span><span>{fits.join(' · ') || 'Distanza libera'}</span></button>)}
          {pair && <button disabled={readOnly} onClick={() => removeMirrorPair(item.id)}>Scollega coppia</button>}
        </div></details>}
        {anchors.length > 0 && <details><summary>Posizionamento nel vano</summary><select aria-label="Punto del vano" disabled={readOnly} value={snapTarget ?? ''} onChange={(event) => snapAssemblyToAnchor(storeApi, item.id, event.target.value || null)} style={{ width: '100%', background: 'var(--cfg-surface-muted)', color: 'var(--cfg-text-secondary)', border: '1px solid var(--cfg-line)', padding: 9, borderRadius: 8, marginTop: 10, fontSize: 12 }}><option value="">Posizione libera</option>{anchors.map((anchor) => <option key={anchor.id} value={anchor.id}>{anchor.id}</option>)}</select></details>}
      </div>
      <div className="cfg-inspector-footer">
        <small style={{ color: 'var(--cfg-text-subtle)', fontSize: 11 }}>{lock === 'vehicle' ? 'Bloccato nel vano' : lock !== 'free' ? (travelling.size > 1 ? 'Assieme bloccato' : 'Componente bloccato') : readOnly ? 'Sola lettura' : 'Tasto destro per le azioni'}</small>
        <button className="cfg-icon-button" disabled={readOnly} onClick={() => removeItem(item.id)} aria-label="Elimina componente" title="Elimina componente" style={{ color: 'var(--cfg-error)' }}><Icon name="trash" size={16} /></button>
      </div>
    </section>
  )
}

/**
 * The variants of the product (empty, loaded with what it carries, …): the
 * item changes to one in place and keeps its joints; what the larger body
 * then touches is reported by validation.
 */
function VariantSection({ view, item, editable }: { view: AssemblyView; item: PlacedItem; editable: boolean }) {
  const storeApi = useConfiguratorStoreApi()
  const family = variantFamily(view.catalog, item.catalogId)
  if (!family.length) return null
  return <div className="cfg-variants">
    <span className="cfg-property-label">Variante</span>
    <div className="cfg-pair-options" role="group" aria-label="Variante del prodotto" style={{ marginTop: 0 }}>
      {family.map((product) => {
        const preview = variantPreview(view, item.id, product.id)
        const failed = own(view.assetErrors, `preload:${product.id}`)
        const size = own(view.itemSizes, product.id) ?? product.size?.map((value) => value * (product.scale ?? 1))
        const note = failed ? `Modello non disponibile: ${failed}`
          : preview.status === 'loading' ? 'Caricamento del modello…'
            : preview.status === 'refused' ? preview.reason
              : preview.status === 'ready' && preview.change.released > 0 ? `${product.description ?? product.label} · rilascia ${preview.change.released} ${preview.change.released === 1 ? 'aggancio' : 'agganci'}`
                : product.description ?? product.label
        return <button key={product.id} aria-pressed={preview.status === 'current'} title={note}
          disabled={preview.status !== 'current' && (!editable || preview.status !== 'ready')}
          onClick={() => setItemVariant(storeApi, item.id, product.id)}>
          <span>{variantName(product)}</span>
          {size && <span>{size.map((value) => Math.round(value * 1000)).join(' × ')} mm</span>}
        </button>
      })}
    </div>
  </div>
}

/**
 * A product across a wheel arch. A side panel can be cut on it: a first press
 * says what happens, the second cuts it (with its twin when that crosses too)
 * and locks the pair where it is. A cut panel can get its part back.
 */
function BodyCutSection({ view, item, editable }: { view: AssemblyView; item: PlacedItem; editable: boolean }) {
  const storeApi = useConfiguratorStoreApi()
  const [asking, setAsking] = useState(false)
  const crossing = crossesBody(view, item.id)
  if (!crossing && !item.cut) return null
  if (!crossing && item.cut) {
    const extent = item.cut.max.map((value, axis) => formatCm(value - item.cut!.min[axis])).join(' × ')
    return <div className="cfg-body-cut" data-state="cut" role="status">
      <b>Tagliato sul passaruota</b>
      <p>La parte nel passaruota ({extent} cm) è nascosta e va tagliata sul prodotto.</p>
      <button className="cfg-button" style={{ width: '100%' }} disabled={!editable} onClick={() => removeBodyCut(storeApi, item.id)}>Annulla taglio</button>
    </div>
  }
  const plan = bodyCutPlan(view, item.id)
  if (!plan) return <div className="cfg-body-cut" role="alert">
    <b>Attraversa il passaruota</b>
    <p>Spostalo fuori dal passaruota: solo i fianchi possono essere tagliati.</p>
  </div>
  const pair = plan.lockIds.length > 1
  const both = plan.cuts.length > 1
  return <div className="cfg-body-cut" role="alert">
    <b>Il fianco attraversa il passaruota</b>
    {!asking
      ? <>
        <p>Puoi tenerlo qui tagliandolo sul passaruota: viene {pair ? 'bloccato in posizione con il gemello' : 'bloccato in posizione'} e la parte che entra nel passaruota non si vede più.</p>
        <button className="cfg-button cfg-primary" style={{ width: '100%' }} disabled={!editable} onClick={() => setAsking(true)}>Taglia sul passaruota…</button>
      </>
      : <>
        <p>Confermi? {both ? 'I due fianchi saranno tagliati' : 'Il fianco sarà tagliato'} sul passaruota e {pair ? 'la coppia resterà bloccata' : 'resterà bloccato'} in questa posizione. Il taglio va riportato sul prodotto.</p>
        <div className="cfg-body-cut-actions">
          <button className="cfg-button cfg-primary" disabled={!editable} onClick={() => { confirmBodyCut(storeApi, item.id); setAsking(false) }}>Conferma taglio e blocca</button>
          <button className="cfg-button" onClick={() => setAsking(false)}>Annulla</button>
        </div>
      </>}
  </div>
}

/** The lock button: a part held by the vehicle is locked in it with its twin; any other with what moves with it. */
function lockLabel(lock: LockState, scope: { ids: string[]; vehicle: boolean }, travelling: number): string {
  if (scope.vehicle) {
    const pair = scope.ids.length > 1 ? 'coppia ' : ''
    return lock === 'vehicle' ? `Sblocca ${pair}dal vano` : `Blocca ${pair}nel vano`
  }
  const what = travelling > 1 ? `assieme (${travelling})` : 'componente'
  return lock === 'held' ? `Sblocca ${what}` : `Blocca ${what}`
}

/** What a move of the selected part takes along, when parts locked on the vehicle stay behind. */
function assemblyHint(lock: LockState, members: number, travelling: number): string {
  if (lock === 'vehicle') return 'Bloccato nel vano: i componenti agganciati restano liberi e, spostandoli, si sganciano da questo.'
  if (travelling === members) return `Fa parte di un assieme di ${members} componenti. Muovendolo, sposti l’assieme.`
  const moved = travelling > 1 ? `i ${travelling} componenti liberi agganciati` : 'solo questo componente'
  return `Fa parte di un assieme di ${members} componenti, in parte bloccati nel vano. Muovendolo, sposti ${moved} e lo sganci da quelli bloccati.`
}

/** Copy, paste, duplicate and series: the same commands as ⌘C, ⌘V and ⌘D. */
function EditActions({ readOnly, hasClipboard, seriesError }: { readOnly: boolean; hasClipboard: boolean; seriesError?: string }) {
  const storeApi = useConfiguratorStoreApi()
  return <>
    <span className="cfg-property-label">Modifica</span>
    <div className="cfg-edit-actions" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <button className="cfg-button" disabled={readOnly} onClick={() => copySelection(storeApi)} title="Copia (⌘C / Ctrl+C)"><Icon name="copy" size={15} />Copia</button>
      <button className="cfg-button" disabled={readOnly || !hasClipboard} onClick={() => pasteClipboard(storeApi)} title="Incolla (⌘V / Ctrl+V): sui fori liberi più vicini, o accanto"><Icon name="paste" size={15} />Incolla</button>
      <button className="cfg-button" disabled={readOnly} onClick={() => duplicateSelection(storeApi)} title="Duplica (⌘D / Ctrl+D)"><Icon name="copy" size={15} />Duplica</button>
      <button className="cfg-button" disabled={readOnly || !!seriesError} onClick={() => beginSeries(storeApi)} title={seriesError ?? 'Ripeti i componenti appesi ai fianchi, ogni N fori'}><Icon name="series" size={15} />Crea serie</button>
    </div>
  </>
}

/** Several items selected: what applies to all of them together. */
function SelectionInspector({ view, ids, readOnly: hostReadOnly, hasClipboard }: { view: AssemblyView; ids: string[]; readOnly?: boolean; hasClipboard: boolean }) {
  const storeApi = useConfiguratorStoreApi()
  const editable = !hostReadOnly && !view.readOnly && !view.walkMode
  const series = editable ? seriesParts(view, ids) : { error: 'Sola lettura' }
  const items = ids.map((id) => view.project!.items.find((item) => item.id === id)!).filter(Boolean)
  const { select, removeItems, toggleSelected } = storeApi.getState()
  return (
    <section className="cfg-inspector" aria-label="Selezione multipla">
      <div className="cfg-inspector-title" style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <div><span className="cfg-eyebrow">SELEZIONE MULTIPLA</span><h3>{items.length} componenti</h3></div>
        <button className="cfg-icon-button" onClick={() => select(null)} aria-label="Deseleziona tutto"><Icon name="close" size={16} /></button>
      </div>
      <div className="cfg-inspector-body">
        <ul className="cfg-selection-list" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4, maxHeight: 150, overflow: 'auto' }}>
          {items.map((item) => <li key={item.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
            <span>{own(view.catalog, item.catalogId)?.label ?? item.catalogId} <small style={{ color: 'var(--cfg-text-subtle)' }}>· {item.id.slice(0, 4)}</small></span>
            <button className="cfg-icon-button" onClick={() => toggleSelected(item.id)} aria-label={`Togli ${item.id} dalla selezione`} title="Togli dalla selezione"><Icon name="close" size={13} /></button>
          </li>)}
        </ul>
        <small style={{ display: 'block', color: 'var(--cfg-text-muted)', fontSize: 11, marginTop: 8 }}>⌘/Ctrl+clic per aggiungere o togliere componenti.</small>
        <EditActions readOnly={!editable} hasClipboard={hasClipboard} seriesError={'error' in series ? series.error : undefined} />
      </div>
      <div className="cfg-inspector-footer">
        <small style={{ color: 'var(--cfg-text-subtle)', fontSize: 11 }}>{editable ? 'Canc per eliminare la selezione' : 'Sola lettura'}</small>
        <button className="cfg-icon-button" disabled={!editable} onClick={() => removeItems(ids)} aria-label="Elimina selezione" title="Elimina i componenti selezionati" style={{ color: 'var(--cfg-error)' }}><Icon name="trash" size={16} /></button>
      </div>
    </section>
  )
}
