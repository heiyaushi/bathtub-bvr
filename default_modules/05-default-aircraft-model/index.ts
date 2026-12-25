import * as THREE from 'three';
import type { Aircraft } from '../../src/core/types';
import type {
  AircraftModelMaterials,
  BuiltAircraftDetailModel,
  GameModule,
  ModManifest,
} from '../../src/mods/types';
import manifest from './manifest.json';

// Shared faceted "Hopeless Diamond" (F-117 / Have Blue inspired) geometry (LOD excluded!)
let sharedBodyGeo: THREE.BufferGeometry | null = null;
let sharedEdgeGeo: THREE.EdgesGeometry | null = null;
let sharedPlumeOuterGeo: THREE.ConeGeometry | null = null;
let sharedPlumeInnerGeo: THREE.ConeGeometry | null = null;
let sharedFireGeo: THREE.OctahedronGeometry | null = null;

function createHopelessDiamondGeometry(): THREE.BufferGeometry {
  const v = [
    0, -0.2, -10.8,
    0, 1.9, -1.8,
    0, 0.85, 7.2,
    0, -0.9, -2.5,
    0, -0.65, 7.2,
    -2.3, 0.35, -3.5,
    2.3, 0.35, -3.5,
    -7.8, -0.25, 3.8,
    7.8, -0.25, 3.8,
    -3.2, 0.1, 6.4,
    3.2, 0.1, 6.4,
    -3.3, 3.1, 8.2,
    3.3, 3.1, 8.2,
    -1.2, 0.5, 4.0,
    1.2, 0.5, 4.0,
    -1.4, 0.4, 7.4,
    1.4, 0.4, 7.4,
  ];

  const idx = [
    0, 5, 1,
    0, 1, 6,
    1, 5, 7,
    1, 7, 9,
    1, 9, 2,
    1, 8, 6,
    1, 10, 8,
    1, 2, 10,
    0, 7, 5,
    0, 6, 8,
    0, 3, 5,
    0, 6, 3,
    3, 7, 5,
    3, 6, 8,
    3, 9, 7,
    3, 8, 10,
    3, 4, 9,
    3, 10, 4,
    2, 9, 4,
    2, 4, 10,
    13, 11, 15,
    13, 15, 11,
    14, 16, 12,
    14, 12, 16,
  ];

  const positions: number[] = [];
  for (let i = 0; i < idx.length; i++) {
    const vi = idx[i] * 3;
    positions.push(v[vi], v[vi + 1], v[vi + 2]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function ensureGeometries(): void {
  if (!sharedBodyGeo) {
    sharedBodyGeo = createHopelessDiamondGeometry();
    sharedEdgeGeo = new THREE.EdgesGeometry(sharedBodyGeo, 18);

    sharedPlumeOuterGeo = new THREE.ConeGeometry(0.95, 10.5, 12, 1, true);
    sharedPlumeOuterGeo.rotateX(Math.PI / 2);
    sharedPlumeOuterGeo.translate(0, 0, 5.25);

    sharedPlumeInnerGeo = new THREE.ConeGeometry(0.54, 7.0, 12, 1, true);
    sharedPlumeInnerGeo.rotateX(Math.PI / 2);
    sharedPlumeInnerGeo.translate(0, 0, 3.5);

    sharedFireGeo = new THREE.OctahedronGeometry(3.2, 0);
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
      color: '#476b8a',
      roughness: 0.45,
      metalness: 0.42,
      flatShading: true,
      side: THREE.DoubleSide,
    }),
    redBody: new THREE.MeshStandardMaterial({
      color: '#8c3b44',
      roughness: 0.45,
      metalness: 0.42,
      flatShading: true,
      side: THREE.DoubleSide,
    }),
    blueEdge: new THREE.LineBasicMaterial({
      color: '#0f2942',
      transparent: true,
      opacity: 0.85,
    }),
    redEdge: new THREE.LineBasicMaterial({
      color: '#4c1119',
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
  topDecal.position.set(0, 1.52, 2.2);
  detailGroup.add(topDecal);

  const plumeGroup = new THREE.Group();
  plumeGroup.position.set(0, 0.12, 7.22);

  const outerPlumeMat = createAfterburnerMaterial(false);
  const innerPlumeMat = createAfterburnerMaterial(true);

  for (const sideX of [-1.05, 1.05]) {
    const nozzle = new THREE.Group();
    nozzle.position.x = sideX;
    const outerMesh = new THREE.Mesh(sharedPlumeOuterGeo!, outerPlumeMat);
    const innerMesh = new THREE.Mesh(sharedPlumeInnerGeo!, innerPlumeMat);
    outerMesh.renderOrder = 5;
    innerMesh.renderOrder = 6;
    nozzle.add(outerMesh);
    nozzle.add(innerMesh);
    plumeGroup.add(nozzle);
  }

  const fireMesh = new THREE.Mesh(sharedFireGeo!, materials.fire);
  fireMesh.position.set(0, 0.5, 1.5);
  fireMesh.visible = false;

  return {
    detailGroup,
    plumeGroup,
    outerPlumeMat,
    innerPlumeMat,
    fireMesh,
    bodyMat,
    logoMount: {
      position: [0, 1.38, 5.0],
      rotationX: -Math.PI / 2 + 0.116,
      size: 2.8,
    },
  };
}

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aircraftModel: {
    createSharedMaterials,
    createDetailModel,
  },
};

export default mod;
