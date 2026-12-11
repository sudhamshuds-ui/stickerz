import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';

/**
 * Screen-space silhouette-only selection highlight for the 3D model.
 * Renders ONLY strictly outside the model's exact 2D silhouette:
 *  - Soft fading outer glow into the pure white background
 *  - Crisp marching dotted contour line hugging the outer silhouette
 * Works seamlessly on the Blender clay cat AND any future user-uploaded 3D mesh!
 */
export function SelectionOutlinePass() {
  const { gl, size, camera } = useThree();
  const overlayRef = useRef<THREE.Mesh>(null);
  const intensityRef = useRef(0);
  const tempCenter = useMemo(() => new THREE.Vector3(), []);
  const prevClearColor = useMemo(() => new THREE.Color(), []);

  // Dedicated mask scene & flat-white material for silhouette extraction
  const maskResources = useMemo(() => {
    const maskScene = new THREE.Scene();
    const maskMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.FrontSide,
    });
    const maskMesh = new THREE.Mesh(new THREE.BufferGeometry(), maskMat);
    maskMesh.matrixAutoUpdate = false;
    maskScene.add(maskMesh);
    return { maskScene, maskMat, maskMesh };
  }, []);

  // Offscreen render target sized to viewport (scaled cleanly for crisp edges)
  const maskRT = useMemo(() => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return new THREE.WebGLRenderTarget(
      Math.max(2, Math.floor(size.width * dpr)),
      Math.max(2, Math.floor(size.height * dpr)),
      {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: true,
        stencilBuffer: false,
      },
    );
  }, []);

  useEffect(() => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    maskRT.setSize(
      Math.max(2, Math.floor(size.width * dpr)),
      Math.max(2, Math.floor(size.height * dpr)),
    );
  }, [size.width, size.height, maskRT]);

  useEffect(() => {
    return () => {
      maskRT.dispose();
      maskResources.maskMat.dispose();
    };
  }, [maskRT, maskResources]);

  const overlayMaterial = useMemo(() => {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uMask: { value: maskRT.texture },
        uResolution: { value: new THREE.Vector2(size.width, size.height) },
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uCenterUV: { value: new THREE.Vector2(0.5, 0.5) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          // Fullscreen clip-space quad (always covers viewport cleanly)
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMask;
        uniform vec2 uResolution;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec2 uCenterUV;

        varying vec2 vUv;

        void main() {
          if (uIntensity <= 0.004) discard;

          // Strictly OUTLINE ONLY: never tint or wash out the clay model interior
          float center = texture2D(uMask, vUv).r;
          if (center > 0.45) discard;

          vec2 texel = 1.0 / max(uResolution, vec2(1.0));
          float maxDistPx = 28.0;
          float minDistPx = maxDistPx + 4.0;

          // 5 concentric rings x 20 directions = buttery smooth outer distance field
          for (int r = 1; r <= 5; r++) {
            float radPx = maxDistPx * (float(r) / 5.0);
            bool hit = false;
            for (int i = 0; i < 20; i++) {
              float ang = float(i) * 0.314159265; // 2*PI / 20
              vec2 off = vec2(cos(ang), sin(ang)) * radPx * texel;
              float m = texture2D(uMask, vUv + off).r;
              if (m > 0.45) {
                minDistPx = min(minDistPx, radPx);
                hit = true;
              }
            }
            if (hit) break;
          }

          // Extra inner refinement ring right near the silhouette for razor-sharp dotted line
          if (minDistPx <= 6.5) {
            for (int r = 1; r <= 3; r++) {
              float radPx = float(r) * 1.65;
              for (int i = 0; i < 16; i++) {
                float ang = float(i) * 0.39269908;
                vec2 off = vec2(cos(ang), sin(ang)) * radPx * texel;
                if (texture2D(uMask, vUv + off).r > 0.45) {
                  minDistPx = min(minDistPx, radPx);
                }
              }
            }
          }

          if (minDistPx > maxDistPx) discard;

          // 1. Soft fading outer halo glow radiating outward into pure white background
          float glow = exp(-minDistPx * 0.125) * 0.44 * uIntensity;

          // 2. Crisp marching dotted outline hovering ~4.5px outside the model contour
          float lineBand = 1.0 - smoothstep(0.75, 1.85, abs(minDistPx - 4.8));

          // Polar-perimeter dot cadence around the model's projected screen center
          vec2 deltaPx = (vUv - uCenterUV) * uResolution;
          float screenRadius = max(length(deltaPx), 60.0);
          float angle = atan(deltaPx.y, deltaPx.x);
          // Adapt dot count subtly so dot spacing stays visually consistent across zoom levels
          float dotCount = clamp(floor(screenRadius * 0.24), 36.0, 96.0);
          float dotPattern = smoothstep(0.08, 0.36, sin(angle * dotCount - uTime * 2.6));
          float dotLine = lineBand * dotPattern * 0.88 * uIntensity;

          vec3 glowColor = vec3(0.30, 0.56, 1.0);   // Soft luminous studio azure
          vec3 dotColor  = vec3(0.15, 0.40, 0.94);  // Crisp cobalt dotted contour

          float alpha = clamp(glow + dotLine, 0.0, 0.94);
          if (alpha <= 0.004) discard;
          vec3 color = mix(glowColor, dotColor, clamp(dotLine / max(alpha, 0.001), 0.0, 1.0));

          gl_FragColor = vec4(color, alpha);
        }
      `,
    });
  }, [maskRT.texture]);

  useEffect(() => {
    overlayMaterial.uniforms.uResolution.value.set(size.width, size.height);
  }, [size.width, size.height, overlayMaterial]);

  useEffect(() => {
    return () => {
      overlayMaterial.dispose();
    };
  }, [overlayMaterial]);

  useFrame((state, delta) => {
    const store = useStickerStore.getState();
    const isHighlighted =
      store.selectedStickerId !== null ||
      (store.dragSession !== null &&
        (store.dragSession.snapPreview !== null || store.dragSession.proximity > 0.35));

    const target = isHighlighted ? 1 : 0;
    const speed = isHighlighted ? 10 : 8;
    intensityRef.current = THREE.MathUtils.damp(intensityRef.current, target, speed, delta);

    const mesh = overlayRef.current;
    const targetModelMesh = sceneRegistry.modelMesh;

    if (!mesh || !targetModelMesh || intensityRef.current <= 0.004) {
      if (mesh) mesh.visible = false;
      return;
    }

    mesh.visible = true;

    // Sync mask proxy mesh geometry & exact world transform
    if (maskResources.maskMesh.geometry !== targetModelMesh.geometry) {
      maskResources.maskMesh.geometry = targetModelMesh.geometry;
    }
    targetModelMesh.updateWorldMatrix(true, false);
    maskResources.maskMesh.matrix.copy(targetModelMesh.matrixWorld);
    maskResources.maskMesh.matrixWorld.copy(targetModelMesh.matrixWorld);

    // Render silhouette mask cleanly without disturbing main clear color or target
    const prevTarget = gl.getRenderTarget();
    const prevClearAlpha = gl.getClearAlpha();
    gl.getClearColor(prevClearColor);

    gl.setRenderTarget(maskRT);
    gl.setClearColor(0x000000, 0);
    gl.clear(true, true, false);
    gl.render(maskResources.maskScene, camera);

    gl.setRenderTarget(prevTarget);
    gl.setClearColor(prevClearColor, prevClearAlpha);

    // Project model center to UV space for consistent polar dot spacing
    tempCenter.set(0, 0, 0).applyMatrix4(targetModelMesh.matrixWorld).project(camera);
    overlayMaterial.uniforms.uCenterUV.value.set(
      tempCenter.x * 0.5 + 0.5,
      tempCenter.y * 0.5 + 0.5,
    );
    overlayMaterial.uniforms.uTime.value = state.clock.elapsedTime;
    overlayMaterial.uniforms.uIntensity.value = intensityRef.current;
  });

  return (
    <mesh
      ref={overlayRef}
      frustumCulled={false}
      renderOrder={999}
      material={overlayMaterial}
      visible={false}
    >
      <planeGeometry args={[2, 2]} />
    </mesh>
  );
}
