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

// Fine uncoated matte Japanese paper fiber grain (no glossy shine!)
float paperFiberGrain(vec2 uv) {
  vec2 g1 = uv * 195.0;
  vec2 g2 = uv * 420.0;
  float n1 = hash21(floor(g1));
  float n2 = hash21(floor(g2));
  float fiber = sin(uv.x * 260.0 + n1 * 3.1) * 0.5 + 0.5;
  return ((n1 * 0.55 + n2 * 0.45) - 0.5) * 0.042 + (fiber - 0.5) * 0.011;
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
        vWorldPos = (modelMatrix * vec4(pos, 1.0)).xyz;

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

      ${SUNLIGHT_GOBO_GLSL}
      ${PAPER_GRAIN_GLSL}

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        if (tex.a < 0.45) discard;

        vec3 n = normalize(vNormalView);
        vec3 keyDir = normalize(vec3(-0.48, 0.65, 0.80));
        vec3 fillDir = normalize(vec3(0.55, -0.25, 0.75));
        float ndl = clamp(dot(n, keyDir), 0.0, 1.0);
        float ndf = clamp(dot(n, fillDir), 0.0, 1.0);

        float goboRaw = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool = smoothstep(0.32, 0.86, goboRaw);
        float goboTint = mix(1.0, mix(0.95, 1.05, goboPool), uGoboEnabled);

        float grain = paperFiberGrain(vUv);
        float paperShade = (0.85 + 0.16 * ndl + 0.04 * ndf) * goboTint;
        vec3 col = tex.rgb * paperShade + vec3(grain);

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a * uOpacity);
      }
    `,
  });
}

export function createDecalStickerMaterial(
  texture: THREE.Texture,
  layerIndex: number,
): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();
  const offset = -4 - layerIndex * 0.75;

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

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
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

      ${SUNLIGHT_GOBO_GLSL}
      ${PAPER_GRAIN_GLSL}

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        if (tex.a < 0.45) discard;

        vec3 n = normalize(vNormalWorld);
        vec3 sunDir = normalize(vec3(-0.52, 0.68, 0.72));
        vec3 fillDir = normalize(vec3(0.76, 0.22, 0.56));

        float sunRaw = dot(n, sunDir);
        float keyL = clamp((sunRaw + 0.36) / 1.36, 0.0, 1.0);
        float fillL = clamp((dot(n, fillDir) + 0.40) / 1.40, 0.0, 1.0);

        float goboRaw = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool = smoothstep(0.32, 0.86, goboRaw);
        float sunFacing = smoothstep(-0.22, 0.30, sunRaw);
        float goboLight = mix(1.0, mix(0.84, 1.12, goboPool), uGoboEnabled * sunFacing);

        float studioShade = (0.82 + 0.16 * keyL * goboLight + 0.06 * fillL);
        float grain = paperFiberGrain(vUv);

        vec3 col = tex.rgb * studioShade + vec3(grain);
        gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a * uOpacity);
      }
    `,
  });
}
