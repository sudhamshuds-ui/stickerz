import * as THREE from 'three';

/**
 * Generates procedural stoneware clay micro-bump & subtle color-speckle textures
 * on an offscreen canvas so ANY 3D mesh (our Blender cat OR future user-uploaded
 * GLB/OBJ/STL models) receives the same tactile raw-clay finish with zero network assets.
 */
function createClayTextures(): {
  albedoMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  // Deterministic pseudo-random for reproducible clay grain
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Base warm stoneware gray matching Figma clay cat reference
  aCtx.fillStyle = '#979187';
  aCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  rCtx.fillStyle = '#dcdcdc'; // ~0.86 roughness
  rCtx.fillRect(0, 0, size, size);

  // Soft low-frequency hand-pinched tonal mottling
  for (let i = 0; i < 240; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 18 + rand() * 54;
    const light = rand() > 0.5;

    const gradA = aCtx.createRadialGradient(x, y, 0, x, y, r);
    gradA.addColorStop(0, light ? 'rgba(176, 170, 160, 0.10)' : 'rgba(116, 110, 102, 0.11)');
    gradA.addColorStop(1, 'rgba(151, 145, 135, 0)');
    aCtx.fillStyle = gradA;
    aCtx.fillRect(x - r, y - r, r * 2, r * 2);

    const gradB = bCtx.createRadialGradient(x, y, 0, x, y, r * 0.85);
    gradB.addColorStop(0, light ? 'rgba(205, 205, 205, 0.12)' : 'rgba(55, 55, 55, 0.12)');
    gradB.addColorStop(1, 'rgba(128, 128, 128, 0)');
    bCtx.fillStyle = gradB;
    bCtx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Fine mineral grog / stoneware clay speckles & pores
  for (let i = 0; i < 5500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rad = 0.5 + rand() * 1.45;
    const dark = rand() > 0.35;

    aCtx.fillStyle = dark
      ? `rgba(88, 83, 76, ${0.08 + rand() * 0.16})`
      : `rgba(205, 199, 189, ${0.06 + rand() * 0.12})`;
    aCtx.beginPath();
    aCtx.arc(x, y, rad, 0, Math.PI * 2);
    aCtx.fill();

    bCtx.fillStyle = dark
      ? `rgba(40, 40, 40, ${0.14 + rand() * 0.22})`
      : `rgba(215, 215, 215, ${0.10 + rand() * 0.16})`;
    bCtx.beginPath();
    bCtx.arc(x, y, rad * 1.05, 0, Math.PI * 2);
    bCtx.fill();

    rCtx.fillStyle = dark
      ? `rgba(245, 245, 245, ${0.12 + rand() * 0.15})`
      : `rgba(195, 195, 195, ${0.08 + rand() * 0.12})`;
    rCtx.fillRect(x, y, rad * 1.5, rad * 1.5);
  }

  const configure = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    albedoMap: configure(albedoCanvas, true),
    bumpMap: configure(bumpCanvas, false),
    roughnessMap: configure(roughCanvas, false),
  };
}

let cachedClayMaterial: THREE.MeshStandardMaterial | null = null;

/**
 * Shared procedural clay material applied to the default Blender cat AND
 * ready to apply to any future user-uploaded 3D model.
 */
export function getSharedClayMaterial(): THREE.MeshStandardMaterial {
  if (cachedClayMaterial) return cachedClayMaterial;

  const { albedoMap, bumpMap, roughnessMap } = createClayTextures();

  cachedClayMaterial = new THREE.MeshStandardMaterial({
    map: albedoMap,
    bumpMap,
    bumpScale: 0.018,
    roughnessMap,
    roughness: 0.92,
    metalness: 0.02,
    envMapIntensity: 0.35,
  });

  return cachedClayMaterial;
}
