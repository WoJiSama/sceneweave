import * as THREE from 'three'

/** Three queues its transmission pass before per-object draw callbacks.
 * Apply the viewport policy before submission and keep shared pack, import,
 * instanced and batched material identities intact. */
export function withTransmissionPolicy<T>(root: THREE.Object3D, allowSampling: boolean, draw: () => T): T {
  if (allowSampling) return draw()
  const originals = new Map<THREE.MeshPhysicalMaterial, {
    transmission: number; opacity: number; transparent: boolean; depthWrite: boolean
  }>()
  function disable(material: THREE.Material) {
    if (!(material instanceof THREE.MeshPhysicalMaterial) || !(material.transmission > 0) || originals.has(material)) return
    const { transmission, opacity, transparent, depthWrite } = material
    originals.set(material, { transmission, opacity, transparent, depthWrite })
    material.transmission = 0
    material.opacity = opacity * (1 - .72 * Math.min(1, transmission))
    material.transparent = true
    material.depthWrite = false
  }
  try {
    root.traverseVisible(node => {
      if (!(node instanceof THREE.Mesh)) return
      if (Array.isArray(node.material)) node.material.forEach(disable)
      else disable(node.material)
    })
    return draw()
  } finally {
    for (const [material, original] of originals) {
      material.transmission = original.transmission
      material.opacity = original.opacity
      material.transparent = original.transparent
      material.depthWrite = original.depthWrite
    }
  }
}
