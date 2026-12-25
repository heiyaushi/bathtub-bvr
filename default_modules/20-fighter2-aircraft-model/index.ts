import * as THREE from 'three';
import type { Aircraft } from '../../src/core/types';
import type {
  AircraftModelMaterials,
  BuiltAircraftDetailModel,
  GameModule,
  ModManifest,
} from '../../src/mods/types';
import manifest from './manifest.json';

// Shared low-poly single-engine supersonic fighter geometry (LOD excluded!)
let sharedBodyGeo: THREE.BufferGeometry | null = null;
let sharedEdgeGeo: THREE.EdgesGeometry | null = null;
let sharedPlumeOuterGeo: THREE.ConeGeometry | null = null;
let sharedPlumeInnerGeo: THREE.ConeGeometry | null = null;
let sharedFireGeo: THREE.OctahedronGeometry | null = null;

function pushTri(
  out: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number
): void {
  out.push(ax, ay, az, bx, by, bz, cx, cy, cz);
}

function pushQuad(
  out: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number
): void {
  pushTri(out, ax, ay, az, bx, by, bz, cx, cy, cz);
  pushTri(out, ax, ay, az, cx, cy, cz, dx, dy, dz);
}

/**
 * Build a crisp faceted low-poly single-engine supersonic fighter:
 * - Long needle radome nose (-Z)
 * - Raised faceted cockpit canopy
 * - Twin angular side air intakes blending into slender fuselage
 * - Thin swept trapezoidal supersonic wings (slight anhedral)
 * - Swept horizontal tailplanes (stabilators)
 * - Tall single swept vertical fin
 * - Single central exhaust nozzle at +Z
 */
function createSingleEngineGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];

  // 1. Needle nose cone (-12.0 -> -7.2)
  const nose: [number, number, number] = [0, -0.04, -12.0];
  const r0Top: [number, number, number] = [0, 0.68, -7.2];
  const r0L: [number, number, number] = [-0.76, 0.04, -7.2];
  const r0R: [number, number, number] = [0.76, 0.04, -7.2];
  const r0Bot: [number, number, number] = [0, -0.58, -7.2];

  pushTri(pos, ...nose, ...r0L, ...r0Top);
  pushTri(pos, ...nose, ...r0Top, ...r0R);
  pushTri(pos, ...nose, ...r0R, ...r0Bot);
  pushTri(pos, ...nose, ...r0Bot, ...r0L);

  // 2. Cockpit & forward fuselage (-7.2 -> -4.2 -> -1.6)
  const canPeak: [number, number, number] = [0, 1.56, -4.3];
  const r1L: [number, number, number] = [-0.96, 0.24, -4.2];
  const r1R: [number, number, number] = [0.96, 0.24, -4.2];
  const r1Bot: [number, number, number] = [0, -0.78, -4.2];

  pushQuad(pos, ...r0Top, ...r0L, ...r1L, ...canPeak);
  pushQuad(pos, ...r0Top, ...canPeak, ...r1R, ...r0R);
  pushQuad(pos, ...r0L, ...r0Bot, ...r1Bot, ...r1L);
  pushQuad(pos, ...r0R, ...r1R, ...r1Bot, ...r0Bot);

  const r2Top: [number, number, number] = [0, 1.08, -1.5];
  const r2L: [number, number, number] = [-1.28, 0.14, -1.5];
  const r2R: [number, number, number] = [1.28, 0.14, -1.5];
  const r2Bot: [number, number, number] = [0, -0.82, -1.5];

  pushQuad(pos, ...canPeak, ...r1L, ...r2L, ...r2Top);
  pushQuad(pos, ...canPeak, ...r2Top, ...r2R, ...r1R);
  pushQuad(pos, ...r1L, ...r1Bot, ...r2Bot, ...r2L);
  pushQuad(pos, ...r1R, ...r2R, ...r2Bot, ...r1Bot);

  // 3. Main mid-fuselage (-1.5 -> +4.2)
  const r3Top: [number, number, number] = [0, 0.96, 4.2];
  const r3L: [number, number, number] = [-1.06, 0.08, 4.2];
  const r3R: [number, number, number] = [1.06, 0.08, 4.2];
  const r3Bot: [number, number, number] = [0, -0.74, 4.2];

  pushQuad(pos, ...r2Top, ...r2L, ...r3L, ...r3Top);
  pushQuad(pos, ...r2Top, ...r3Top, ...r3R, ...r2R);
  pushQuad(pos, ...r2L, ...r2Bot, ...r3Bot, ...r3L);
  pushQuad(pos, ...r2R, ...r3R, ...r3Bot, ...r2Bot);

  // 4. Tapered aft fuselage to single central nozzle (+4.2 -> +7.6)
  const r4Top: [number, number, number] = [0, 0.72, 7.6];
  const r4L: [number, number, number] = [-0.74, 0.05, 7.6];
  const r4R: [number, number, number] = [0.74, 0.05, 7.6];
  const r4Bot: [number, number, number] = [0, -0.60, 7.6];

  pushQuad(pos, ...r3Top, ...r3L, ...r4L, ...r4Top);
  pushQuad(pos, ...r3Top, ...r4Top, ...r4R, ...r3R);
  pushQuad(pos, ...r3L, ...r3Bot, ...r4Bot, ...r4L);
  pushQuad(pos, ...r3R, ...r4R, ...r4Bot, ...r3Bot);

  // Close single engine exhaust ring face
  pushQuad(pos, ...r4Top, ...r4L, ...r4Bot, ...r4R);

  // 5. Twin side air intake fairings (left & right angular cheek ducts)
  for (const s of [-1, 1]) {
    const inTopF: [number, number, number] = [s * 1.46, 0.36, -3.5];
    const inBotF: [number, number, number] = [s * 1.42, -0.46, -3.5];
    const inInTopF: [number, number, number] = [s * 0.94, 0.36, -3.6];
    const inInBotF: [number, number, number] = [s * 0.88, -0.48, -3.6];

    const inTopM: [number, number, number] = [s * 1.42, 0.30, 0.6];
    const inBotM: [number, number, number] = [s * 1.38, -0.46, 0.6];
    const inEnd: [number, number, number] = [s * 1.05, 0.05, 3.6];

    // Outer cheek panels
    pushQuad(pos, ...inTopF, ...inBotF, ...inBotM, ...inTopM);
    // Top intake deck
    pushQuad(pos, ...inInTopF, ...inTopF, ...inTopM, s * 1.15, 0.32, 0.6);
    // Bottom intake belly
    pushQuad(pos, ...inInBotF, ...inBotF, ...inBotM, s * 1.10, -0.48, 0.6);
    // Rear blend into fuselage
    pushTri(pos, ...inTopM, ...inBotM, ...inEnd);
    pushTri(pos, ...inTopM, ...inEnd, s * 1.15, 0.32, 0.6);
    pushTri(pos, ...inBotM, s * 1.10, -0.48, 0.6, ...inEnd);
    // Front intake lip cap
    pushQuad(pos, ...inInTopF, ...inTopF, ...inBotF, ...inInBotF);
  }

  // 6. Thin swept trapezoidal supersonic wings (left & right with slight anhedral)
  for (const s of [-1, 1]) {
    const wRootLeT: [number, number, number] = [s * 1.30, 0.14, -2.0];
    const wRootLeB: [number, number, number] = [s * 1.30, -0.18, -2.0];
    const wRootTeT: [number, number, number] = [s * 1.14, 0.10, 3.0];
    const wRootTeB: [number, number, number] = [s * 1.14, -0.16, 3.0];

    const wTipLe: [number, number, number] = [s * 5.39, -0.26, 0.66];
    const wTipTe: [number, number, number] = [s * 5.25, -0.26, 3.41];

    // Top wing surface
    pushQuad(pos, ...wRootLeT, ...wTipLe, ...wTipTe, ...wRootTeT);
    // Bottom wing surface
    pushQuad(pos, ...wRootLeB, ...wRootTeB, ...wTipTe, ...wTipLe);
    // Leading & trailing thickness edges
    pushTri(pos, ...wRootLeT, ...wRootLeB, ...wTipLe);
    pushTri(pos, ...wRootTeT, ...wTipTe, ...wRootTeB);
  }

  // 7. Swept horizontal tailplanes (stabilators, left & right)
  for (const s of [-1, 1]) {
    const tRootLeT: [number, number, number] = [s * 0.90, 0.10, 4.7];
    const tRootLeB: [number, number, number] = [s * 0.90, -0.08, 4.7];
    const tRootTeT: [number, number, number] = [s * 0.72, 0.08, 7.2];
    const tRootTeB: [number, number, number] = [s * 0.72, -0.06, 7.2];

    const tTipLe: [number, number, number] = [s * 3.45, -0.12, 6.25];
    const tTipTe: [number, number, number] = [s * 3.30, -0.12, 7.55];

    pushQuad(pos, ...tRootLeT, ...tTipLe, ...tTipTe, ...tRootTeT);
    pushQuad(pos, ...tRootLeB, ...tRootTeB, ...tTipTe, ...tTipLe);
    pushTri(pos, ...tRootLeT, ...tRootLeB, ...tTipLe);
    pushTri(pos, ...tRootTeT, ...tTipTe, ...tRootTeB);
  }

  // 8. Tall single swept vertical tail fin
  const vRootLeL: [number, number, number] = [-0.14, 0.92, 2.5];
  const vRootLeR: [number, number, number] = [0.14, 0.92, 2.5];
  const vRootTeL: [number, number, number] = [-0.12, 0.70, 7.5];
  const vRootTeR: [number, number, number] = [0.12, 0.70, 7.5];
  const vTipLe: [number, number, number] = [0, 3.85, 6.0];
  const vTipTe: [number, number, number] = [0, 3.72, 7.75];

  // Left & right faces of vertical fin
  pushQuad(pos, ...vRootLeL, ...vTipLe, ...vTipTe, ...vRootTeL);
  pushQuad(pos, ...vRootLeR, ...vRootTeR, ...vTipTe, ...vTipLe);
  // Leading & trailing fin edges
  pushTri(pos, ...vRootLeL, ...vRootLeR, ...vTipLe);
  pushTri(pos, ...vRootTeL, ...vTipTe, ...vRootTeR);

  // Small ventral stability fin under aft belly
  const venF: [number, number, number] = [0, -0.72, 4.4];
  const venB: [number, number, number] = [0, -0.60, 7.4];
  const venTip: [number, number, number] = [0, -1.42, 6.8];
  pushTri(pos, ...venF, ...venTip, ...venB);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function ensureGeometries(): void {
  if (!sharedBodyGeo) {
    sharedBodyGeo = createSingleEngineGeometry();
    sharedEdgeGeo = new THREE.EdgesGeometry(sharedBodyGeo, 18);

    // Single central high-power afterburner cone
    sharedPlumeOuterGeo = new THREE.ConeGeometry(0.92, 11.4, 12, 1, true);
    sharedPlumeOuterGeo.rotateX(Math.PI / 2);
    sharedPlumeOuterGeo.translate(0, 0, 5.7);

    sharedPlumeInnerGeo = new THREE.ConeGeometry(0.52, 7.6, 12, 1, true);
    sharedPlumeInnerGeo.rotateX(Math.PI / 2);
    sharedPlumeInnerGeo.translate(0, 0, 3.8);

    sharedFireGeo = new THREE.OctahedronGeometry(3.0, 0);
  }
}

function createAfterburnerMaterial(isInner: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: isInner ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
      uCoreColor: { value: new THREE.Color(isInner ? '#ffffff' : '#38bdf8') },
      uMidColor: { value: new THREE.Color(isInner ? '#60a5fa' : '#ff6b1a') },
      uTipColor: { value: new THREE.Color(isInner ? '#8b5cf6' : '#dc2626') },
      uIsInner: { value: isInner ? 1.0 : 0.0 },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float uTime;
      uniform float uIntensity;
      uniform vec3 uCoreColor;
      uniform vec3 uMidColor;
      uniform vec3 uTipColor;
      uniform float uIsInner;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float along = clamp(vUv.y, 0.0, 1.0);
        float baseToTip = 1.0 - along;

        float shockWave = sin(along * 28.0 - uTime * 36.0) * 0.5 + 0.5;
        float diamonds = pow(shockWave, 2.4) * (0.55 + 0.45 * uIsInner);

        float ndv = abs(dot(normalize(vNormal), normalize(vViewDir)));
        float facing = mix(0.42, 1.0, pow(ndv, 0.55));
        float flicker = 0.9 + 0.1 * sin(uTime * 55.0 + along * 14.0);

        vec3 col = mix(uTipColor, uMidColor, smoothstep(0.05, 0.65, baseToTip));
        col = mix(col, uCoreColor, smoothstep(0.5, 0.95, baseToTip) + diamonds * 0.45);

        float alpha = pow(baseToTip, 1.25) * facing * (0.65 + diamonds * 0.55) * uIntensity * flicker;
        gl_FragColor = vec4(col * (1.25 + diamonds * 0.6), clamp(alpha, 0.0, 0.95));
        #include <logdepthbuf_fragment>
      }
    `,
  });
}

function createSharedMaterials(): AircraftModelMaterials {
  return {
    blueBody: new THREE.MeshStandardMaterial({
      color: '#4f7699',
      roughness: 0.4,
      metalness: 0.48,
      flatShading: true,
      side: THREE.DoubleSide,
    }),
    redBody: new THREE.MeshStandardMaterial({
      color: '#963f49',
      roughness: 0.4,
      metalness: 0.48,
      flatShading: true,
      side: THREE.DoubleSide,
    }),
    blueEdge: new THREE.LineBasicMaterial({
      color: '#0c233a',
      transparent: true,
      opacity: 0.85,
    }),
    redEdge: new THREE.LineBasicMaterial({
      color: '#460f16',
      transparent: true,
      opacity: 0.85,
    }),
    fire: new THREE.MeshBasicMaterial({
      color: '#ff5500',
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  };
}

function createDetailModel(
  ac: Aircraft,
  materials: AircraftModelMaterials,
  tailNumberMaterial: THREE.MeshBasicMaterial,
  numberGeo: THREE.PlaneGeometry
): BuiltAircraftDetailModel {
  ensureGeometries();

  const bodyMat = ac.team === 0 ? materials.blueBody : materials.redBody;
  const edgeMat = ac.team === 0 ? materials.blueEdge : materials.redEdge;

  const detailGroup = new THREE.Group();
  const body = new THREE.Mesh(sharedBodyGeo!, bodyMat);
  detailGroup.add(body);

  const edges = new THREE.LineSegments(sharedEdgeGeo!, edgeMat);
  detailGroup.add(edges);

  const topDecal = new THREE.Mesh(numberGeo, tailNumberMaterial);
  topDecal.rotation.x = -Math.PI / 2;
  topDecal.position.set(0, 1.14, -0.35);
  topDecal.scale.setScalar(0.75);
  detailGroup.add(topDecal);

  // Single central afterburner exhaust nozzle at rear (+Z)
  const plumeGroup = new THREE.Group();
  plumeGroup.position.set(0, 0.05, 7.64);

  const outerPlumeMat = createAfterburnerMaterial(false);
  const innerPlumeMat = createAfterburnerMaterial(true);

  const outerMesh = new THREE.Mesh(sharedPlumeOuterGeo!, outerPlumeMat);
  const innerMesh = new THREE.Mesh(sharedPlumeInnerGeo!, innerPlumeMat);
  outerMesh.renderOrder = 5;
  innerMesh.renderOrder = 6;
  plumeGroup.add(outerMesh);
  plumeGroup.add(innerMesh);

  const fireMesh = new THREE.Mesh(sharedFireGeo!, materials.fire);
  fireMesh.position.set(0, 0.35, 1.8);
  fireMesh.visible = false;

  return {
    detailGroup,
    plumeGroup,
    outerPlumeMat,
    innerPlumeMat,
    fireMesh,
    bodyMat,
    logoMount: {
      position: [0, 1.1, 1.4],
      rotationX: -Math.PI / 2 + 0.02,
      size: 2.1,
    },
  };
}

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aircraftModelVariant: {
    id: 'default.aircraft-model-fighter2',
    aircraftId: 'FIGHTER_2',
    model: {
      createSharedMaterials,
      createDetailModel,
    },
  },
};

export default mod;
