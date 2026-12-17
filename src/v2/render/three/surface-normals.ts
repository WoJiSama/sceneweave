import * as THREE from 'three'

/** Area-weighted vertex normals for the renderer's tightly packed, indexed
 * surfaces. When only elevations change, the affected vertices are the edited
 * ones and their immediate neighbours. Include all incident faces, including
 * those outside the brush, so the edge matches a full recomputation. */
export function updateSurfaceNormals(geometry: THREE.BufferGeometry, changed?: Uint8Array) {
  const position = geometry.getAttribute('position')
  const index = geometry.index?.array
  if (!index || !(position instanceof THREE.BufferAttribute) || position.itemSize !== 3) {
    geometry.computeVertexNormals()
    return
  }
  const p = position.array
  let normal = geometry.getAttribute('normal')
  if (!normal) {
    normal = new THREE.BufferAttribute(new Float32Array(p.length), 3)
    geometry.setAttribute('normal', normal)
    changed = undefined
  }
  const n = normal.array
  if (changed) {
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i + 1], c = index[i + 2]
      if (!((changed[a] | changed[b] | changed[c]) & 1)) continue
      changed[a] |= 2
      changed[b] |= 2
      changed[c] |= 2
    }
    for (let i = 0; i < changed.length; i++) {
      if (changed[i]) n[i * 3] = n[i * 3 + 1] = n[i * 3 + 2] = 0
    }
  } else n.fill(0)
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2]
    if (changed && !(changed[a] || changed[b] || changed[c])) continue
    const u = a * 3, v = b * 3, w = c * 3
    const cx = p[w] - p[v], cy = p[w + 1] - p[v + 1], cz = p[w + 2] - p[v + 2]
    const ax = p[u] - p[v], ay = p[u + 1] - p[v + 1], az = p[u + 2] - p[v + 2]
    const x = cy * az - cz * ay, y = cz * ax - cx * az, z = cx * ay - cy * ax
    for (let j = i; j < i + 3; j++) {
      if (changed && !changed[index[j]]) continue
      const k = index[j] * 3
      n[k] += x
      n[k + 1] += y
      n[k + 2] += z
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    if (changed && !changed[i / 3]) continue
    const x = n[i], y = n[i + 1], z = n[i + 2]
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1)
    n[i] *= scale
    n[i + 1] *= scale
    n[i + 2] *= scale
  }
  normal.needsUpdate = true
}
