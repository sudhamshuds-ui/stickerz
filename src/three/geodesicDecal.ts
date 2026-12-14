import * as THREE from 'three';
import { raycastBVH, warmMeshBVH, type DrapedGridMeta, type RayHit } from './fastDecal';

/**
 * Geodesic sticker drape (Discrete Exponential Map, Schmidt et al. 2006).
 *
 * Instead of shooting parallel rays at the model from a flat plane (which skips any
 * surface that doesn't face the plane and leaves flat sheets hanging in the air), we
 * start at the drop point and walk outward across the mesh's own triangles, unrolling
 * the surface into 2D sticker coordinates as we go. The sticker grid is then looked up
 * in that unrolled map, so every vertex lands exactly ON the surface: it wraps over the
 * muzzle, around the belly and paws, and over the ears like real flexible vinyl.
 *
 * Output keeps the exact contract of buildFastStickerDecal (an (N+1)^2 grid with
 * uv in [0,1], plus gridMeta.basePos / liftDir) so contours, press-down and peel
 * animations work unchanged.
 */

interface SurfaceTopology {
  /** Welded vertex positions (x,y,z) */
  pos: Float32Array;
  /** Smooth area-weighted welded vertex normals */
  nrm: Float32Array;
  /** Welded triangle vertex indices (3 per triangle, same order as source geometry) */
  tris: Int32Array;
  /** CSR vertex -> neighbor vertices */
  nbrStart: Int32Array;
  nbrList: Int32Array;
  /** CSR vertex -> incident triangles */
  vtStart: Int32Array;
  vtList: Int32Array;
  vertCount: number;
}

const topoCache = new WeakMap<THREE.BufferGeometry, SurfaceTopology>();

function buildTopology(geo: THREE.BufferGeometry): SurfaceTopology {
  const posAttr = geo.attributes.position;
  const src = posAttr.array as ArrayLike<number>;
  const indexAttr = geo.index;
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);

  // 1. Weld vertices split at UV/normal seams so the walk never stops at a seam
  const remap = new Int32Array(posAttr.count);
  const keyMap = new Map<string, number>();
  const welded: number[] = [];
  const q = 1e5;
  for (let i = 0; i < posAttr.count; i++) {
    const x = src[i * 3];
    const y = src[i * 3 + 1];
    const z = src[i * 3 + 2];
    const key = `${Math.round(x * q)},${Math.round(y * q)},${Math.round(z * q)}`;
    let w = keyMap.get(key);
    if (w === undefined) {
      w = welded.length / 3;
      welded.push(x, y, z);
      keyMap.set(key, w);
    }
    remap[i] = w;
  }
  const vertCount = welded.length / 3;
  const pos = new Float32Array(welded);

  const tris = new Int32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const raw = indexAttr ? indexAttr.getX(t * 3 + k) : t * 3 + k;
      tris[t * 3 + k] = remap[raw];
    }
  }

  // 2. Smooth normals + vertex->triangle CSR
  const nrm = new Float32Array(vertCount * 3);
  const vtCount = new Int32Array(vertCount);
  for (let t = 0; t < triCount; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const e1x = pos[b * 3] - pos[a * 3], e1y = pos[b * 3 + 1] - pos[a * 3 + 1], e1z = pos[b * 3 + 2] - pos[a * 3 + 2];
    const e2x = pos[c * 3] - pos[a * 3], e2y = pos[c * 3 + 1] - pos[a * 3 + 1], e2z = pos[c * 3 + 2] - pos[a * 3 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) {
      nrm[v * 3] += nx;
      nrm[v * 3 + 1] += ny;
      nrm[v * 3 + 2] += nz;
      vtCount[v]++;
    }
  }
  for (let v = 0; v < vertCount; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    nrm[v * 3] /= l;
    nrm[v * 3 + 1] /= l;
    nrm[v * 3 + 2] /= l;
  }

  const vtStart = new Int32Array(vertCount + 1);
  for (let v = 0; v < vertCount; v++) vtStart[v + 1] = vtStart[v] + vtCount[v];
  const vtList = new Int32Array(vtStart[vertCount]);
  const vtFill = vtStart.slice(0, vertCount);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const v = tris[t * 3 + k];
      vtList[vtFill[v]++] = t;
    }
  }

  // 3. Unique edge neighbors CSR
  const nbrSets: number[][] = new Array(vertCount);
  for (let v = 0; v < vertCount; v++) nbrSets[v] = [];
  for (let t = 0; t < triCount; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    nbrSets[a].push(b, c);
    nbrSets[b].push(a, c);
    nbrSets[c].push(a, b);
  }
  const nbrStart = new Int32Array(vertCount + 1);
  const flat: number[] = [];
  for (let v = 0; v < vertCount; v++) {
    const uniq = Array.from(new Set(nbrSets[v])).filter((n) => n !== v);
    for (const n of uniq) flat.push(n);
    nbrStart[v + 1] = flat.length;
  }

  return {
    pos,
    nrm,
    tris,
    nbrStart,
    nbrList: new Int32Array(flat),
    vtStart,
    vtList,
    vertCount,
  };
}

export function warmSurfaceTopology(mesh: THREE.Mesh): SurfaceTopology {
  let topo = topoCache.get(mesh.geometry);
  if (!topo) {
    topo = buildTopology(mesh.geometry);
    topoCache.set(mesh.geometry, topo);
  }
  warmMeshBVH(mesh);
  return topo;
}

/** Reusable per-topology scratch buffers so drag rebuilds allocate almost nothing */
interface DemScratch {
  dist: Float32Array;
  state: Uint8Array; // 0 = untouched, 1 = in heap, 2 = finalized
  uv: Float32Array; // 2D exponential-map coords (world units)
  frame: Float32Array; // transported tangent e1 per vertex
  touched: Int32Array;
  touchedCount: number;
  heapV: Int32Array;
  heapD: Float32Array;
  /** vertex -> slot in the last walk's region (-1 = outside) */
  slotOf: Int32Array;
  /** triangle visit marks for region collection */
  triMark: Uint8Array;
}

const scratchCache = new WeakMap<SurfaceTopology, DemScratch>();

function getScratch(topo: SurfaceTopology): DemScratch {
  let s = scratchCache.get(topo);
  if (!s) {
    const n = topo.vertCount;
    s = {
      dist: new Float32Array(n).fill(Infinity),
      state: new Uint8Array(n),
      uv: new Float32Array(n * 2),
      frame: new Float32Array(n * 3),
      touched: new Int32Array(n),
      touchedCount: 0,
      heapV: new Int32Array(Math.max(64, topo.nbrList.length + 8)),
      heapD: new Float32Array(Math.max(64, topo.nbrList.length + 8)),
      slotOf: new Int32Array(n).fill(-1),
      triMark: new Uint8Array(topo.tris.length / 3),
    };
    scratchCache.set(topo, s);
  }
  return s;
}

/** Result of one exponential-map walk, reusable across decal + shadow builds of the same drop */
interface DemResult {
  key: string;
  radius: number;
  /** Finalized region triangles (indices into topo.tris) */
  regionTris: Int32Array;
  /** vertex -> slot (-1 outside). Shared scratch: valid until the next walk replaces this result */
  slotOf: Int32Array;
  finalized: Int32Array;
  slotUv: Float32Array;
  slotDist: Float32Array;
}

let lastDem: DemResult | null = null;
let lastDemTopo: SurfaceTopology | null = null;

const seedHit: RayHit = { t: 0, tri: -1, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 1 };

function runExponentialMap(
  mesh: THREE.Mesh,
  topo: SurfaceTopology,
  p: THREE.Vector3,
  n: THREE.Vector3,
  e1: THREE.Vector3,
  e2: THREE.Vector3,
  radius: number,
): DemResult | null {
  const key = `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)},${e1.x.toFixed(4)},${e1.y.toFixed(4)},${e1.z.toFixed(4)},${n.x.toFixed(4)},${n.y.toFixed(4)},${n.z.toFixed(4)}`;
  if (lastDem && lastDemTopo === topo && lastDem.key === key && lastDem.radius >= radius) {
    return lastDem;
  }

  const { pos, nrm, tris, nbrStart, nbrList, vtStart, vtList } = topo;
  const s = getScratch(topo);

  // Reset only what the previous walk touched
  if (lastDem && lastDemTopo === topo) {
    const fin = lastDem.finalized;
    for (let i = 0; i < fin.length; i++) s.slotOf[fin[i]] = -1;
  }
  for (let i = 0; i < s.touchedCount; i++) {
    const v = s.touched[i];
    s.dist[v] = Infinity;
    s.state[v] = 0;
  }
  s.touchedCount = 0;

  // 1. Find seed triangle under the drop point
  const bvh = warmMeshBVH(mesh);
  let seedTri = -1;
  const lift = 0.25;
  if (
    raycastBVH(bvh, p.x + n.x * lift, p.y + n.y * lift, p.z + n.z * lift, -n.x, -n.y, -n.z, lift * 3, seedHit)
  ) {
    seedTri = seedHit.tri;
  }
  let seedVerts: number[];
  if (seedTri >= 0) {
    seedVerts = [tris[seedTri * 3], tris[seedTri * 3 + 1], tris[seedTri * 3 + 2]];
  } else {
    // Fallback: nearest vertex
    let best = -1;
    let bestD = Infinity;
    for (let v = 0; v < topo.vertCount; v++) {
      const d = (pos[v * 3] - p.x) ** 2 + (pos[v * 3 + 1] - p.y) ** 2 + (pos[v * 3 + 2] - p.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    if (best < 0) return null;
    seedVerts = [best];
  }

  // Binary min-heap (lazy deletion)
  let heapSize = 0;
  const heapV = s.heapV;
  const heapD = s.heapD;
  const push = (v: number, d: number) => {
    if (heapSize >= heapV.length) return;
    let i = heapSize++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heapD[parent] <= d) break;
      heapV[i] = heapV[parent];
      heapD[i] = heapD[parent];
      i = parent;
    }
    heapV[i] = v;
    heapD[i] = d;
  };
  const pop = (): number => {
    const top = heapV[0];
    const lastV = heapV[--heapSize];
    const lastD = heapD[heapSize];
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      if (l >= heapSize) break;
      const r = l + 1;
      const c = r < heapSize && heapD[r] < heapD[l] ? r : l;
      if (heapD[c] >= lastD) break;
      heapV[i] = heapV[c];
      heapD[i] = heapD[c];
      i = c;
    }
    heapV[i] = lastV;
    heapD[i] = lastD;
    return top;
  };

  const touch = (v: number) => {
    if (s.state[v] === 0 && s.dist[v] === Infinity) s.touched[s.touchedCount++] = v;
  };

  // 2. Seed: project seed vertices straight into the sticker's tangent plane
  for (const v of seedVerts) {
    touch(v);
    const dx = pos[v * 3] - p.x, dy = pos[v * 3 + 1] - p.y, dz = pos[v * 3 + 2] - p.z;
    const a = dx * e1.x + dy * e1.y + dz * e1.z;
    const b = dx * e2.x + dy * e2.y + dz * e2.z;
    const len = Math.hypot(dx, dy, dz);
    const planar = Math.hypot(a, b);
    const sc = planar > 1e-9 ? len / planar : 1;
    s.uv[v * 2] = a * sc;
    s.uv[v * 2 + 1] = b * sc;
    s.dist[v] = len;
    s.state[v] = 2;
    // Transport seed frame into vertex tangent plane
    const vnx = nrm[v * 3], vny = nrm[v * 3 + 1], vnz = nrm[v * 3 + 2];
    const dn = e1.x * vnx + e1.y * vny + e1.z * vnz;
    let fx = e1.x - vnx * dn, fy = e1.y - vny * dn, fz = e1.z - vnz * dn;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    s.frame[v * 3] = fx;
    s.frame[v * 3 + 1] = fy;
    s.frame[v * 3 + 2] = fz;
  }
  for (const v of seedVerts) {
    for (let k = nbrStart[v]; k < nbrStart[v + 1]; k++) {
      const w = nbrList[k];
      if (s.state[w] === 2) continue;
      const d = s.dist[v] + Math.hypot(pos[w * 3] - pos[v * 3], pos[w * 3 + 1] - pos[v * 3 + 1], pos[w * 3 + 2] - pos[v * 3 + 2]);
      touch(w);
      if (d < s.dist[w]) {
        s.dist[w] = d;
        s.state[w] = 1;
        push(w, d);
      }
    }
  }

  const finalized: number[] = [...seedVerts];

  // 3. Dijkstra front; each vertex's coords = upwind average of its finalized neighbors'
  //    coords + the edge vector expressed in that neighbor's transported tangent frame
  while (heapSize > 0) {
    const d0 = heapD[0];
    const v = pop();
    if (s.state[v] === 2 || d0 > s.dist[v] + 1e-7) continue;
    if (d0 > radius) break;

    const vx = pos[v * 3], vy = pos[v * 3 + 1], vz = pos[v * 3 + 2];
    const vnx = nrm[v * 3], vny = nrm[v * 3 + 1], vnz = nrm[v * 3 + 2];

    let su = 0, sv = 0, sw = 0;
    let fx = 0, fy = 0, fz = 0;
    for (let k = nbrStart[v]; k < nbrStart[v + 1]; k++) {
      const q = nbrList[k];
      if (s.state[q] !== 2) continue;
      const qnx = nrm[q * 3], qny = nrm[q * 3 + 1], qnz = nrm[q * 3 + 2];
      const q1x = s.frame[q * 3], q1y = s.frame[q * 3 + 1], q1z = s.frame[q * 3 + 2];
      // e2q = nq x e1q
      const q2x = qny * q1z - qnz * q1y;
      const q2y = qnz * q1x - qnx * q1z;
      const q2z = qnx * q1y - qny * q1x;

      const dx = vx - pos[q * 3], dy = vy - pos[q * 3 + 1], dz = vz - pos[q * 3 + 2];
      const len = Math.hypot(dx, dy, dz);
      let a = dx * q1x + dy * q1y + dz * q1z;
      let b = dx * q2x + dy * q2y + dz * q2z;
      const planar = Math.hypot(a, b);
      if (planar > 1e-9) {
        a *= len / planar;
        b *= len / planar;
      }
      const w = 1 / (len + 1e-6);
      su += (s.uv[q * 2] + a) * w;
      sv += (s.uv[q * 2 + 1] + b) * w;
      sw += w;

      // Parallel-transport e1q into v's tangent plane
      const dn = q1x * vnx + q1y * vny + q1z * vnz;
      fx += (q1x - vnx * dn) * w;
      fy += (q1y - vny * dn) * w;
      fz += (q1z - vnz * dn) * w;
    }
    if (sw <= 0) continue;

    s.uv[v * 2] = su / sw;
    s.uv[v * 2 + 1] = sv / sw;
    const fl = Math.hypot(fx, fy, fz) || 1;
    s.frame[v * 3] = fx / fl;
    s.frame[v * 3 + 1] = fy / fl;
    s.frame[v * 3 + 2] = fz / fl;
    s.state[v] = 2;
    finalized.push(v);

    for (let k = nbrStart[v]; k < nbrStart[v + 1]; k++) {
      const w = nbrList[k];
      if (s.state[w] === 2) continue;
      const d = s.dist[v] + Math.hypot(pos[w * 3] - vx, pos[w * 3 + 1] - vy, pos[w * 3 + 2] - vz);
      touch(w);
      if (d < s.dist[w]) {
        s.dist[w] = d;
        s.state[w] = 1;
        push(w, d);
      }
    }
  }

  // 4. Snapshot region (scratch gets reused by the next walk)
  const slotOf = s.slotOf;
  const slotUv = new Float32Array(finalized.length * 2);
  const slotDist = new Float32Array(finalized.length);
  for (let i = 0; i < finalized.length; i++) {
    const v = finalized[i];
    slotOf[v] = i;
    slotUv[i * 2] = s.uv[v * 2];
    slotUv[i * 2 + 1] = s.uv[v * 2 + 1];
    slotDist[i] = s.dist[v];
  }

  const triMark = s.triMark;
  const region: number[] = [];
  for (const v of finalized) {
    for (let k = vtStart[v]; k < vtStart[v + 1]; k++) {
      const t = vtList[k];
      if (triMark[t]) continue;
      triMark[t] = 1;
      if (slotOf[tris[t * 3]] >= 0 && slotOf[tris[t * 3 + 1]] >= 0 && slotOf[tris[t * 3 + 2]] >= 0) {
        region.push(t);
      }
    }
  }
  for (const v of finalized) {
    for (let k = vtStart[v]; k < vtStart[v + 1]; k++) triMark[vtList[k]] = 0;
  }

  const result: DemResult = {
    key,
    radius,
    regionTris: new Int32Array(region),
    slotOf,
    finalized: Int32Array.from(finalized),
    slotUv,
    slotDist,
  };
  lastDem = result;
  lastDemTopo = topo;
  return result;
}

export interface GeodesicDrapeOptions {
  segments?: number;
  /**
   * How far (along the surface) to walk from the drop point. Pass the same value for a
   * sticker and its soft shadow so both share one walk; grid points beyond it (only the
   * shadow's transparent penumbra) are smoothly extrapolated.
   */
  walkRadius?: number;
}

/** Walk radius that fully covers a sticker of this size (with some margin) */
export function stickerWalkRadius(aspect: number, scale: number): number {
  const clampedAspect = Math.min(Math.max(aspect, 0.55), 1.75);
  return 0.5 * Math.hypot(scale * clampedAspect, scale) * 1.6 + 0.06;
}

/**
 * Drapes an (N+1)x(N+1) sticker grid onto the surface via the geodesic exponential map.
 * `surfaceLift` offsets every vertex along the smooth surface normal (avoids z-fighting).
 */
export function buildGeodesicStickerDecal(
  targetMesh: THREE.Mesh,
  localPos: THREE.Vector3,
  localNormal: THREE.Vector3,
  aspect: number,
  scale: number,
  twist: number,
  surfaceLift = 0.0085,
  options: GeodesicDrapeOptions = {},
): THREE.BufferGeometry {
  const topo = warmSurfaceTopology(targetMesh);
  const segs = options.segments ?? 34;
  const cols = segs + 1;
  const vertCount = cols * cols;

  const clampedAspect = Math.min(Math.max(aspect, 0.55), 1.75);
  const projW = scale * clampedAspect;
  const projH = scale;

  // Tangent frame (identical convention to the ray drape so twist/orientation match)
  const n = localNormal.clone().normalize();
  const upRef = Math.abs(n.y) > 0.94 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const baseRight = new THREE.Vector3().crossVectors(upRef, n).normalize();
  const baseUp = new THREE.Vector3().crossVectors(n, baseRight).normalize();
  const cosT = Math.cos(twist);
  const sinT = Math.sin(twist);
  const e1 = baseRight.clone().multiplyScalar(cosT).addScaledVector(baseUp, sinT);
  const e2 = new THREE.Vector3().crossVectors(n, e1).normalize();

  const radius = options.walkRadius ?? stickerWalkRadius(aspect, scale);
  const dem = runExponentialMap(targetMesh, topo, localPos, n, e1, e2, radius);

  const positions = new Float32Array(vertCount * 3);
  const liftDir = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const found = new Uint8Array(vertCount);
  const bestDist = new Float32Array(vertCount).fill(Infinity);

  const cellW = projW / segs;
  const cellH = projH / segs;
  const halfW = projW / 2;
  const halfH = projH / 2;

  if (dem) {
    const { pos, nrm, tris } = topo;
    const { regionTris, slotOf, slotUv, slotDist } = dem;
    const pad = 1e-4;

    // Rasterize each region triangle (in 2D exponential-map space) onto the sticker grid
    for (let r = 0; r < regionTris.length; r++) {
      const t = regionTris[r];
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const sa = slotOf[a], sb = slotOf[b], sc = slotOf[c];
      const ax = slotUv[sa * 2], ay = slotUv[sa * 2 + 1];
      const bx = slotUv[sb * 2], by = slotUv[sb * 2 + 1];
      const cx = slotUv[sc * 2], cy = slotUv[sc * 2 + 1];

      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
      const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy);
      if (maxX < -halfW - pad || minX > halfW + pad || maxY < -halfH - pad || minY > halfH + pad) continue;

      const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(denom) < 1e-12) continue;
      const triDist = (slotDist[sa] + slotDist[sb] + slotDist[sc]) / 3;

      const ix0 = Math.max(0, Math.ceil((minX + halfW) / cellW - 1e-6));
      const ix1 = Math.min(segs, Math.floor((maxX + halfW) / cellW + 1e-6));
      const iy0 = Math.max(0, Math.ceil((minY + halfH) / cellH - 1e-6));
      const iy1 = Math.min(segs, Math.floor((maxY + halfH) / cellH + 1e-6));

      for (let iy = iy0; iy <= iy1; iy++) {
        const gy = iy * cellH - halfH;
        for (let ix = ix0; ix <= ix1; ix++) {
          const idx = iy * cols + ix;
          // Where the surface folds over itself in 2D, the geodesically nearest sheet wins
          if (triDist >= bestDist[idx]) continue;
          const gx = ix * cellW - halfW;
          const w0 = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) / denom;
          const w1 = ((cy - ay) * (gx - cx) + (ax - cx) * (gy - cy)) / denom;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5) continue;

          let nx = w0 * nrm[a * 3] + w1 * nrm[b * 3] + w2 * nrm[c * 3];
          let ny = w0 * nrm[a * 3 + 1] + w1 * nrm[b * 3 + 1] + w2 * nrm[c * 3 + 1];
          let nz = w0 * nrm[a * 3 + 2] + w1 * nrm[b * 3 + 2] + w2 * nrm[c * 3 + 2];
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;

          const b3 = idx * 3;
          positions[b3] = w0 * pos[a * 3] + w1 * pos[b * 3] + w2 * pos[c * 3];
          positions[b3 + 1] = w0 * pos[a * 3 + 1] + w1 * pos[b * 3 + 1] + w2 * pos[c * 3 + 1];
          positions[b3 + 2] = w0 * pos[a * 3 + 2] + w1 * pos[b * 3 + 2] + w2 * pos[c * 3 + 2];
          liftDir[b3] = nx;
          liftDir[b3 + 1] = ny;
          liftDir[b3 + 2] = nz;
          found[idx] = 1;
          bestDist[idx] = triDist;
        }
      }
    }
  }

  // Any grid point the walk did not reach (only if the region radius was too small, or
  // a hole in the mesh): fill from its found neighbors so the sheet never tears
  let missing = 0;
  for (let i = 0; i < vertCount; i++) if (!found[i]) missing++;
  if (missing === vertCount) {
    // Total failure: flat card on the tangent plane
    for (let iy = 0; iy < cols; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        const idx = iy * cols + ix;
        const gx = ix * cellW - halfW;
        const gy = iy * cellH - halfH;
        positions[idx * 3] = localPos.x + e1.x * gx + e2.x * gy;
        positions[idx * 3 + 1] = localPos.y + e1.y * gx + e2.y * gy;
        positions[idx * 3 + 2] = localPos.z + e1.z * gx + e2.z * gy;
        liftDir[idx * 3] = n.x;
        liftDir[idx * 3 + 1] = n.y;
        liftDir[idx * 3 + 2] = n.z;
      }
    }
  } else {
    let guard = 0;
    while (missing > 0 && guard++ < cols * 2) {
      const newly: number[] = [];
      for (let iy = 0; iy < cols; iy++) {
        for (let ix = 0; ix < cols; ix++) {
          const idx = iy * cols + ix;
          if (found[idx]) continue;
          // Copy from found neighbors (no linear extrapolation: it spikes into the air)
          let sx = 0, sy = 0, sz = 0, lx = 0, ly = 0, lz = 0, cnt = 0;
          const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
          for (const [ddx, ddy] of dirs) {
            const x1 = ix + ddx, y1 = iy + ddy;
            if (x1 < 0 || x1 > segs || y1 < 0 || y1 > segs) continue;
            const i1 = y1 * cols + x1;
            if (!found[i1]) continue;
            sx += positions[i1 * 3];
            sy += positions[i1 * 3 + 1];
            sz += positions[i1 * 3 + 2];
            lx += liftDir[i1 * 3]; ly += liftDir[i1 * 3 + 1]; lz += liftDir[i1 * 3 + 2];
            cnt++;
          }
          if (cnt > 0) {
            positions[idx * 3] = sx / cnt;
            positions[idx * 3 + 1] = sy / cnt;
            positions[idx * 3 + 2] = sz / cnt;
            const ll = Math.hypot(lx, ly, lz) || 1;
            liftDir[idx * 3] = lx / ll;
            liftDir[idx * 3 + 1] = ly / ll;
            liftDir[idx * 3 + 2] = lz / ll;
            newly.push(idx);
          }
        }
      }
      if (newly.length === 0) break;
      for (const idx of newly) found[idx] = 1;
      missing -= newly.length;
    }
  }

  // Vinyl bridging: real stickers hug convex bumps but span across concave creases (where the
  // paw meets the belly, the mouth cleft, the eye dimples) instead of diving into them.
  // Outward-only Laplacian: a vertex only ever moves AWAY from the surface toward its
  // neighbors' average, so convex areas stay glued and nothing can sink into the clay.
  {
    const iters = Math.max(2, Math.round(14 * (segs / 44) * (segs / 44)));
    const tmp = new Float32Array(positions.length);
    for (let it = 0; it < iters; it++) {
      tmp.set(positions);
      for (let iy = 0; iy < cols; iy++) {
        for (let ix = 0; ix < cols; ix++) {
          const idx = iy * cols + ix;
          let ax = 0, ay = 0, az = 0, cnt = 0;
          if (ix > 0) { const j = (idx - 1) * 3; ax += tmp[j]; ay += tmp[j + 1]; az += tmp[j + 2]; cnt++; }
          if (ix < segs) { const j = (idx + 1) * 3; ax += tmp[j]; ay += tmp[j + 1]; az += tmp[j + 2]; cnt++; }
          if (iy > 0) { const j = (idx - cols) * 3; ax += tmp[j]; ay += tmp[j + 1]; az += tmp[j + 2]; cnt++; }
          if (iy < segs) { const j = (idx + cols) * 3; ax += tmp[j]; ay += tmp[j + 1]; az += tmp[j + 2]; cnt++; }
          if (cnt < 2) continue;
          const b3 = idx * 3;
          const dx = ax / cnt - tmp[b3];
          const dy = ay / cnt - tmp[b3 + 1];
          const dz = az / cnt - tmp[b3 + 2];
          // Only the outward (normal) component of the pull, and only when it points outward
          const out = dx * liftDir[b3] + dy * liftDir[b3 + 1] + dz * liftDir[b3 + 2];
          if (out > 0) {
            positions[b3] += liftDir[b3] * out;
            positions[b3 + 1] += liftDir[b3 + 1] * out;
            positions[b3 + 2] += liftDir[b3 + 2] * out;
          }
        }
      }
    }
  }

  // Light smoothing of lift directions so the press/peel motion is silky over creases
  const smoothLift = new Float32Array(liftDir);
  for (let iy = 0; iy < cols; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const idx = iy * cols + ix;
      let x = liftDir[idx * 3] * 2, y = liftDir[idx * 3 + 1] * 2, z = liftDir[idx * 3 + 2] * 2;
      if (ix > 0) { x += liftDir[(idx - 1) * 3]; y += liftDir[(idx - 1) * 3 + 1]; z += liftDir[(idx - 1) * 3 + 2]; }
      if (ix < segs) { x += liftDir[(idx + 1) * 3]; y += liftDir[(idx + 1) * 3 + 1]; z += liftDir[(idx + 1) * 3 + 2]; }
      if (iy > 0) { x += liftDir[(idx - cols) * 3]; y += liftDir[(idx - cols) * 3 + 1]; z += liftDir[(idx - cols) * 3 + 2]; }
      if (iy < segs) { x += liftDir[(idx + cols) * 3]; y += liftDir[(idx + cols) * 3 + 1]; z += liftDir[(idx + cols) * 3 + 2]; }
      const l = Math.hypot(x, y, z) || 1;
      smoothLift[idx * 3] = x / l;
      smoothLift[idx * 3 + 1] = y / l;
      smoothLift[idx * 3 + 2] = z / l;
    }
  }

  const basePos = new Float32Array(vertCount * 3);
  for (let i = 0; i < vertCount; i++) {
    const b3 = i * 3;
    basePos[b3] = positions[b3] + smoothLift[b3] * surfaceLift;
    basePos[b3 + 1] = positions[b3 + 1] + smoothLift[b3 + 1] * surfaceLift;
    basePos[b3 + 2] = positions[b3 + 2] + smoothLift[b3 + 2] * surfaceLift;
    positions[b3] = basePos[b3];
    positions[b3 + 1] = basePos[b3 + 1];
    positions[b3 + 2] = basePos[b3 + 2];
  }

  for (let iy = 0; iy < cols; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const idx = iy * cols + ix;
      uvs[idx * 2] = ix / segs;
      uvs[idx * 2 + 1] = iy / segs;
    }
  }

  const indices = new Uint16Array(segs * segs * 6);
  let ptr = 0;
  for (let iy = 0; iy < segs; iy++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = a;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const meta: DrapedGridMeta = { segs, basePos, liftDir: smoothLift };
  geo.userData.gridMeta = meta;
  return geo;
}
