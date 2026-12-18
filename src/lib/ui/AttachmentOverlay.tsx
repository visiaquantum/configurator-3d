import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useConfiguratorStore, useConfiguratorStoreApi } from '../state/store'
import { selectAssemblyView, selectCanMove, selectEffectiveAnchors } from '../state/selectors'
import type { AssemblyView } from '../state/selectors'
import { attachToItemsInstead, attachmentDestinationStates, attachmentPointStates, attachmentPoints, attachmentTargetIds, attachmentTargetStates, backAttachment, chooseAttachmentAnchor, chooseAttachmentTarget, computeAnchorPlacement, computeAttachmentPreview, selectAttachmentPoint, confirmAttachment, setAttachmentAnchorDistance } from '../scene/attachment'
import { HOLE_FAMILIES, HOLE_SIDES, canAddOnPoints, chooseAddProduct, chooseHostPoint, confirmAddOnPoint, holeSideOf, hostPointStates, onHoleSide, productFitsOnPoint, setHoleSide } from '../scene/addOnPoint'
import type { AttachmentPointState } from '../scene/attachment'
import { anchorOffsetRule } from '../scene/itemMovement'
import { snapPointLabel, snapsForItem } from '../scene/mating'
import { pairSpacingOptions } from '../assembly/pairSpacing'
import { MIRROR_PAIR_RULE, mirrorPairConstraint } from '../scene/mirrorPair'
import { setMirrorPairDistance } from '../scene/commands'
import { Icon } from './Icon'
import { DistanceField } from './DistanceField'
import { anchorAxisFields, formatCm } from './anchorDistance'
import { own } from '../util/record'
import { HOLE_FAMILY_TEXT, HOLE_SIDE_TEXT, holeChoiceText, holesText } from './holeSides'
import { AddOnHoleActions } from './AddOnHoleActions'
import { ListSearch } from './ListSearch'
import { searchMatcher } from '../util/search'

const STATUS_LABELS: Record<AttachmentPointState['status'], string> = {
  free: 'Libero', occupied: 'Occupato', incompatible: 'Non compatibile', 'bay-not-allowed': 'Campata non ammessa', blocked: 'Ingombro',
}

/** What the search of a list of points reads: its name, height and state. */
const pointText = (entry: Pick<AttachmentPointState, 'point' | 'heightMm' | 'status'>) =>
  `${snapPointLabel(entry.point)} ${entry.heightMm === null ? '' : `h ${entry.heightMm} mm`} ${STATUS_LABELS[entry.status]}`

/** The text typed in a list's search; a new step starts with an empty one. */
function useListSearch(step: string) {
  const [search, setSearch] = useState({ step, text: '' })
  const query = search.step === step ? search.text : ''
  return { query, matches: searchMatcher(query), setQuery: (text: string) => setSearch({ step, text }) }
}

const steps = ['Punto iniziale', 'Destinatario', 'Punto finale']
const anchorSteps = ['Punto di base', 'Ancoraggio', 'Distanze']

/**
 * What an attachment shows over the scene: the right-click menu of a part and
 * the notice that closes an operation. `panel` adds the guide of the stages
 * that follow; a host that renders `OperationPanel` itself turns it off.
 */
export function AttachmentOverlay({ panel = true }: { panel?: boolean }) {
  const store = useConfiguratorStoreApi()
  const view = useConfiguratorStore(useShallow(selectAssemblyView))
  const interactionNotice = useConfiguratorStore((value) => value.interactionNotice)
  // Actions never change; reading them from the live state keeps the view the only subscription.
  const { setAttachment, requestFocusSelected } = store.getState()
  const interaction = view.attachment
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (interaction?.stage === 'menu') menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [interaction?.stage])
  // The menu grows when a face opens its holes: keep it inside the scene, above the click if needed.
  const menuTop = interaction?.stage === 'menu' ? interaction.menuPosition?.[1] ?? 80 : null
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (menuTop === null || !menu) return
    const fit = () => {
      const room = (menu.offsetParent as HTMLElement | null)?.clientHeight
      menu.style.top = `${room ? Math.max(12, Math.min(menuTop, room - menu.offsetHeight - 12)) : menuTop}px`
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(menu)
    return () => observer.disconnect()
  }, [menuTop])
  useEffect(() => {
    if (!interactionNotice) return
    const timer = window.setTimeout(() => store.setState({ interactionNotice: null }), 4500)
    return () => window.clearTimeout(timer)
  }, [interactionNotice, store])
  if (!interaction) return interactionNotice ? <div className="cfg-toast" role="status"><Icon name="check" />{interactionNotice}</div> : null
  if (interaction.stage !== 'menu') return panel ? <AttachmentPanel /> : null
  const source = view.project?.items.find((item) => item.id === interaction.sourceItemId)
  if (!source) return null
  const sourceLabel = own(view.catalog, source.catalogId)?.label ?? source.catalogId
  return <>
    <button className="cfg-menu-dismiss" aria-label="Chiudi menu componente" onClick={() => setAttachment(null)} onContextMenu={(event) => { event.preventDefault(); setAttachment(null) }} />
    <div ref={menuRef} className="cfg-context-menu" role="dialog" aria-label={`Azioni ${sourceLabel}`} style={{ left: interaction.menuPosition?.[0] ?? 16 }}>
      <span className="cfg-eyebrow">COMPONENTE</span><strong>{sourceLabel}</strong>
      <button className="cfg-menu-action cfg-accent" disabled={!selectCanMove(view, source.id) || attachmentPoints(view, source.id).length === 0} title={selectCanMove(view, source.id) ? undefined : 'Componente bloccato: non si sposta'} onClick={() => backAttachment(store)}><Icon name="link" />Aggancia nella scena<Icon name="arrow" size={15} /></button>
      {canAddOnPoints(view, source.id) && <AddOnHoleActions menu view={view} hostId={source.id} />}
      <button className="cfg-menu-action" onClick={() => { setAttachment(null); requestFocusSelected() }}><Icon name="focus" />Centra componente</button>
      <button className="cfg-menu-action" onClick={() => setAttachment(null)}><Icon name="close" />Chiudi</button>
      {attachmentPoints(view, source.id).length === 0 && <small>Nessun punto di snap disponibile.</small>}
    </div>
  </>
}

/**
 * The guide of an attachment in progress, one stage at a time: joining two
 * parts, seating a base point on the vehicle, adding a part on a hole. Nothing
 * outside those stages.
 */
export function AttachmentPanel() {
  const store = useConfiguratorStoreApi()
  const [showUnavailable, setShowUnavailable] = useState(false)
  const view = useConfiguratorStore(useShallow(selectAssemblyView))
  const { setAttachment } = store.getState()
  const state = { ...view, setAttachment }
  const interaction = state.attachment
  const { query, matches, setQuery } = useListSearch(interaction?.stage ?? '')
  if (!interaction || interaction.stage === 'menu') return null
  const source = state.project?.items.find((item) => item.id === interaction.sourceItemId)
  if (!source) return null
  const sourceLabel = own(state.catalog, source.catalogId)?.label ?? source.catalogId
  const selectedSourcePoint = snapsForItem(source, state.itemSnaps, state.itemRules).find((point) => point.id === interaction.sourcePointId)
  if (interaction.stage === 'anchor') return <AnchorStage view={view} sourceLabel={sourceLabel} pointLabel={selectedSourcePoint ? snapPointLabel(selectedSourcePoint) : ''} />
  if (interaction.stage === 'hole' || interaction.stage === 'product') return <AddOnPointStage view={view} hostLabel={sourceLabel} />
  const index = interaction.stage === 'source' ? 0 : interaction.stage === 'target' ? 1 : 2
  // Every interface is listed, with its height and whether it is free: the
  // ones that cannot take this part say why instead of disappearing.
  const pointStates = interaction.stage === 'source' ? attachmentPointStates(state, source.id) : interaction.stage === 'point' && interaction.targetItemId && interaction.sourcePointId
    ? attachmentDestinationStates(state, interaction.targetItemId, { itemId: source.id, pointId: interaction.sourcePointId }) : []
  const points = pointStates.filter((entry) => entry.status === 'free').map((entry) => entry.point)
  const targetStates = interaction.stage === 'target' ? attachmentTargetStates(state) : []
  const targetItem = interaction.stage === 'point' ? state.project?.items.find((item) => item.id === interaction.targetItemId) : undefined
  // A half without its twin: offer the spacings that seat this part, so the other end lands too.
  const spacings = targetItem && !mirrorPairConstraint(targetItem) && own(state.itemRules, targetItem.catalogId)?.some((rule) => rule.rule === MIRROR_PAIR_RULE)
    ? pairSpacingOptions(targetItem.catalogId, { catalog: state.catalog, itemSnaps: state.itemSnaps, itemRules: state.itemRules, manifest: state.assemblyManifest })
      .filter((option) => option.fits.includes(sourceLabel))
    : []
  const previewPointId = interaction.selectedPointId ?? interaction.hoveredPointId
  const hovered = points.find((point) => point.id === previewPointId)
  const preview = interaction.stage === 'point' && interaction.sourcePointId && interaction.targetItemId && previewPointId
    ? computeAttachmentPreview(state, source.id, interaction.sourcePointId, interaction.targetItemId, previewPointId) : null
  const targets = attachmentTargetIds(state)
  const hoveredItem = state.project?.items.find((item) => item.id === interaction.hoveredItemId)
  // The numbers are the ones of the whole list: a search does not rename a point.
  const shownPoints = pointStates.filter((entry) => interaction.stage !== 'point' || showUnavailable || entry.status !== 'incompatible')
    .map((entry, number) => ({ entry, number })).filter(({ entry }) => matches(pointText(entry)))
  const shownTargets = targetStates.map((entry) => {
    const item = state.project!.items.find((candidate) => candidate.id === entry.itemId)!
    return { entry, item, label: `${own(state.catalog, item.catalogId)?.label ?? item.catalogId} · ${item.id.slice(0, 4)}` }
  }).filter(({ entry, label }) => matches(`${label} ${entry.message ?? ''}`))
  const title = interaction.stage === 'source' ? 'Scegli il punto sul componente' : interaction.stage === 'target' ? 'Scegli a quale pezzo agganciarlo' : 'Scegli il punto di destinazione'
  const hint = interaction.stage === 'source' ? 'Clicca o tocca un punto azzurro, oppure sceglilo dall’elenco.' : interaction.stage === 'target'
    ? `${targets.size} component${targets.size === 1 ? 'e compatibile' : 'i compatibili'}. Clicca o tocca un pezzo, oppure sceglilo dall’elenco.` : 'Clicca o tocca un punto, controlla l’anteprima e conferma l’aggancio.'
  return <div className="cfg-attachment-panel" aria-label="Modalità aggancio">
    <div className="cfg-attachment-heading"><span className="cfg-mode-badge"><Icon name="link" size={15} />AGGANCIO</span><button className="cfg-icon-button" aria-label="Annulla aggancio" title="Annulla aggancio (Esc)" onClick={() => state.setAttachment(null)}><Icon name="close" /></button></div>
    <ol className="cfg-steps">{steps.map((step, number) => <li key={step} className={number === index ? 'active' : number < index ? 'done' : ''}><span>{number < index ? <Icon name="check" size={12} /> : number + 1}</span>{step}</li>)}</ol>
    <h3>{title}</h3><p>{hint}</p>
    <div className="cfg-snap-feedback" role="status" aria-live="polite">
      {interaction.error || (preview && !preview.valid) ? <span className="cfg-error-text">{preview && !preview.valid && preview.reason === 'collision' ? 'Collisione: ' : ''}{interaction.error ?? preview?.error}</span>
        : hovered ? <><span className="cfg-point-dot" />{snapPointLabel(hovered)}{preview?.valid && <span className="cfg-positive">Pronto per l’aggancio</span>}</>
          : hoveredItem ? <><Icon name="cube" size={16} />{own(state.catalog, hoveredItem.catalogId)?.label ?? hoveredItem.catalogId}</> : <span>{sourceLabel}{selectedSourcePoint ? ` · ${snapPointLabel(selectedSourcePoint)}` : ' · scegli un punto'}</span>}
    </div>
    {preview?.warning && <small className="cfg-warning-text">Dopo l’aggancio, sposta o ruota l’assieme per farlo rientrare nel vano.</small>}
    {interaction.stage === 'target' && targets.size === 0 && <small className="cfg-warning-text">Nessun destinatario disponibile per questo punto. Torna indietro per scegliere un altro punto, oppure annulla e aggiungi un componente compatibile.</small>}
    {spacings.length > 0 && <div className="cfg-pair-suggestion"><small>Il fianco non ha ancora il gemello: crea la coppia alla campata di questo componente.</small>
      {spacings.map((option) => <button key={option.distance} className="cfg-button" onClick={() => setMirrorPairDistance(store, targetItem!.id, option.distance)}>Crea coppia · campata {formatCm(option.distance)} cm</button>)}</div>}
    {interaction.stage === 'point' && <label className="cfg-point-filter"><input type="checkbox" checked={showUnavailable} onChange={(event) => setShowUnavailable(event.target.checked)} />Mostra anche i punti non compatibili</label>}
    <details className="cfg-point-list" open><summary>{interaction.stage === 'target' ? `Componenti nella scena (${targets.size} compatibili)` : `Punti di aggancio (${points.length} liberi su ${pointStates.length})`}</summary>
      <ListSearch label={interaction.stage === 'target' ? 'Cerca un componente' : 'Cerca un punto'} value={query} onChange={setQuery} onCancel={() => state.setAttachment(null)} empty={!(interaction.stage === 'target' ? shownTargets : shownPoints).length} /><div>
      {interaction.stage === 'target' ? shownTargets.map(({ entry, item, label }) => {
        return entry.status === 'available'
          ? <button key={item.id} onClick={() => chooseAttachmentTarget(store, item.id)} onMouseEnter={() => state.setAttachment({ ...interaction, hoveredItemId: item.id })} onMouseLeave={() => state.setAttachment({ ...interaction, hoveredItemId: undefined })}><Icon name="cube" size={15} />{label}</button>
          : <button key={item.id} disabled title={entry.message}><Icon name="cube" size={15} />{label}<em className="cfg-point-status">{entry.message}</em></button>
      })
        : shownPoints.map(({ entry, number }) => <button key={entry.point.id} disabled={entry.status !== 'free'} title={entry.message} data-status={entry.status} aria-pressed={interaction.selectedPointId === entry.point.id}
          onMouseEnter={() => state.setAttachment({ ...interaction, hoveredPointId: entry.point.id, error: undefined })} onMouseLeave={() => state.setAttachment({ ...interaction, hoveredPointId: undefined })}
          onFocus={() => state.setAttachment({ ...interaction, hoveredPointId: entry.point.id, error: undefined })} onClick={() => selectAttachmentPoint(store, entry.point.id)}>
          <span>{number + 1}</span>{snapPointLabel(entry.point)}{entry.heightMm !== null && <small className="cfg-point-height">h {entry.heightMm} mm</small>}<em className="cfg-point-status">{STATUS_LABELS[entry.status]}</em></button>)}
    </div></details>
    {interaction.stage === 'point' && <button className="cfg-button cfg-primary cfg-confirm-attachment" disabled={!interaction.selectedPointId || !preview?.valid} onClick={() => confirmAttachment(store)}>Conferma aggancio</button>}
    <div className="cfg-attachment-footer"><button className="cfg-button cfg-quiet" disabled={index === 0} onClick={() => backAttachment(store)}><Icon name="back" size={16} />Indietro</button><span>Orbita la vista per vedere gli altri punti <kbd>Esc</kbd> per uscire</span></div>
  </div>
}

/**
 * A base point goes on the vehicle: the enclosure's anchors are its only
 * destinations, then the distance from the one chosen. The ghost in the scene
 * and the panel read the same preview.
 */
function AnchorStage({ view, sourceLabel, pointLabel }: { view: AssemblyView; sourceLabel: string; pointLabel: string }) {
  const store = useConfiguratorStoreApi()
  const anchors = useConfiguratorStore(selectEffectiveAnchors)
  const interaction = view.attachment!
  const { setAttachment } = store.getState()
  const source = view.project!.items.find((item) => item.id === interaction.sourceItemId)!
  const anchor = anchors.find((entry) => entry.id === interaction.anchorId)
  const shown = anchor ?? anchors.find((entry) => entry.id === interaction.hoveredAnchorId)
  const preview = shown && interaction.sourcePointId
    ? computeAnchorPlacement(view, source.id, interaction.sourcePointId, shown, anchor ? interaction.anchorDistance : undefined) : null
  const fields = anchorAxisFields(anchorOffsetRule(view, source.catalogId))
  // A base point that also stacks on another product keeps that way out.
  const others = attachmentTargetIds(view).size
  const index = anchor ? 2 : 1
  const hover = (id: string | undefined) => setAttachment({ ...interaction, hoveredAnchorId: id })
  return <div className="cfg-attachment-panel" aria-label="Modalità aggancio">
    <div className="cfg-attachment-heading"><span className="cfg-mode-badge"><Icon name="link" size={15} />ANCORAGGIO</span><button className="cfg-icon-button" aria-label="Annulla aggancio" title="Annulla aggancio (Esc)" onClick={() => setAttachment(null)}><Icon name="close" /></button></div>
    <ol className="cfg-steps">{anchorSteps.map((step, number) => <li key={step} className={number === index ? 'active' : number < index ? 'done' : ''}><span>{number < index ? <Icon name="check" size={12} /> : number + 1}</span>{step}</li>)}</ol>
    <h3>{anchor ? 'Imposta le distanze dall’ancoraggio' : 'Scegli il punto di ancoraggio del furgone'}</h3>
    <p>{anchor ? 'Indica a che distanza dall’ancoraggio va il punto di base, controlla l’anteprima e conferma.' : 'Clicca o tocca un ancoraggio nella scena, oppure sceglilo dall’elenco.'}</p>
    <div className="cfg-snap-feedback" role="status" aria-live="polite">
      {interaction.error || (preview && !preview.valid) ? <span className="cfg-error-text">{interaction.error ?? preview?.error}</span>
        : <><span className="cfg-point-dot" />{sourceLabel} · {pointLabel}{shown ? ` → ${shown.id}` : ''}{anchor && preview?.valid && <span className="cfg-positive">Pronto per l’ancoraggio</span>}</>}
    </div>
    {anchors.length === 0 && <small className="cfg-warning-text">Questo veicolo non ha punti di ancoraggio.</small>}
    {anchor && fields.length > 0 && <>
      <span className="cfg-property-label">Distanza dall’ancoraggio · cm</span>
      <div className="cfg-anchor-offset">{fields.map(({ axis, index: at, label }) =>
        <DistanceField key={`${anchor.id}:${axis}`} live label={label} metres={interaction.anchorDistance?.[at] ?? 0} onCommit={(metres) => setAttachmentAnchorDistance(store, { [axis]: metres })} />)}
      </div>
    </>}
    {anchor && preview?.limited && <small className="cfg-warning-text">Così il componente uscirebbe dal vano: distanza ridotta a {fields.map(({ axis, index: at }) => `${axis.toUpperCase()} ${formatCm(preview.offset?.[at] ?? 0)}`).join(' · ')} cm.</small>}
    <details className="cfg-point-list" open><summary>Punti di ancoraggio del furgone ({anchors.length})</summary><div>
      {anchors.map((entry, number) => <button key={entry.id} aria-pressed={interaction.anchorId === entry.id}
        onMouseEnter={() => hover(entry.id)} onMouseLeave={() => hover(undefined)} onFocus={() => hover(entry.id)}
        onClick={() => chooseAttachmentAnchor(store, entry.id)}><span>{number + 1}</span>{entry.id}</button>)}
    </div></details>
    {!anchor && others > 0 && <button className="cfg-button cfg-quiet" onClick={() => attachToItemsInstead(store)}><Icon name="cube" size={15} />Aggancia invece a un componente ({others})</button>}
    {anchor && <button className="cfg-button cfg-primary cfg-confirm-attachment" disabled={!preview?.valid} onClick={() => confirmAttachment(store)}>Conferma ancoraggio</button>}
    <div className="cfg-attachment-footer"><button className="cfg-button cfg-quiet" onClick={() => backAttachment(store)}><Icon name="back" size={16} />Indietro</button><span>Orbita la vista per vedere gli altri ancoraggi <kbd>Esc</kbd> per uscire</span></div>
  </div>
}

/**
 * A new part added on a point of the host: first the point (the ones taking
 * nothing now are dimmed), then the catalogue products the rules let on it,
 * each saying whether it fits there. The ghost in the scene shows the one
 * pointed at or chosen.
 */
function AddOnPointStage({ view, hostLabel }: { view: AssemblyView; hostLabel: string }) {
  const store = useConfiguratorStoreApi()
  const interaction = view.attachment!
  const { setAttachment } = store.getState()
  const host = view.project!.items.find((item) => item.id === interaction.sourceItemId)!
  const choosingPoint = interaction.stage === 'hole'
  const side = interaction.holeSide
  const family = side ? interaction.holeFamily : undefined
  // Every point once; the face and family chosen filter them, the switches count each.
  const allPoints = choosingPoint ? hostPointStates(view, host.id) : []
  const points = allPoints.filter((entry) => onHoleSide(entry.point, side, family))
  const sides = HOLE_SIDES.map((face) => ({ face, entries: allPoints.filter((entry) => holeSideOf(entry.point) === face) }))
    .filter(({ entries }) => entries.length > 0)
  const families = side && sides.length > 1
    ? HOLE_FAMILIES[side].map((kind) => ({ kind, entries: allPoints.filter((entry) => onHoleSide(entry.point, side, kind)) }))
    : []
  const free = points.filter((entry) => entry.status === 'free').length
  const chosenPoint = snapsForItem(host, view.itemSnaps, view.itemRules).find((point) => point.id === interaction.sourcePointId)
  const fits = !choosingPoint && interaction.sourcePointId && interaction.newItemId
    ? productFitsOnPoint(view, host.id, interaction.sourcePointId, interaction.newItemId) : []
  const labelOf = (catalogId: string) => own(view.catalog, catalogId)?.label ?? catalogId
  const shownId = interaction.productId ?? interaction.hoveredProductId
  const shown = fits.find((entry) => entry.catalogId === shownId)
  const hoveredPoint = points.find((entry) => entry.point.id === interaction.hoveredPointId)
  const ready = !!interaction.productId && shown?.status === 'fits'
  // A half without its twin: the spacings that seat the chosen part, so its other end lands too.
  const spacings = interaction.productId && !mirrorPairConstraint(host) && own(view.itemRules, host.catalogId)?.some((rule) => rule.rule === MIRROR_PAIR_RULE)
    ? pairSpacingOptions(host.catalogId, { catalog: view.catalog, itemSnaps: view.itemSnaps, itemRules: view.itemRules, manifest: view.assemblyManifest })
      .filter((option) => option.fits.includes(labelOf(interaction.productId!)))
    : []
  const index = choosingPoint ? 0 : 1
  const { query, matches, setQuery } = useListSearch(`${interaction.stage}:${side ?? ''}:${family ?? ''}`)
  const shownPoints = points.map((entry, number) => ({ entry, number })).filter(({ entry }) => matches(pointText(entry)))
  const shownFits = fits.filter((entry) => matches(`${labelOf(entry.catalogId)} ${entry.catalogId} ${entry.message ?? ''}`))
  const choice = holeChoiceText(side, family)
  const addSteps = [choice ? `Foro ${choice}` : 'Punto di aggancio', 'Componente']
  return <div className="cfg-attachment-panel" aria-label="Aggiungi componente">
    <div className="cfg-attachment-heading"><span className="cfg-mode-badge"><Icon name="plus" size={15} />AGGIUNGI</span><button className="cfg-icon-button" aria-label="Annulla aggiunta" title="Annulla (Esc)" onClick={() => setAttachment(null)}><Icon name="close" /></button></div>
    <ol className="cfg-steps">{addSteps.map((step, number) => <li key={step} className={number === index ? 'active' : number < index ? 'done' : ''}><span>{number < index ? <Icon name="check" size={12} /> : number + 1}</span>{step}</li>)}</ol>
    {choosingPoint && sides.length > 1 && <div className="cfg-hole-side" role="group" aria-label="Lato dei fori">
      {sides.map(({ face, entries }) => <button key={face} className="cfg-button" aria-pressed={side === face} onClick={() => setHoleSide(store, face)}>
        {HOLE_SIDE_TEXT[face].holes}<small>{entries.filter((entry) => entry.status === 'free').length} liberi</small></button>)}
    </div>}
    {choosingPoint && families.length > 0 && <div className="cfg-hole-side cfg-hole-family" role="group" aria-label={`Famiglia dei ${HOLE_SIDE_TEXT[side!].holes.toLowerCase()}`}>
      {families.map(({ kind, entries }) => <button key={kind} className="cfg-button" aria-pressed={family === kind} disabled={entries.length === 0}
        title={`Mostra solo i ${holesText(side!, kind).toLowerCase()}`} onClick={() => setHoleSide(store, side!, kind)}>
        {HOLE_FAMILY_TEXT[kind].label}<small>{entries.filter((entry) => entry.status === 'free').length} liberi</small></button>)}
    </div>}
    <h3>{choosingPoint ? `Scegli il foro ${choice ? `${choice} ` : ''}di ${hostLabel}` : 'Scegli il componente da agganciare'}</h3>
    <p>{choosingPoint ? 'Clicca o tocca un punto azzurro, oppure sceglilo dall’elenco. I punti grigi sono occupati.' : 'Sono elencati i componenti che le regole ammettono su questo punto, con l’esito della verifica d’ingombro.'}</p>
    <div className="cfg-snap-feedback" role="status" aria-live="polite">
      {interaction.error ? <span className="cfg-error-text">{interaction.error}</span>
        : choosingPoint ? (hoveredPoint
          ? <><span className="cfg-point-dot" />{snapPointLabel(hoveredPoint.point)}<span className={hoveredPoint.status === 'free' ? 'cfg-positive' : 'cfg-error-text'}>{hoveredPoint.status === 'free' ? `${hoveredPoint.products.length} component${hoveredPoint.products.length === 1 ? 'e' : 'i'}` : hoveredPoint.message}</span></>
          : <span>{hostLabel} · {free} punti liberi</span>)
          : shown ? (shown.status === 'fits'
            ? <><Icon name="cube" size={16} />{labelOf(shown.catalogId)}{ready && <span className="cfg-positive">Pronto per l’aggancio</span>}</>
            : <span className="cfg-error-text">{labelOf(shown.catalogId)}: {shown.message}</span>)
            : <span>{hostLabel}{chosenPoint ? ` · ${snapPointLabel(chosenPoint)}` : ''}</span>}
    </div>
    {shown?.preview?.warning && <small className="cfg-warning-text">Dopo l’aggancio, sposta o ruota l’assieme per farlo rientrare nel vano.</small>}
    {spacings.length > 0 && <div className="cfg-pair-suggestion"><small>Il fianco non ha ancora il gemello: crea la coppia alla campata di questo componente.</small>
      {spacings.map((option) => <button key={option.distance} className="cfg-button" onClick={() => setMirrorPairDistance(store, host.id, option.distance)}>Crea coppia · campata {formatCm(option.distance)} cm</button>)}</div>}
    {!choosingPoint && fits.length === 0 && <small className="cfg-warning-text">Nessun componente del catalogo va su questo punto.</small>}
    <details className="cfg-point-list" open><summary>{choosingPoint ? `Punti di aggancio (${free} liberi su ${points.length})` : `Componenti ammessi (${fits.filter((entry) => entry.status === 'fits').length} entrano su ${fits.length})`}</summary>
      <ListSearch label={choosingPoint ? 'Cerca un punto' : 'Cerca un componente'} value={query} onChange={setQuery} onCancel={() => setAttachment(null)} empty={!(choosingPoint ? shownPoints : shownFits).length} /><div>
      {choosingPoint ? shownPoints.map(({ entry, number }) => <button key={entry.point.id} disabled={entry.status !== 'free'} title={entry.message} data-status={entry.status}
        onMouseEnter={() => setAttachment({ ...interaction, hoveredPointId: entry.point.id, error: undefined })} onMouseLeave={() => setAttachment({ ...interaction, hoveredPointId: undefined })}
        onFocus={() => setAttachment({ ...interaction, hoveredPointId: entry.point.id, error: undefined })} onClick={() => chooseHostPoint(store, entry.point.id)}>
        <span>{number + 1}</span>{snapPointLabel(entry.point)}{entry.heightMm !== null && <small className="cfg-point-height">h {entry.heightMm} mm</small>}<em className="cfg-point-status">{entry.status === 'free' ? `${entry.products.length} comp.` : STATUS_LABELS[entry.status]}</em></button>)
        : shownFits.map((entry) => <button key={entry.catalogId} disabled={entry.status !== 'fits'} title={entry.message} data-status={entry.status} aria-pressed={interaction.productId === entry.catalogId}
          onMouseEnter={() => setAttachment({ ...interaction, hoveredProductId: entry.catalogId })} onMouseLeave={() => setAttachment({ ...interaction, hoveredProductId: undefined })}
          onFocus={() => setAttachment({ ...interaction, hoveredProductId: entry.catalogId })} onClick={() => chooseAddProduct(store, entry.catalogId)}>
          <Icon name="cube" size={15} />{labelOf(entry.catalogId)}<em className="cfg-point-status">{entry.message}</em></button>)}
    </div></details>
    {!choosingPoint && <button className="cfg-button cfg-primary cfg-confirm-attachment" disabled={!ready} onClick={() => confirmAddOnPoint(store)}>Aggiungi e aggancia</button>}
    <div className="cfg-attachment-footer"><button className="cfg-button cfg-quiet" disabled={choosingPoint} onClick={() => backAttachment(store)}><Icon name="back" size={16} />Indietro</button><span>Orbita la vista per vedere gli altri punti <kbd>Esc</kbd> per uscire</span></div>
  </div>
}
