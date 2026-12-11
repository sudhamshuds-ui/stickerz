import * as THREE from 'three';
import { getSunlightGoboTexture, SUNLIGHT_GOBO_GLSL } from './goboTexture';

/**
 * UV margin reserved around every sticker quad/decal so the Forage-style
 * dashed contour around the exact organic die-cut alpha silhouette never clips.
 */
export const STICKER_UV_PAD = 0.12;
export const STICKER_PAD_SCALE = 1 / (1 - 2 * STICKER_UV_PAD);

/**
 * Subtle uncoated matte Japanese paper fiber grain + Forage-style highlight:
 *  - Hover (uHover): static crisp white dashed contour over subtle dark-ink shadow dash
 *                    + soft translucent white veil (14% white)
 *  - Selected (uSelected): smooth marching white-over-ink dashed contour (0.9s cadence)
 *                    + gentle breathing white veil pulsing between 8% and 26% (1.6s cycle)
 */
const PAPER_AND_FORAGE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Fine uncoated matte paper tooth (subtle organic fiber grain, zero digital noise look)
float paperFiberGrain(vec2 uv) {
  vec2 g1 = uv * 190.0;
  vec2 g2 = uv * 420.0;
  float n1 = hash21(floor(g1));
  float n2 = hash21(floor(g2));
  // Subtle directional cotton/washi paper tooth
  float fiber = sin(uv.x * 260.0 + n1 * 3.1) * 0.5 + 0.5;
  return ((n1 * 0.55 + n2 * 0.45) - 0.5) * 0.045 + (fiber - 0.5) * 0.012;
}

float sampleStickerAlpha(sampler2D tex, vec2 suv) {
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    return 0.0;
  }
  return texture2D(tex, suv).a;
}

// Forage-style crisp white dashed contour backed by subtle dark-ink contrast stroke (#1f1e1c38)
vec4 computeForageContour(
  sampler2D tex,
  vec2 suv,
  float centerAlpha,
  float hover,
  float selected,
  float time,
  float aspect,
  float reducedMotion
) {
  float highlightAmt = max(hover, selected);
  if (highlightAmt <= 0.005 || centerAlpha > 0.48) {
    return vec4(0.0);
  }

  float maxR = 0.048;
  float minDist = maxR + 0.01;
  vec2 aspectInv = vec2(1.0 / max(aspect, 0.35), 1.0);
  vec2 normScale = aspectInv / max(aspectInv.x, aspectInv.y);

  // Tight high-precision rings right along the organic die-cut silhouette edge
  for (int r = 1; r <= 5; r++) {
    float radius = maxR * (float(r) / 5.0);
    bool found = false;
    for (int i = 0; i < 20; i++) {
      float ang = float(i) * 0.314159265;
      vec2 off = vec2(cos(ang), sin(ang)) * radius * normScale;
      if (sampleStickerAlpha(tex, suv + off) > 0.48) {
        minDist = min(minDist, radius);
        found = true;
      }
    }
    if (found) break;
  }

  if (minDist > maxR) {
    return vec4(0.0);
  }

  // Forage dash cadence: crisp equal dashes & gaps (5px / 5px feel)
  // Static on hover, smoothly marching at ~0.9s cadence when selected!
  vec2 rel = (suv - vec2(0.5)) * vec2(aspect, 1.0);
  float perimeterAngle = atan(rel.y, rel.x);
  float marchSpeed = (selected > 0.25 && reducedMotion < 0.5) ? 4.4 : 0.0;
  float dashWave = sin(perimeterAngle * 34.0 - time * marchSpeed);
  float dashMask = smoothstep(-0.08, 0.24, dashWave);

  // Outer warm dark-ink contrast stroke (2.6px feel) so white dashes stay razor-sharp on white clay/gray BG
  float shadeBand = 1.0 - smoothstep(0.006, 0.022, abs(minDist - 0.014));
  // Crisp pure white inner dashed stroke (1.6px feel)
  float whiteBand = 1.0 - smoothstep(0.0025, 0.0105, abs(minDist - 0.014));

  float shadeA = shadeBand * dashMask * 0.48 * highlightAmt;
  float whiteA = whiteBand * dashMask * 0.99 * highlightAmt;

  // Composite crisp white dash cleanly over dark-ink shadow dash
  vec3 inkCol = vec3(0.122, 0.118, 0.110); // #1f1e1c
  vec3 whiteCol = vec3(1.0);

  float outA = clamp(whiteA + shadeA * (1.0 - whiteA), 0.0, 1.0);
  if (outA <= 0.005) return vec4(0.0);
  vec3 outCol = (whiteCol * whiteA + inkCol * shadeA * (1.0 - whiteA)) / outA;
  return vec4(outCol, outA);
}

// Forage-style translucent white interior veil:
//  - Static ~14% white on hover
//  - Smoothly pulsing 8% <-> 25% white (1.6s cycle) when selected!
float computeForageVeil(float hover, float selected, float time, float reducedMotion) {
  float hoverVeil = hover * 0.14;
  float pulse = reducedMotion < 0.5 ? (0.5 + 0.5 * sin(time * 3.927)) : 0.5; // 2*PI / 1.6s
  float selectVeil = selected * mix(0.08, 0.25, pulse);
  return max(hoverVeil, selectVeil);
}
`;

export function createClothStickerMaterial(
  texture: THREE.Texture,
  aspect: number,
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
      uSelected: { value: 0 },
      uHover: { value: 0 },
      uAspect: { value: aspect },
      uOpacity: { value: 1.0 },
      uReducedMotion: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uPhase;
      uniform float uWaveStrength;
      uniform vec2 uDragVel;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vWorldPos;

      float clothHeight(vec2 p, float t, float ph, float strength, vec2 vel) {
        // Pronounced supple paper/cloth wave clearly visible from every angle
        float w1 = sin(p.x * 5.0 + t * 2.15 + ph) * 0.102;
        float w2 = cos(p.y * 4.2 - t * 1.78 + ph * 1.37) * 0.070;
        float w3 = sin((p.x * 3.4 - p.y * 3.9) + t * 2.8 + ph * 0.7) * 0.034;
        // Soft supple paper curl
        float cornerCurl = (p.x * p.x - p.y * p.y) * 0.088 * sin(t * 1.3 + ph);
        // Velocity-reactive drag trail bend when pulled through air
        float speed = length(vel);
        float bend = -dot(p, vel) * 0.26 - (p.x * p.x + p.y * p.y) * min(speed, 1.4) * 0.15;
        return (w1 + w2 + w3 + cornerCurl) * strength + bend;
      }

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
      uniform float uSelected;
      uniform float uHover;
      uniform float uAspect;
      uniform float uOpacity;
      uniform float uReducedMotion;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vWorldPos;

      ${SUNLIGHT_GOBO_GLSL}
      ${PAPER_AND_FORAGE_GLSL}

      void main() {
        float pad = ${STICKER_UV_PAD.toFixed(4)};
        vec2 suv = (vUv - vec2(pad)) / (1.0 - 2.0 * pad);

        vec4 tex = vec4(0.0);
        if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
          tex = texture2D(uMap, suv);
        }

        // Outside the sticker silhouette: draw Forage-style crisp white-over-ink dashed contour
        if (tex.a < 0.48) {
          vec4 outline = computeForageContour(
            uMap, suv, tex.a, uHover, uSelected, uTime, uAspect, uReducedMotion
          );
          if (outline.a <= 0.005) discard;
          gl_FragColor = vec4(outline.rgb, outline.a * uOpacity);
          return;
        }

        // Matte uncoated Japanese paper shading across the displaced cloth/paper waves (NO glossy shine!)
        vec3 n = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
        vec3 keyDir = normalize(vec3(-0.48, 0.65, 0.80));
        vec3 fillDir = normalize(vec3(0.55, -0.25, 0.75));
        float ndl = clamp(dot(n, keyDir), 0.0, 1.0);
        float ndf = clamp(dot(n, fillDir), 0.0, 1.0);

        // Whisper-soft gobo daylight kiss on floating paper
        float gobo = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboTint = mix(1.0, mix(0.92, 1.05, gobo), uGoboEnabled);

        // Fine tactile matte paper tooth
        float grain = paperFiberGrain(suv);

        // Barely-there velvety satin rolloff (never shiny plastic)
        vec3 halfV = normalize(keyDir + vec3(0.0, 0.0, 1.0));
        float subtleSatin = pow(clamp(dot(n, halfV), 0.0, 1.0), 10.0) * 0.018;

        vec3 col;
        if (gl_FrontFacing) {
          float paperShade = (0.83 + 0.19 * ndl + 0.04 * ndf) * goboTint;
          col = tex.rgb * paperShade + vec3(grain + subtleSatin);
        } else {
          // Reverse face: authentic matte cream-white vinyl peel-off paper backing
          vec3 backing = vec3(0.952, 0.944, 0.928);
          float slit = smoothstep(0.012, 0.003, abs(fract((suv.x + suv.y) * 2.4) - 0.5));
          backing -= vec3(0.04) * slit;
          float paperShade = (0.84 + 0.18 * ndl) * goboTint;
          col = backing * paperShade + vec3(grain * 1.15);
        }

        // Forage-style translucent white veil on hover & pulsing on selection
        float veil = computeForageVeil(uHover, uSelected, uTime, uReducedMotion);
        col = mix(col, vec3(1.0), veil);

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a * uOpacity);
      }
    `,
  });
}

export function createDecalStickerMaterial(
  texture: THREE.Texture,
  aspect: number,
  layerIndex: number,
): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();
  const offset = -4 - layerIndex * 0.75;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: offset,
    polygonOffsetUnits: offset,
    uniforms: {
      uMap: { value: texture },
      uGoboMap: { value: goboMap },
      uGoboEnabled: { value: 1.0 },
      uTime: { value: 0 },
      uSelected: { value: 0 },
      uHover: { value: 0 },
      uAspect: { value: aspect },
      uOpacity: { value: 1.0 },
      uIsPreview: { value: 0.0 },
      uReducedMotion: { value: 0.0 },
      // Tacky partial-stick & gradual lay-down physics:
      // 0.22..0.55 while hovering/tacky near cat, smoothly rolls -> 1.0 on release!
      uStickProgress: { value: 1.0 },
      uPeelDir: { value: new THREE.Vector2(0.75, 0.65) },
      uPeelLift: { value: 0.28 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uStickProgress;
      uniform vec2 uPeelDir;
      uniform float uPeelLift;

      varying vec2 vUv;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying float vPeelUnstick;

      void main() {
        vUv = uv;
        float pad = ${STICKER_UV_PAD.toFixed(4)};
        vec2 centered = (uv - vec2(0.5)) / (1.0 - 2.0 * pad);

        vec2 pDir = normalize(length(uPeelDir) > 0.001 ? uPeelDir : vec2(0.75, 0.65));
        // 0.0 = tacked anchor edge already caught on cat, 1.0 = free trailing flap curling away
        float peelCoord = clamp(dot(centered, pDir) * 0.88 + 0.5, 0.0, 1.0);

        float remain = max(1.0 - uStickProgress, 0.0001);
        float unstick = clamp((peelCoord - uStickProgress) / remain, 0.0, 1.0);
        // Smooth tactile vinyl curl curve: flat where stuck, gracefully peeling outward where free
        float curl = unstick * unstick * (1.0 - uStickProgress);

        // Gentle papery flutter along the still-peeled flap!
        float flutter =
          sin(peelCoord * 7.2 - uTime * 4.5 + centered.x * 3.0) *
          0.022 *
          unstick *
          (1.0 - uStickProgress);

        // Strictly OUTWARD along surface normal -> ZERO intersection into the 3D cat mesh!
        vec3 nLocal = normalize(normal);
        vec3 displaced = position + nLocal * (curl * uPeelLift + flutter);

        vPeelUnstick = unstick * (1.0 - uStickProgress);

        vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalWorld = normalize(mat3(modelMatrix) * nLocal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uGoboMap;
      uniform float uGoboEnabled;
      uniform float uTime;
      uniform float uSelected;
      uniform float uHover;
      uniform float uAspect;
      uniform float uOpacity;
      uniform float uIsPreview;
      uniform float uReducedMotion;

      varying vec2 vUv;
      varying vec3 vNormalWorld;
      varying vec3 vWorldPos;
      varying float vPeelUnstick;

      ${SUNLIGHT_GOBO_GLSL}
      ${PAPER_AND_FORAGE_GLSL}

      void main() {
        float pad = ${STICKER_UV_PAD.toFixed(4)};
        vec2 suv = (vUv - vec2(pad)) / (1.0 - 2.0 * pad);

        vec4 tex = vec4(0.0);
        if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
          tex = texture2D(uMap, suv);
        }

        // Outside die-cut contour: Forage-style crisp white-over-ink dashed contour
        if (tex.a < 0.48) {
          float previewHover = uIsPreview * 0.75;
          vec4 outline = computeForageContour(
            uMap, suv, tex.a, max(uHover, previewHover), uSelected, uTime, uAspect, uReducedMotion
          );
          if (outline.a <= 0.005) discard;
          gl_FragColor = vec4(outline.rgb, outline.a * uOpacity);
          return;
        }

        // Matte uncoated paper lighting synced with the cat's exact dappled sunlight gobo!
        vec3 n = normalize(gl_FrontFacing ? vNormalWorld : -vNormalWorld);
        vec3 sunDir = normalize(vec3(-0.62, 0.72, 0.64));
        vec3 fillDir = normalize(vec3(0.75, 0.18, 0.54));

        float sunRaw = dot(n, sunDir);
        float keyL = clamp((sunRaw + 0.30) / 1.30, 0.0, 1.0);
        float fillL = clamp((dot(n, fillDir) + 0.35) / 1.35, 0.0, 1.0);

        float goboSample = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float sunFacing = smoothstep(-0.08, 0.38, sunRaw);
        float goboMask = mix(1.0, mix(0.72, 1.10, goboSample), uGoboEnabled * sunFacing);

        float studioShade = (0.76 + 0.22 * keyL * goboMask + 0.07 * fillL);

        // Tactile matte paper fiber tooth + barely-there velvety paper satin (NO glossy glare!)
        float grain = paperFiberGrain(suv);
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 halfV = normalize(sunDir + viewDir);
        float tinySatin = pow(max(dot(n, halfV), 0.0), 10.0) * 0.016 * goboMask;

        // Subtle bend shading along the moving hinge as the sticker rolls down onto the cat!
        float creaseShade = 1.0 - 0.11 * sin(clamp(vPeelUnstick, 0.0, 1.0) * 3.14159);

        vec3 col;
        if (gl_FrontFacing) {
          col = tex.rgb * studioShade * creaseShade + vec3(grain + tinySatin);
        } else {
          // If viewing the lifted underside of a curling corner, show matte adhesive paper backing!
          col = vec3(0.945, 0.938, 0.922) * studioShade + vec3(grain);
        }

        // Forage-style translucent white veil on hover & gentle breathing pulse when selected
        float veil = computeForageVeil(uHover, uSelected, uTime, uReducedMotion);
        col = mix(col, vec3(1.0), veil);

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a * uOpacity);
      }
    `,
  });
}
