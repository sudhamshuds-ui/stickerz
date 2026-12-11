import * as THREE from 'three';
import { getSunlightGoboTexture, SUNLIGHT_GOBO_GLSL } from './goboTexture';

/**
 * Ultra-smooth velvety matte porcelain-white clay shader for the 3D model.
 * - Zero noisy bumps or speckles (silky gallery ceramic clay finish)
 * - Soft warm sunlight gobo projection + cool gallery bounce shadows
 * - Gentle porcelain wrap-diffuse subsurface softness so facial creases read delicately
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

        // Warm upper-left afternoon sun key + soft cool studio fill + gentle rim
        vec3 sunDir  = normalize(vec3(-0.62, 0.72, 0.64));
        vec3 fillDir = normalize(vec3(0.75, 0.18, 0.54));
        vec3 rimDir  = normalize(vec3(0.20, 0.65, -0.78));

        // Soft wrap diffuse gives ceramic/clay velvety gentleness in eye/muzzle recesses
        float sunRaw  = dot(N, sunDir);
        float sunDiff = clamp((sunRaw + 0.28) / 1.28, 0.0, 1.0);
        sunDiff = smoothstep(0.0, 1.0, sunDiff);

        float fillDiff = clamp((dot(N, fillDir) + 0.35) / 1.35, 0.0, 1.0);
        float rimDiff  = clamp(dot(N, rimDir), 0.0, 1.0);
        float hemi     = N.y * 0.5 + 0.5;

        // Dappled sunlight gobo modulation (clearly visible warm sunlight shafts & botanical shadows!)
        float goboSample = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float sunFacing  = smoothstep(-0.12, 0.32, sunRaw);
        float goboMask   = mix(1.0, mix(0.22, 1.25, goboSample), uGoboEnabled * sunFacing);

        // Ultra-smooth matte white clay palette: sculptural cool-ivory shadows + warm sunlit porcelain
        vec3 baseClay    = vec3(0.96, 0.955, 0.945);
        vec3 shadowTint  = vec3(0.735, 0.748, 0.772); // Sculptural cool gallery bounce in shadow
        vec3 sunTint     = vec3(1.000, 0.976, 0.935); // Golden-hour studio sunlight kiss

        // Gentle bottom form grounding (no floor shadow)
        float bottomAO = mix(0.84, 1.0, smoothstep(-1.05, 0.22, vWorldPos.y));

        vec3 ambient  = mix(shadowTint * 0.86, vec3(0.86, 0.865, 0.88), hemi) * bottomAO;
        vec3 keyLight = sunTint * sunDiff * 0.38 * goboMask;
        vec3 fillLight = vec3(0.89, 0.92, 0.97) * fillDiff * 0.09;

        // Silky matte-porcelain Fresnel rim separation against slight-gray studio backdrop
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
        vec3 rimGlow = vec3(1.0, 0.992, 0.980) * (fresnel * 0.08 + rimDiff * fresnel * 0.07);

        // Broad velvety clay sheen (zero glossy glare)
        vec3 H = normalize(sunDir + V);
        float softSheen = pow(max(dot(N, H), 0.0), 14.0) * 0.025 * goboMask;

        vec3 color = baseClay * (ambient + keyLight + fillLight) + rimGlow + vec3(softSheen);

        // Creamy photographic highlight roll-off (preserves gobo sunlight detail!)
        color = color / (1.0 + color * 0.14);
        color = clamp(color, 0.0, 0.985);

        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
}

/**
 * Dreamy glassy, ambient-gradient subsurface scattering material ("Aura Glass")
 * inspired by frosted iridescent quartz/resin & pastel thermal subsurface silhouettes:
 *  - Translucent pastel internal gradient (warm coral-rose -> periwinkle cobalt -> icy aqua-mint)
 *  - Soft backlit volumetric subsurface transmission through ears, cheeks, paws & tail
 *  - Silky frosted-glass Fresnel rim + synchronized dappled sunlight gobo glow
 */
export function createAuraGlassMaterial(): THREE.ShaderMaterial {
  const goboMap = getSunlightGoboTexture();

  return new THREE.ShaderMaterial({
    uniforms: {
      uGoboMap: { value: goboMap },
      uGoboEnabled: { value: 1.0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        vLocalPos = position;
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

      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      ${SUNLIGHT_GOBO_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(vViewDir);
        float ndv = max(dot(N, V), 0.0);

        // View + world-space blended coordinates for living ambient pastel gradient
        vec3 sunDir  = normalize(vec3(-0.62, 0.72, 0.64));
        vec3 backDir = normalize(vec3(0.45, -0.35, -0.82));

        // Dreamy pastel palette from reference images (coral-pink, periwinkle-violet, icy cyan, mint-lime)
        vec3 colCoral  = vec3(1.00, 0.60, 0.66); // Warm rose-peach crown glow
        vec3 colViolet = vec3(0.56, 0.58, 0.99); // Soft dreamy periwinkle-cobalt heart
        vec3 colAqua   = vec3(0.56, 0.87, 0.97); // Frosted icy sky-cyan mid-lower
        vec3 colMint   = vec3(0.64, 0.94, 0.72); // Luminous pistachio-mint base & rim

        // Smooth spatial + view-dependent internal gradient (slowly breathes as cat turns)
        float h = clamp(vWorldPos.y * 0.52 + 0.52, 0.0, 1.0);
        float angleMix = clamp(N.x * 0.35 + N.z * 0.25 + 0.5, 0.0, 1.0);
        float drift = sin(uTime * 0.35) * 0.04;

        // Layer Mint -> Aqua -> Periwinkle -> Coral vertically with soft organic swirl
        vec3 gradLow  = mix(colMint, colAqua, smoothstep(0.06, 0.42, h + drift));
        vec3 gradMid  = mix(gradLow, colViolet, smoothstep(0.32, 0.68, h + (1.0 - angleMix) * 0.14));
        vec3 gradTop  = mix(gradMid, colCoral, smoothstep(0.58, 0.96, h + angleMix * 0.18 - drift));

        // Frosted milk-glass veil softens saturation near core like translucent frosted acrylic
        vec3 frostedBase = mix(gradTop, vec3(0.95, 0.95, 0.98), 0.16);

        // Volumetric subsurface scattering (warm peach-rose + mint glow bleeding through thin edges!)
        vec3 sssHalf = normalize(sunDir + N * 0.52);
        float sssSun = pow(clamp(dot(V, -sssHalf), 0.0, 1.0), 2.4);
        float wrapDiff = clamp((dot(N, sunDir) + 0.55) / 1.55, 0.0, 1.0);

        // Inverted thickness approximation: grazing edges & ears glow brightest with transmitted light
        float fresnel = pow(1.0 - ndv, 2.35);
        float innerFrost = pow(1.0 - ndv, 4.5);

        // Synchronized sunlight gobo modulation shining softly through the frosted glass
        float goboSample = sampleSunlightGobo(uGoboMap, vWorldPos, uTime);
        float sunFacing  = smoothstep(-0.15, 0.45, dot(N, sunDir));
        float goboBoost  = mix(1.0, mix(0.84, 1.18, goboSample), uGoboEnabled * sunFacing);

        // Combine subsurface core + backlit glow + frosted glass Fresnel sheen
        vec3 sssGlow = mix(colCoral, colMint, 1.0 - h) * (sssSun * 0.36 + fresnel * 0.26);
        vec3 bodyCol = frostedBase * (0.76 + 0.28 * wrapDiff) * goboBoost + sssGlow;

        // Soft diffused frosted-glass specular (wide silky blur, like bead-blasted quartz glass)
        vec3 H = normalize(sunDir + V);
        float frostedSpec = pow(max(dot(N, H), 0.0), 18.0) * 0.24 * goboBoost;
        vec3 H2 = normalize(backDir + V);
        float backSpec = pow(max(dot(N, H2), 0.0), 12.0) * 0.10;

        // Milky luminous frosted rim that makes the cat feel genuinely glassy on light gray BG
        vec3 rimLight = mix(vec3(0.96, 0.98, 1.0), colCoral * 0.45 + vec3(0.65), h) * (fresnel * 0.42 + innerFrost * 0.22);

        vec3 finalCol = bodyCol + rimLight + vec3(frostedSpec + backSpec);

        // Smooth dreamy bloom-like tone compression
        finalCol = finalCol / (1.0 + finalCol * 0.16);
        finalCol = clamp(finalCol, 0.0, 1.0);

        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
  });
}
