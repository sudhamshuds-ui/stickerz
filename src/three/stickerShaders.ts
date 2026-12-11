import * as THREE from 'three';

/**
 * UV margin reserved around every sticker quad/decal so the outline-only
 * fading glow + marching dotted contour around the exact organic die-cut alpha
 * silhouette never clips at geometry edges.
 */
export const STICKER_UV_PAD = 0.14;
export const STICKER_PAD_SCALE = 1 / (1 - 2 * STICKER_UV_PAD);

const OUTLINE_SAMPLING_GLSL = /* glsl */ `
float sampleStickerAlpha(sampler2D tex, vec2 suv) {
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    return 0.0;
  }
  return texture2D(tex, suv).a;
}

// Compute smooth outline-only fading glow + marching dotted contour outside alpha silhouette
vec4 computeOutlineSelection(
  sampler2D tex,
  vec2 suv,
  float centerAlpha,
  float selected,
  float time,
  float aspect
) {
  if (selected <= 0.004 || centerAlpha > 0.45) {
    return vec4(0.0);
  }

  // Aspect-corrected radial search up to maxR in normalized sticker space
  float maxR = 0.115;
  float minDist = maxR + 0.02;
  vec2 aspectInv = vec2(1.0 / max(aspect, 0.35), 1.0);
  vec2 normScale = aspectInv / max(aspectInv.x, aspectInv.y);

  // 4 radial rings x 16 angles = smooth, isotropic distance field around die-cut contour
  for (int r = 1; r <= 4; r++) {
    float radius = maxR * (float(r) / 4.0);
    bool found = false;
    for (int i = 0; i < 16; i++) {
      float ang = float(i) * 0.3926990817; // 2*PI / 16
      vec2 offset = vec2(cos(ang), sin(ang)) * radius * normScale;
      float a = sampleStickerAlpha(tex, suv + offset);
      if (a > 0.45) {
        minDist = min(minDist, radius);
        found = true;
      }
    }
    if (found) break;
  }

  if (minDist > maxR) {
    return vec4(0.0);
  }

  // Refine local distance linearly between rings for crisp anti-aliased dots
  float glow = exp(-minDist * 27.0) * 0.56 * selected;

  // Crisp dotted contour floating just outside the white die-cut edge
  float lineDist = 0.029;
  float lineBand = 1.0 - smoothstep(0.0055, 0.0115, abs(minDist - lineDist));

  // Continuous polar angle around sticker centroid for smooth, even marching dots
  vec2 rel = (suv - vec2(0.5)) * vec2(aspect, 1.0);
  float perimeterAngle = atan(rel.y, rel.x);
  float dotWave = sin(perimeterAngle * 34.0 - time * 3.0);
  float dots = smoothstep(0.08, 0.36, dotWave);

  float lineAlpha = lineBand * dots * 0.94 * selected;

  vec3 glowColor = vec3(0.29, 0.54, 1.0);   // Luminous studio azure glow
  vec3 dotColor  = vec3(0.14, 0.39, 0.94);  // Crisp cobalt dotted line

  float outAlpha = clamp(glow + lineAlpha, 0.0, 0.96);
  vec3 outColor = mix(glowColor, dotColor, clamp(lineAlpha / max(outAlpha, 0.001), 0.0, 1.0));
  return vec4(outColor, outAlpha);
}
`;

export function createClothStickerMaterial(
  texture: THREE.Texture,
  aspect: number,
  phase: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uMap: { value: texture },
      uTime: { value: 0 },
      uPhase: { value: phase },
      uWaveStrength: { value: 1.0 },
      uDragVel: { value: new THREE.Vector2(0, 0) },
      uSelected: { value: 0 },
      uHover: { value: 0 },
      uAspect: { value: aspect },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uPhase;
      uniform float uWaveStrength;
      uniform vec2 uDragVel;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying float vWaveZ;

      float clothHeight(vec2 p, float t, float ph, float strength, vec2 vel) {
        // Pronounced organic paper/cloth wave clearly visible from every angle
        float w1 = sin(p.x * 5.2 + t * 2.25 + ph) * 0.105;
        float w2 = cos(p.y * 4.4 - t * 1.85 + ph * 1.37) * 0.072;
        float w3 = sin((p.x * 3.6 - p.y * 4.1) + t * 2.95 + ph * 0.7) * 0.036;
        // Supple paper corner curl & diagonal billow
        float cornerCurl = (p.x * p.x - p.y * p.y) * 0.095 * sin(t * 1.35 + ph);
        // Velocity-reactive drag trail bend when pulled through 3D space
        float speed = length(vel);
        float bend = -dot(p, vel) * 0.28 - (p.x * p.x + p.y * p.y) * min(speed, 1.4) * 0.16;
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
        vWaveZ = h;

        vec3 displacedNormal = normalize(vec3(-(hx - h) / eps, -(hy - h) / eps, 1.0));
        vNormalView = normalize(normalMatrix * displacedNormal);

        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform float uSelected;
      uniform float uHover;
      uniform float uAspect;
      uniform float uOpacity;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying float vWaveZ;

      ${OUTLINE_SAMPLING_GLSL}

      void main() {
        float pad = ${STICKER_UV_PAD.toFixed(4)};
        vec2 suv = (vUv - vec2(pad)) / (1.0 - 2.0 * pad);

        vec4 tex = vec4(0.0);
        if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
          tex = texture2D(uMap, suv);
        }

        // Outside the sticker artwork: draw outline-only fading glow + dotted line when selected
        if (tex.a < 0.45) {
          vec4 outline = computeOutlineSelection(uMap, suv, tex.a, uSelected, uTime, uAspect);
          if (outline.a <= 0.005) discard;
          gl_FragColor = vec4(outline.rgb, outline.a * uOpacity);
          return;
        }

        // Studio directional shading across the displaced cloth/paper wave normal
        vec3 n = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
        vec3 keyDir = normalize(vec3(-0.45, 0.65, 0.82));
        vec3 rimDir = normalize(vec3(0.55, -0.35, 0.72));
        float ndl = clamp(dot(n, keyDir), 0.0, 1.0);
        float ndr = clamp(dot(n, rimDir), 0.0, 1.0);

        // Soft paper specular sheen along wave crests so ripples pop clearly on white BG
        vec3 halfVec = normalize(keyDir + vec3(0.0, 0.0, 1.0));
        float sheen = pow(clamp(dot(n, halfVec), 0.0, 1.0), 14.0) * 0.13;

        if (gl_FrontFacing) {
          // Physical wave shading across ripples so cloth curvature reads clearly head-on
          float waveLight = 0.82 + 0.23 * ndl + 0.05 * ndr;
          vec3 col = tex.rgb * waveLight + vec3(sheen);
          // Delicate brightness lift on hover so sticker feels interactive
          col += vec3(0.025) * uHover;
          gl_FragColor = vec4(col, tex.a * uOpacity);
        } else {
          // Reverse face: authentic matte cream-white vinyl peel-off paper backing with faint backing lines
          vec3 backing = vec3(0.955, 0.948, 0.935);
          float slit = smoothstep(0.012, 0.003, abs(fract((suv.x + suv.y) * 2.5) - 0.5));
          backing -= vec3(0.045) * slit;
          float waveLight = 0.84 + 0.19 * ndl;
          gl_FragColor = vec4(backing * waveLight + vec3(sheen * 0.6), tex.a * uOpacity);
        }
      }
    `,
  });
}

export function createDecalStickerMaterial(
  texture: THREE.Texture,
  aspect: number,
  layerIndex: number,
): THREE.ShaderMaterial {
  const offset = -4 - layerIndex * 0.75;
  return new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: offset,
    polygonOffsetUnits: offset,
    uniforms: {
      uMap: { value: texture },
      uTime: { value: 0 },
      uSelected: { value: 0 },
      uHover: { value: 0 },
      uAspect: { value: aspect },
      uOpacity: { value: 1.0 },
      uIsPreview: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalWorld;

      void main() {
        vUv = uv;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform float uSelected;
      uniform float uHover;
      uniform float uAspect;
      uniform float uOpacity;
      uniform float uIsPreview;

      varying vec2 vUv;
      varying vec3 vNormalWorld;

      ${OUTLINE_SAMPLING_GLSL}

      void main() {
        float pad = ${STICKER_UV_PAD.toFixed(4)};
        vec2 suv = (vUv - vec2(pad)) / (1.0 - 2.0 * pad);

        vec4 tex = vec4(0.0);
        if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
          tex = texture2D(uMap, suv);
        }

        // Outside die-cut contour: draw outline-only fading glow + marching dotted contour
        if (tex.a < 0.45) {
          // Also show soft preview ring while snapping onto cat
          float selStrength = max(uSelected, uIsPreview * 0.85);
          vec4 outline = computeOutlineSelection(uMap, suv, tex.a, selStrength, uTime, uAspect);
          if (outline.a <= 0.005) discard;
          gl_FragColor = vec4(outline.rgb, outline.a * uOpacity);
          return;
        }

        // Soft studio lighting integration so stuck vinyl hugs the 3D cat naturally
        vec3 n = normalize(vNormalWorld);
        vec3 keyDir = normalize(vec3(-0.55, 0.72, 0.65));
        vec3 fillDir = normalize(vec3(0.65, 0.25, 0.55));
        float keyL = clamp(dot(n, keyDir), 0.0, 1.0);
        float fillL = clamp(dot(n, fillDir), 0.0, 1.0);
        float studioShade = 0.78 + 0.22 * keyL + 0.08 * fillL;

        // Subtle satin vinyl sheen on curved surface
        vec3 viewGuess = normalize(vec3(0.0, 0.18, 1.0));
        vec3 halfV = normalize(keyDir + viewGuess);
        float vinylSheen = pow(clamp(dot(n, halfV), 0.0, 1.0), 22.0) * 0.06;

        vec3 col = tex.rgb * studioShade + vec3(vinylSheen) + vec3(0.025) * uHover;
        float alpha = tex.a * uOpacity * mix(1.0, 0.92, uIsPreview);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}
