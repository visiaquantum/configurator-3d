import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Configurator3D,
  buildCatalogFromIndex,
  catalogRevisionPointerUrl,
  chooseAttachmentTarget,
  compatibleCatalogIds,
  isPrimitiveShapeId,
  PRIMITIVE_MENU_KEYS,
  loadCatalogRevision,
  parseProject,
  parseScenePlan,
  parseShapeRecipe,
  productCompatibility,
  runScenePlan,
  sceneBrief,
  searchMatcher,
  selectOperation,
  selectSelectionIds,
  serializeProject,
  shapeCatalogItem,
  ProjectParseError,
  useConfiguratorStore,
  useConfiguratorStoreApi,
  Icon,
  Inspector,
  OperationPanel,
  themeStyles,
} from './lib'
import type {
  AssemblyManifest,
  BuiltCatalog,
  CatalogEnclosure,
  CatalogItem,
  ConfiguratorHandle,
  ConfiguratorTheme,
  IconName,
  Operation,
  ProjectData,
  ProjectIssue,
  ProjectMetadata,
  SceneAction,
  ScenePlan,
  ScenePlanResult,
  ShapeRecipe,
} from './lib'

/**
 * Test application around the configurator. It knows no product: the
 * catalogue, its rules and the vehicles come from the published revision the
 * backend serves (`current.json` → index of the GLB folder + manifest), so a
 * new product is a GLB and a manifest entry, never a code change.
 */
const CATALOG_URL = '/catalog/current.json'

/**
 * Backend of the assistant: `POST { messages, context }` → `{ reply, actions?,
 * recipe? }`. `actions` are the steps of a scene plan, which the page runs
 * with the editor's commands; the recipe is an object the language model
 * made of primitives. The API key lives there, never in the page.
 */
const ASSISTANT_URL = '/api/generate'
/** The backend's limits, applied before sending. */
const ASSISTANT_LIMITS = { text: 2000, turns: 30, files: 4, bytes: 3_000_000 }
const ASSISTANT_ACCEPT = 'application/pdf,image/png,image/jpeg,image/webp,image/gif,text/*,.txt,.md,.csv,.json'
const ASSISTANT_SUGGESTIONS = ['Monta due fianchi a sinistra e riempili di cassetti', 'Estintore a polvere da 6 kg', 'Tanica blu da 20 litri']
const ASSISTANT_SHORTCUT = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'

/**
 * The AI features (assistant, ⌘K, «Chiedi all’assistente») can be turned off
 * twice: for the whole deployment with `AI_ENABLED=false` (`vite.config.ts`:
 * no switch, the endpoint answers 404), or by the user with the «IA» switch
 * in the header, kept in this browser. Objects already generated stay usable.
 */
const AI_AVAILABLE = typeof __AI_ENABLED__ === 'undefined' || __AI_ENABLED__ !== false
const AI_STORAGE_KEY = 'configurator-3d:ai'

function initialAi(): boolean {
  if (!AI_AVAILABLE) return false
  try { return window.localStorage.getItem(AI_STORAGE_KEY) !== 'off' } catch { return true }
}

const PROJECT_METADATA: ProjectMetadata = { name: 'Nuovo allestimento' }

const THEME_STORAGE_KEY = 'configurator-3d:theme'

function initialTheme(): ConfiguratorTheme {
  if (typeof window === 'undefined') return 'light'
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch { /* The switch also works when browser storage is unavailable. */ }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

interface LoadedCatalog {
  revision: string
  built: BuiltCatalog
  manifest: AssemblyManifest
}

type CatalogState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; catalog: LoadedCatalog }

async function fetchCatalog(pointerUrl: string, signal?: AbortSignal): Promise<LoadedCatalog> {
  const { index, manifest } = await loadCatalogRevision(pointerUrl, { signal })
  return { revision: index.revision, built: buildCatalogFromIndex(index, manifest), manifest }
}

/** The sidebar tab of each guided operation. */
const OPERATION_TABS: Record<Operation, { icon: IconName; label: string }> = {
  attach: { icon: 'link', label: 'Aggancio' },
  anchor: { icon: 'link', label: 'Ancoraggio' },
  add: { icon: 'plus', label: 'Aggiungi' },
  series: { icon: 'series', label: 'Serie' },
}

type Status = { ok: boolean; msg: string; issues?: ProjectIssue[]; retry?: () => void }

export default function App() {
  const [theme, setTheme] = useState<ConfiguratorTheme>(initialTheme)
  useEffect(() => {
    try { window.localStorage.setItem(THEME_STORAGE_KEY, theme) } catch { /* Keep the current session usable without storage. */ }
  }, [theme])
  const [catalogState, setCatalogState] = useState<CatalogState>({ status: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    fetchCatalog(CATALOG_URL, controller.signal)
      .then((catalog) => setCatalogState({ status: 'ready', catalog }))
      .catch((error: Error) => { if (!controller.signal.aborted) setCatalogState({ status: 'error', message: error.message }) })
    return () => controller.abort()
  }, [])

  return (
    <div className="app-shell" data-theme={theme}>
      <style>{themeStyles}</style>
      {catalogState.status === 'ready'
        ? <Workspace catalog={catalogState.catalog} theme={theme} setTheme={setTheme}
          onCatalog={(catalog) => setCatalogState({ status: 'ready', catalog })} />
        : <main className="app-workspace app-catalog-state" role="status">
          {catalogState.status === 'loading'
            ? <><Icon name="cube" size={22} /><strong>Caricamento del catalogo…</strong></>
            : <><Icon name="close" size={22} /><strong>Catalogo non disponibile</strong><span>{catalogState.message}</span></>}
        </main>}
    </div>
  )
}

function Workspace({ catalog, theme, setTheme, onCatalog }: {
  catalog: LoadedCatalog
  theme: ConfiguratorTheme
  setTheme: (theme: ConfiguratorTheme) => void
  onCatalog: (catalog: LoadedCatalog) => void
}) {
  const { built, manifest, revision } = catalog
  const items = built.items
  const vehicles = built.enclosures
  const storeApi = useConfiguratorStoreApi()
  const cfg = useRef<ConfiguratorHandle>(null)
  const [savedJson, setSavedJson] = useState('')
  const [status, setStatus] = useState<Status | null>(null)
  const [catalogQuery, setCatalogQuery] = useState('')
  const [compatibleOnly, setCompatibleOnly] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const projectCount = useRef(0)
  const selectedId = useConfiguratorStore((s) => s.selectedId)
  const selectionCount = useConfiguratorStore((s) => selectSelectionIds(s).length)
  const attachment = useConfiguratorStore((s) => s.attachment)
  const seriesOpen = useConfiguratorStore((s) => !!s.seriesDraft)
  const operation = useConfiguratorStore(selectOperation)
  const project = useConfiguratorStore((s) => s.project)
  const selected = project?.items.find((item) => item.id === selectedId)
  // Objects generated in this session or saved in the open project: the
  // configurator keeps them beside the catalogue it was given.
  const knownProducts = useConfiguratorStore((s) => s.catalog)
  const shapes = useMemo(() => Object.values(knownProducts).filter((item) => item.shape), [knownProducts])
  // Boxes and spheres made with ⌘A over the scene are listed apart from the assistant's objects.
  const generated = useMemo(() => shapes.filter((item) => !isPrimitiveShapeId(item.id)), [shapes])
  const primitives = useMemo(() => shapes.filter((item) => isPrimitiveShapeId(item.id)), [shapes])
  const byId = useMemo(() => new Map([...items, ...shapes].map((item) => [item.id, item])), [items, shapes])
  const [initialVehicle] = useState(() => vehicles[0])
  // Props the configurator resets on: stable for the life of this revision.
  const enclosure = useMemo(() => initialVehicle?.enclosure ?? { glbUrl: '' }, [initialVehicle])
  const vehicle = vehicles.find((entry) => entry.id === project?.catalog?.enclosureId) ??
    vehicles.find((entry) => entry.enclosure.glbUrl === project?.enclosure.glbUrl) ?? initialVehicle

  // The sidebar follows the work on the scene, which stays clear: the guide
  // of the operation in progress, else the selection's panel. The catalogue
  // stays one click away; a new selection or step brings the panel back.
  const [catalogOnTop, setCatalogOnTop] = useState(false)
  const contextPanel = useRef<HTMLDivElement>(null)
  useEffect(() => storeApi.subscribe((state, previous) => {
    const step = (value: typeof state) => value.attachment?.stage ?? (value.seriesDraft ? 'series' : null)
    if (state.selectedId !== previous.selectedId || (selectOperation(state) && step(state) !== step(previous))) setCatalogOnTop(false)
  }), [storeApi])
  // Another part or step opens at the top of its panel.
  // After the render that shows the panel: a hidden one does not scroll.
  const stage = attachment?.stage
  useLayoutEffect(() => { contextPanel.current?.scrollTo({ top: 0 }) }, [selectedId, operation, stage])
  // An operation owns the selection until it is confirmed or cancelled.
  const canInspect = !!selected && !attachment && !seriesOpen

  const [aiOn, setAiOn] = useState(initialAi)
  useEffect(() => {
    if (!AI_AVAILABLE) return
    try { window.localStorage.setItem(AI_STORAGE_KEY, aiOn ? 'on' : 'off') } catch { /* The switch also works when browser storage is unavailable. */ }
  }, [aiOn])
  // The assistant opens like a spotlight, from anywhere in the page.
  const [assistantOpen, setAssistantOpen] = useState(false)
  useEffect(() => {
    // Off: ⌘K is the browser's again, and the conversation is dropped with the assistant.
    if (!aiOn) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      setAssistantOpen((open) => !open)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [aiOn])
  const hasContext = !!operation || canInspect
  const inContext = hasContext && !catalogOnTop

  const compatible = useMemo(() => new Set(selected ? compatibleCatalogIds(manifest, selected.catalogId) : []), [manifest, selected])
  const newProject = useCallback((next: CatalogEnclosure | undefined = vehicle): ProjectData => {
    projectCount.current += 1
    return {
      id: `allestimento-${Date.now().toString(36)}-${projectCount.current}`,
      version: 1,
      enclosure: next?.enclosure ?? enclosure,
      items: [],
      connections: [],
      metadata: { ...PROJECT_METADATA, vehicle: next?.label },
      catalog: { revision, ...(next ? { enclosureId: next.id } : {}) },
    }
  }, [enclosure, revision, vehicle])

  // A project opened with another revision waits for that catalogue to reach
  // the configurator: child effects run first, so it is in place here.
  const pendingProject = useRef<ProjectData | null>(null)
  useEffect(() => {
    if (!pendingProject.current) return
    storeApi.getState().setProject(pendingProject.current)
    pendingProject.current = null
  }, [revision, storeApi])
  // Every project of this workspace names the revision its ids belong to.
  useEffect(() => {
    const current = storeApi.getState().project
    if (current && current.catalog?.revision !== revision) storeApi.getState().setProject({ ...current, catalog: { revision, ...(vehicle ? { enclosureId: vehicle.id } : {}) } })
  }, [project, revision, storeApi, vehicle])

  const handleExportJson = () => {
    const current = cfg.current?.getProject()
    if (!current) return
    const url = URL.createObjectURL(new Blob([serializeProject(current)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${current.id || 'progetto'}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  // Swapping the van keeps the parts where they are; the validation flags what no longer fits.
  const handleVehicle = (id: string) => {
    const current = cfg.current?.getProject()
    const next = vehicles.find((candidate) => candidate.id === id)
    if (current && next) cfg.current?.setProject({ ...current, enclosure: next.enclosure, catalog: { revision, enclosureId: next.id }, metadata: { ...current.metadata, vehicle: next.label } })
  }

  const handleNewProject = () => {
    cfg.current?.setProject(newProject())
    setSavedJson('')
    setStatus(null)
  }

  /**
   * A project opens with the revision it was composed with: its product,
   * point and connector ids mean what they meant then. A missing revision is
   * reported and the user decides; nothing is replaced silently.
   */
  const openProject = async (text: string, force = false) => {
    try {
      const parsed = parseProject(text)
      const wanted = parsed.project.catalog?.revision
      let target = catalog
      if (wanted && wanted !== revision && !force) {
        try {
          target = await fetchCatalog(catalogRevisionPointerUrl(new URL(CATALOG_URL, location.href).href, wanted))
        } catch {
          setStatus({ ok: false, msg: `Il progetto usa la revisione del catalogo ${wanted}, non più disponibile. Non è stato aperto: i suoi prodotti potrebbero non corrispondere a quelli attuali.`, retry: () => void openProject(text, true) })
          return
        }
      }
      const { project: loaded, warnings } = parseProject(text, { catalog: target.built.items, catalogRevision: target.revision })
      const next = { ...loaded, catalog: { ...loaded.catalog, revision: target.revision } }
      if (target !== catalog) {
        pendingProject.current = next
        onCatalog(target)
      } else storeApi.getState().setProject(next)
      setStatus({
        ok: true,
        msg: `Aperto «${loaded.metadata?.name ?? loaded.id}» con ${loaded.items.length} componenti · catalogo ${target.revision}${target !== catalog ? ' (revisione del progetto)' : ''}${warnings.length ? ` · ${warnings.length} avvisi` : ''}`,
        issues: warnings,
      })
    } catch (error) {
      setStatus(error instanceof ProjectParseError ? { ok: false, msg: error.message, issues: error.issues } : { ok: false, msg: (error as Error).message })
    }
  }

  const query = catalogQuery.trim()
  const found = searchMatcher(query)
  const matches = items.filter((product) =>
    found([product.id, product.code, product.label, product.description, product.category].join(' ')) &&
    (!compatibleOnly || !selected || compatible.has(product.id)))
  const selectedLabel = selected ? byId.get(selected.catalogId)?.label ?? selected.catalogId : ''
  const catalogErrors = built.issues.filter((issue) => issue.level === 'error')

  return (
    <>
      <header className="app-header">
        <div className="app-brand"><span className="app-brand-icon"><Icon name="cube" size={22} /></span><div><strong>Syncro</strong><small>Configuratore di allestimenti · 3D</small></div></div>
        <div className="app-project-name"><span className="app-status-dot" />{project?.metadata?.name ?? 'Allestimento'}<span className="app-header-count">{project?.items.length ?? 0} {(project?.items.length ?? 0) === 1 ? 'componente' : 'componenti'}</span></div>
        <div className="app-header-actions">
          <div className="app-theme-switch" role="group" aria-label="Tema interfaccia">
            <button aria-label="Tema chiaro" aria-pressed={theme === 'light'} onClick={() => setTheme('light')} title="Tema chiaro"><Icon name="sun" size={15} /><span>Chiaro</span></button>
            <button aria-label="Tema scuro" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')} title="Tema scuro"><Icon name="moon" size={15} /><span>Scuro</span></button>
          </div>
          {AI_AVAILABLE && <button className="app-ai-switch" role="switch" aria-checked={aiOn} aria-label="Funzionalità IA" onClick={() => { setAiOn(!aiOn); setAssistantOpen(false) }}
            title={aiOn ? 'Disattiva le funzionalità IA: assistente e generazione di oggetti' : 'Attiva le funzionalità IA'}><span className="app-ai-switch-track" aria-hidden="true" /><span>IA</span></button>}
          {aiOn && <button aria-label="Assistente IA" aria-keyshortcuts="Meta+K Control+K" onClick={() => setAssistantOpen(true)}><Icon name="search" size={16} /><span>Assistente IA</span><kbd>{ASSISTANT_SHORTCUT}</kbd></button>}
          <button aria-label="Apri progetto" onClick={() => fileRef.current?.click()}><Icon name="folder" size={16} /><span>Apri progetto</span></button><button className="app-primary-action" aria-label="Nuovo progetto" onClick={handleNewProject}><Icon name="plus" size={16} /><span>Nuovo progetto</span></button>
        </div>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden aria-label="File progetto" onChange={(event) => { const file = event.target.files?.[0]; if (file) void file.text().then((text) => openProject(text)); event.target.value = '' }} />
      </header>
      <main className="app-workspace">
        <div className="app-viewport">
          <div className="app-viewport-heading"><span><Icon name="cube" size={15} />Area di progettazione</span>
            <select className="app-vehicle-select" aria-label="Veicolo" value={vehicle?.id ?? ''} onChange={(event) => handleVehicle(event.target.value)}>{vehicles.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select>
          </div>
          <div className="app-canvas"><Configurator3D ref={cfg} theme={theme} enclosure={enclosure} projectId="allestimento" metadata={PROJECT_METADATA} catalog={items} assemblyManifest={manifest} environmentUrl="/hdr/empty_warehouse_01_4k.hdr" showInspector={false} showOperationPanel={false} onSave={(value) => setSavedJson(serializeProject(value))} /></div>
        </div>
        <aside className="app-sidebar">
          <div className="app-sidebar-tabs" role="tablist" aria-label="Pannello laterale">
            <button role="tab" id="app-tab-catalog" aria-controls="app-panel-catalog" aria-selected={!inContext} onClick={() => setCatalogOnTop(true)}><Icon name="layers" size={15} />Catalogo<span>{items.length}</span></button>
            <button role="tab" id="app-tab-context" aria-controls="app-panel-context" aria-selected={inContext} disabled={!hasContext} onClick={() => setCatalogOnTop(false)}
              title={hasContext ? undefined : 'Seleziona un componente nella scena'}>
              {operation
                ? <><Icon name={OPERATION_TABS[operation].icon} size={15} />{OPERATION_TABS[operation].label}</>
                : <><Icon name="cube" size={15} />{selectionCount > 1 ? 'Selezione' : 'Componente'}{selectionCount > 1 && <span>{selectionCount}</span>}</>}</button>
          </div>
          <div ref={contextPanel} className="app-sidebar-panel" role="tabpanel" id="app-panel-context" aria-labelledby="app-tab-context" hidden={!inContext}>
            {operation ? <OperationPanel variant="embedded" theme={theme} /> : canInspect && <Inspector variant="embedded" theme={theme} />}
          </div>
          <div className="app-sidebar-panel" role="tabpanel" id="app-panel-catalog" aria-labelledby="app-tab-catalog" hidden={inContext}>
          {/* Always in view: the list scrolls under it. */}
          <div className="app-catalog-search">
            <label className="app-search"><Icon name="search" size={17} />
              <input aria-label="Cerca componenti" value={catalogQuery} onChange={(event) => setCatalogQuery(event.target.value)} placeholder="Codice, nome o descrizione…" autoComplete="off" spellCheck={false}
                onKeyDown={(event) => { if (event.key === 'Escape' && catalogQuery) { event.stopPropagation(); setCatalogQuery('') } }} />
              {catalogQuery && <button type="button" aria-label="Svuota la ricerca" title="Svuota la ricerca" onClick={() => setCatalogQuery('')}><Icon name="close" size={14} /></button>}
            </label>
            {(query || (compatibleOnly && selected)) && <small role="status">{matches.length} di {items.length} componenti</small>}
          </div>
          <p className="app-sidebar-intro">Seleziona un componente per aggiungerlo al progetto. Catalogo <code>{revision}</code>.</p>
          {built.issues.length > 0 && <details className="app-catalog-issues"><summary>{catalogErrors.length ? `${catalogErrors.length} prodotti esclusi dal catalogo` : `${built.issues.length} avvisi del catalogo`}</summary><ul>{built.issues.map((issue, index) => <li key={index} className={issue.level}>{issue.message}</li>)}</ul></details>}
          {selected && <label className="app-compatible-filter"><input type="checkbox" checked={compatibleOnly} onChange={(event) => setCompatibleOnly(event.target.checked)} />Solo compatibili con {selectedLabel}</label>}
          {(aiOn || generated.length > 0) && <details open className="app-category">
            <summary>Generati con IA<span>{generated.length}</span></summary>
            {aiOn && <button className="app-assistant-open" onClick={() => setAssistantOpen(true)}><Icon name="search" size={14} />Chiedi all’assistente<kbd>{ASSISTANT_SHORTCUT}</kbd></button>}
            <div className="app-product-list">
              {generated.filter((product) => found([product.label, product.description].join(' '))).map((product) =>
                <ProductCard key={product.id} product={product} disabled={!!attachment} onAdd={() => cfg.current?.addItem(product)} compatibility={null} />)}
            </div>
          </details>}
          {primitives.length > 0 && <details open className="app-category">
            <summary>Forme semplici<span>{primitives.length}</span></summary>
            <small className="app-category-hint">{PRIMITIVE_MENU_KEYS} sulla scena per creare un cubo o una sfera.</small>
            <div className="app-product-list">
              {primitives.filter((product) => found(product.label)).map((product) =>
                <ProductCard key={product.id} product={product} disabled={!!attachment} onAdd={() => cfg.current?.addItem(product)} compatibility={null} />)}
            </div>
          </details>}
          <div className="app-catalog">
            {built.categories.map((category) => {
              const group = matches.filter((product) => (product.category ?? '') === category)
              if (!group.length) return null
              return <details key={category} open className="app-category"><summary>{category || 'Altro'}<span>{group.length}</span></summary><div className="app-product-list">
                {group.map((product) => <ProductCard key={product.id} product={product} disabled={!!attachment} onAdd={() => cfg.current?.addItem(product)}
                  compatibility={selected ? productCompatibility(manifest, selected.catalogId, product.id) : null} />)}
              </div></details>
            })}
            {!matches.length && <div className="app-no-results"><Icon name="search" size={25} /><strong>Nessun componente trovato</strong><span>Prova un altro codice o disattiva il filtro.</span></div>}
          </div>
          {!!project?.items.length && <section className="app-scene-list"><div className="app-section-heading"><Icon name="layers" size={15} />Nella scena<span>{project.items.length}</span></div>{project.items.map((item, index) => <button key={item.id} className={selectedId === item.id ? 'selected' : ''} disabled={!!attachment && attachment.stage !== 'target'} onClick={() => { if (attachment?.stage === 'target') chooseAttachmentTarget(storeApi, item.id); else { setCatalogOnTop(false); cfg.current?.selectItem(item.id) } }}><span>{String(index + 1).padStart(2, '0')}</span>{byId.get(item.catalogId)?.label ?? item.catalogId}<Icon name="focus" size={13} /></button>)}</section>}
          <div className="app-sidebar-footer"><span className="app-tip-icon"><Icon name="link" size={16} /></span><div><strong>Unisci i componenti</strong><span>Tasto destro su un pezzo → Aggancia, oppure «Aggancia nella scena» nella scheda Componente.</span></div></div>
          </div>
          <div className="app-sidebar-end">
          {status && <div className={`app-import-status ${status.ok ? '' : 'error'}`} role="status"><p>{status.msg}</p>
            {status.retry && <button onClick={status.retry}>Apri con la revisione corrente</button>}
            {!!status.issues?.length && <ul>{status.issues.map((issue, index) => <li key={index}>{issue.path}: {issue.message}</li>)}</ul>}
          </div>}
          <details className="app-project-tools"><summary>Strumenti progetto</summary><div><button onClick={handleExportJson}><Icon name="download" size={14} />Scarica JSON</button></div>{savedJson && <details><summary>Dati dell’ultimo salvataggio</summary><pre>{savedJson}</pre></details>}</details>
          </div>
        </aside>
      </main>
      {aiOn && <Assistant open={assistantOpen} onClose={() => setAssistantOpen(false)} canAdd={!attachment} onAdd={(product) => cfg.current?.addItem(product)} />}
      <footer className="app-status-bar"><span><span>Trascina · Sposta</span><span>Rotellina · Zoom</span><span>Tasto destro · Aggancia</span><span>{PRIMITIVE_MENU_KEYS} · Cubo o sfera</span></span><span>Scala reale · Coordinate in metri</span></footer>
    </>
  )
}

const INCOMPATIBILITY_LABELS = {
  'not-in-manifest': 'Non descritto nel manifest',
  'no-connectors': 'Senza punti di aggancio',
  'incompatible-family': 'Famiglie di aggancio non compatibili',
} as const

function ProductCard({ product, disabled, onAdd, compatibility }: {
  product: CatalogItem
  disabled: boolean
  onAdd: () => void
  compatibility: ReturnType<typeof productCompatibility> | null
}) {
  const [failed, setFailed] = useState(false)
  return <div className="app-product-entry">
    <button className="app-product-card" disabled={disabled} aria-label={`Aggiungi ${product.label}`} onClick={onAdd} title={product.description}>
      <span className="app-product-graphic">{product.previewUrl && !failed
        ? <img src={product.previewUrl} alt="" width={68} height={62} loading="lazy" onError={() => setFailed(true)} />
        : <Icon name="cube" size={24} />}</span>
      <span className="app-product-info"><strong>{product.label}</strong>
        <small>{product.code ?? 'Fuori catalogo'} · {product.size?.map((value) => Math.round(value * (product.scale ?? 1) * 1000)).join(' × ')} mm</small>
        {compatibility && (compatibility.compatible
          ? <span className="app-compatible-badge">Compatibile</span>
          : <span className="app-incompatible-note">{INCOMPATIBILITY_LABELS[compatibility.reason!]}</span>)}
      </span>
      <span className="app-add-icon"><Icon name="plus" size={16} /></span>
    </button>
    {(product.description || product.instructions?.length) && <details className="app-product-details"><summary>Dettagli e montaggio</summary>
      {product.description && <p>{product.description}</p>}
      {!!product.instructions?.length && <ol>{product.instructions.map((step, index) => <li key={index}>{step}</li>)}</ol>}
    </details>}
  </div>
}

interface AssistantFile { name: string; type: string; size: number; /** Base64. */ data: string }
type AssistantTurn =
  | { role: 'user'; text: string; files: AssistantFile[] }
  | {
    role: 'assistant'; text: string; recipe?: ShapeRecipe; failed?: boolean
    /** The steps the model asked for, and how running them went. */
    actions?: ScenePlan; run?: 'running' | ScenePlanResult
    /** The project the run left: while it is still the current one, one undo takes the run back. */
    after?: ProjectData | null; undone?: boolean
  }

const STEP_LABELS: Record<SceneAction['op'], string> = {
  add: 'Aggiungi', anchor: 'Ancora al veicolo', mirror: 'Crea il gemello speculare', fill: 'Riempi', hang: 'Appendi',
  attach: 'Aggancia', rotate: 'Ruota', cut: 'Taglia sul passaruota', remove: 'Rimuovi',
}

/** What running a plan gave, as the model reads it in the next turn. */
function planOutcome(turn: Extract<AssistantTurn, { role: 'assistant' }>): string | undefined {
  if (!turn.actions) return undefined
  if (!turn.run || turn.run === 'running') return 'Not run.'
  const { steps, refs, issues } = turn.run
  return [
    ...steps.map((step, index) => `${index + 1}. ${step.action.op}: ${step.status === 'done' ? 'done' : step.status === 'failed' ? 'FAILED' : 'not run'} - ${step.message}${step.itemIds.length ? ` [items: ${step.itemIds.join(', ')}]` : ''}`),
    ...(Object.keys(refs).length ? [`Names: ${Object.entries(refs).map(([name, id]) => `${name} = ${id}`).join(', ')}`] : []),
    issues.length ? `Validation errors now: ${issues.join(' | ')}` : 'No validation errors.',
    ...(turn.undone ? ['The user then undid all of these steps.'] : []),
  ].join('\n').slice(0, 6000)
}

const isAssistantDocument = (file: File) => file.type === 'application/pdf' || /^image\/(png|jpeg|webp|gif)$/.test(file.type) ||
  file.type.startsWith('text/') || file.type === 'application/json' || /\.(txt|md|csv|json)$/i.test(file.name)

const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''))
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(file)
})

const fileSize = (bytes: number) => bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} kB` : `${+(bytes / 1_000_000).toFixed(1)} MB`

/**
 * The assistant, as a spotlight over the page (⌘K / Ctrl K): a conversation
 * with the language model behind `ASSISTANT_URL`, which is sent the state of
 * the configurator and answers in words, with the steps that compose the
 * scene and, when asked for an object, with a recipe of primitives. The steps
 * are validated and run here with the editor's commands, as one undo entry;
 * their outcome is shown and goes back to the model with the next message. A
 * recipe is validated before it can reach the scene, and the project saves
 * it, so the object reopens without the backend. Documents (PDF, images,
 * text) go along as reference. The conversation lasts until the page is
 * reloaded or it is reset.
 */
function Assistant({ open, onClose, canAdd, onAdd }: {
  open: boolean
  onClose: () => void
  canAdd: boolean
  onAdd: (product: CatalogItem) => void
}) {
  const [turns, setTurns] = useState<AssistantTurn[]>([])
  const [text, setText] = useState('')
  const [files, setFiles] = useState<AssistantFile[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const storeApi = useConfiguratorStoreApi()
  const project = useConfiguratorStore((state) => state.project)
  const input = useRef<HTMLTextAreaElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) input.current?.focus() }, [open])
  useEffect(() => { thread.current?.scrollTo({ top: thread.current.scrollHeight }) }, [turns, busy, open])

  const attach = async (list: File[]) => {
    const accepted: AssistantFile[] = []
    const problems: string[] = []
    let bytes = [...turns.flatMap((turn) => turn.role === 'user' ? turn.files : []), ...files].reduce((sum, file) => sum + file.size, 0)
    for (const file of list) {
      if (!isAssistantDocument(file)) problems.push(`«${file.name}»: formato non supportato`)
      else if (files.length + accepted.length >= ASSISTANT_LIMITS.files) problems.push(`«${file.name}»: al massimo ${ASSISTANT_LIMITS.files} documenti per messaggio`)
      else if (bytes + file.size > ASSISTANT_LIMITS.bytes) problems.push(`«${file.name}»: oltre i ${fileSize(ASSISTANT_LIMITS.bytes)} complessivi della conversazione`)
      else {
        bytes += file.size
        accepted.push({ name: file.name, type: file.type, size: file.size, data: await readBase64(file) })
      }
    }
    setFiles((current) => [...current, ...accepted])
    setNotice(problems.join(' · ') || null)
  }

  type Reply = Extract<AssistantTurn, { role: 'assistant' }>
  const patchTurn = (at: number, patch: Partial<Reply>) => setTurns((current) => current.map((turn, index) => index === at && turn.role === 'assistant' ? { ...turn, ...patch } : turn))

  /** Run the steps of turn `at` in the scene and record how it went. */
  const execute = async (at: number, plan: ScenePlan, recipe?: ShapeRecipe) => {
    patchTurn(at, { run: 'running' })
    const run = await runScenePlan(storeApi, plan, { products: recipe ? [shapeCatalogItem(recipe)] : [] })
    patchTurn(at, { run, after: run.changed ? storeApi.getState().project : null, undone: false })
  }

  const send = async (message = text.trim()) => {
    if (busy || (!message && !files.length)) return
    const history: AssistantTurn[] = [...turns, { role: 'user', text: message, files }]
    setTurns(history)
    setText('')
    setFiles([])
    setNotice(null)
    setBusy(true)
    try {
      // A failed turn was never the model's: it is not part of what it said.
      const messages = history.filter((turn) => turn.role === 'user' || !turn.failed).slice(-ASSISTANT_LIMITS.turns).map((turn) => turn.role === 'user'
        ? { role: turn.role, text: turn.text, ...(turn.files.length ? { files: turn.files.map(({ name, type, data }) => ({ name, type, data })) } : {}) }
        : { role: turn.role, text: turn.text, ...(turn.recipe ? { recipe: turn.recipe } : {}), ...(turn.actions ? { actions: turn.actions, outcome: planOutcome(turn) } : {}) })
      const response = await fetch(ASSISTANT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, context: sceneBrief(storeApi.getState()) }) })
      const body = await response.json().catch(() => null) as { reply?: unknown; recipe?: unknown; actions?: unknown; error?: string } | null
      if (!body) throw new Error('Assistente non disponibile.')
      if (!response.ok || typeof body.reply !== 'string') throw new Error(body.error ?? `Richiesta non riuscita (${response.status}).`)
      const recipe = body.recipe ? parseShapeRecipe(body.recipe) : undefined
      const actions = body.actions ? parseScenePlan(body.actions) : undefined
      setTurns([...history, { role: 'assistant', text: body.reply, ...(recipe ? { recipe } : {}), ...(actions ? { actions } : {}) }])
      // With an operation open in the scene the steps wait for the user.
      if (actions && !storeApi.getState().attachment && !storeApi.getState().seriesDraft) await execute(history.length, actions, recipe)
    } catch (cause) {
      setTurns([...history, { role: 'assistant', text: (cause as Error).message, failed: true }])
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null
  return <div className="app-assistant-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="app-assistant" role="dialog" aria-modal="true" aria-label="Assistente IA"
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}
      onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void attach([...event.dataTransfer.files]) }}>
      <form className="app-assistant-input" onSubmit={(event) => { event.preventDefault(); void send() }}>
        <Icon name="search" size={18} />
        <textarea ref={input} rows={1} aria-label="Messaggio per l’assistente" value={text} maxLength={ASSISTANT_LIMITS.text}
          placeholder={turns.length ? 'Chiedi una modifica o un altro passo…' : 'Descrivi cosa montare o un oggetto da creare…'}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }}
          onPaste={(event) => { const pasted = [...event.clipboardData.files]; if (pasted.length) { event.preventDefault(); void attach(pasted) } }} />
        <button type="button" aria-label="Allega documenti" title="Allega PDF, immagini o file di testo" onClick={() => picker.current?.click()}><Icon name="folder" size={16} /></button>
        <button type="submit" className="app-assistant-send" aria-label="Invia" title="Invia" disabled={busy || (!text.trim() && !files.length)}><Icon name="arrow" size={16} /></button>
        <input ref={picker} type="file" hidden multiple accept={ASSISTANT_ACCEPT} aria-label="Documenti da allegare"
          onChange={(event) => { void attach([...event.target.files ?? []]); event.target.value = '' }} />
      </form>
      {files.length > 0 && <ul className="app-assistant-files" aria-label="Documenti allegati">{files.map((file, index) => <li key={index}>{file.name}<small>{fileSize(file.size)}</small>
        <button type="button" aria-label={`Rimuovi ${file.name}`} onClick={() => setFiles(files.filter((_, at) => at !== index))}><Icon name="close" size={12} /></button></li>)}</ul>}
      {notice && <p className="app-assistant-notice" role="alert">{notice}</p>}
      {turns.length > 0 || busy
        ? <div ref={thread} className="app-assistant-thread" aria-live="polite">
          {turns.map((turn, index) => turn.role === 'user'
            ? <div key={index} className="app-assistant-turn user"><p>{turn.text}</p>{turn.files.length > 0 && <small>{turn.files.map((file) => file.name).join(' · ')}</small>}</div>
            : <div key={index} className={`app-assistant-turn${turn.failed ? ' error' : ''}`} role={turn.failed ? 'alert' : undefined}><p>{turn.text}</p>
              {turn.actions && <AssistantPlan actions={turn.actions} run={turn.run} undone={!!turn.undone} disabled={!canAdd || busy}
                canUndo={!!turn.after && turn.after === project && !busy} onShow={onClose}
                onRun={() => { setBusy(true); void execute(index, turn.actions!, turn.recipe).finally(() => setBusy(false)) }}
                onUndo={() => { storeApi.getState().undo(); patchTurn(index, { undone: true, after: null }) }} />}
              {turn.recipe && <AssistantShape recipe={turn.recipe} disabled={!canAdd} placed={placedByPlan(turn)} onAdd={(product) => { onAdd(product); onClose() }} />}</div>)}
          {busy && <div className="app-assistant-turn pending" role="status">L’assistente sta lavorando…</div>}
        </div>
        : <div className="app-assistant-suggestions"><span>Prova con</span>{ASSISTANT_SUGGESTIONS.map((suggestion) => <button key={suggestion} type="button" onClick={() => void send(suggestion)}>{suggestion}</button>)}</div>}
      <footer className="app-assistant-footer">
        <span><kbd>Invio</kbd> invia · <kbd>Maiusc Invio</kbd> a capo · <kbd>Esc</kbd> chiude · PDF, immagini e testo fino a {fileSize(ASSISTANT_LIMITS.bytes)}. Messaggi e documenti sono inviati al servizio IA.</span>
        {turns.length > 0 && <button type="button" disabled={busy} onClick={() => { setTurns([]); setFiles([]); setNotice(null); input.current?.focus() }}>Nuova conversazione</button>}
      </footer>
    </section>
  </div>
}

/** The steps of an assistant turn: what each did in the scene, what is left to check, and the way back. */
function AssistantPlan({ actions, run, undone, disabled, canUndo, onRun, onUndo, onShow }: {
  actions: ScenePlan
  run: 'running' | ScenePlanResult | undefined
  undone: boolean
  disabled: boolean
  canUndo: boolean
  onRun: () => void
  onUndo: () => void
  onShow: () => void
}) {
  const result = run && run !== 'running' ? run : null
  return <div className="app-assistant-plan">
    <ol>{actions.map((action, index) => {
      const step = result?.steps[index]
      return <li key={index} className={step?.status ?? 'waiting'}>
        <span aria-hidden="true">{step?.status === 'done' ? <Icon name="check" size={12} /> : step?.status === 'failed' ? <Icon name="close" size={12} /> : index + 1}</span>
        {step ? step.message : STEP_LABELS[action.op]}
      </li>
    })}</ol>
    {result && result.issues.length > 0 && !undone && <ul className="app-assistant-plan-issues" aria-label="Da verificare">{result.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
    <footer>
      <small>{run === 'running' ? 'In esecuzione nella scena…' : undone ? 'Annullato.' : !result ? 'Non ancora eseguito.'
        : result.completed ? (result.issues.length ? 'Eseguito, con errori di validazione da verificare.' : 'Eseguito: configurazione valida.') : 'Interrotto al passo non riuscito.'}</small>
      {!run && <button type="button" className="primary" disabled={disabled} title={disabled ? 'Concludi l’operazione in corso nella scena' : undefined} onClick={onRun}><Icon name="arrow" size={13} />Esegui nella scena</button>}
      {result && !undone && result.changed && <button type="button" disabled={!canUndo} title={canUndo ? undefined : 'La scena è cambiata dopo questi passi'} onClick={onUndo}><Icon name="undo" size={13} />Annulla</button>}
      {result && !undone && result.changed && <button type="button" className="primary" onClick={onShow}><Icon name="eye" size={13} />Mostra</button>}
    </footer>
  </div>
}

/** Whether the steps of the turn placed its own object (and were not undone). */
function placedByPlan(turn: Extract<AssistantTurn, { role: 'assistant' }>): boolean {
  const run = turn.run && turn.run !== 'running' ? turn.run : null
  return !!run && !turn.undone && run.steps.some((step) => step.status === 'done' && step.action.op === 'add' && step.action.product === turn.recipe?.id)
}

/** The object of an assistant turn: what it is, how big, and the way into the scene (another one, when the steps placed it). */
function AssistantShape({ recipe, disabled, placed, onAdd }: { recipe: ShapeRecipe; disabled: boolean; placed: boolean; onAdd: (product: CatalogItem) => void }) {
  const product = useMemo(() => shapeCatalogItem(recipe), [recipe])
  return <div className="app-assistant-shape">
    <span className="app-product-graphic"><Icon name="cube" size={22} /></span>
    <span className="app-product-info"><strong>{product.label}</strong>
      <small>{product.size?.map((value) => Math.round(value * 1000)).join(' × ')} mm · {recipe.parts.length} {recipe.parts.length === 1 ? 'forma' : 'forme'}</small></span>
    <button type="button" className={placed ? 'secondary' : undefined} disabled={disabled} title={disabled ? 'Concludi l’operazione in corso nella scena' : undefined} onClick={() => onAdd(product)}><Icon name="plus" size={14} />{placed ? 'Aggiungi un altro' : 'Aggiungi alla scena'}</button>
  </div>
}
