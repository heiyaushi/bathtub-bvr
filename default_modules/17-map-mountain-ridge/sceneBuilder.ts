import * as THREE from 'three';
import type { AirfieldPose, BuiltMapScene } from '../../src/mods/types';
import mapConfig from './config.json';
import { getMountainRidgeTerrainHeight, getRidgeActiveAirfields } from './terrain';

function setupLighting(root: THREE.Group): void {
  const hemi = new THREE.HemisphereLight('#dceeff', '#7c828f', 1.28);
  root.add(hemi);

  const sun = new THREE.DirectionalLight('#fffef7', 2.15);
  sun.position.set(54000, 86000, 36000);
  root.add(sun);

  const bounce = new THREE.DirectionalLight('#bae6fd', 0.5);
  bounce.position.set(-50000, 26000, -48000);
  root.add(bounce);
}

function buildSkyDome(root: THREE.Group): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(120000, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#13469e') },
      uMid: { value: new THREE.Color('#5398e3') },
      uHorizon: { value: new THREE.Color('#d2e6f7') },
      uSunDir: { value: new THREE.Vector3(0.5, 0.78, 0.34).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;
      void main() {
        float h = clamp(vWorldDir.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.24, h));
        col = mix(col, uZenith, smoothstep(0.20, 0.85, h));
        float sunDot = max(dot(normalize(vWorldDir), uSunDir), 0.0);
        col += vec3(1.0, 0.99, 0.92) * (pow(sunDot, 22.0) * 0.25 + pow(sunDot, 260.0) * 0.95);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(skyGeo, skyMat);
  dome.frustumCulled = false;
  dome.renderOrder = -100;
  root.add(dome);
  return dome;
}

function buildTerrain(root: THREE.Group): void {
  const size = mapConfig.mapHalfSize * 2 + 2000;
  const segs = 144;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, getMountainRidgeTerrainHeight(x, z));
  }
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uValley: { value: new THREE.Color('#6f9662') },
      uFoothill: { value: new THREE.Color('#9e9a78') },
      uRock: { value: new THREE.Color('#6e727a') },
      uGranite: { value: new THREE.Color('#4f5561') },
      uSnow: { value: new THREE.Color('#f1f5f9') },
      uGridColor: { value: new THREE.Color('#5a7582') },
      uFogColor: { value: new THREE.Color('#bfd8ee') },
      uFogDensity: { value: 0.0000058 },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uValley;
      uniform vec3 uFoothill;
      uniform vec3 uRock;
      uniform vec3 uGranite;
      uniform vec3 uSnow;
      uniform vec3 uGridColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        float y = vWorldPos.y;
        vec3 col = mix(uValley, uFoothill, smoothstep(180.0, 620.0, y));
        col = mix(col, uRock, smoothstep(620.0, 1280.0, y));
        col = mix(col, uGranite, smoothstep(1280.0, 1850.0, y));
        col = mix(col, uSnow, smoothstep(1820.0, 2450.0, y));

        vec3 sunDir = normalize(vec3(0.50, 0.78, 0.34));
        float diff = max(dot(normalize(vNormal), sunDir), 0.0);
        col *= (0.56 + 0.56 * diff);

        vec2 g5 = abs(fract(vWorldPos.xz / 5000.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 5000.0);
        float line5 = 1.0 - min(min(g5.x, g5.y), 1.0);
        vec2 g10 = abs(fract(vWorldPos.xz / 10000.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 10000.0);
        float line10 = 1.0 - min(min(g10.x, g10.y), 1.0);
        col = mix(col, uGridColor, line5 * 0.10 + line10 * 0.20);

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
        #include <logdepthbuf_fragment>
      }
    `,
  });

  root.add(new THREE.Mesh(geo, mat));
}

function buildLandmarks(root: THREE.Group, airfields: readonly AirfieldPose[]): void {
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const isNearAirfield = (x: number, z: number): boolean => {
    for (let i = 0; i < airfields.length; i++) {
      if (Math.hypot(x - airfields[i].x, z - airfields[i].z) < 4600) return true;
    }
    return false;
  };

  // Stylized pine forests on valley slopes below treeline
  const treeGeo = new THREE.ConeGeometry(1, 1, 5);
  const treeMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const treeCount = 720;
  const treeMesh = new THREE.InstancedMesh(treeGeo, treeMat, treeCount);
  const treePalette = ['#2f5a38', '#3c6e44', '#264d32', '#4c7f4c'];
  let placedTrees = 0;
  for (let i = 0; i < treeCount * 3 && placedTrees < treeCount; i++) {
    const tx = (Math.random() - 0.5) * 140000;
    const tz = (Math.random() - 0.5) * 140000;
    if (isNearAirfield(tx, tz)) continue;
    const ty = getMountainRidgeTerrainHeight(tx, tz);
    if (ty < 12 || ty > 1050) continue;
    const rad = 30 + Math.random() * 44;
    const h = 75 + Math.random() * 105;
    dummy.position.set(tx, ty + h * 0.45, tz);
    dummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    dummy.scale.set(rad, h, rad);
    dummy.updateMatrix();
    treeMesh.setMatrixAt(placedTrees, dummy.matrix);
    color.set(treePalette[placedTrees % treePalette.length]);
    treeMesh.setColorAt(placedTrees, color);
    placedTrees++;
  }
  treeMesh.count = placedTrees;
  treeMesh.instanceMatrix.needsUpdate = true;
  if (treeMesh.instanceColor) treeMesh.instanceColor.needsUpdate = true;
  root.add(treeMesh);

  // Town clusters in north/south valleys
  const townGeo = new THREE.BoxGeometry(1, 1, 1);
  const townMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const townCount = 260;
  const townMesh = new THREE.InstancedMesh(townGeo, townMat, townCount);
  const townCenters = [
    { x: -24000, z: 42000 },
    { x: 26000, z: 38000 },
    { x: -28000, z: -40000 },
    { x: 22000, z: -44000 },
    { x: 0, z: 46000 },
    { x: 0, z: -46000 },
  ];
  const buildingPalette = ['#e2e8f0', '#cbd5e1', '#d6d3d1', '#94a3b8'];
  let placedTowns = 0;
  for (let i = 0; i < townCount * 3 && placedTowns < townCount; i++) {
    const c = townCenters[i % townCenters.length];
    const bx = c.x + (Math.random() - 0.5) * 6500;
    const bz = c.z + (Math.random() - 0.5) * 6500;
    if (isNearAirfield(bx, bz)) continue;
    const by = getMountainRidgeTerrainHeight(bx, bz);
    if (by < 8 || by > 520) continue;
    const bw = 45 + Math.random() * 95;
    const bh = 35 + Math.random() * 145;
    const bd = 45 + Math.random() * 95;
    dummy.position.set(bx, by + bh * 0.5 - 4, bz);
    dummy.rotation.set(0, Math.random() * Math.PI, 0);
    dummy.scale.set(bw, bh, bd);
    dummy.updateMatrix();
    townMesh.setMatrixAt(placedTowns, dummy.matrix);
    color.set(buildingPalette[placedTowns % buildingPalette.length]);
    townMesh.setColorAt(placedTowns, color);
    placedTowns++;
  }
  townMesh.count = placedTowns;
  townMesh.instanceMatrix.needsUpdate = true;
  if (townMesh.instanceColor) townMesh.instanceColor.needsUpdate = true;
  root.add(townMesh);
}

function buildWoodenSandboxWalls(root: THREE.Group): void {
  const loader = new THREE.TextureLoader();
  const sideTex = loader.load('/textures/wood-plank.jpg');
  sideTex.wrapS = THREE.RepeatWrapping;
  sideTex.wrapT = THREE.RepeatWrapping;
  sideTex.colorSpace = THREE.SRGBColorSpace;
  sideTex.center.set(0.5, 0.5);
  sideTex.rotation = Math.PI / 2;
  sideTex.repeat.set(1, 28);

  const sideMat = new THREE.MeshLambertMaterial({ map: sideTex, color: '#f5e6cf' });
  const topMat = new THREE.MeshLambertMaterial({ map: sideTex, color: '#ebd5b3' });
  const endMat = new THREE.MeshLambertMaterial({ map: sideTex, color: '#d4b48c' });
  const northSouthMats = [endMat, endMat, topMat, endMat, sideMat, sideMat];
  const eastWestMats = [sideMat, sideMat, topMat, endMat, endMat, endMat];

  const half = mapConfig.mapHalfSize;
  const wallHeight = 4600; // Tall enough to frame the 3400m central mountain ridge
  const embedDepth = 200;
  const totalH = wallHeight + embedDepth;
  const wallThickness = 3600;
  const span = half * 2 + wallThickness * 2;
  const yCenter = wallHeight - totalH * 0.5;

  const nsGeo = new THREE.BoxGeometry(span, totalH, wallThickness);
  const northWall = new THREE.Mesh(nsGeo, northSouthMats);
  northWall.position.set(0, yCenter, -(half + wallThickness * 0.5));
  root.add(northWall);
  const southWall = new THREE.Mesh(nsGeo, northSouthMats);
  southWall.position.set(0, yCenter, half + wallThickness * 0.5);
  root.add(southWall);

  const ewGeo = new THREE.BoxGeometry(wallThickness, totalH, half * 2);
  const westWall = new THREE.Mesh(ewGeo, eastWestMats);
  westWall.position.set(-(half + wallThickness * 0.5), yCenter, 0);
  root.add(westWall);
  const eastWall = new THREE.Mesh(ewGeo, eastWestMats);
  eastWall.position.set(half + wallThickness * 0.5, yCenter, 0);
  root.add(eastWall);
}

function buildAirfield(root: THREE.Group, af: AirfieldPose): void {
  const rwLen = mapConfig.runwayLength;
  const rwWid = mapConfig.runwayWidth;
  const isForward = af.kind === 'FORWARD';
  const accentHex = af.team === 0 ? '#3333ff' : '#ff3333';

  const group = new THREE.Group();
  group.position.set(af.x, 0.8, af.z);
  group.rotation.y = -af.runwayHeading;

  const apronGeo = new THREE.PlaneGeometry(
    rwWid * (isForward ? 2.8 : 4.5),
    rwLen + (isForward ? 220 : 400)
  );
  apronGeo.rotateX(-Math.PI / 2);
  group.add(new THREE.Mesh(apronGeo, new THREE.MeshLambertMaterial({ color: isForward ? '#d6ccb8' : '#cbd5e1' })));

  const rwGeo = new THREE.PlaneGeometry(rwWid, rwLen);
  rwGeo.rotateX(-Math.PI / 2);
  const rw = new THREE.Mesh(rwGeo, new THREE.MeshBasicMaterial({ color: isForward ? '#475569' : '#334155' }));
  rw.position.y = 0.25;
  group.add(rw);

  const lineGeo = new THREE.PlaneGeometry(5.0, rwLen - 120);
  lineGeo.rotateX(-Math.PI / 2);
  const centerLine = new THREE.Mesh(lineGeo, new THREE.MeshBasicMaterial({ color: isForward ? '#f59e0b' : accentHex }));
  centerLine.position.y = 0.5;
  group.add(centerLine);

  const edgeMat = new THREE.MeshBasicMaterial({ color: '#f8fafc' });
  for (const side of [-1, 1]) {
    const edgeGeo = new THREE.PlaneGeometry(3.2, rwLen);
    edgeGeo.rotateX(-Math.PI / 2);
    const edge = new THREE.Mesh(edgeGeo, edgeMat);
    edge.position.set(side * (rwWid * 0.48), 0.45, 0);
    group.add(edge);
  }

  const bldgMat = new THREE.MeshLambertMaterial({ color: '#e2e8f0' });
  const roofMat = new THREE.MeshLambertMaterial({ color: accentHex });
  if (isForward) {
    const hut = new THREE.Mesh(new THREE.BoxGeometry(22, 18, 22), bldgMat);
    hut.position.set(92, 9, 0);
    group.add(hut);
    const hutTop = new THREE.Mesh(new THREE.BoxGeometry(26, 6, 26), roofMat);
    hutTop.position.set(92, 20, 0);
    group.add(hutTop);
  } else {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(28, 56, 28), bldgMat);
    tower.position.set(118, 28, 0);
    group.add(tower);
    const towerTop = new THREE.Mesh(new THREE.BoxGeometry(36, 10, 36), roofMat);
    towerTop.position.set(118, 58, 0);
    group.add(towerTop);
    for (let k = -2; k <= 2; k++) {
      if (k === 0) continue;
      const hangar = new THREE.Mesh(new THREE.BoxGeometry(50, 20, 72), bldgMat);
      hangar.position.set(132, 10, k * 300);
      group.add(hangar);
    }
  }

  root.add(group);
}

export function buildMountainRidgeMapScene(scene: THREE.Scene): BuiltMapScene {
  scene.background = new THREE.Color('#9fc8ed');
  scene.fog = new THREE.FogExp2('#bfd8ee', 0.0000058);

  const root = new THREE.Group();
  scene.add(root);

  const airfields = getRidgeActiveAirfields();
  setupLighting(root);
  const skyDome = buildSkyDome(root);
  buildTerrain(root);
  buildLandmarks(root, airfields);
  buildWoodenSandboxWalls(root);
  for (let i = 0; i < airfields.length; i++) {
    buildAirfield(root, airfields[i]);
  }

  return { skyDome, root };
}
