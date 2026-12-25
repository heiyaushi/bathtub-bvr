import * as THREE from 'three';
import type { BuiltMapScene } from '../../src/mods/types';
import mapConfig from './config.json';
import { getDefaultTerrainHeight } from './terrain';

function setupLighting(scene: THREE.Scene): void {
  const hemi = new THREE.HemisphereLight('#e0f4ff', '#9c927d', 1.25);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight('#fffdf5', 2.05);
  sun.position.set(52000, 82000, 34000);
  scene.add(sun);

  const bounce = new THREE.DirectionalLight('#bae6fd', 0.45);
  bounce.position.set(-48000, 22000, -45000);
  scene.add(bounce);
}

function buildDaytimeSkyDome(scene: THREE.Scene): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(120000, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#1a53b8') },
      uMid: { value: new THREE.Color('#5ca6eb') },
      uHorizon: { value: new THREE.Color('#d4ebfc') },
      uSunDir: { value: new THREE.Vector3(0.5, 0.76, 0.34).normalize() },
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
        col += vec3(1.0, 0.98, 0.90) * (pow(sunDot, 20.0) * 0.25 + pow(sunDot, 260.0) * 0.95);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(skyGeo, skyMat);
  dome.frustumCulled = false;
  dome.renderOrder = -100;
  scene.add(dome);
  return dome;
}

function buildDaytimeTerrain(scene: THREE.Scene): void {
  const size = mapConfig.mapHalfSize * 2 + 2000;
  const segs = 128;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, getDefaultTerrainHeight(x, z));
  }
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uValley: { value: new THREE.Color('#7ca36b') },
      uSteppe: { value: new THREE.Color('#c8be96') },
      uRock: { value: new THREE.Color('#9e978e') },
      uSnow: { value: new THREE.Color('#eef4f8') },
      uGridColor: { value: new THREE.Color('#5a7582') },
      uFogColor: { value: new THREE.Color('#c3e1f7') },
      uFogDensity: { value: 0.0000062 },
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
      uniform vec3 uSteppe;
      uniform vec3 uRock;
      uniform vec3 uSnow;
      uniform vec3 uGridColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        float y = vWorldPos.y;
        float eastDry = smoothstep(-5000.0, 26000.0, vWorldPos.x);
        vec3 lowCol = mix(uValley, uSteppe, eastDry * 0.72 + smoothstep(80.0, 240.0, y) * 0.45);
        vec3 col = mix(lowCol, uRock, smoothstep(260.0, 640.0, y));
        col = mix(col, uSnow, smoothstep(920.0, 1320.0, y));

        vec3 sunDir = normalize(vec3(0.50, 0.76, 0.34));
        float diff = max(dot(normalize(vNormal), sunDir), 0.0);
        col *= (0.58 + 0.52 * diff);

        vec2 g5 = abs(fract(vWorldPos.xz / 5000.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 5000.0);
        float line5 = 1.0 - min(min(g5.x, g5.y), 1.0);
        vec2 g10 = abs(fract(vWorldPos.xz / 10000.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 10000.0);
        float line10 = 1.0 - min(min(g10.x, g10.y), 1.0);
        col = mix(col, uGridColor, line5 * 0.11 + line10 * 0.22);

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
        #include <logdepthbuf_fragment>
      }
    `,
  });

  const terrain = new THREE.Mesh(geo, mat);
  scene.add(terrain);
}

function buildCentralRiverWater(scene: THREE.Scene): void {
  const waterGeo = new THREE.PlaneGeometry(mapConfig.mapHalfSize * 2, 20000, 72, 16);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.ShaderMaterial({
    transparent: false,
    depthWrite: true,
    uniforms: {
      uDeep: { value: new THREE.Color('#092b4c') },
      uMid: { value: new THREE.Color('#114873') },
      uShallow: { value: new THREE.Color('#1d6d8c') },
      uFogColor: { value: new THREE.Color('#c3e1f7') },
      uFogDensity: { value: 0.0000062 },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uDeep;
      uniform vec3 uMid;
      uniform vec3 uShallow;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      void main() {
        float centerZ = sin(vWorldPos.x * 0.00007) * 5200.0;
        float bankDist = clamp(abs(vWorldPos.z - centerZ) / 3600.0, 0.0, 1.0);

        float patch1 = sin(vWorldPos.x * 0.00018 + vWorldPos.z * 0.00031) * 0.5 + 0.5;
        float patch2 = cos(vWorldPos.x * 0.00052 - vWorldPos.z * 0.00043) * 0.5 + 0.5;
        float ripple = sin(vWorldPos.x * 0.0035 + vWorldPos.z * 0.0028) * 0.04;

        float depthMix = clamp(bankDist * 0.72 + patch1 * 0.22 + patch2 * 0.14 + ripple, 0.0, 1.0);
        vec3 col = mix(uDeep, uMid, smoothstep(0.0, 0.55, depthMix));
        col = mix(col, uShallow, smoothstep(0.55, 1.0, depthMix));

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = normalize(vec3(0.50, 0.76, 0.34));
        vec3 halfVec = normalize(viewDir + sunDir);
        float spec = pow(max(halfVec.y, 0.0), 48.0) * 0.32;
        col += vec3(0.85, 0.94, 1.0) * spec;

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
        #include <logdepthbuf_fragment>
      }
    `,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(0, 6, 0);
  water.renderOrder = 0;
  scene.add(water);
}

function buildGroundLandmarks(scene: THREE.Scene): void {
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const mainZ = mapConfig.airfieldZOffset;
  const fwdZ = mapConfig.forwardAirfieldZOffset;

  const isNearAirfield = (x: number, z: number): boolean =>
    Math.hypot(x, z - mainZ) < 4200 ||
    Math.hypot(x, z + mainZ) < 4200 ||
    Math.hypot(x, z - fwdZ) < 4200 ||
    Math.hypot(x, z + fwdZ) < 4200;

  // 1. Minimalist Town Clusters
  const townGeo = new THREE.BoxGeometry(1, 1, 1);
  const townMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const townCount = 340;
  const townMesh = new THREE.InstancedMesh(townGeo, townMat, townCount);

  const townCenters: Array<{ x: number; z: number }> = [
    { x: -16000, z: 18000 },
    { x: 14000, z: 22000 },
    { x: -12000, z: -20000 },
    { x: 18000, z: -16000 },
    { x: 3500, z: 8500 },
    { x: -6500, z: -9500 },
    { x: 26000, z: 3000 },
    { x: -28000, z: -2000 },
  ];
  for (let k = 0; k < 3; k++) {
    townCenters.push({
      x: (Math.random() - 0.5) * 65000,
      z: (Math.random() - 0.5) * 75000,
    });
  }

  let placedTowns = 0;
  const buildingPalette = ['#e2e8f0', '#cbd5e1', '#f1e7d6', '#d6c7b2', '#94a3b8'];
  for (let i = 0; i < townCount * 2 && placedTowns < townCount; i++) {
    const center = townCenters[i % townCenters.length];
    const bx = center.x + (Math.random() - 0.5) * 3800;
    const bz = center.z + (Math.random() - 0.5) * 3800;
    if (isNearAirfield(bx, bz)) continue;
    const by = getDefaultTerrainHeight(bx, bz);
    if (by < 14) continue;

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
  scene.add(townMesh);

  // 2. Stylized Pine Forest Patches
  const treeGeo = new THREE.ConeGeometry(1, 1, 5);
  const treeMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const treeCount = 750;
  const treeMesh = new THREE.InstancedMesh(treeGeo, treeMat, treeCount);

  const forestCenters: Array<{ x: number; z: number }> = [];
  for (let k = 0; k < 22; k++) {
    forestCenters.push({
      x: (Math.random() - 0.5) * 85000,
      z: (Math.random() - 0.5) * 95000,
    });
  }

  let placedTrees = 0;
  const treePalette = ['#3f6b3e', '#4d7c47', '#2f5a34', '#5c8a4b'];
  for (let i = 0; i < treeCount * 2 && placedTrees < treeCount; i++) {
    const c = forestCenters[i % forestCenters.length];
    const tx = c.x + (Math.random() - 0.5) * 5200;
    const tz = c.z + (Math.random() - 0.5) * 5200;
    if (isNearAirfield(tx, tz)) continue;
    const ty = getDefaultTerrainHeight(tx, tz);
    if (ty < 12 || ty > 620) continue;

    const rad = 28 + Math.random() * 44;
    const h = 65 + Math.random() * 95;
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
  scene.add(treeMesh);

  // 3. High-Visibility Orientation Landmarks
  const landmarkGeo = new THREE.CylinderGeometry(0.45, 1.0, 1.0, 6);
  const landmarkMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const landmarkCount = 70;
  const landmarkMesh = new THREE.InstancedMesh(landmarkGeo, landmarkMat, landmarkCount);

  let placedLandmarks = 0;
  const landmarkColors = ['#f8fafc', '#ef4444', '#f59e0b', '#0ea5e9'];
  for (let i = 0; i < landmarkCount * 2 && placedLandmarks < landmarkCount; i++) {
    const lx = (Math.random() - 0.5) * 90000;
    const lz = (Math.random() - 0.5) * 105000;
    if (isNearAirfield(lx, lz)) continue;
    const ly = getDefaultTerrainHeight(lx, lz);
    if (ly < 10) continue;

    const rad = 26 + Math.random() * 40;
    const h = 180 + Math.random() * 260;
    dummy.position.set(lx, ly + h * 0.5 - 5, lz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(rad, h, rad);
    dummy.updateMatrix();
    landmarkMesh.setMatrixAt(placedLandmarks, dummy.matrix);
    color.set(landmarkColors[placedLandmarks % landmarkColors.length]);
    landmarkMesh.setColorAt(placedLandmarks, color);
    placedLandmarks++;
  }
  landmarkMesh.count = placedLandmarks;
  landmarkMesh.instanceMatrix.needsUpdate = true;
  if (landmarkMesh.instanceColor) landmarkMesh.instanceColor.needsUpdate = true;
  scene.add(landmarkMesh);
}

function buildWoodenSandboxWalls(scene: THREE.Scene): void {
  const loader = new THREE.TextureLoader();
  const sideTex = loader.load('/textures/wood-plank.jpg');
  sideTex.wrapS = THREE.RepeatWrapping;
  sideTex.wrapT = THREE.RepeatWrapping;
  sideTex.colorSpace = THREE.SRGBColorSpace;
  sideTex.center.set(0.5, 0.5);
  sideTex.rotation = Math.PI / 2;
  sideTex.repeat.set(1, 28);

  const topTex = loader.load('/textures/wood-plank.jpg');
  topTex.wrapS = THREE.RepeatWrapping;
  topTex.wrapT = THREE.RepeatWrapping;
  topTex.colorSpace = THREE.SRGBColorSpace;
  topTex.center.set(0.5, 0.5);
  topTex.rotation = Math.PI / 2;
  topTex.repeat.set(1, 28);

  const sideMat = new THREE.MeshLambertMaterial({ map: sideTex, color: '#f5e6cf' });
  const topMat = new THREE.MeshLambertMaterial({ map: topTex, color: '#ebd5b3' });
  const endMat = new THREE.MeshLambertMaterial({ map: topTex, color: '#d4b48c' });

  const northSouthMats = [endMat, endMat, topMat, endMat, sideMat, sideMat];
  const eastWestMats = [sideMat, sideMat, topMat, endMat, endMat, endMat];

  const half = mapConfig.mapHalfSize;
  const wallHeight = 3500;
  const embedDepth = 200;
  const totalH = wallHeight + embedDepth;
  const wallThickness = 3600;
  const span = half * 2 + wallThickness * 2;
  const yCenter = wallHeight - totalH * 0.5;

  const wallGroup = new THREE.Group();

  const nsGeo = new THREE.BoxGeometry(span, totalH, wallThickness);
  const northWall = new THREE.Mesh(nsGeo, northSouthMats);
  northWall.position.set(0, yCenter, -(half + wallThickness * 0.5));
  wallGroup.add(northWall);

  const southWall = new THREE.Mesh(nsGeo, northSouthMats);
  southWall.position.set(0, yCenter, half + wallThickness * 0.5);
  wallGroup.add(southWall);

  const ewGeo = new THREE.BoxGeometry(wallThickness, totalH, half * 2);
  const westWall = new THREE.Mesh(ewGeo, eastWestMats);
  westWall.position.set(-(half + wallThickness * 0.5), yCenter, 0);
  wallGroup.add(westWall);

  const eastWall = new THREE.Mesh(ewGeo, eastWestMats);
  eastWall.position.set(half + wallThickness * 0.5, yCenter, 0);
  wallGroup.add(eastWall);

  const trimMat = new THREE.MeshLambertMaterial({ color: '#8c6239' });
  const trimH = 140;
  const nsTrimGeo = new THREE.BoxGeometry(span + 200, trimH, 420);
  for (const sign of [-1, 1]) {
    const t = new THREE.Mesh(nsTrimGeo, trimMat);
    t.position.set(0, wallHeight + trimH * 0.4, sign * (half + 200));
    wallGroup.add(t);
  }
  const ewTrimGeo = new THREE.BoxGeometry(420, trimH, half * 2 + 400);
  for (const sign of [-1, 1]) {
    const t = new THREE.Mesh(ewTrimGeo, trimMat);
    t.position.set(sign * (half + 200), wallHeight + trimH * 0.4, 0);
    wallGroup.add(t);
  }

  scene.add(wallGroup);
}

function buildAirfield(
  scene: THREE.Scene,
  zCenter: number,
  accentHex: string,
  isForward: boolean
): void {
  const rwLen = mapConfig.runwayLength;
  const rwWid = mapConfig.runwayWidth;
  const group = new THREE.Group();
  group.position.set(0, 0.8, zCenter);

  const apronGeo = new THREE.PlaneGeometry(
    rwWid * (isForward ? 2.8 : 4.5),
    rwLen + (isForward ? 220 : 400)
  );
  apronGeo.rotateX(-Math.PI / 2);
  const apronMat = new THREE.MeshLambertMaterial({ color: isForward ? '#d6ccb8' : '#cbd5e1' });
  group.add(new THREE.Mesh(apronGeo, apronMat));

  const rwGeo = new THREE.PlaneGeometry(rwWid, rwLen);
  rwGeo.rotateX(-Math.PI / 2);
  const rwMat = new THREE.MeshBasicMaterial({ color: isForward ? '#475569' : '#334155' });
  const rw = new THREE.Mesh(rwGeo, rwMat);
  rw.position.y = 0.25;
  group.add(rw);

  const lineGeo = new THREE.PlaneGeometry(5.0, rwLen - 120);
  lineGeo.rotateX(-Math.PI / 2);
  const lineMat = new THREE.MeshBasicMaterial({ color: isForward ? '#f59e0b' : accentHex });
  const centerLine = new THREE.Mesh(lineGeo, lineMat);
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

  scene.add(group);
}

export function buildDefaultMapScene(scene: THREE.Scene): BuiltMapScene {
  scene.background = new THREE.Color('#a9d4f5');
  scene.fog = new THREE.FogExp2('#c3e1f7', 0.0000062);

  const root = new THREE.Group();
  scene.add(root);

  setupLighting(root as unknown as THREE.Scene);
  const skyDome = buildDaytimeSkyDome(root as unknown as THREE.Scene);
  buildDaytimeTerrain(root as unknown as THREE.Scene);
  buildCentralRiverWater(root as unknown as THREE.Scene);
  buildGroundLandmarks(root as unknown as THREE.Scene);
  buildWoodenSandboxWalls(root as unknown as THREE.Scene);
  buildAirfield(root as unknown as THREE.Scene, mapConfig.airfieldZOffset, '#3333ff', false);
  buildAirfield(root as unknown as THREE.Scene, -mapConfig.airfieldZOffset, '#ff3333', false);
  buildAirfield(root as unknown as THREE.Scene, mapConfig.forwardAirfieldZOffset, '#3333ff', true);
  buildAirfield(root as unknown as THREE.Scene, -mapConfig.forwardAirfieldZOffset, '#ff3333', true);

  return { skyDome, root };
}
