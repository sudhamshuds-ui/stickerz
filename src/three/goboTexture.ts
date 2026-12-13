import * as THREE from 'three';

let cachedGoboTexture: THREE.CanvasTexture | null = null;

/**
 * Generates a bright, organic dappled-sunlight gobo texture inspired by soft
 * canopy/water-caustic light pools (matching the Rapture reference):
 *  - Bright, clean sunlit pools (soft organic overlapping ovals)
 *  - Gentle medium-bright soft foliage penumbra between pools (NEVER harsh black!)
 */
export function getSunlightGoboTexture(): THREE.CanvasTexture {
  if (cachedGoboTexture) return cachedGoboTexture;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Soft airy shadow baseline (keeps shaded clay bright & luminous, never muddy dark!)
  ctx.fillStyle = '#525252';
  ctx.fillRect(0, 0, size, size);

  // Broad soft diagonal sunlight washes
  ctx.save();
  ctx.filter = 'blur(26px)';
  ctx.fillStyle = 'rgba(225, 225, 225, 0.72)';
  const washes: Array<[number, number, number, number, number]> = [
    [130, 120, 145, 78, -0.35],
    [355, 165, 155, 86, -0.25],
    [180, 310, 165, 88, -0.28],
    [390, 380, 140, 82, -0.32],
    [85, 445, 130, 74, -0.22],
  ];
  for (const [x, y, rx, ry, rot] of washes) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // Organic dappled bright sunlight pools (soft overlapping oval bokeh like sunlit foliage!)
  ctx.save();
  ctx.filter = 'blur(16px)';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  const sunPools: Array<[number, number, number, number, number]> = [
    [95, 88, 62, 38, -0.28],
    [232, 74, 72, 42, -0.18],
    [392, 108, 66, 40, -0.32],
    [142, 206, 76, 44, -0.22],
    [312, 228, 80, 46, -0.30],
    [455, 252, 58, 36, -0.20],
    [76, 332, 68, 42, -0.26],
    [224, 362, 84, 48, -0.18],
    [388, 368, 72, 42, -0.28],
    [150, 466, 70, 40, -0.22],
    [332, 474, 68, 38, -0.25],
  ];
  for (const [x, y, rx, ry, rot] of sunPools) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Gentle organic dappled leaf shadow pockets between pools for natural mottled rhythm
  ctx.filter = 'blur(14px)';
  ctx.fillStyle = 'rgba(72, 72, 72, 0.58)';
  const shadows: Array<[number, number, number, number, number]> = [
    [172, 146, 52, 24, -0.42],
    [336, 152, 56, 26, -0.15],
    [72, 254, 54, 24, -0.35],
    [244, 286, 62, 28, -0.28],
    [422, 306, 56, 24, -0.38],
    [146, 408, 58, 26, -0.22],
    [306, 420, 54, 24, -0.32],
  ];
  for (const [x, y, rx, ry, rot] of shadows) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  cachedGoboTexture = tex;
  return tex;
}

/**
 * Shared world-space sunlight gobo projection so the cat and every stuck sticker
 * receive identically aligned, softly swaying sunlit dappled pools.
 */
export const SUNLIGHT_GOBO_GLSL = /* glsl */ `
float sampleSunlightGobo(sampler2D goboMap, vec3 worldPos, float time) {
  vec3 sunRight = normalize(vec3(0.84, 0.16, 0.52));
  vec3 sunUp    = normalize(vec3(-0.30, 0.90, 0.31));
  vec2 gUv = vec2(dot(worldPos, sunRight), dot(worldPos, sunUp)) * 0.42 + vec2(0.5);
  // Subtle organic breeze drift
  gUv.x += sin(time * 0.36 + worldPos.y * 0.35) * 0.018;
  gUv.y += cos(time * 0.28 + worldPos.x * 0.35) * 0.014;
  return texture2D(goboMap, gUv).r;
}
`;
