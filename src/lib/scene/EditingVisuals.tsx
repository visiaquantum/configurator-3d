import { Component, Suspense, useEffect, useLayoutEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { Mesh, MeshBasicMaterial } from 'three'
import type { Object3D } from 'three'
import { useGLTF } from '@react-three/drei'
import { useShallow } from 'zustand/react/shallow'
import type { CatalogItem, Euler, Vec3 } from '../types'
import { useConfiguratorStore, useConfiguratorStoreApi } from '../state/store'
import { selectAssemblyView } from '../state/selectors'
import { prepareProductAsset, productAssetKey } from './productAsset'
import { productFitsOnPoint, productsToLoad } from './addOnPoint'
import { variantsToLoad } from './variants'
import { seriesPreviewFor } from './series'
import { own } from '../util/record'

/** Ghost materials: green where the part fits, red where it does not. */
function useGhostMaterials() {
  const materials = useMemo(() => ({
    valid: new MeshBasicMaterial({ color: '#46e8bc', transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false }),
    invalid: new MeshBasicMaterial({ color: '#ff677d', transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false }),
  }), [])
  useEffect(() => () => { materials.valid.dispose(); materials.invalid.dispose() }, [materials])
  return materials
}

/** A copy of a model for a ghost: never exported, helpers dropped, one material. */
function ghostOf(source: Object3D, material: MeshBasicMaterial): Object3D {
  const clone = source.clone(true)
  const helpers: Object3D[] = []
  clone.traverse((object) => {
    object.userData = { ...object.userData, exportable: false }
    if (object instanceof Mesh) {
      if (object.userData.configuratorHelper) helpers.push(object)
      else object.material = material
    }
  })
  helpers.forEach((helper) => helper.removeFromParent())
  clone.userData.configuratorHelper = true
  return clone
}

/**
 * The copies a series would create, as ghosts of the parts they repeat. They
 * never enter the item registry: the preview stays a preview.
 */
export function SeriesVisuals() {
  const view = useConfiguratorStore(useShallow(selectAssemblyView))
  const materials = useGhostMaterials()
  const draft = view.seriesDraft
  const preview = draft ? seriesPreviewFor(view, draft) : null
  const ghosts = useMemo(() => (preview?.copies ?? []).flatMap((copy) => copy.items.flatMap((item) => {
    const original = view.itemRegistry.get(copy.originals[item.id])?.group
    if (!original) return []
    const clone = ghostOf(original, copy.valid ? materials.valid : materials.invalid)
    clone.position.set(item.position[0], item.position[1] + (own(view.itemSizes, item.catalogId)?.[1] ?? 0) / 2, item.position[2])
    clone.rotation.set(...item.rotation)
    return [{ id: item.id, clone }]
  })), [preview, view.itemRegistry, view.itemSizes, materials])
  return <>{ghosts.map((ghost) => <primitive key={ghost.id} object={ghost.clone} dispose={null} />)}</>
}

function ProductGhost({ product, position, rotation, valid }: { product: CatalogItem; position: Vec3; rotation: Euler; valid: boolean }) {
  const gltf = useGLTF(product.glbUrl)
  const asset = prepareProductAsset(gltf.scene, product)
  const materials = useGhostMaterials()
  const clone = useMemo(() => ghostOf(asset.scene, valid ? materials.valid : materials.invalid), [asset, valid, materials])
  return <group position={[position[0], position[1] + asset.metadata.size[1] / 2, position[2]]} rotation={rotation} userData={{ configuratorHelper: true, exportable: false }}>
    <group position={asset.offset}><primitive object={clone} dispose={null} /></group>
  </group>
}

/** The product pointed at or chosen while adding a part on a host point, where it would go. */
export function AddOnPointVisuals() {
  const view = useConfiguratorStore(useShallow(selectAssemblyView))
  const interaction = view.attachment
  if (interaction?.stage !== 'product' || !interaction.sourcePointId || !interaction.newItemId) return null
  const shownId = interaction.productId ?? interaction.hoveredProductId
  const fit = shownId ? productFitsOnPoint(view, interaction.sourceItemId, interaction.sourcePointId, interaction.newItemId).find((entry) => entry.catalogId === shownId) : undefined
  const pose = fit?.preview?.patches.find((entry) => entry.id === interaction.newItemId)?.patch
  const product = fit && own(view.catalog, fit.catalogId)
  if (!product || !pose?.position || !pose.rotation) return null
  return <Suspense fallback={null}><ProductGhost product={product} position={pose.position} rotation={pose.rotation} valid={fit.status === 'fits'} /></Suspense>
}

/** A failed preload only marks the product; no alert is drawn in the scene. */
class PreloadBoundary extends Component<{ children: ReactNode; onError: (message: string) => void }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override componentDidCatch(error: Error) { this.props.onError(error.message) }
  override render() { return this.state.failed ? null : this.props.children }
}

function ProductMetadataLoader({ product }: { product: CatalogItem }) {
  const store = useConfiguratorStoreApi()
  const gltf = useGLTF(product.glbUrl)
  const asset = prepareProductAsset(gltf.scene, product)
  useLayoutEffect(() => { store.getState().hydrateProduct(product, asset.metadata) }, [store, product, asset])
  return null
}

/**
 * Loads the products offered on the chosen host point, so whether each fits
 * can be checked before any is placed, and the other variants of the selected
 * item, so it can change to one at once. The GLB cache is shared with the
 * placed items: the one chosen then appears at once.
 */
export function CandidateLoaders() {
  const store = useConfiguratorStoreApi()
  const ids = useConfiguratorStore(useShallow((state) => [...new Set([...productsToLoad(state), ...variantsToLoad(state), ...state.preloadProducts])]))
  const catalog = useConfiguratorStore((state) => state.catalog)
  return <>{ids.map((id) => {
    const product = own(catalog, id)
    return product ? <PreloadBoundary key={productAssetKey(product)} onError={(message) => store.getState().setAssetError(`preload:${id}`, message)}>
      <Suspense fallback={null}><ProductMetadataLoader product={product} /></Suspense>
    </PreloadBoundary> : null
  })}</>
}
