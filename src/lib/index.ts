export { Configurator3D } from './Configurator3D'
/** Icons and palette of the built-in panels, for host panels that should look the same. */
export { Icon } from './ui/Icon'
/** The selection's panel, to embed in a host sidebar (`variant="embedded"`, `showInspector={false}`). */
export { Inspector } from './ui/Inspector'
/** The guide of the operation in progress, to embed in a host sidebar (`variant="embedded"`, `showOperationPanel={false}`). */
export { OperationPanel } from './ui/OperationPanel'
export type { IconName } from './ui/Icon'
/** The matching of the built-in search fields, for a host list that should find the same way. */
export { searchMatcher } from './util/search'
export { themeStyles } from './ui/theme'
export { createEnclosureCutaway } from './scene/enclosureCutaway'
export { useConfiguratorStore, useConfiguratorStoreApi, createConfiguratorStore } from './state/store'
export type { ConfiguratorStore, ConfiguratorState, CameraPreset, CameraProjection } from './state/store'
export { selectAssemblyView, selectCanMove, selectCollisionBounds, selectEffectiveAnchors, selectJoints, selectOperation, selectSelectedItem, selectSelectionIds } from './state/selectors'
export type { AssemblyView, Operation } from './state/selectors'
export { isResolvedJoint, jointsOf, pendingJoints } from './assembly/graph'
export type { Joint } from './assembly/graph'
export { beginAttachment, chooseAttachmentPoint, chooseAttachmentTarget, chooseAttachmentAnchor, setAttachmentAnchorDistance, attachToItemsInstead, backAttachment, attachmentPoints, attachmentPointStates, attachmentDestinationStates, attachmentTargetStates, computeAttachmentPreview, computeAnchorPlacement, isAnchorPoint, selectAttachmentPoint, confirmAttachment } from './scene/attachment'
export type { AttachmentInteraction, AttachmentPointState, AttachmentPointStatus, AttachmentTargetState } from './scene/attachment'
export { snapStepPreview, stepItemSnap } from './scene/snapStep'
export type { SnapStepAxis } from './scene/snapStep'
export { holeColumnStep, holeRowStep, isHoleSupport } from './scene/holeRows'
export type { HoleRowStep } from './scene/holeRows'
export { copySelection, pasteClipboard, duplicateSelection, selectAssembly } from './scene/clipboard'
export type { ClipboardContent } from './scene/clipboard'
export type { PartSet } from './scene/partCopies'
export { beginSeries, updateSeries, createSeries, previewSeries, seriesParts, firstFreeSeriesStep, seriesCapacity, MAX_SERIES_COPIES, MAX_SERIES_HOLES } from './scene/series'
export type { SeriesDraft, SeriesCopy, SeriesPreview } from './scene/series'
export { beginAddOnPoint, canAddOnPoints, hostHoleSides, holeSideOf, holeFamilyOf, onHoleSide, setHoleSide, HOLE_SIDES, HOLE_FAMILIES, chooseHostPoint, chooseAddProduct, confirmAddOnPoint, hostPointStates, productFitsOnPoint, productsForPoint, attachmentMarkers } from './scene/addOnPoint'
export type { AttachmentMarker, HoleFamily, HoleSide, HostPointState, ProductFit, ProductFitStatus } from './scene/addOnPoint'
export { productCompatibility, compatibleCatalogIds } from './assembly/compatibility'
export type { ProductCompatibility, ProductIncompatibility } from './assembly/compatibility'
export { pairSpacingOptions } from './assembly/pairSpacing'
export type { PairSpacingOption } from './assembly/pairSpacing'
export { setAnchorOffset, setMirrorPairDistance } from './scene/commands'
export { createOppositeTwin, oppositeTwinPlan } from './scene/oppositeTwin'
export type { OppositeTwinPlan } from './scene/oppositeTwin'
export { setItemVariant, variantPreview, variantFamily, variantBaseId, variantName } from './scene/variants'
export type { VariantChange, VariantPreview } from './scene/variants'
export { anchorOffsetRule } from './scene/itemMovement'
export { ConfiguratorStoreProvider } from './state/ConfiguratorStoreProvider'
export { configurationStatus, validationForState } from './state/readiness'
export {
  serializeProject,
  parseProject,
  ProjectParseError,
} from './io/serialize'
export type { ParseOptions, ParseResult, ProjectIssue } from './io/serialize'
export { migrateProject, MigrationError } from './io/migrations'
export { ProjectDataSchema } from './io/schema'
export {
  AssemblyManifestSchema,
  AssemblyManifestError,
  parseAssemblyManifest,
  loadAssemblyManifest,
  connectionsAtPose,
  connectorForSnap,
  connectorsCanMate,
  definitionFor,
  normalizeProductCode,
} from './assembly/manifest'
export type { ManifestIssue } from './assembly/manifest'
export { validateConfiguration, hasBlockingIssues } from './assembly/validation'
export { VALIDATION_MESSAGES_IT } from './assembly/messages'
export type { ValidationReason, ValidationParams } from './assembly/messages'
export {
  parseCatalog,
  loadCatalog,
  CatalogParseError,
  CatalogDataSchema,
  CatalogItemSchema,
  CATALOG_SCHEMA_VERSION,
} from './io/catalog'
export type { CatalogIssue } from './io/catalog'
/** Objects made of primitives (a recipe a language model can write): validate one, then `addItem(shapeCatalogItem(recipe))`. */
export { ShapeRecipeSchema, ShapeRecipeError, parseShapeRecipe, SHAPE_ID_PREFIX, SHAPE_LIMITS } from './io/shape'
export type { ShapeRecipe, ShapePart } from './io/shape'
export { shapeCatalogItem, shapeToGLB } from './io/shapeAsset'
/** Classic objects made on the spot (⌘A / Ctrl+A over the scene): a box or a sphere of the size typed in, as a shape recipe. */
export { primitiveRecipe, primitiveLabel, primitiveSpecError, isPrimitiveShapeId, PRIMITIVE_ID_PREFIX, PRIMITIVE_LIMITS, PRIMITIVE_MENU_KEYS } from './scene/primitiveShape'
export type { PrimitiveKind, PrimitiveSpec } from './scene/primitiveShape'
export {
  assemblyGroup,
  assemblyPosePatches,
  canMate,
  dedupeJoints,
  jointsSurvivingMove,
  listMatingTargets,
  MATING_RULES,
  positionForItemSnap,
  rotateGroupPatches,
  snapKindLabel,
  snapPointLabel,
  snapsForItem,
  SNAP_KIND_LABELS,
  linkedPartners,
  yawToMate,
} from './scene/mating'
export type { MatingTarget } from './scene/mating'
export { computePartnerPlacement, mirrorPairDistances, pairDistanceForSpan } from './scene/mirrorPair'
export {
  extractItemSnapsFromObject,
  hydrateItemSnapsAndHide,
  inspectSnapMarkers,
} from './io/itemSnaps'
export type { ExtractedSnapPoint, SnapMarkerReport } from './io/itemSnaps'
export { extractAnchorsFromGLB } from './io/anchors'
export { prepareProductAsset } from './scene/productAsset'
export type { PreparedProductAsset } from './scene/productAsset'
export { visibleBodyBounds } from './scene/geometry'
export {
  buildCatalogFromIndex,
  catalogItemFor,
  catalogRevisionPointerUrl,
  CatalogIndexSchema,
  CatalogPointerSchema,
  CatalogRevisionError,
  CATALOG_INDEX_VERSION,
  correctionFor,
  enclosureFor,
  holeColumnPositions,
  loadCatalogRevision,
  resolveProductPoints,
} from './io/productCatalog'
export type {
  BuiltCatalog,
  CatalogAsset,
  CatalogBuildIssue,
  CatalogEnclosure,
  CatalogIndex,
  CatalogPointer,
  CatalogRevisionErrorCode,
  LoadedCatalogRevision,
  ResolvedProductPoints,
} from './io/productCatalog'
export { checkCatalog, composeAssemblySample, formatCatalogReport, DEFAULT_CATALOG_THRESHOLDS } from './io/catalogCheck'
export type { CatalogCheckCode, CatalogCheckInput, CatalogCheckIssue, CatalogCheckReport, CatalogCheckSeverity, CatalogThresholds } from './io/catalogCheck'
export {
  extractRulesFromObject,
  hydrateItemRulesAndHide,
} from './io/rules'
export type { ExtractedRule } from './io/rules'
export {
  extractAutoSnapGridFromObject,
  AUTO_SNAP_GRID_RULE,
  AUTO_GRID_SNAP_KIND,
} from './io/autoSnapGrid'
export {
  captureCanvasImage,
  captureCanvasBlob,
  buildProjectBom,
  exportSceneGLB,
  exportProjectPDF,
  downloadBlob,
} from './io/export'
export type { BomLine, ExportPdfOptions } from './io/export'
export { ISOMETRIC_VIEWS, ISOMETRIC_VIEW_LABELS, defaultIsometricViews } from './scene/isometric'
export { exportIsometricSheetPDF } from './io/isometricSheet'
export type { IsometricSheetOptions, IsometricSheetView } from './io/isometricSheet'
export type {
  ProjectData,
  EnclosureData,
  EnclosureDoor,
  EnclosureDefinition,
  ManifestSnapPoint,
  HoleColumn,
  SnapRepeat,
  AssetCorrection,
  ManifestReview,
  AssemblySample,
  AssemblySampleStep,
  ProjectCatalogRef,
  PlacedItem,
  ItemCut,
  BodyRelief,
  CatalogItem,
  MirrorPairOptions,
  Anchor,
  ItemConstraint,
  SnapToAnchorConstraint,
  AnchorOffsetRule,
  OppositeTwinRule,
  SnapToItemConstraint,
  LockAxisConstraint,
  MirrorPairConstraint,
  ItemRule,
  ItemSnapPoint,
  ColliderBox,
  ConnectorClearanceBox,
  BomComponent,
  ConnectorDefinition,
  ProductAssemblyDefinition,
  AssemblyManifest,
  Connection,
  ValidationIssue,
  ValidationContext,
  ConfiguratorTelemetryEvent,
  Configurator3DProps,
  InspectorProps,
  OperationPanelProps,
  ConfiguratorTheme,
  ConfiguratorHandle,
  IsometricView,
  IsometricExportOptions,
  IsometricViewImage,
  ProjectMetadata,
  Vec3,
  Euler,
} from './types'
export { PROJECT_SCHEMA_VERSION } from './types'
export { ScenePlanSchema, SceneActionSchema, ScenePlanError, parseScenePlan, SCENE_PLAN_LIMITS, SCENE_ACTION_OPS } from './io/scenePlan'
export type { SceneAction, ScenePlan } from './io/scenePlan'
export { runScenePlan, waitForScene, wallAt } from './scene/scenePlan'
export type { ScenePlanResult, SceneStepResult, ScenePlanOptions, SceneNeeds, EnclosureWall } from './scene/scenePlan'
export { sceneBrief } from './scene/sceneBrief'
export type { SceneBrief } from './scene/sceneBrief'
