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

        // Generous wrap-diffuse keeps white clay sculptural and luminous everywhere
        float sunRaw   = dot(N, sunDir);
        float sunDiff  = clamp((sunRaw + 0.36) / 1.36, 0.0, 1.0);
        float fillDiff = clamp((dot(N, fillDir) + 0.40) / 1.40, 0.0, 1.0);
        float rimDiff  = clamp(dot(N, rimDir), 0.0, 1.0);
        float hemi     = N.y * 0.5 + 0.5;

        // Luminous dappled sunlight gobo pools (Rapture reference levels!):
        // Shaded foliage pockets stay bright clean porcelain (~0.80), sunlit pools bloom to warm white (~0.99)!
        float goboRaw   = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float goboPool  = smoothstep(0.32, 0.86, goboRaw);
        float sunFacing = smoothstep(-0.22, 0.30, sunRaw);
        float goboLight = mix(1.0, mix(0.26, 1.42, goboPool), uGoboEnabled * sunFacing);

        // Warm-stone studio ambient & clean sunlit porcelain white clay
        vec3 baseClay    = vec3(0.975, 0.972, 0.964);
        vec3 bounceShade = vec3(0.725, 0.718, 0.704); // Airy warm stone-gray bounce matching #DFDCD4 BG
        vec3 topAmbient  = vec3(0.815, 0.812, 0.804);
        vec3 sunWarmth   = vec3(1.000, 0.985, 0.950);

        // Subtle soft underside grounding (keeps base sculptural without floor shadows)
        float bottomAO = mix(0.88, 1.0, smoothstep(-1.02, 0.18, vWorldPos.y));

        vec3 ambient   = mix(bounceShade, topAmbient, hemi) * bottomAO;
        vec3 keyLight  = sunWarmth * sunDiff * 0.30 * goboLight;
        vec3 fillLight = vec3(0.94, 0.935, 0.925) * fillDiff * 0.06;

        // Delicate matte-porcelain Fresnel rim separating white clay cleanly from #DFDCD4 studio wall
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);
        vec3 rimGlow = vec3(1.0, 0.996, 0.986) * (fresnel * 0.065 + rimDiff * fresnel * 0.05);

        vec3 color = baseClay * (ambient + keyLight + fillLight) + rimGlow;

        // Soft highlight compression so bright sunlit pools stay creamy white and legible
        color = color / (1.0 + max(color - vec3(0.84), vec3(0.0)) * 0.42);
        color = clamp(color, 0.0, 0.995);

        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
}
