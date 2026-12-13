import * as THREE from 'three';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';

interface SpatialMeshCache {
  sourceMesh: THREE.Mesh;
  /** Flat array of [cx, cy, cz, r, nx, ny, nz] per triangle in local space */
  triData: Float32Array;
  triCount: number;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array | Uint16Array | null;
}

const cacheMap = new WeakMap<THREE.Mesh, SpatialMeshCache>();

function getSpatialCache(mesh: THREE.Mesh): SpatialMeshCache {
  const existing = cacheMap.get(mesh);
  if (existing) return existing;

  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  let normAttr = geo.attributes.normal;
  if (!normAttr) {
    geo.computeVertexNormals();
    normAttr = geo.attributes.normal;
  }

  const indexAttr = geo.index;
  const triCount = indexAttr ? indexAttr.count / 3 : posAttr.count / 3;
  const triData = new Float32Array(triCount * 7);

  const positions = posAttr.array as Float32Array;
  const normals = normAttr.array as Float32Array;
  const indices = indexAttr ? (indexAttr.array as Uint32Array | Uint16Array) : null;

  for (let t = 0; t < triCount; t++) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;

    const x0 = positions[i0 * 3], y0 = positions[i0 * 3 + 1], z0 = positions[i0 * 3 + 2];
    const x1 = positions[i1 * 3], y1 = positions[i1 * 3 + 1], z1 = positions[i1 * 3 + 2];
    const x2 = positions[i2 * 3], y2 = positions[i2 * 3 + 1], z2 = positions[i2 * 3 + 2];

    const cx = (x0 + x1 + x2) / 3;
    const cy = (y0 + y1 + y2) / 3;
    const cz = (z0 + z1 + z2) / 3;

    const d0 = Math.hypot(x0 - cx, y0 - cy, z0 - cz);
    const d1 = Math.hypot(x1 - cx, y1 - cy, z1 - cz);
    const d2 = Math.hypot(x2 - cx, y2 - cy, z2 - cz);
    const r = Math.max(d0, d1, d2);

    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
    const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    let fnx = uy * vz - uz * vy;
    let fny = uz * vx - ux * vz;
    let fnz = ux * vy - uy * vx;
    const fLen = Math.hypot(fnx, fny, fnz) || 1;
    fnx /= fLen;
    fny /= fLen;
    fnz /= fLen;

    const base = t * 7;
    triData[base] = cx;
    triData[base + 1] = cy;
    triData[base + 2] = cz;
    triData[base + 3] = r;
    triData[base + 4] = fnx;
    triData[base + 5] = fny;
    triData[base + 6] = fnz;
  }

  const entry: SpatialMeshCache = {
    sourceMesh: mesh,
    triData,
    triCount,
    positions,
    normals,
    indices,
  };
  cacheMap.set(mesh, entry);
  return entry;
}

export function computeDecalOrientation(
  localNormal: THREE.Vector3,
  twist: number,
): THREE.Euler {
  const n = localNormal.clone().normalize();
  const upRef = Math.abs(n.y) > 0.94 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const dummy = new THREE.Object3D();
  dummy.position.set(0, 0, 0);
  dummy.up.copy(upRef);
  dummy.lookAt(n);
  dummy.rotateZ(twist);
  return dummy.rotation.clone();
}

/**
 * Fast spatially-culled surface DecalGeometry:
 *  - Wraps smoothly even over convex sculpted details (muzzle/cheeks, dotN >= 0.16)
 *  - Rejects back-facing surfaces and disconnected tail jumps cleanly!
 */
export function buildFastStickerDecal(
  targetMesh: THREE.Mesh,
  localPos: THREE.Vector3,
  localNormal: THREE.Vector3,
  aspect: number,
  scale: number,
  twist: number,
  surfaceLift = 0.003,
): THREE.BufferGeometry {
  const cache = getSpatialCache(targetMesh);

  const projW = scale * Math.min(Math.max(aspect, 0.55), 1.75);
  const projH = scale;
  // Deep enough to clear spherical sagitta + protruding sculpted muzzle without clipping wide stickers
  const projDepth = Math.min(0.68, Math.max(0.42, Math.max(projW, projH) * 0.75));

  const searchRadius = Math.hypot(projW * 0.5, projH * 0.5, projDepth * 0.5) * 1.15;

  const px = localPos.x;
  const py = localPos.y;
  const pz = localPos.z;
  const nUnit = localNormal.clone().normalize();
  const nx = nUnit.x;
  const ny = nUnit.y;
  const nz = nUnit.z;

  const subPos: number[] = [];
  const subNorm: number[] = [];

  const { triData, triCount, positions, normals, indices } = cache;

  for (let t = 0; t < triCount; t++) {
    const base = t * 7;
    const cx = triData[base];
    const cy = triData[base + 1];
    const cz = triData[base + 2];
    const r = triData[base + 3];

    const dx = cx - px;
    const dy = cy - py;
    const dz = cz - pz;
    const maxD = searchRadius + r;
    if (dx * dx + dy * dy + dz * dz > maxD * maxD) continue;

    // Include steep convex facial slopes (muzzle/cheeks) while rejecting back-faces
    const dotN = triData[base + 4] * nx + triData[base + 5] * ny + triData[base + 6] * nz;
    if (dotN < 0.06) continue;

    // Depth slab matched to DecalGeometry box [-projDepth/2, +projDepth/2]
    const planeDist = dx * nx + dy * ny + dz * nz;
    if (planeDist < -projDepth * 0.56 || planeDist > projDepth * 0.56) continue;

    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;

    subPos.push(
      positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2],
      positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2],
      positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2],
    );
    subNorm.push(
      normals[i0 * 3], normals[i0 * 3 + 1], normals[i0 * 3 + 2],
      normals[i1 * 3], normals[i1 * 3 + 1], normals[i1 * 3 + 2],
      normals[i2 * 3], normals[i2 * 3 + 1], normals[i2 * 3 + 2],
    );
  }

  const subGeo = new THREE.BufferGeometry();
  subGeo.setAttribute('position', new THREE.Float32BufferAttribute(subPos, 3));
  subGeo.setAttribute('normal', new THREE.Float32BufferAttribute(subNorm, 3));

  const proxyMesh = new THREE.Mesh(subGeo);
  proxyMesh.updateMatrixWorld(true);

  const orientation = computeDecalOrientation(nUnit, twist);
  const size = new THREE.Vector3(projW, projH, projDepth);

  const decalGeo = new DecalGeometry(proxyMesh, localPos, orientation, size);
  subGeo.dispose();

  if (surfaceLift > 0) {
    const dPos = decalGeo.attributes.position;
    const dNorm = decalGeo.attributes.normal;
    // Hover lift uses 85% projection normal so hovering over steep muzzle/mouth creases never micro-folds
    const projWeight = surfaceLift > 0.01 ? 0.85 : 0.15;
    const vertWeight = 1 - projWeight;
    if (dPos && dNorm) {
      for (let i = 0; i < dPos.count; i++) {
        let lx = dNorm.getX(i) * vertWeight + nx * projWeight;
        let ly = dNorm.getY(i) * vertWeight + ny * projWeight;
        let lz = dNorm.getZ(i) * vertWeight + nz * projWeight;
        const len = Math.hypot(lx, ly, lz) || 1;
        lx /= len;
        ly /= len;
        lz /= len;
        dPos.setXYZ(
          i,
          dPos.getX(i) + lx * surfaceLift,
          dPos.getY(i) + ly * surfaceLift,
          dPos.getZ(i) + lz * surfaceLift,
        );
      }
      dPos.needsUpdate = true;
    }
  }

  return decalGeo;
}
