import * as THREE from 'three';
import type { AirfieldPose, BuiltMapScene } from '../../src/mods/types';
import mapConfig from './config.json';
import {
  getDesertOasisTerrainHeight,
  getOasisActiveAirfields,
  getOasisLakeRadius,
} from './terrain';

function setupLighting(root: THREE.Group): void {
  const hemi = new THREE.HemisphereLight('#fff4dc', '#b89462', 1.32);
  root.add(hemi);

  const sun = new THREE.DirectionalLight('#fff8e6', 2.25);
  sun.position.set(58000, 76000, 32000);
  root.add(sun);

  const bounce = new THREE.DirectionalLight('#fbd38d', 0.48);
  bounce.position.set(-45000, 20000, -45000);
  root.add(bounce);
}

function buildSkyDome(root: THREE.Group): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(120000, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#2563a8') },
      uMid: { value: new THREE.Color('#80b5d9') },
      uHorizon: { value: new THREE.Color('#f4dfc0') },
      uSunDir: { value: new THREE.Vector3(0.55, 0.72, 0.30).normalize() },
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
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.25, h));
        col = mix(col, uZenith, smoothstep(0.22, 0.85, h));
        float sunDot = max(dot(normalize(vWorldDir), uSunDir), 0.0);
        col += vec3(1.0, 0.94, 0.78) * (pow(sunDot, 16.0) * 0.28 + pow(sunDot, 220.0) * 0.95);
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
  const segs = 136;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, getDesertOasisTerrainHeight(x, z));
  }
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSandLight: { value: new THREE.Color('#e8c98e') },
      uSandDeep: { value: new THREE.Color('#cf9f60') },
      uSandstone: { value: new THREE.Color('#b0754a') },
      uOasisGrass: { value: new THREE.Color('#4f8a4b') },
      uWetSand: { value: new THREE.Color('#c2a572') },
      uGridColor: { value: new THREE.Color('#8c6f4b') },
      uFogColor: { value: new THREE.Color('#ebd9bc') },
      uFogDensity: { value: 0.0000060 },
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
      uniform vec3 uSandLight;
      uniform vec3 uSandDeep;
      uniform vec3 uSandstone;
      uniform vec3 uOasisGrass;
      uniform vec3 uWetSand;
      uniform vec3 uGridColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        float y = vWorldPos.y;
        float distC = length(vWorldPos.xz);
        float angle = atan(vWorldPos.z, vWorldPos.x);
        float lakeR = 5200.0 + sin(angle * 3.0 + 0.6) * 650.0 + cos(angle * 2.0 - 0.4) * 520.0;

        // Sweeping wind-ripple dune shading
        float ripple = sin(vWorldPos.x * 0.00038 + vWorldPos.z * 0.00024) * 0.5 + 0.5;
        vec3 col = mix(uSandDeep, uSandLight, clamp(ripple * 0.55 + smoothstep(30.0, 170.0, y) * 0.45, 0.0, 1.0));
        col = mix(col, uSandstone, smoothstep(185.0, 360.0, y));

        // Central oasis wet shoreline + lush green vegetation belt
        float shoreMask = 1.0 - smoothstep(lakeR - 400.0, lakeR + 1200.0, distC);
        float greenMask = smoothstep(lakeR - 100.0, lakeR + 900.0, distC) * (1.0 - smoothstep(lakeR + 2600.0, lakeR + 6200.0, distC));
        col = mix(col, uWetSand, shoreMask * 0.85);
        col = mix(col, uOasisGrass, greenMask * 0.90);

        vec3 sunDir = normalize(vec3(0.55, 0.72, 0.30));
        float diff = max(dot(normalize(vNormal), sunDir), 0.0);
        col *= (0.62 + 0.48 * diff);

        vec2 g5 = abs(fract(vWorldPos.xz / 5000.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 5000.0);
        float line5 = 1.0 - min(min(g5.x, g5.y), 1.0);
        vec2 g10 = abs(fract(vWorldPos.xz / 10000.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 10000.0);
        float line10 = 1.0 - min(min(g10.x, g10.y), 1.0);
        col = mix(col, uGridColor, line5 * 0.09 + line10 * 0.18);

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

function buildOasisLakeWater(root: THREE.Group): void {
  const waterGeo = new THREE.CircleGeometry(7200, 64);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.ShaderMaterial({
    transparent: false,
    depthWrite: true,
    uniforms: {
      uDeep: { value: new THREE.Color('#0c546e') },
      uMid: { value: new THREE.Color('#148499') },
      uShallow: { value: new THREE.Color('#32b5a8') },
      uFogColor: { value: new THREE.Color('#ebd9bc') },
      uFogDensity: { value: 0.0000060 },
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
        float distC = length(vWorldPos.xz);
        float angle = atan(vWorldPos.z, vWorldPos.x);
        float lakeR = 5200.0 + sin(angle * 3.0 + 0.6) * 650.0 + cos(angle * 2.0 - 0.4) * 520.0;
        if (distC > lakeR + 50.0) discard;

        float shore = clamp(distC / lakeR, 0.0, 1.0);
        float shimmer = sin(vWorldPos.x * 0.003 + vWorldPos.z * 0.0025) * 0.05;
        float depthMix = clamp(shore * shore * 0.92 + shimmer, 0.0, 1.0);
        vec3 col = mix(uDeep, uMid, smoothstep(0.0, 0.58, depthMix));
        col = mix(col, uShallow, smoothstep(0.58, 1.0, depthMix));

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = normalize(vec3(0.55, 0.72, 0.30));
        vec3 halfVec = normalize(viewDir + sunDir);
        float spec = pow(max(halfVec.y, 0.0), 48.0) * 0.38;
        col += vec3(1.0, 0.97, 0.88) * spec;

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
        #include <logdepthbuf_fragment>
      }
    `,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(0, 8, 0);
  water.renderOrder = 0;
  root.add(water);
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

  // 1. Lush oasis palm groves ringing the central lake
  const trunkGeo = new THREE.CylinderGeometry(7, 11, 1, 5);
  const trunkMat = new THREE.MeshLambertMaterial({ color: '#7c5c3e' });
  const canopyGeo = new THREE.ConeGeometry(1, 0.55, 6);
  const canopyMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const palmCount = 260;
  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, palmCount);
  const canopyMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, palmCount);
  const palmPalette = ['#2f7d3a', '#3d8f44', '#266b32', '#52a148'];
  let placedPalms = 0;
  for (let i = 0; i < palmCount * 3 && placedPalms < palmCount; i++) {
    const ang = Math.random() * Math.PI * 2;
    const baseR = getOasisLakeRadius(Math.cos(ang) * 5000, Math.sin(ang) * 5000);
    const r = baseR + 400 + Math.random() * 4400;
    const px = Math.cos(ang) * r;
    const pz = Math.sin(ang) * r;
    if (isNearAirfield(px, pz)) continue;
    const py = getDesertOasisTerrainHeight(px, pz);
    const h = 85 + Math.random() * 65;

    dummy.position.set(px, py + h * 0.45, pz);
    dummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    dummy.scale.set(1, h, 1);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(placedPalms, dummy.matrix);

    const rad = 52 + Math.random() * 38;
    dummy.position.set(px, py + h * 0.92, pz);
    dummy.scale.set(rad, rad * 0.9, rad);
    dummy.updateMatrix();
    canopyMesh.setMatrixAt(placedPalms, dummy.matrix);
    color.set(palmPalette[placedPalms % palmPalette.length]);
    canopyMesh.setColorAt(placedPalms, color);
    placedPalms++;
  }
  trunkMesh.count = placedPalms;
  canopyMesh.count = placedPalms;
  trunkMesh.instanceMatrix.needsUpdate = true;
  canopyMesh.instanceMatrix.needsUpdate = true;
  if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
  root.add(trunkMesh);
  root.add(canopyMesh);

  // 2. Sandstone desert village clusters near the oasis & trade routes
  const townGeo = new THREE.BoxGeometry(1, 1, 1);
  const townMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const townCount = 260;
  const townMesh = new THREE.InstancedMesh(townGeo, townMat, townCount);
  const townCenters = [
    { x: 9500, z: 4500 },
    { x: -10000, z: -3800 },
    { x: 3500, z: -10500 },
    { x: -4200, z: 10800 },
    { x: 26000, z: 18000 },
    { x: -24000, z: -20000 },
  ];
  const sandBuildings = ['#eadbc3', '#d9c09d', '#e4cfb0', '#c4a47c'];
  let placedTowns = 0;
  for (let i = 0; i < townCount * 3 && placedTowns < townCount; i++) {
    const c = townCenters[i % townCenters.length];
    const bx = c.x + (Math.random() - 0.5) * 4200;
    const bz = c.z + (Math.random() - 0.5) * 4200;
    if (isNearAirfield(bx, bz)) continue;
    if (Math.hypot(bx, bz) < getOasisLakeRadius(bx, bz) + 500) continue;
    const by = getDesertOasisTerrainHeight(bx, bz);
    const bw = 48 + Math.random() * 88;
    const bh = 28 + Math.random() * 95;
    const bd = 48 + Math.random() * 88;
    dummy.position.set(bx, by + bh * 0.5 - 3, bz);
    dummy.rotation.set(0, Math.random() * Math.PI, 0);
    dummy.scale.set(bw, bh, bd);
    dummy.updateMatrix();
    townMesh.setMatrixAt(placedTowns, dummy.matrix);
    color.set(sandBuildings[placedTowns % sandBuildings.length]);
    townMesh.setColorAt(placedTowns, color);
    placedTowns++;
  }
  townMesh.count = placedTowns;
  townMesh.instanceMatrix.needsUpdate = true;
  if (townMesh.instanceColor) townMesh.instanceColor.needsUpdate = true;
  root.add(townMesh);

  // 3. Weathered sandstone spires across the dunes
  const rockGeo = new THREE.CylinderGeometry(0.55, 1.0, 1.0, 6);
  const rockMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const rockCount = 90;
  const rockMesh = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
  const rockColors = ['#b88557', '#a66d46', '#c79a6b', '#9e6b48'];
  let placedRocks = 0;
  for (let i = 0; i < rockCount * 3 && placedRocks < rockCount; i++) {
    const rx = (Math.random() - 0.5) * 145000;
    const rz = (Math.random() - 0.5) * 145000;
    if (isNearAirfield(rx, rz)) continue;
    if (Math.hypot(rx, rz) < getOasisLakeRadius(rx, rz) + 4200) continue;
    const ry = getDesertOasisTerrainHeight(rx, rz);
    const rad = 110 + Math.random() * 190;
    const h = 120 + Math.random() * 240;
    dummy.position.set(rx, ry + h * 0.45 - 8, rz);
    dummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    dummy.scale.set(rad, h, rad);
    dummy.updateMatrix();
    rockMesh.setMatrixAt(placedRocks, dummy.matrix);
    color.set(rockColors[placedRocks % rockColors.length]);
    rockMesh.setColorAt(placedRocks, color);
    placedRocks++;
  }
  rockMesh.count = placedRocks;
  rockMesh.instanceMatrix.needsUpdate = true;
  if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
  root.add(rockMesh);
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
  const wallHeight = 3500;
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
  group.add(new THREE.Mesh(apronGeo, new THREE.MeshLambertMaterial({ color: isForward ? '#d6c2a3' : '#d6cbb8' })));

  const rwGeo = new THREE.PlaneGeometry(rwWid, rwLen);
  rwGeo.rotateX(-Math.PI / 2);
  const rw = new THREE.Mesh(rwGeo, new THREE.MeshBasicMaterial({ color: isForward ? '#4d473f' : '#3d3934' }));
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

  const bldgMat = new THREE.MeshLambertMaterial({ color: '#eadbc3' });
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

export function buildDesertOasisMapScene(scene: THREE.Scene): BuiltMapScene {
  scene.background = new THREE.Color('#e8d2b0');
  scene.fog = new THREE.FogExp2('#ebd9bc', 0.0000060);

  const root = new THREE.Group();
  scene.add(root);

  const airfields = getOasisActiveAirfields();
  setupLighting(root);
  const skyDome = buildSkyDome(root);
  buildTerrain(root);
  buildOasisLakeWater(root);
  buildLandmarks(root, airfields);
  buildWoodenSandboxWalls(root);
  for (let i = 0; i < airfields.length; i++) {
    buildAirfield(root, airfields[i]);
  }

  return { skyDome, root };
}
