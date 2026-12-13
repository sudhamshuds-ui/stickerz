import * as THREE from 'three';
import { getSunlightGoboTexture, SUNLIGHT_GOBO_GLSL } from './goboTexture';

/**
 * Ultra-smooth velvety matte porcelain-white clay shader for the 3D cat.
 * Tuned to match the luminous dappled-sunlight studio reference:
 *  - Bright, clean, silky white clay (never dark or muddy!)
 *  - Soft dappled sunlight pools lift sunlit areas warmly while shaded pockets stay airy warm-stone white
 *  - Gentle warm-stone bounce from the #DFDCD4 studio backdrop
 */
export function createWhiteClayMaterial(): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();

  return new THREE.ShaderMaterial({
    uniforms: {
      uGoboMap: { value: goboMap },
      uGoboEnabled: { value: 1.0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uGoboMap;
      uniform float uGoboEnabled;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      ${SUNLIGHT_GOBO_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(vViewDir);

        // Bright studio sun from upper-left-front + airy warm-stone fill + soft rim
        vec3 sunDir  = normalize(vec3(-0.52, 0.68, 0.72));
        vec3 fillDir = normalize(vec3(0.76, 0.22, 0.56));
        vec3 rimDir  = normalize(vec3(0.18, 0.62, -0.78));

        // Generous yet sculptural wrap-diffuse reveals cute muzzle, eye dimples, ears & paws cleanly
        float sunRaw   = dot(N, sunDir);
        float sunDiff  = clamp((sunRaw + 0.24) / 1.24, 0.0, 1.0);
        float fillDiff = clamp((dot(N, fillDir) + 0.34) / 1.34, 0.0, 1.0);
        float rimDiff  = clamp(dot(N, rimDir), 0.0, 1.0);
        float hemi     = N.y * 0.5 + 0.5;

        // Luminous dappled sunlight gobo pools: airy porcelain shade -> warm sunlit cream highlights
        float goboRaw   = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool  = smoothstep(0.32, 0.86, goboRaw);
        float sunFacing = smoothstep(-0.22, 0.30, sunRaw);
        float goboLight = mix(1.0, mix(0.32, 1.38, goboPool), uGoboEnabled * sunFacing);

        // Studio softbox porcelain white clay palette (Allo-grade tonal form definition, zero mud!)
        vec3 baseClay    = vec3(0.978, 0.974, 0.966);
        vec3 bounceShade = vec3(0.685, 0.678, 0.664); // Sculptural warm-stone bounce matching #DFDCD4
        vec3 topAmbient  = vec3(0.790, 0.786, 0.778);
        vec3 sunWarmth   = vec3(1.000, 0.986, 0.954);

        // Soft sculptural underside grounding keeps round belly & paws readable without floor shadows
        float bottomAO = mix(0.86, 1.0, smoothstep(-1.02, 0.22, vWorldPos.y));

        vec3 ambient   = mix(bounceShade, topAmbient, hemi) * bottomAO;
        vec3 keyLight  = sunWarmth * sunDiff * 0.33 * goboLight;
        vec3 fillLight = vec3(0.94, 0.935, 0.925) * fillDiff * 0.065;

        // Soft studio softbox micro-bloom on bisque porcelain + delicate Fresnel edge separation
        vec3 halfVec = normalize(sunDir + V);
        float softSpec = pow(max(dot(N, halfVec), 0.0), 16.0) * 0.055 * goboLight;
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 rimGlow = vec3(1.0, 0.996, 0.988) * (fresnel * 0.075 + rimDiff * fresnel * 0.055);

        vec3 color = baseClay * (ambient + keyLight + fillLight) + vec3(softSpec) + rimGlow;

        // Gentle highlight compression preserves crisp tonal modeling across muzzle & cheeks
        color = color / (1.0 + max(color - vec3(0.86), vec3(0.0)) * 0.36);
        color = clamp(color, 0.0, 0.995);

        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
}
