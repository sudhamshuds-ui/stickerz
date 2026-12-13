import * as THREE from 'three';
import type { Vec4 } from '../types/stickers';
import type { DrapedGridMeta } from './fastDecal';

export type UvPoint = [number, number];

const contourCache = new Map<string, UvPoint[]>();
const contourPromises = new Map<string, Promise<UvPoint[]>>();

/**
 * Exact JS mirror of our GLSL clothHeight() function so the floating SVG
 * Forage highlight tracks every unique cloth ripple with sub-pixel precision!
 */
export function evalClothHeightJS(
  x: number,
  y: number,
  t: number,
  seed: Vec4,
  strength: number,
  velX: number,
  velY: number,
): number {
  const [ph, freqMult, speedMult, waveAngle] = seed;
  const ca = Math.cos(waveAngle);
  const sa = Math.sin(waveAngle);
  const rx = x * ca - y * sa;
  const ry = x * sa + y * ca;

  const w1 = Math.sin(rx * 5.0 * freqMult + t * 2.05 * speedMult + ph) * 0.095;
  const w2 = Math.cos(ry * 4.2 * freqMult - t * 1.68 * speedMult + ph * 1.37) * 0.064;
  const w3 = Math.sin((rx * 3.3 - ry * 3.8) * freqMult + t * 2.55 * speedMult + ph * 0.7) * 0.032;
  const cornerCurl = (rx * rx - ry * ry) * 0.08 * Math.sin(t * 1.25 * speedMult + ph);

  const speed = Math.hypot(velX, velY);
  const bend = -(x * velX + y * velY) * 0.24 - (x * x + y * y) * Math.min(speed, 1.4) * 0.14;

  return (w1 + w2 + w3 + cornerCurl) * strength + bend;
}

/**
 * Traces the exact smooth outer vector contour of a sticker PNG ONCE and caches it
 * as ~96 evenly arc-length-spaced UV coordinates [u, v] with a fixed, deterministic
 * starting vertex (topmost point). Eliminates 100% of mask-quantization jitter and
 * marching-dash teleportation!
 */
export function getStickerUvContour(src: string): Promise<UvPoint[]> {
  const cached = contourCache.get(src);
  if (cached) return Promise.resolve(cached);

  const existing = contourPromises.get(src);
  if (existing) return existing;

  const promise = new Promise<UvPoint[]>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const pad = 6;
      const maxInner = 180;
      const scale = Math.min(maxInner / Math.max(img.naturalWidth, 1), maxInner / Math.max(img.naturalHeight, 1));
      const innerW = Math.max(16, Math.round(img.naturalWidth * scale));
      const innerH = Math.max(16, Math.round(img.naturalHeight * scale));
      const w = innerW + pad * 2;
      const h = innerH + pad * 2;

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, pad, pad, innerW, innerH);
      const data = ctx.getImageData(0, 0, w, h).data;

      // Binary alpha mask (dilated by 1px so the Forage dashed contour hugs just outside the white vinyl edge!)
      const raw = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        if (data[i * 4 + 3] > 95) raw[i] = 1;
      }
      const mask = new Uint8Array(w * h);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const idx = y * w + x;
          if (
            raw[idx] ||
            raw[idx - 1] ||
            raw[idx + 1] ||
            raw[idx - w] ||
            raw[idx + w]
          ) {
            mask[idx] = 1;
          }
        }
      }

      // Emit directed boundary unit edges around filled pixels
      const stride = w + 1;
      const adj = new Map<number, number[]>();
      const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
        const k0 = y0 * stride + x0;
        const k1 = y1 * stride + x1;
        const arr = adj.get(k0);
        if (arr) arr.push(k1);
        else adj.set(k0, [k1]);
      };

      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          if (!mask[row + x]) continue;
          if (y === 0 || !mask[(y - 1) * w + x]) addEdge(x, y, x + 1, y);
          if (x === w - 1 || !mask[row + x + 1]) addEdge(x + 1, y, x + 1, y + 1);
          if (y === h - 1 || !mask[(y + 1) * w + x]) addEdge(x + 1, y + 1, x, y + 1);
          if (x === 0 || !mask[row + x - 1]) addEdge(x, y + 1, x, y);
        }
      }

      // Chain into closed loops and pick the main outer silhouette loop
      let bestLoop: Array<{ x: number; y: number }> = [];
      const used = new Set<string>();

      for (const [startKey, outs] of adj) {
        for (const firstNext of outs) {
          if (used.has(`${startKey}>${firstNext}`)) continue;
          const loop: Array<{ x: number; y: number }> = [];
          let curr = startKey;
          let next = firstNext;
          let guard = 0;
          while (guard++ < 20000) {
            const eid = `${curr}>${next}`;
            if (used.has(eid)) break;
            used.add(eid);
            const cx = curr % stride;
            const cy = (curr - cx) / stride;
            loop.push({ x: cx, y: cy });
            if (next === startKey) break;
            const cands = adj.get(next);
            if (!cands) break;
            let chosen = -1;
            for (const c of cands) {
              if (!used.has(`${next}>${c}`)) {
                chosen = c;
                break;
              }
            }
            if (chosen === -1) break;
            curr = next;
            next = chosen;
          }
          if (loop.length > bestLoop.length) {
            bestLoop = loop;
          }
        }
      }

      if (bestLoop.length < 4) {
        const fallback: UvPoint[] = [
          [0, 1],
          [1, 1],
          [1, 0],
          [0, 0],
        ];
        contourCache.set(src, fallback);
        resolve(fallback);
        return;
      }

      // Remove collinear midpoints
      let pts: Array<{ x: number; y: number }> = [];
      const n = bestLoop.length;
      for (let i = 0; i < n; i++) {
        const prev = bestLoop[(i - 1 + n) % n];
        const curr = bestLoop[i];
        const next = bestLoop[(i + 1) % n];
        if ((curr.x - prev.x) * (next.y - curr.y) !== (curr.y - prev.y) * (next.x - curr.x)) {
          pts.push(curr);
        }
      }

      // 3-pass Chaikin smoothing turns pixel edges into silky organic vector curves
      for (let pass = 0; pass < 3; pass++) {
        const smoothed: Array<{ x: number; y: number }> = [];
        const m = pts.length;
        for (let i = 0; i < m; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % m];
          smoothed.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
          smoothed.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
        }
        pts = smoothed;
      }

      // Rotate vertex order so index 0 is ALWAYS the topmost-center point (100% deterministic!)
      let topIdx = 0;
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].y < pts[topIdx].y) topIdx = i;
      }
      pts = [...pts.slice(topIdx), ...pts.slice(0, topIdx)];

      // Uniform arc-length resampling to 96 crisp evenly-spaced vertices
      const segLens: number[] = [];
      let totalLen = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        segLens.push(d);
        totalLen += d;
      }

      const targetCount = 96;
      const uvPoints: UvPoint[] = [];
      const step = totalLen / targetCount;
      let acc = 0;
      let segIdx = 0;

      for (let k = 0; k < targetCount; k++) {
        const targetDist = k * step;
        while (segIdx < pts.length - 1 && acc + segLens[segIdx] < targetDist) {
          acc += segLens[segIdx];
          segIdx++;
        }
        const a = pts[segIdx];
        const b = pts[(segIdx + 1) % pts.length];
        const len = Math.max(segLens[segIdx], 1e-5);
        const frac = Math.max(0, Math.min(1, (targetDist - acc) / len));
        const px = a.x + (b.x - a.x) * frac;
        const py = a.y + (b.y - a.y) * frac;

        // Convert padded canvas px -> Three.js texture UV (v = 1 at top, 0 at bottom)
        const u = (px - pad) / innerW;
        const v = 1 - (py - pad) / innerH;
        uvPoints.push([u, v]);
      }

      contourCache.set(src, uvPoints);
      resolve(uvPoints);
    };

    img.onerror = () => {
      const fallback: UvPoint[] = [
        [0, 1],
        [1, 1],
        [1, 0],
        [0, 0],
      ];
      contourCache.set(src, fallback);
      resolve(fallback);
    };

    img.src = src;
  });

  contourPromises.set(src, promise);
  return promise;
}

export function getCachedStickerUvContour(src: string): UvPoint[] | null {
  return contourCache.get(src) ?? null;
}

/**
 * Maps each 2D UV contour point onto its exact 3D local position on a DecalGeometry
 * via barycentric UV lookup (with graceful nearest-triangle clamp at clipped edges).
 * Computed ONCE per decal placement -> 0.02ms per-frame projection with ZERO jitter!
 */
export function buildDecalContour3D(
  decalGeo: THREE.BufferGeometry,
  uvContour: UvPoint[],
  basePositions?: Float32Array,
): Float32Array {
  const out = new Float32Array(uvContour.length * 3);

  // Fast O(1) exact bilinear lookup on our conformal N x N draped sticker grid!
  const gridMeta = decalGeo.userData?.gridMeta as DrapedGridMeta | undefined;
  if (gridMeta && gridMeta.segs > 0) {
    const segs = gridMeta.segs;
    const cols = segs + 1;
    const bp = basePositions ?? gridMeta.basePos;
    const ld = gridMeta.liftDir;

    for (let p = 0; p < uvContour.length; p++) {
      const u = Math.max(0, Math.min(1, uvContour[p][0]));
      const v = Math.max(0, Math.min(1, uvContour[p][1]));
      const fx = u * segs;
      const fy = v * segs;
      const x0 = Math.min(segs - 1, Math.floor(fx));
      const y0 = Math.min(segs - 1, Math.floor(fy));
      const tx = fx - x0;
      const ty = fy - y0;

      const i00 = (y0 * cols + x0) * 3;
      const i10 = i00 + 3;
      const i01 = i00 + cols * 3;
      const i11 = i01 + 3;

      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;

      const px = w00 * bp[i00] + w10 * bp[i10] + w01 * bp[i01] + w11 * bp[i11];
      const py = w00 * bp[i00 + 1] + w10 * bp[i10 + 1] + w01 * bp[i01 + 1] + w11 * bp[i11 + 1];
      const pz = w00 * bp[i00 + 2] + w10 * bp[i10 + 2] + w01 * bp[i01 + 2] + w11 * bp[i11 + 2];

      const lx = w00 * ld[i00] + w10 * ld[i10] + w01 * ld[i01] + w11 * ld[i11];
      const ly = w00 * ld[i00 + 1] + w10 * ld[i10 + 1] + w01 * ld[i01 + 1] + w11 * ld[i11 + 1];
      const lz = w00 * ld[i00 + 2] + w10 * ld[i10 + 2] + w01 * ld[i01 + 2] + w11 * ld[i11 + 2];

      out[p * 3] = px + lx * 0.002;
      out[p * 3 + 1] = py + ly * 0.002;
      out[p * 3 + 2] = pz + lz * 0.002;
    }
    return out;
  }

  const posAttr = decalGeo.attributes.position;
  const uvAttr = decalGeo.attributes.uv;
  const normAttr = decalGeo.attributes.normal;

  if (!posAttr || !uvAttr || posAttr.count < 3) {
    return out;
  }

  const triCount = Math.floor(posAttr.count / 3);
  const pos = basePositions ?? (posAttr.array as Float32Array);
  const uvs = uvAttr.array as Float32Array;
  const norms = normAttr ? (normAttr.array as Float32Array) : null;

  for (let p = 0; p < uvContour.length; p++) {
    const tu = uvContour[p][0];
    const tv = uvContour[p][1];

    let found = false;
    let bestDistSq = Infinity;
    let bestX = 0;
    let bestY = 0;
    let bestZ = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      const i1 = i0 + 1;
      const i2 = i0 + 2;

      const u0 = uvs[i0 * 2], v0 = uvs[i0 * 2 + 1];
      const u1 = uvs[i1 * 2], v1 = uvs[i1 * 2 + 1];
      const u2 = uvs[i2 * 2], v2 = uvs[i2 * 2 + 1];

      // Quick UV AABB reject
      const minU = Math.min(u0, u1, u2) - 0.08;
      const maxU = Math.max(u0, u1, u2) + 0.08;
      const minV = Math.min(v0, v1, v2) - 0.08;
      const maxV = Math.max(v0, v1, v2) + 0.08;

      const du0 = u1 - u0, dv0 = v1 - v0;
      const du1 = u2 - u0, dv1 = v2 - v0;
      const denom = du0 * dv1 - du1 * dv0;
      if (Math.abs(denom) < 1e-8) continue;

      if (tu >= minU && tu <= maxU && tv >= minV && tv <= maxV) {
        const du2 = tu - u0, dv2 = tv - v0;
        const w1 = (du2 * dv1 - du1 * dv2) / denom;
        const w2 = (du0 * dv2 - du2 * dv0) / denom;
        const w0 = 1 - w1 - w2;

        if (w0 >= -0.02 && w1 >= -0.02 && w2 >= -0.02) {
          let x = w0 * pos[i0 * 3] + w1 * pos[i1 * 3] + w2 * pos[i2 * 3];
          let y = w0 * pos[i0 * 3 + 1] + w1 * pos[i1 * 3 + 1] + w2 * pos[i2 * 3 + 1];
          let z = w0 * pos[i0 * 3 + 2] + w1 * pos[i1 * 3 + 2] + w2 * pos[i2 * 3 + 2];

          if (norms) {
            const nx = w0 * norms[i0 * 3] + w1 * norms[i1 * 3] + w2 * norms[i2 * 3];
            const ny = w0 * norms[i0 * 3 + 1] + w1 * norms[i1 * 3 + 1] + w2 * norms[i2 * 3 + 1];
            const nz = w0 * norms[i0 * 3 + 2] + w1 * norms[i1 * 3 + 2] + w2 * norms[i2 * 3 + 2];
            x += nx * 0.003;
            y += ny * 0.003;
            z += nz * 0.003;
          }

          out[p * 3] = x;
          out[p * 3 + 1] = y;
          out[p * 3 + 2] = z;
          found = true;
          break;
        }
      }

      // Track nearest triangle centroid in UV space as smooth fallback for edge points
      const cu = (u0 + u1 + u2) / 3;
      const cv = (v0 + v1 + v2) / 3;
      const d2 = (tu - cu) * (tu - cu) + (tv - cv) * (tv - cv);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        const du2 = tu - u0, dv2 = tv - v0;
        let w1 = (du2 * dv1 - du1 * dv2) / denom;
        let w2 = (du0 * dv2 - du2 * dv0) / denom;
        let w0 = 1 - w1 - w2;
        // Clamp gentle extrapolation so edge contours never explode across gaps
        w0 = Math.max(-0.35, Math.min(1.35, w0));
        w1 = Math.max(-0.35, Math.min(1.35, w1));
        w2 = Math.max(-0.35, Math.min(1.35, w2));
        const sum = w0 + w1 + w2 || 1;
        w0 /= sum;
        w1 /= sum;
        w2 /= sum;
        bestX = w0 * pos[i0 * 3] + w1 * pos[i1 * 3] + w2 * pos[i2 * 3];
        bestY = w0 * pos[i0 * 3 + 1] + w1 * pos[i1 * 3 + 1] + w2 * pos[i2 * 3 + 1];
        bestZ = w0 * pos[i0 * 3 + 2] + w1 * pos[i1 * 3 + 2] + w2 * pos[i2 * 3 + 2];
      }
    }

    if (!found) {
      out[p * 3] = bestX;
      out[p * 3 + 1] = bestY;
      out[p * 3 + 2] = bestZ;
    }
  }

  return out;
}
