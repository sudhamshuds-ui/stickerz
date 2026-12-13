import * as THREE from 'three';

/** Padding fraction on each side of the shadow canvas so the Gaussian penumbra never clips */
export const SHADOW_CANVAS_PAD = 0.24;
/** Scale multiplier matching SHADOW_CANVAS_PAD: 1 / (1 - 2 * 0.24) ≈ 1.923 */
export const SHADOW_SCALE_MULT = 1 / (1 - 2 * SHADOW_CANVAS_PAD);

const shadowTextureCache = new Map<string, THREE.CanvasTexture>();

/**
 * Generates and caches a true hardware-filtered 2-layer Gaussian soft shadow texture
 * from a sticker PNG's alpha silhouette. Zero shader banding, zero muddy multi-tap rings!
 */
export function getStickerSoftShadowTexture(src: string): THREE.CanvasTexture {
  const cached = shadowTextureCache.get(src);
  if (cached) return cached;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const padPx = Math.round(size * SHADOW_CANVAS_PAD);
    const drawSize = size - padPx * 2;

    // 1. Render crisp solid white silhouette mask of the sticker onto a helper canvas
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = size;
    maskCanvas.height = size;
    const mctx = maskCanvas.getContext('2d')!;
    mctx.clearRect(0, 0, size, size);
    mctx.drawImage(img, padPx, padPx, drawSize, drawSize);
    mctx.globalCompositeOperation = 'source-in';
    mctx.fillStyle = '#ffffff';
    mctx.fillRect(0, 0, size, size);

    // 2. Composite two ultra-smooth real Gaussian blur passes for a soft airy studio shadow
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    // Wide dreamy ambient penumbra
    ctx.filter = 'blur(19px)';
    ctx.globalAlpha = 0.52;
    ctx.drawImage(maskCanvas, 0, 0);
    // Soft airy contact core
    ctx.filter = 'blur(9px)';
    ctx.globalAlpha = 0.68;
    ctx.drawImage(maskCanvas, 0, 0);
    ctx.restore();

    tex.needsUpdate = true;
  };
  img.src = src;

  shadowTextureCache.set(src, tex);
  return tex;
}

/**
 * Clean, airy warm-studio soft shadow shader sampling the pre-baked Gaussian CanvasTexture.
 * Subtle sunlit depth without muddy grey blobs or edge ringing.
 */
export function createSoftShadowMaterial(shadowTex: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    uniforms: {
      uShadowMap: { value: shadowTex },
      uOpacity: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uShadowMap;
      uniform float uOpacity;
      varying vec2 vUv;

      void main() {
        if (uOpacity <= 0.002) discard;
        // Soft natural shift away from upper-left sunlight direction
        vec2 suv = vUv + vec2(-0.022, 0.024);
        if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) discard;

        float mask = texture2D(uShadowMap, suv).a;
        // Silky airy light studio shadow — clearly visible above white clay, never dark/muddy!
        float softAlpha = pow(clamp(mask, 0.0, 1.0), 1.05) * 0.195 * uOpacity;
        if (softAlpha <= 0.002) discard;

        // Clean warm-stone ambient tint (soft & sunlit, never muddy gray/black)
        gl_FragColor = vec4(0.28, 0.26, 0.24, softAlpha);
      }
    `,
  });
}
