export type Vec3 = [number, number, number]
export type Euler = [number, number, number]

export interface Anchor {
  id: string
  position: Vec3
  normal?: Vec3
}

/** A door the "Apri" toggle animates: a hinge turn or a slide, in the node's own units. */
export type EnclosureDoor =
  | { kind: 'rotate'; axis: 'y' | 'z'; openAngle: number }
  | { kind: 'slide'; axis: 'x' | 'y' | 'z'; distance: number }

export interface EnclosureData {
  glbUrl: string
  /**
   * Inner cargo volume in metres, centred on X/Z, from the top of the floor
   * the model draws up to Y = `dimensions[1]` (base at Y = 0 when the model
   * draws no floor inside the footprint).
   */
  dimensions?: Vec3
  /** Snap anchors in metres; they take priority over the anchors found in the GLB. */
  anchors?: Anchor[]
  /** Uniform scale applied to the loaded GLB. Use when the model was exported
   * at a non-meter scale (e.g. 0.1× → scale: 10). Default 1. */
  scale?: number
  /**
   * A cargo floor drawn inside the model, in metres: a box of `size` centred
   * on X/Z at height `y`. Without `dimensions` or a `Body_interior` node it
   * also bounds the cargo area, from its top up to the top of the model.
   */
  floor?: { size: Vec3; y: number; color?: string }
  /** Doors the "Apri" toggle animates, keyed by GLB node name. */
  doors?: Record<string, EnclosureDoor>
}

/** Product-level override for which perforated faces become snap points. */
export interface AutoSnapGridOptions {
  /** Scan a single external face: the side of its dominant axis the vector points to. */
  normal?: Vec3
  /** Scan only the external faces whose outward normals are listed. Wins over `normal`. */
  normals?: Vec3[]
  /** `primary` scans only the two faces of the model's thinnest axis. Default: all six. */
  faces?: 'primary'
  /** Limit detection to mesh names containing one of these strings. */
  meshNameIncludes?: string[]
  minHoleSize?: number
  maxHoleSize?: number
  planeTolerance?: number
  vertexTolerance?: number
}

/**
 * Catalogue correction of the `mirror-pair` rule a GLB declares. The reference
 * point always comes from the model; a CAD export that can only name the rule
 * (`RULE_MIRRORPAIR_D…`) has no way to orient it.
 */
export interface MirrorPairOptions {
  /** Direction from this half to its twin, in the GLB's own frame. */
  axis?: Vec3
  /** Spacings offered, in metres. Replace the GLB's. */
  distances?: number[]
}

/** Repeat an authored GLB marker along a row of holes, in model units. */
export interface SnapRepeat {
  /** Stable prefix for the generated points: `<id>-1`, `<id>-2`, … */
  id: string
  snapId: string
  pitch: Vec3
  label?: string
}

export interface CatalogItem {
  id: string
  label: string
  glbUrl: string
  sideHoleSnaps?: boolean
  snapRepeats?: SnapRepeat[]
  size?: Vec3
  /** Uniform scale applied to the loaded GLB and to `size` for collider math.
   * Same purpose as EnclosureData.scale. Default 1. */
  scale?: number
  /**
   * Turn on hole detection (`auto-snap-grid`) for this product even though its
   * GLB declares no rule. Use when the CAD export can carry neither glTF
   * extras nor a `RULE_AUTOSNAPGRID` node. Default false.
   */
  autoSnapGrid?: boolean | AutoSnapGridOptions
  /**
   * Product-local snap points declared by the catalog. Use this for known
   * mechanical interfaces whose authoritative locations must not depend on
   * runtime geometry inference.
   */
  snapPoints?: ItemSnapPoint[]
  /** Corrects the GLB's `mirror-pair` rule; ignored when the GLB declares none. */
  mirrorPair?: MirrorPairOptions
  /**
   * GLB marker kinds that `snapPoints` replace. Omitted: every kind declared
   * in `snapPoints` (the historical behaviour). A manifest-built item lists
   * only the kinds of its hole columns and asset corrections, so stable GLB
   * markers of the same family survive and only an equal id is replaced.
   */
  replaceSnapKinds?: string[]
  /**
   * Mating direction of GLB markers, by point id or kind (id wins), in the
   * GLB frame. Applied once, to GLB markers only: declared `snapPoints` carry
   * their own normal.
   */
  snapDirections?: Record<string, Vec3>
  /** Product code: the GLB file name without extension (`KDW40236`). */
  code?: string
  description?: string
  category?: string
  /** Mounting instructions shown to the user, one step per entry. */
  instructions?: string[]
  previewUrl?: string
  /** Content hash of the GLB this entry was built from. */
  assetHash?: string
  /**
   * Catalogue id of the product this one is a variant of: the same product in
   * another state (loaded, open, …), with its own GLB and size. See
   * `ProductAssemblyDefinition.variantOf`.
   */
  variantOf?: string
  /** Name of this variant among its product's (`Con bombolette`); on the base product, its own (`Vuoto`). */
  variantLabel?: string
  /**
   * The recipe this item's GLB was built from (`shapeCatalogItem`): an object
   * made of primitives, not a catalogue product. A project that places it
   * saves the recipe in `shapes`; it is in no manifest and joins nothing.
   */
  shape?: import('./io/shape').ShapeRecipe
}

/** The item rests on an enclosure anchor. */
export interface SnapToAnchorConstraint {
  type: 'snapToAnchor'
  /** Enclosure anchor id. */
  target: string
  /**
   * Which bottom corner of the item collider sits on the anchor (index 0-3:
   * -x-z, +x-z, -x+z, +x+z). Omitted = item center.
   */
  corner?: number
  /** Id of this item's snap point that sits on the anchor. Wins over `corner`. */
  point?: string
  /**
   * Distance from the anchor to that point, corner or centre, in metres in
   * the scene frame. Omitted: on the anchor. See `AnchorOffsetRule`.
   */
  offset?: Vec3
}

/**
 * Manifest rule of a product seated at a distance from the enclosure anchor
 * it is snapped to, instead of on it. Listing an axis makes that distance
 * adjustable; its value, in metres, is the one a new snap starts from. Scene
 * frame: `x` runs across the vehicle, `y` is the height above the anchor, `z`
 * runs along the vehicle.
 */
export interface AnchorOffsetRule {
  x?: number
  y?: number
  z?: number
}

/**
 * Manifest rule of a product that comes in facing pairs on its support (a
 * cross rail at the front of a side panel and one at the back). Once the
 * product hangs by `connector`, a mirrored twin can be created on the hole of
 * the support that faces the one in use: same height, opposite direction.
 */
export interface OppositeTwinRule {
  /** Id of this product's connector whose joint names the support and the hole in use. */
  connector: string
}

/**
 * A joint to another item's snap point in the legacy, connector-free form: a
 * pending joint in memory, or the compatibility view of a resolved one in
 * saved files (see assembly/graph.ts).
 */
export interface SnapToItemConstraint {
  type: 'snapToItem'
  /** The other item's id. */
  target: string
  /** This item's snap point. */
  point: string
  /** The other item's snap point that `point` is joined to. */
  targetPoint: string
}

/** Gestures leave the item (and its assembly) in place; commands keep this axis unchanged. */
export interface LockAxisConstraint {
  type: 'lockAxis'
  axis: 'x' | 'y' | 'z'
}

/** Reciprocal link between the two halves of a mirror pair. */
export interface MirrorPairConstraint {
  type: 'mirrorPair'
  /** The other half's item id. */
  target: string
  /** Distance (m) between the two rule reference points. */
  distance?: number
}

export type ItemConstraint = SnapToAnchorConstraint | SnapToItemConstraint | LockAxisConstraint | MirrorPairConstraint

/**
 * A snap point declared inside a product GLB (`SNAP_*` node or extras
 * `kind: "snap"`), in the item's local frame (origin = collider center).
 */
export interface ItemSnapPoint {
  /** Unique within the product. Bare `kind`, or `kind-N` when kind repeats. */
  id: string
  /** Optional human-readable name shown during visual attachment. */
  label?: string
  /** Mating family (`terra`, `frontale`, `laterale`, `foro`, ...). Decides
   * what this point may be joined to — see scene/mating.ts. */
  /** Vertical series of actual detected holes, shared by points that may slide between rows. */
  series?: string
  kind: string
  position: Vec3
  /** Outward normal of the face the point sits on, in the item's local frame. */
  normal?: Vec3
}

/** A simplified local-space collider used by the assembly validator. */
export interface ColliderBox {
  id: string
  center: Vec3
  size: Vec3
}

/**
 * A permitted void volume around a connector. Its centre is relative to that
 * connector's resolved snap point, not to the product origin.
 */
export interface ConnectorClearanceBox {
  id: string
  center: Vec3
  size: Vec3
}

/** A non-geometric part introduced by an assembly connection, e.g. fasteners. */
export interface BomComponent {
  code: string
  label: string
  quantity: number
}

/** Semantic connector declared by the external assembly manifest. */
export interface ConnectorDefinition {
  id: string
  snapId?: string
  snapKind?: string
  compatibleWith?: string[]
  capacity?: number
  /**
   * Maximum permitted collision along the insertion axis, in product units:
   * multiplied by `catalog.scale`, like colliders and clearance boxes.
   */
  insertionDepth?: number
  /** Insertion direction in this product's own frame; defaults to the snap point's normal. */
  insertionAxis?: Vec3
  /** Exact interpenetration areas permitted for a joint using this connector. */
  clearance?: ConnectorClearanceBox[]
  /** Max source/target snap distance once the joint is committed. Default 2 mm. */
  snapTolerance?: number
  /**
   * Parts added to the BOM for each joint this connector takes part in,
   * whichever end of the joint it is. Declare shared hardware on one side only.
   */
  bomComponents?: BomComponent[]
}

/**
 * A contact point declared by the manifest, in the GLB's own frame: metres
 * before `scale`, origin and axes of the CAD export. The catalogue builder
 * moves it into the collider frame.
 */
export interface ManifestSnapPoint {
  id: string
  label?: string
  kind: string
  position: Vec3
  /** Mating direction, GLB frame. */
  normal?: Vec3
}

/**
 * A column of equally spaced holes generated by the manifest (side panels).
 * Every length is in metres in the GLB frame, before `scale`.
 */
export interface HoleColumn {
  /** Stable prefix: holes are `<id>-1` … `<id>-N`, numbered from `first`. */
  id: string
  /** Mating family of every hole. */
  kind: string
  /** Shown as `<label> <n>`. Default: the id. */
  label?: string
  /** Centre of the first hole on the outer face of the sheet. */
  first: Vec3
  /** From one hole to the next: direction and pitch (e.g. `[0, 0.036, 0]`). */
  pitch: Vec3
  /** Number of holes. Default: every hole whose centre lies within the body along `pitch`. */
  count?: number
  /** Alternative to `count`: farthest centre, as a distance from `first` along `pitch`. */
  length?: number
  /** Mating direction of every hole (towards the part it receives). */
  normal: Vec3
  /**
   * The perforated sheet. Holes are moved `thickness` against `outward`, onto
   * the sheet's inner face, where the brackets of the hung parts bear.
   */
  sheet?: { outward: Vec3; thickness: number }
}

/**
 * Data written for one specific GLB file (by content hash) that a GLB
 * following the contract would not need: legacy exports with misplaced or
 * missing markers. Ignored, and reported, once the file changes.
 */
export interface AssetCorrection {
  /** SHA-256 of the GLB (hex, at least 12 characters) the correction was written for. */
  asset: string
  /** Why the file needs it; shown in the catalogue report. */
  reason: string
  /** Points that replace the GLB markers of their kinds. */
  points?: ManifestSnapPoint[]
  /** Further GLB marker kinds to drop. */
  replaceKinds?: string[]
  /** Export scale of a file not modelled in metres. */
  scale?: number
  /** Mating direction of GLB markers by id or kind, GLB frame. */
  directions?: Record<string, Vec3>
}

/** Who confirmed a mechanical rule, and when. Unconfirmed products are listed in the report. */
export interface ManifestReview {
  confirmed: boolean
  by?: string
  date?: string
  notes?: string
}

export interface ProductAssemblyDefinition {
  catalogId: string
  /** In a manifest file a variant may leave them out: it then has its base product's. */
  connectors: ConnectorDefinition[]
  /**
   * Catalogue id of the product this one is a variant of: the same product in
   * another state (loaded with what it carries, open, …), with its own GLB
   * and so its own size. A variant inherits what it does not declare from its
   * base (connectors, texts, points, hole columns, rules) and is quoted as
   * the base (`bom`); `colliders` and `assetCorrections` are never inherited,
   * they belong to one GLB. Its markers sit where the base's do, so an item
   * changes variant in place and keeps its joints (`setItemVariant`). The
   * base is not itself a variant. Resolved by `parseAssemblyManifest`.
   */
  variantOf?: string
  /** Name among the variants of the product (`Con bombolette`); on the base product, its own (`Vuoto`). */
  variantLabel?: string
  colliders?: ColliderBox[]
  bom?: { code?: string; label?: string }
  /** Product code, the GLB file name without extension. Default: the catalog id. */
  code?: string
  label?: string
  description?: string
  /** Catalogue group. Default: the GLB's folder. */
  category?: string
  instructions?: string[]
  /** Points the contract keeps out of the GLB (e.g. a rest on top), GLB frame. */
  points?: ManifestSnapPoint[]
  holeColumns?: HoleColumn[]
  sideHoleSnaps?: boolean
  snapRepeats?: SnapRepeat[]
  /** Orientation and spacings of the GLB's `mirror-pair` rule, GLB frame. */
  mirrorPair?: MirrorPairOptions
  /** Mirror-pair spacings (metres) a part spanning the pair fits. Omitted: any. */
  bays?: number[]
  /**
   * Ids of the base points this product is seated on the vehicle by. In the
   * guided attachment such a point is offered the enclosure's anchors, and a
   * drag released near an anchor snaps by these points only.
   */
  anchorPoints?: string[]
  /** Distance from an enclosure anchor this product may be seated at. Omitted: on the anchor. */
  anchorOffset?: AnchorOffsetRule
  /** The product can be doubled, mirrored, on the opposite face of the part it hangs on. */
  oppositeTwin?: OppositeTwinRule
  /** Mating direction of GLB markers by id or kind, GLB frame. */
  directions?: Record<string, Vec3>
  assetCorrections?: AssetCorrection[]
  review?: ManifestReview
}

/** A vehicle (enclosure) of the catalogue, with what its GLB cannot carry. */
export interface EnclosureDefinition {
  id: string
  label: string
  /** GLB file name without extension. Default: the id. */
  code?: string
  description?: string
  dimensions?: Vec3
  floor?: EnclosureData['floor']
  anchors?: Anchor[]
  doors?: Record<string, EnclosureDoor>
  assetCorrections?: Array<{
    asset: string
    reason: string
    scale?: number
    dimensions?: Vec3
    floor?: EnclosureData['floor']
    anchors?: Anchor[]
  }>
  review?: ManifestReview
}

/**
 * A catalogue assembly the catalogue check composes and validates: the first
 * step stands free, every other one is mated onto an earlier step or is the
 * mirrored twin of one. Not a production feature: walls are composed by hand.
 */
export type AssemblySampleStep =
  | { id: string; product: string; position?: Vec3; yaw?: number }
  | { id: string; product: string; point: string; on: string; at: string }
  | { id: string; twinOf: string; distance: number }

export interface AssemblySample {
  id: string
  label: string
  steps: AssemblySampleStep[]
  /** Joints the composed sample must form, in total. */
  expectConnections?: number
}

/** Versioned source of truth for product connection and collider semantics. */
export interface AssemblyManifest {
  /** 1: connectors only. 2: product data, hole columns, vehicles and samples. */
  version: number
  /** Revision of the catalogue this manifest was published with. */
  revision?: string
  /** Readable names of the GLB folders. */
  categories?: Record<string, string>
  products: ProductAssemblyDefinition[]
  enclosures?: EnclosureDefinition[]
  samples?: AssemblySample[]
}

/** A persisted, resolved product-to-product joint. */
export interface Connection {
  sourceItemId: string
  sourceConnectorId: string
  sourcePointId: string
  targetItemId: string
  targetConnectorId: string
  targetPointId: string
  /** Transform resolved for the source when this joint was committed. */
  resolvedTransform?: { position: Vec3; rotation: Euler }
}

export interface ValidationIssue {
  level: 'error' | 'warning'
  /** Broad category, stable across versions. */
  code: 'collision' | 'connection' | 'connector-capacity' | 'unknown-product' | 'out-of-bounds' | 'incomplete-data'
  /** The specific finding, stable across versions: translate from this, not from `message`. */
  reason: import('./assembly/messages').ValidationReason
  /** Default (Italian) text. */
  message: string
  /** Values the message interpolates, for hosts that format their own text. */
  params?: import('./assembly/messages').ValidationParams
  itemIds: string[]
}

export interface ValidationContext {
  /** Hydrated body dimensions in metres, after catalog scale. */
  itemSizes?: Record<string, Vec3>
  itemSnaps?: Record<string, ItemSnapPoint[]>
  itemRules?: Record<string, ItemRule[]>
  enclosureBounds?: { min: Vec3; max: Vec3 } | null
  /** What rises from the cargo floor (wheel arches): products crossing it are reported. */
  bodyRelief?: BodyRelief | null
}

/**
 * Relief of the cargo floor as a height map: what rises from the floor inside
 * the cargo area (wheel arches, steps), read from the enclosure GLB's
 * upward-facing surfaces. Derived at load, never saved.
 */
export interface BodyRelief {
  /** X/Z of the first cell's corner, metres. */
  origin: [number, number]
  /** Cell edge, metres. */
  cell: number
  /** Cells along X and along Z. */
  columns: number
  rows: number
  /** Floor level the relief rises from, metres. */
  floor: number
  /** Top of the relief per cell (rows along Z of columns along X); NaN where the floor is clear. */
  heights: Float32Array
  /** Cells with relief. */
  count: number
}

/** Opt-in local instrumentation; the host decides whether and where to send it. */
export interface ConfiguratorTelemetryEvent {
  type: 'catalog-load' | 'manifest-load' | 'asset-load' | 'frame-time' | 'export' | 'validation'
  durationMs?: number
  outcome?: 'success' | 'error'
  detail?: Record<string, string | number | boolean>
}

/**
 * A parametric behaviour declared inside a product GLB via glTF extras
 * (`kind: "rule"`). The GLB carries only the rule id and its parameters;
 * the logic lives in the configurator (see scene/mirrorPair.ts).
 */
export interface ItemRule {
  /** Rule id, e.g. 'mirror-pair'. */
  rule: string
  /** Rule reference point in the item's local frame (origin = collider center). */
  position: Vec3
  /** Unit direction of the rule axis in the item's local frame. */
  axis: Vec3
  /** Free-form parameters from the GLB extras (schema depends on the rule). */
  params: Record<string, unknown>
}

/**
 * A cut the product gets to clear the vehicle body, confirmed in the editor:
 * the volume it removes is hidden in the scene and in the drawings, and the
 * product no longer counts as crossing the body there. Bound to the pose it
 * was confirmed at: moving or turning the item drops it.
 */
export interface ItemCut {
  /** What the cut clears: a wheel arch (or any relief of the cargo floor). */
  kind: 'wheel-arch'
  /** Box the removed volume spans, metres, in the item's centred frame (origin at the body centre, item rotation). */
  min: Vec3
  max: Vec3
  /**
   * Shape of the cut, following the arch: a grid over the item's X/Z (item
   * frame, cells of `cell` metres from `origin`, rows along Z of `columns`
   * along X), each cell removing what lies below its height; `null` removes
   * nothing there. Without it the whole box is removed.
   */
  profile?: {
    origin: [number, number]
    cell: number
    columns: number
    rows: number
    heights: Array<number | null>
  }
}

export interface PlacedItem {
  id: string
  catalogId: string
  position: Vec3
  rotation: Euler
  locked?: boolean
  /** Rendered mirrored across the plane perpendicular to the mirror-pair
   * rule axis (X or Z flip, derived from the GLB rule). */
  mirrored?: boolean
  constraints?: ItemConstraint[]
  /** Cut confirmed to clear a wheel arch (see `ItemCut`). */
  cut?: ItemCut
}

export interface ProjectMetadata {
  name?: string
  customer?: string
  /** Quote or order number, printed in the title block of the isometric sheets. */
  quoteNumber?: string
  /** Vehicle description, printed in the title block of the isometric sheets. */
  vehicle?: string
  createdAt?: string
  updatedAt?: string
  [k: string]: unknown
}

/** The catalogue revision a project was composed with. */
export interface ProjectCatalogRef {
  revision: string
  /** Vehicle id in that revision's manifest. */
  enclosureId?: string
}

export interface ProjectData {
  id: string
  version: number
  enclosure: EnclosureData
  items: PlacedItem[]
  connections?: Connection[]
  metadata?: ProjectMetadata
  /** Catalogue revision the product, point and connector ids refer to. */
  catalog?: ProjectCatalogRef
  /**
   * Recipes of the generated objects the items use, by `catalogId`. Written
   * on export and registered in the catalogue on import; the project in the
   * store does not carry them.
   */
  shapes?: import('./io/shape').ShapeRecipe[]
}

export type ConfiguratorTheme = 'light' | 'dark'

/** Props of `Inspector`, the panel of the selected item. */
export interface InspectorProps {
  readOnly?: boolean
  /**
   * `floating` (default): the card the configurator shows over the scene.
   * `embedded`: flat, full width, for a host's sidebar; render it inside the
   * configurator's store provider, next to a mounted `Configurator3D`.
   */
  variant?: 'floating' | 'embedded'
  /** Palette of an embedded panel; pass the configurator's `theme`. Default: light. */
  theme?: ConfiguratorTheme
}

/** Props of `OperationPanel`, the guide of the operation in progress. */
export interface OperationPanelProps {
  /**
   * `floating` (default): the card the configurator shows over the scene.
   * `embedded`: flat, full width, for a host's sidebar; render it inside the
   * configurator's store provider, next to a mounted `Configurator3D`.
   */
  variant?: 'floating' | 'embedded'
  /** Palette of an embedded panel; pass the configurator's `theme`. Default: light. */
  theme?: ConfiguratorTheme
}

export interface Configurator3DProps {
  /** Palette for the built-in panels and scene background. Default: light. */
  theme?: ConfiguratorTheme
  /** Optional store for host UI. Each configurator owns an isolated store by default. */
  store?: import('./state/store').ConfiguratorStore
  /** Optional HDR URL. Defaults to local procedural reflections; null disables reflections. */
  environmentUrl?: string | null
  /** Optional ref to the imperative handle (addItem, exports, undo/redo, ...). */
  ref?: React.Ref<ConfiguratorHandle>
  /**
   * The enclosure ("contenitore", e.g. truck body, cabinet). Required.
   * Either a URL string to a GLB (shorthand) or a full EnclosureData object
   * with optional pre-declared anchors and dimensions.
   * The component resets when this prop's reference changes — memoize on the
   * host side to avoid losing in-progress edits.
   */
  enclosure: string | EnclosureData
  /** Items already placed at mount. Defaults to an empty scene. */
  initialItems?: PlacedItem[]
  /** Stable identifier used for export filenames. Auto-generated if omitted. */
  projectId?: string
  /** Free-form project metadata (customer, name, custom fields). */
  metadata?: ProjectMetadata
  /**
   * Optional bootstrap catalog. Needed when `initialItems` references
   * products the configurator must know about up front; otherwise the host
   * drives additions through the imperative `addItem` ref.
   *
   * Accepts an inline array, or a URL string pointing to a JSON file
   * (bare CatalogItem[] or wrapped { version, items, metadata? }).
   */
  catalog?: CatalogItem[] | string
  /** Versioned connector and collider definitions, inline or fetched as JSON. */
  assemblyManifest?: AssemblyManifest | string
  onChange?: (project: ProjectData) => void
  onSave?: (project: ProjectData) => void
  /** Fires once a remote catalog URL has been loaded and validated. */
  onCatalogLoaded?: (items: CatalogItem[]) => void
  /** Fires if a remote catalog URL fails to load or validate. */
  onCatalogError?: (error: Error) => void
  onValidationChange?: (issues: ValidationIssue[]) => void
  /** Optional local instrumentation callback. The library performs no network I/O. */
  onTelemetry?: (event: ConfiguratorTelemetryEvent) => void
  /**
   * Show the inspector of the selection floating over the scene (bottom left).
   * Default: true. Set false when the host renders `<Inspector variant="embedded" />`
   * in its own panel.
   */
  showInspector?: boolean
  /**
   * Show the guide of the operation in progress (attachment, anchoring, add on
   * a hole, series) floating over the scene (top left). Default: true. Set
   * false when the host renders `<OperationPanel variant="embedded" />` in its
   * own panel; the right-click menu and the closing notice stay on the scene.
   */
  showOperationPanel?: boolean
  /** Show the top-right toolbar with Save / PNG / GLB / PDF buttons. Default: true. */
  showToolbar?: boolean
  /** Show the top-center hints bar (gizmo mode + undo/redo counters). Default: true. */
  showHints?: boolean
  readOnly?: boolean
  className?: string
  style?: React.CSSProperties
}

/**
 * Imperative API exposed by Configurator3D via ref. The host page uses it to
 * drive the scene from its own UI (catalog list, custom export buttons, etc.).
 */
export interface ConfiguratorHandle {
  /**
   * Place a catalog product into the scene. If the product id is unknown to
   * the configurator, it is registered first so the item can be rendered.
   * Auto-positions at the cargo area's centre with its base on the floor,
   * unless `opts.position` is given. Returns the new placed-item id.
   */
  addItem(product: CatalogItem, opts?: { position?: Vec3; select?: boolean }): string
  removeItem(id: string): void
  selectItem(id: string | null): void
  getProject(): ProjectData | null
  getValidation(): ValidationIssue[]
  setProject(p: ProjectData): void
  undo(): void
  redo(): void
  /** PNG snapshot of the current scene as a Blob. */
  exportPNG(): Promise<Blob>
  /** Binary glTF of the enclosure + placed items as a Blob. */
  exportGLB(): Promise<Blob>
  /** A4 PDF with image + component list as a Blob. */
  exportPDF(): Promise<Blob>
  /**
   * Isometric line drawings of the configuration inside the enclosure, one
   * A4 landscape sheet per view with a title block (project, customer,
   * `metadata.quoteNumber`, `metadata.vehicle`).
   */
  exportIsometricPDF(options?: IsometricExportOptions): Promise<Blob>
  /** The same isometric line drawings as PNG images, one per view. */
  exportIsometricViews(options?: IsometricExportOptions): Promise<IsometricViewImage[]>
}

/**
 * Isometric view, named after the corner the camera looks from (`+Z` is the
 * front, `+X` the right side): `iso` front right, then front left, back
 * right, back left.
 */
export type IsometricView = 'iso' | 'iso-front-left' | 'iso-back-right' | 'iso-back-left'

export interface IsometricExportOptions {
  /**
   * Views to draw, in order. Default: the views that look at the products
   * from inside the enclosure (all four when products line both sides).
   */
  views?: IsometricView[]
  /** Image size in pixels. Default 2400 × 1435, the drawing area of the sheet. */
  width?: number
  height?: number
  /** Outline the products with a red frame, as quote drawings do. Default true. */
  highlight?: boolean
  /** PDF only: PNG or JPEG data URL drawn at the left of the title block. */
  logo?: string
}

export interface IsometricViewImage {
  view: IsometricView
  /** Italian caption, e.g. «Vista isometrica anteriore sinistra». */
  label: string
  /** PNG image. */
  blob: Blob
  width: number
  height: number
}

export const PROJECT_SCHEMA_VERSION = 1
