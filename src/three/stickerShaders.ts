import * as THREE from 'three';
import { getSunlightGoboTexture, SUNLIGHT_GOBO_GLSL } from './goboTexture';
import type { Vec4 } from '../types/stickers';

/**
 * Per-sticker seeded cloth-wave displacement GLSL (mirrors evalClothHeightJS in stickerContours.ts).
 * uWaveSeed = vec4(phase, freqMult, speedMult, waveAngleRad) so every floating sticker ripples uniquely!
 */
export const CLOTH_WAVE_VERTEX_GLSL = /* glsl */ `
float clothHeight(vec2 p, float t, vec4 seed, float strength, vec2 vel) {
  float ph = seed.x;
  float freq = seed.y;
  float spd = seed.z;
  float ang = seed.w;

  float ca = cos(ang);
  float sa = sin(ang);
  vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);

  float w1 = sin(rp.x * 5.0 * freq + t * 2.05 * spd + ph) * 0.095;
  float w2 = cos(rp.y * 4.2 * freq - t * 1.68 * spd + ph * 1.37) * 0.064;
  float w3 = sin((rp.x * 3.3 - rp.y * 3.8) * freq + t * 2.55 * spd + ph * 0.7) * 0.032;
  float cornerCurl = (rp.x * rp.x - rp.y * rp.y) * 0.08 * sin(t * 1.25 * spd + ph);

  float speed = length(vel);
  float bend = -dot(p, vel) * 0.24 - (p.x * p.x + p.y * p.y) * min(speed, 1.4) * 0.14;
  return (w1 + w2 + w3 + cornerCurl) * strength + bend;
}
`;

const PAPER_GRAIN_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Fine satin-matte Japanese vinyl paper fiber grain (tactile, never noisy or glossy)
float paperFiberGrain(vec2 uv) {
  vec2 g1 = uv * 220.0;
  vec2 g2 = uv * 460.0;
  float n1 = hash21(floor(g1));
  float n2 = hash21(floor(g2));
  float fiber = sin(uv.x * 280.0 + n1 * 3.1) * 0.5 + 0.5;
  return ((n1 * 0.55 + n2 * 0.45) - 0.5) * 0.028 + (fiber - 0.5) * 0.008;
}
`;

export function createClothStickerMaterial(
  texture: THREE.Texture,
  waveSeed: Vec4,
): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uMap: { value: texture },
      uGoboMap: { value: goboMap },
      uGoboEnabled: { value: 1.0 },
      uTime: { value: 0 },
      uWaveSeed: { value: new THREE.Vector4(...waveSeed) },
      uWaveStrength: { value: 1.0 },
      uDragVel: { value: new THREE.Vector2(0, 0) },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec4 uWaveSeed;
      uniform float uWaveStrength;
      uniform vec2 uDragVel;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;

      ${CLOTH_WAVE_VERTEX_GLSL}

      void main() {
        vUv = uv;
        vec3 pos = position;

        float h  = clothHeight(pos.xy, uTime, uWaveSeed, uWaveStrength, uDragVel);
        float eps = 0.018;
        float hx = clothHeight(pos.xy + vec2(eps, 0.0), uTime, uWaveSeed, uWaveStrength, uDragVel);
        float hy = clothHeight(pos.xy + vec2(0.0, eps), uTime, uWaveSeed, uWaveStrength, uDragVel);

        pos.z += h;

        vec3 displacedNormal = normalize(vec3(-(hx - h) / eps, -(hy - h) / eps, 1.0));
        vNormalView = normalize(normalMatrix * displacedNormal);
        vec4 worldPos = modelMatrix * vec4(pos, 1.0);
        vWorldPos = worldPos.xyz;
        vViewDir = normalize(cameraPosition - worldPos.xyz);

        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uGoboMap;
      uniform float uGoboEnabled;
      uniform float uTime;
      uniform float uOpacity;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;

      ${SUNLIGHT_GOBO_GLSL}
      ${PAPER_GRAIN_GLSL}

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        // Vector-crisp fwidth anti-aliased die-cut edge (zero stair-stepping, zero dark fringe!)
        float fw = max(fwidth(tex.a), 0.016);
        float edgeAlpha = smoothstep(0.42 - fw, 0.42 + fw, tex.a);
        if (edgeAlpha <= 0.004) discard;

        vec3 unpremul = clamp(tex.rgb / max(tex.a, 0.18), 0.0, 1.0);
        vec3 albedo = mix(unpremul, tex.rgb, smoothstep(0.55, 0.94, tex.a));

        vec3 n = normalize(vNormalView);
        vec3 keyDir = normalize(vec3(-0.48, 0.65, 0.80));
        vec3 fillDir = normalize(vec3(0.55, -0.25, 0.75));
        vec3 halfVec = normalize(keyDir + vec3(0.0, 0.0, 1.0));

        float ndl = clamp(dot(n, keyDir), 0.0, 1.0);
        float ndf = clamp(dot(n, fillDir), 0.0, 1.0);
        float satinSpec = pow(clamp(dot(n, halfVec), 0.0, 1.0), 12.0) * 0.045;

        float goboRaw = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool = smoothstep(0.32, 0.86, goboRaw);
        float goboTint = mix(1.0, mix(0.96, 1.04, goboPool), uGoboEnabled);

        float grain = paperFiberGrain(vUv);
        float paperShade = (0.89 + 0.12 * ndl + 0.04 * ndf) * goboTint;
        vec3 col = albedo * paperShade + vec3(satinSpec + grain);

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), edgeAlpha * uOpacity);
      }
    `,
  });
}

export function createDecalStickerMaterial(
  texture: THREE.Texture,
  layerIndex: number,
): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();
  const offset = -5 - layerIndex * 0.85;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: offset,
    polygonOffsetUnits: offset,
    uniforms: {
      uMap: { value: texture },
      uGoboMap: { value: goboMap },
      uGoboEnabled: { value: 1.0 },
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uGoboMap;
      uniform float uGoboEnabled;
      uniform float uTime;
      uniform float uOpacity;

      varying vec2 vUv;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;

      ${SUNLIGHT_GOBO_GLSL}
      ${PAPER_GRAIN_GLSL}

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        // Razor-crisp Allo-style anti-aliased die-cut edge at any zoom level
        float fw = max(fwidth(tex.a), 0.014);
        float edgeAlpha = smoothstep(0.42 - fw, 0.42 + fw, tex.a);
        if (edgeAlpha <= 0.004) discard;

        // Clean border un-premultiplication prevents dark mipmap halo around white vinyl borders
        vec3 unpremul = clamp(tex.rgb / max(tex.a, 0.18), 0.0, 1.0);
        vec3 albedo = mix(unpremul, tex.rgb, smoothstep(0.55, 0.94, tex.a));

        vec3 n = normalize(vNormalWorld);
        vec3 v = normalize(vViewDir);
        vec3 sunDir = normalize(vec3(-0.52, 0.68, 0.72));
        vec3 fillDir = normalize(vec3(0.76, 0.22, 0.56));
        vec3 halfVec = normalize(sunDir + v);

        float sunRaw = dot(n, sunDir);
        float keyL = clamp((sunRaw + 0.34) / 1.34, 0.0, 1.0);
        float fillL = clamp((dot(n, fillDir) + 0.38) / 1.38, 0.0, 1.0);

        float goboRaw = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool = smoothstep(0.32, 0.86, goboRaw);
        float sunFacing = smoothstep(-0.22, 0.30, sunRaw);
        float goboLight = mix(1.0, mix(0.88, 1.08, goboPool), uGoboEnabled * sunFacing);

        // Subtle satin-matte vinyl paper sheen + grazing fresnel (tactile, never glossy plastic!)
        float satinRoll = pow(clamp(dot(n, halfVec), 0.0, 1.0), 11.0) * 0.042 * goboLight;
        float rimSheen = pow(1.0 - max(dot(n, v), 0.0), 3.4) * 0.045;

        // Crisp bright vinyl reflectance keeps Allo-level punch & crisp warm-white borders
        float studioShade = (0.87 + 0.14 * keyL * goboLight + 0.05 * fillL);
        float grain = paperFiberGrain(vUv);

        // Micro 0.2mm physical vinyl edge definition along outer alpha ramp
        float edgeRim = smoothstep(0.42, 0.78, tex.a) * (1.0 - smoothstep(0.84, 0.99, tex.a));
        float edgeLift = edgeRim * (sunRaw > 0.0 ? 0.032 : -0.028);

        vec3 col = albedo * studioShade + vec3(satinRoll + rimSheen + grain + edgeLift);
        gl_FragColor = vec4(clamp(col, 0.0, 1.0), edgeAlpha * uOpacity);
      }
    `,
  });
}
