import * as THREE from 'three';
import { getSunlightGoboTexture, SUNLIGHT_GOBO_GLSL } from './goboTexture';

/**
 * Shared cloth-wave displacement GLSL so BOTH the visible floating sticker AND
 * the offscreen Forage SVG silhouette mask share identical wave geometry!
 */
export const CLOTH_WAVE_VERTEX_GLSL = /* glsl */ `
float clothHeight(vec2 p, float t, float ph, float strength, vec2 vel) {
  float w1 = sin(p.x * 5.0 + t * 2.15 + ph) * 0.095;
  float w2 = cos(p.y * 4.2 - t * 1.78 + ph * 1.37) * 0.065;
  float w3 = sin((p.x * 3.4 - p.y * 3.9) + t * 2.8 + ph * 0.7) * 0.032;
  float cornerCurl = (p.x * p.x - p.y * p.y) * 0.082 * sin(t * 1.3 + ph);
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
  phase: number,
): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uMap: { value: texture },
      uGoboMap: { value: goboMap },
      uGoboEnabled: { value: 1.0 },
      uTime: { value: 0 },
      uPhase: { value: phase },
      uWaveStrength: { value: 1.0 },
      uDragVel: { value: new THREE.Vector2(0, 0) },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uPhase;
      uniform float uWaveStrength;
      uniform vec2 uDragVel;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vWorldPos;

      ${CLOTH_WAVE_VERTEX_GLSL}

      void main() {
        vUv = uv;
        vec3 pos = position;

        float h  = clothHeight(pos.xy, uTime, uPhase, uWaveStrength, uDragVel);
        float eps = 0.018;
        float hx = clothHeight(pos.xy + vec2(eps, 0.0), uTime, uPhase, uWaveStrength, uDragVel);
        float hy = clothHeight(pos.xy + vec2(0.0, eps), uTime, uPhase, uWaveStrength, uDragVel);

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

        // Soft matte uncoated paper shading across the cloth/paper waves (no shiny plastic!)
        vec3 n = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
        vec3 keyDir = normalize(vec3(-0.48, 0.65, 0.80));
        vec3 fillDir = normalize(vec3(0.55, -0.25, 0.75));
        float ndl = clamp(dot(n, keyDir), 0.0, 1.0);
        float ndf = clamp(dot(n, fillDir), 0.0, 1.0);

        float goboRaw = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool = smoothstep(0.28, 0.88, goboRaw);
        float goboTint = mix(1.0, mix(0.95, 1.05, goboPool), uGoboEnabled);

        float grain = paperFiberGrain(vUv);

        vec3 col;
        if (gl_FrontFacing) {
          float paperShade = (0.85 + 0.16 * ndl + 0.04 * ndf) * goboTint;
          col = tex.rgb * paperShade + vec3(grain);
        } else {
          // Matte cream peel-off paper backing on reverse face
          vec3 backing = vec3(0.955, 0.948, 0.935);
          float slit = smoothstep(0.012, 0.003, abs(fract((vUv.x + vUv.y) * 2.4) - 0.5));
          backing -= vec3(0.04) * slit;
          float paperShade = (0.85 + 0.16 * ndl) * goboTint;
          col = backing * paperShade + vec3(grain * 1.1);
        }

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

        // Matte paper diffuse lighting synced cleanly with the cat's bright dappled sunlight gobos!
        vec3 n = normalize(vNormalWorld);
        vec3 sunDir = normalize(vec3(-0.52, 0.68, 0.72));
        vec3 fillDir = normalize(vec3(0.76, 0.22, 0.56));

        float sunRaw = dot(n, sunDir);
        float keyL = clamp((sunRaw + 0.36) / 1.36, 0.0, 1.0);
        float fillL = clamp((dot(n, fillDir) + 0.40) / 1.40, 0.0, 1.0);

        float goboRaw = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool = smoothstep(0.28, 0.88, goboRaw);
        float sunFacing = smoothstep(-0.18, 0.36, sunRaw);
        float goboLight = mix(1.0, mix(0.84, 1.12, goboPool), uGoboEnabled * sunFacing);

        float studioShade = (0.82 + 0.16 * keyL * goboLight + 0.06 * fillL);
        float grain = paperFiberGrain(vUv);

        vec3 col = tex.rgb * studioShade + vec3(grain);
        gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a * uOpacity);
      }
    `,
  });
}
