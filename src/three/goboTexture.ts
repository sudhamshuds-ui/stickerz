import * as THREE from 'three';

let cachedGoboTexture: THREE.CanvasTexture | null = null;

/**
 * Generates a soft-focus botanical + architectural window-blind sunlight gobo texture
 * on an offscreen canvas. Projects warm dappled afternoon light with silky penumbra
 * across the 3D cat, stickers, and studio backdrop in perfect synchronization.
 */
export function getSunlightGoboTexture(): THREE.CanvasTexture {
  if (cachedGoboTexture) return cachedGoboTexture;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Deeper shadow floor so sunlit gobo bands & botanical leaves read clearly yet softly
  ctx.fillStyle = '#242424';
  ctx.fillRect(0, 0, size, size);

  // Soft warm sunlight shafts angled diagonally (like afternoon sun through window slats)
  ctx.save();
  ctx.filter = 'blur(12px)';

  ctx.fillStyle = '#ffffff';
  ctx.translate(size * 0.5, size * 0.5);
  ctx.rotate(-0.48);

  // Crisp-yet-silky window light panes with clear shadow bars between them
  ctx.fillRect(-size * 0.65, -size * 0.44, size * 1.3, size * 0.20);
  ctx.fillRect(-size * 0.65, -size * 0.08, size * 1.3, size * 0.22);
  ctx.fillRect(-size * 0.65, size * 0.30, size * 1.3, size * 0.20);
  ctx.restore();

  // Organic dappled botanical leaf shadows breaking up the light bands
  ctx.save();
  ctx.filter = 'blur(10px)';
  ctx.fillStyle = 'rgba(28, 28, 28, 0.9)';

  const leaves: Array<[number, number, number, number, number]> = [
    [110, 120, 68, 22, -0.55],
    [178, 92, 54, 18, 0.32],
    [265, 165, 72, 24, -0.78],
    [340, 130, 62, 20, 0.48],
    [418, 195, 76, 25, -0.35],
    [95, 295, 70, 22, 0.42],
    [212, 330, 82, 26, -0.62],
    [325, 295, 64, 21, 0.25],
    [420, 355, 68, 22, -0.45],
    [152, 435, 74, 24, 0.38],
    [305, 442, 66, 20, -0.52],
    [250, 240, 56, 18, 0.72],
  ];

  for (const [x, y, rx, ry, rot] of leaves) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Soft sunlit specular bokeh openings between leaves
  ctx.filter = 'blur(16px)';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  const dapples: Array<[number, number, number]> = [
    [165, 215, 34],
    [292, 220, 42],
    [225, 128, 30],
    [378, 268, 36],
    [138, 378, 34],
    [275, 378, 38],
  ];
  for (const [x, y, r] of dapples) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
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
 * Shared GLSL snippet that projects the gently swaying sunlight gobo pattern
 * along the studio sun axis in world space so the cat AND stuck stickers share
 * identically aligned dappled sunlight!
 */
export const SUNLIGHT_GOBO_GLSL = /* glsl */ `
float sampleSunlightGobo(sampler2D goboMap, vec3 worldPos, float time) {
  // Project world position onto an angled sunlight plane (sun coming from upper-left-front)
  vec3 sunRight = normalize(vec3(0.82, 0.14, 0.55));
  vec3 sunUp    = normalize(vec3(-0.34, 0.88, 0.33));
  vec2 gUv = vec2(dot(worldPos, sunRight), dot(worldPos, sunUp)) * 0.34 + vec2(0.5);
  // Gentle organic afternoon breeze sway
  gUv.x += sin(time * 0.42 + worldPos.y * 0.4) * 0.024;
  gUv.y += cos(time * 0.33 + worldPos.x * 0.4) * 0.018;
  return texture2D(goboMap, gUv).r;
}
`;
