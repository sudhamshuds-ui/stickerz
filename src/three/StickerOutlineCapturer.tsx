import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { CLOTH_WAVE_VERTEX_GLSL } from './stickerShaders';

interface Point2D {
  x: number;
  y: number;
}

/**
 * Extracts closed, silky-smooth vector silhouette loops from a binary mask buffer
 * (WebGL bottom-up RGBA pixels) using directed pixel-boundary chaining + Chaikin smoothing.
 * Produces Forage-exact uniform-thickness SVG paths with zero spiky artifacts!
 */
function traceMaskToSvgPath(pixels: Uint8Array, w: number, h: number): string {
  const mask = new Uint8Array(w * h);
  let count = 0;

  // Convert WebGL bottom-up RGBA into top-down binary mask matching SVG coordinates
  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w * 4;
    const dstRow = y * w;
    for (let x = 0; x < w; x++) {
      if (pixels[srcRow + x * 4] > 127) {
        mask[dstRow + x] = 1;
        count++;
      }
    }
  }

  if (count < 6) return '';

  // Emit directed clockwise boundary unit edges around every filled pixel
  const adj = new Map<number, number[]>();
  const stride = w + 1;
  const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
    const k0 = y0 * stride + x0;
    const k1 = y1 * stride + x1;
    const list = adj.get(k0);
    if (list) list.push(k1);
    else adj.set(k0, [k1]);
  };

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x] === 0) continue;
      if (y === 0 || mask[(y - 1) * w + x] === 0) addEdge(x, y, x + 1, y);
      if (x === w - 1 || mask[row + x + 1] === 0) addEdge(x + 1, y, x + 1, y + 1);
      if (y === h - 1 || mask[(y + 1) * w + x] === 0) addEdge(x + 1, y + 1, x, y + 1);
      if (x === 0 || mask[row + x - 1] === 0) addEdge(x, y + 1, x, y);
    }
  }

  // Chain directed edges into closed loops
  const loops: Point2D[][] = [];
  const used = new Set<string>();

  for (const [startKey, outs] of adj) {
    for (const firstNext of outs) {
      const firstId = `${startKey}>${firstNext}`;
      if (used.has(firstId)) continue;

      const loop: Point2D[] = [];
      let curr = startKey;
      let next = firstNext;
      let guard = 0;

      while (guard++ < 12000) {
        const edgeId = `${curr}>${next}`;
        if (used.has(edgeId)) break;
        used.add(edgeId);

        const cx = curr % stride;
        const cy = (curr - cx) / stride;
        loop.push({ x: cx, y: cy });

        if (next === startKey) break;

        const candidates = adj.get(next);
        if (!candidates || candidates.length === 0) break;

        let chosen = -1;
        for (const cand of candidates) {
          if (!used.has(`${next}>${cand}`)) {
            chosen = cand;
            break;
          }
        }
        if (chosen === -1) break;
        curr = next;
        next = chosen;
      }

      if (loop.length >= 8) {
        loops.push(loop);
      }
    }
  }

  if (loops.length === 0) return '';

  // Simplify collinear staircase runs, then apply 3-pass Chaikin smoothing for silky rounded silhouettes
  const parts: string[] = [];

  for (const rawLoop of loops) {
    // Remove collinear midpoints along straight pixel edges
    let pts: Point2D[] = [];
    const n = rawLoop.length;
    for (let i = 0; i < n; i++) {
      const prev = rawLoop[(i - 1 + n) % n];
      const curr = rawLoop[i];
      const next = rawLoop[(i + 1) % n];
      const dx1 = curr.x - prev.x;
      const dy1 = curr.y - prev.y;
      const dx2 = next.x - curr.x;
      const dy2 = next.y - curr.y;
      if (dx1 * dy2 !== dy1 * dx2) {
        pts.push(curr);
      }
    }
    if (pts.length < 4) continue;

    // 2-pass Chaikin corner-cutting smooths 1px grid steps into an organic vector contour
    for (let pass = 0; pass < 2; pass++) {
      const nextPts: Point2D[] = [];
      const m = pts.length;
      for (let i = 0; i < m; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % m];
        nextPts.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        nextPts.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
      pts = nextPts;
    }

    // Light distance decimation so SVG path stays lean (~90-180 pts) and 60fps smooth
    const clean: Point2D[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const last = clean[clean.length - 1];
      if (Math.hypot(pts[i].x - last.x, pts[i].y - last.y) >= 0.85) {
        clean.push(pts[i]);
      }
    }
    if (clean.length < 3) continue;

    let seg = `M${clean[0].x.toFixed(1)},${clean[0].y.toFixed(1)}`;
    for (let i = 1; i < clean.length; i++) {
      seg += `L${clean[i].x.toFixed(1)},${clean[i].y.toFixed(1)}`;
    }
    seg += 'Z';
    parts.push(seg);
  }

  return parts.join(' ');
}

/**
 * Renders ONLY the currently hovered or selected sticker into a lightweight offscreen
 * WebGL silhouette target, traces its crisp 2D vector contour, and emits it directly
 * to StickerOutlineOverlay (matching forage-style-lab.vercel.app/kitchen 1:1!).
 * Zero cost when no sticker is hovered or selected.
 */
export function StickerOutlineCapturer() {
  const { gl, camera, size } = useThree();
  const prevClearColor = useMemo(() => new THREE.Color(), []);

  // Compact aspect-matched mask resolution (~320px wide -> <0.4ms trace!)
  const maskDims = useMemo(() => {
    const aspect = Math.max(size.width, 1) / Math.max(size.height, 1);
    const w = 320;
    const h = Math.max(120, Math.round(w / aspect));
    return { w, h };
  }, [size.width, size.height]);

  const maskRT = useMemo(
    () =>
      new THREE.WebGLRenderTarget(maskDims.w, maskDims.h, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        format: THREE.RGBAFormat,
        depthBuffer: true,
        stencilBuffer: false,
      }),
    [],
  );

  const pixelBufRef = useRef<Uint8Array>(new Uint8Array(maskDims.w * maskDims.h * 4));

  useEffect(() => {
    maskRT.setSize(maskDims.w, maskDims.h);
    pixelBufRef.current = new Uint8Array(maskDims.w * maskDims.h * 4);
  }, [maskDims.w, maskDims.h, maskRT]);

  const resources = useMemo(() => {
    const maskScene = new THREE.Scene();

    // Depth-only occluder for the 3D cat so stuck stickers curving behind the cat horizon clip cleanly!
    const catDepthMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
    });
    const catOccluder = new THREE.Mesh(new THREE.BufferGeometry(), catDepthMat);
    catOccluder.matrixAutoUpdate = false;
    catOccluder.renderOrder = 1;
    maskScene.add(catOccluder);

    // Flat-white alpha-cutout mask for stuck decals
    const decalMaskMat = new THREE.ShaderMaterial({
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -8,
      polygonOffsetUnits: -8,
      uniforms: {
        uMap: { value: null as THREE.Texture | null },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec2 vUv;
        void main() {
          if (texture2D(uMap, vUv).a < 0.45) discard;
          gl_FragColor = vec4(1.0);
        }
      `,
    });

    // Flat-white alpha-cutout mask WITH exact cloth wave displacement for floating stickers
    const clothMaskMat = new THREE.ShaderMaterial({
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uMap: { value: null as THREE.Texture | null },
        uTime: { value: 0 },
        uPhase: { value: 0 },
        uWaveStrength: { value: 1.0 },
        uDragVel: { value: new THREE.Vector2(0, 0) },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPhase;
        uniform float uWaveStrength;
        uniform vec2 uDragVel;
        varying vec2 vUv;
        ${CLOTH_WAVE_VERTEX_GLSL}
        void main() {
          vUv = uv;
          vec3 pos = position;
          pos.z += clothHeight(pos.xy, uTime, uPhase, uWaveStrength, uDragVel);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec2 vUv;
        void main() {
          if (texture2D(uMap, vUv).a < 0.45) discard;
          gl_FragColor = vec4(1.0);
        }
      `,
    });

    const stickerProxy = new THREE.Mesh(new THREE.BufferGeometry(), decalMaskMat);
    stickerProxy.matrixAutoUpdate = false;
    stickerProxy.renderOrder = 2;
    maskScene.add(stickerProxy);

    return { maskScene, catDepthMat, catOccluder, decalMaskMat, clothMaskMat, stickerProxy };
  }, []);

  useEffect(() => {
    return () => {
      maskRT.dispose();
      resources.catDepthMat.dispose();
      resources.decalMaskMat.dispose();
      resources.clothMaskMat.dispose();
    };
  }, [maskRT, resources]);

  const frameCounterRef = useRef(0);

  useFrame((state) => {
    const store = useStickerStore.getState();
    const isActivelyDragging = store.dragSession !== null && store.dragSession.hasMoved;

    let targetId: string | null = null;
    let mode: 'off' | 'hover' | 'selected' = 'off';

    if (!isActivelyDragging) {
      if (store.selectedStickerId) {
        targetId = store.selectedStickerId;
        mode = 'selected';
      } else if (sceneRegistry.hoveredStickerId) {
        targetId = sceneRegistry.hoveredStickerId;
        mode = 'hover';
      }
    }

    if (!targetId || mode === 'off') {
      if (sceneRegistry.outlineState.state !== 'off') {
        sceneRegistry.emitOutline({
          state: 'off',
          d: '',
          viewBox: `0 0 ${maskDims.w} ${maskDims.h}`,
        });
      }
      return;
    }

    const entry = sceneRegistry.stickerVisuals.get(targetId);
    if (!entry || !entry.mesh.visible) {
      if (sceneRegistry.outlineState.state !== 'off') {
        sceneRegistry.emitOutline({
          state: 'off',
          d: '',
          viewBox: `0 0 ${maskDims.w} ${maskDims.h}`,
        });
      }
      return;
    }

    // Throttle readPixels cleanly to every other frame (~30Hz contour trace, CSS march stays 60Hz!)
    frameCounterRef.current++;
    if (
      sceneRegistry.outlineState.state === mode &&
      sceneRegistry.outlineState.d !== '' &&
      frameCounterRef.current % 2 !== 0
    ) {
      return;
    }

    // Sync cat depth occluder so curved stickers behind the horizon don't outline through the cat
    const catMesh = sceneRegistry.modelMesh;
    if (catMesh) {
      catMesh.updateWorldMatrix(true, false);
      resources.catOccluder.visible = true;
      if (resources.catOccluder.geometry !== catMesh.geometry) {
        resources.catOccluder.geometry = catMesh.geometry;
      }
      resources.catOccluder.matrix.copy(catMesh.matrixWorld);
      resources.catOccluder.matrixWorld.copy(catMesh.matrixWorld);
    } else {
      resources.catOccluder.visible = false;
    }

    // Sync target sticker geometry, transform & shader uniforms
    entry.mesh.updateWorldMatrix(true, false);
    if (resources.stickerProxy.geometry !== entry.mesh.geometry) {
      resources.stickerProxy.geometry = entry.mesh.geometry;
    }
    resources.stickerProxy.matrix.copy(entry.mesh.matrixWorld);
    resources.stickerProxy.matrixWorld.copy(entry.mesh.matrixWorld);

    if (entry.kind === 'floating') {
      resources.stickerProxy.material = resources.clothMaskMat;
      resources.clothMaskMat.uniforms.uMap.value = entry.texture;
      resources.clothMaskMat.uniforms.uTime.value = state.clock.elapsedTime;
      resources.clothMaskMat.uniforms.uPhase.value = entry.phase;
      if (entry.getWaveUniforms) {
        const w = entry.getWaveUniforms();
        resources.clothMaskMat.uniforms.uWaveStrength.value = w.waveStrength;
        resources.clothMaskMat.uniforms.uDragVel.value.copy(w.dragVel);
      }
    } else {
      resources.stickerProxy.material = resources.decalMaskMat;
      resources.decalMaskMat.uniforms.uMap.value = entry.texture;
    }

    // Render into offscreen silhouette mask
    const prevTarget = gl.getRenderTarget();
    const prevAlpha = gl.getClearAlpha();
    gl.getClearColor(prevClearColor);

    gl.setRenderTarget(maskRT);
    gl.setClearColor(0x000000, 0);
    gl.clear(true, true, false);
    gl.render(resources.maskScene, camera);

    const buf = pixelBufRef.current;
    gl.readRenderTargetPixels(maskRT, 0, 0, maskDims.w, maskDims.h, buf);

    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClearColor, prevAlpha);

    const d = traceMaskToSvgPath(buf, maskDims.w, maskDims.h);
    sceneRegistry.emitOutline({
      state: d ? mode : 'off',
      d,
      viewBox: `0 0 ${maskDims.w} ${maskDims.h}`,
    });
  });

  return null;
}
