import * as THREE from 'three';
import { lerp, lerpAngle } from '../core/math';
import type { Aircraft, AircraftType } from '../core/types';
import {
  getActiveAiLogoTexture,
  getActiveAiStrategies,
  getAircraftModelById,
  getAllActiveAiLogoTextures,
  getAllAircraftEntries,
} from '../mods/registry';
import type { AiLogoBrand, AircraftModelMaterials } from '../mods/types';

export type { AiLogoBrand };

// Core Aircraft distance LOD thresholds (meters from active camera — strictly kept outside Mod 05!)
const LOD_DETAIL_DIST = 750;
const LOD_DETAIL_DIST_SQ = LOD_DETAIL_DIST * LOD_DETAIL_DIST;
const LOD_TETRA_DIST = 3000;
const LOD_TETRA_DIST_SQ = LOD_TETRA_DIST * LOD_TETRA_DIST;

let sharedLodTetraGeo: THREE.BufferGeometry | null = null;

/**
 * Core low-poly 4-face tetrahedron silhouette proxy for >3 km distance LOD (excluded from aircraft model mod).
 */
function createLodTetrahedronGeometry(): THREE.BufferGeometry {
  const v = [
    0, -0.2, -10.8,
    -7.8, -0.25, 4.2,
    7.8, -0.25, 4.2,
    0, 2.0, 7.2,
  ];
  const idx = [
    0, 1, 3,
    0, 3, 2,
    0, 2, 1,
    1, 2, 3,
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

function ensureLodGeometry(): void {
  if (!sharedLodTetraGeo) {
    sharedLodTetraGeo = createLodTetrahedronGeometry();
  }
}

/**
 * Create a clean frameless fuselage tactical stencil number texture ("01".."32").
 */
function createTailNumberTexture(tailNum: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 128, 128);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 64px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tailNum, 64, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 2;
  return tex;
}

export function getAiLogoBrand(ac: Aircraft, playerAiControl: boolean): AiLogoBrand {
  if (ac.isPlayer && !playerAiControl) return 'NONE';
  const strat = getActiveAiStrategies().get(ac.strategy);
  if (strat) return strat.logoBrand;
  if (ac.strategy === 'MAX') return 'MAX';
  if (ac.strategy === 'DS41F1214' || ac.strategy === 'DS41F1214_V3') return 'DEEPSEEK';
  if (ac.strategy === 'GEMINI_NEON' || ac.strategy === 'GEMINI_NEON_F2') return 'GEMINI';
  return 'NONE';
}

export interface AircraftVisual {
  group: THREE.Group;
  detailGroup: THREE.Group;
  lodTetraMesh: THREE.Mesh;
  logoMesh: THREE.Mesh;
  plumeGroup: THREE.Group;
  outerPlumeMat: THREE.ShaderMaterial;
  innerPlumeMat: THREE.ShaderMaterial;
  fireMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
}

export class AircraftMeshManager {
  private scene: THREE.Scene;
  private visuals: AircraftVisual[] = [];
  private modelMaterialsByType = new Map<AircraftType, AircraftModelMaterials>();
  private logoMaterials = new Map<AiLogoBrand, THREE.MeshBasicMaterial>();
  private numberGeo: THREE.PlaneGeometry;

  constructor(scene: THREE.Scene, aircraftList: Aircraft[]) {
    this.scene = scene;
    ensureLodGeometry();

    this.refreshModelMaterials();
    this.refreshLogoMaterials();
    this.numberGeo = new THREE.PlaneGeometry(3.6, 3.6);
    this.rebuild(aircraftList);
  }

  private refreshModelMaterials(): void {
    this.modelMaterialsByType.clear();
    const entries = getAllAircraftEntries();
    for (let i = 0; i < entries.length; i++) {
      const id = entries[i].id;
      this.modelMaterialsByType.set(id, getAircraftModelById(id).createSharedMaterials());
    }
  }

  private getMaterialsFor(type: AircraftType): AircraftModelMaterials {
    let mats = this.modelMaterialsByType.get(type);
    if (!mats) {
      mats = getAircraftModelById(type).createSharedMaterials();
      this.modelMaterialsByType.set(type, mats);
    }
    return mats;
  }

  private refreshLogoMaterials(): void {
    this.logoMaterials.clear();
    const allLogos = getAllActiveAiLogoTextures();
    for (const [brand, factory] of allLogos.entries()) {
      this.logoMaterials.set(
        brand,
        new THREE.MeshBasicMaterial({
          map: factory(),
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
        })
      );
    }
    // Keep fallback check for any built-in brand getter
    const fallbackBrands: AiLogoBrand[] = ['DEEPSEEK', 'GEMINI', 'MAX'];
    for (let i = 0; i < fallbackBrands.length; i++) {
      const brand = fallbackBrands[i];
      if (this.logoMaterials.has(brand)) continue;
      const factory = getActiveAiLogoTexture(brand);
      if (factory) {
        this.logoMaterials.set(
          brand,
          new THREE.MeshBasicMaterial({
            map: factory(),
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -3,
          })
        );
      }
    }
  }

  public rebuild(aircraftList: Aircraft[]): void {
    for (let i = 0; i < this.visuals.length; i++) {
      this.scene.remove(this.visuals[i].group);
    }
    this.visuals.length = 0;

    this.refreshModelMaterials();
    this.refreshLogoMaterials();

    for (let i = 0; i < aircraftList.length; i++) {
      const vis = this.createVisual(aircraftList[i]);
      this.visuals.push(vis);
      this.scene.add(vis.group);
    }
  }

  private createVisual(ac: Aircraft): AircraftVisual {
    const group = new THREE.Group();
    group.rotation.order = 'YXZ';

    const numTex = createTailNumberTexture(ac.tailNumber);
    const numMat = new THREE.MeshBasicMaterial({
      map: numTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });

    // Detailed near-field fighter model from aircraft type's registered 3D model module (excludes LOD!)
    const acType: AircraftType = ac.aircraftType ?? 'FIGHTER_1';
    const built = getAircraftModelById(acType).createDetailModel(
      ac,
      this.getMaterialsFor(acType),
      numMat,
      this.numberGeo
    );
    group.add(built.detailGroup);

    // Core far-field (>3 km) tetrahedron silhouette LOD proxy
    const lodTetraMesh = new THREE.Mesh(sharedLodTetraGeo!, built.bodyMat);
    lodTetraMesh.visible = false;
    group.add(lodTetraMesh);

    // Dorsal AI brand emblem (mounted at the model's logoMount)
    const fallbackLogoMat =
      this.logoMaterials.get('DEEPSEEK') ??
      this.logoMaterials.get('MAX') ??
      this.logoMaterials.get('GEMINI') ??
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 });
    const logoGeo = new THREE.PlaneGeometry(built.logoMount.size, built.logoMount.size);
    const logoMesh = new THREE.Mesh(logoGeo, fallbackLogoMat);
    logoMesh.rotation.x = built.logoMount.rotationX;
    logoMesh.position.set(
      built.logoMount.position[0],
      built.logoMount.position[1],
      built.logoMount.position[2]
    );
    logoMesh.visible = false;
    group.add(logoMesh);

    group.add(built.plumeGroup);
    group.add(built.fireMesh);

    return {
      group,
      detailGroup: built.detailGroup,
      lodTetraMesh,
      logoMesh,
      plumeGroup: built.plumeGroup,
      outerPlumeMat: built.outerPlumeMat,
      innerPlumeMat: built.innerPlumeMat,
      fireMesh: built.fireMesh,
      bodyMat: built.bodyMat,
    };
  }

  public sync(
    aircraftList: Aircraft[],
    alpha: number,
    timeSec: number,
    playerAiControl = false,
    cameraPos?: THREE.Vector3
  ): void {
    for (let i = 0; i < aircraftList.length; i++) {
      const ac = aircraftList[i];
      const vis = this.visuals[i];
      if (!vis) continue;

      if (ac.lifeState === 'DEAD') {
        vis.group.visible = false;
        continue;
      }

      vis.group.visible = true;

      const ix = lerp(ac.prevPos.x, ac.pos.x, alpha);
      const iy = lerp(ac.prevPos.y, ac.pos.y, alpha);
      const iz = lerp(ac.prevPos.z, ac.pos.z, alpha);
      vis.group.position.set(ix, iy, iz);

      const iHdg = lerpAngle(ac.prevHeading, ac.heading, alpha);
      const iPitch = lerp(ac.prevPitch, ac.pitch, alpha);
      const iRoll = lerpAngle(ac.prevRoll, ac.roll, alpha);
      vis.group.rotation.set(iPitch, -iHdg, iRoll);

      // Core distance LOD tiers (750m detail cutoff, 3km tetrahedron proxy)
      let distSq = 0;
      if (cameraPos) {
        const dx = ix - cameraPos.x;
        const dy = iy - cameraPos.y;
        const dz = iz - cameraPos.z;
        distSq = dx * dx + dy * dy + dz * dz;
      }

      const useTetra = distSq > LOD_TETRA_DIST_SQ;
      const showNearDetails = distSq <= LOD_DETAIL_DIST_SQ;

      vis.detailGroup.visible = !useTetra;
      vis.lodTetraMesh.visible = useTetra;

      if (showNearDetails) {
        const brand = getAiLogoBrand(ac, playerAiControl);
        const logoMat = brand === 'NONE' ? undefined : this.logoMaterials.get(brand);
        if (!logoMat) {
          vis.logoMesh.visible = false;
        } else {
          vis.logoMesh.visible = true;
          vis.logoMesh.material = logoMat;
        }

        const engineOk = ac.lifeState === 'ALIVE' && ac.rtbState !== 'REARMING' && ac.engineHp > 5;
        const power = engineOk ? ac.throttle * (0.25 + 0.75 * (ac.engineHp / 100)) : 0;

        if (power > 0.08) {
          vis.plumeGroup.visible = true;
          const lengthScale = 0.35 + power * 0.95 + Math.sin(timeSec * 42 + i) * 0.05;
          const radScale = 0.6 + power * 0.48;
          vis.plumeGroup.scale.set(radScale, radScale, lengthScale);
          vis.outerPlumeMat.uniforms.uTime.value = timeSec + i * 0.37;
          vis.outerPlumeMat.uniforms.uIntensity.value = power;
          vis.innerPlumeMat.uniforms.uTime.value = timeSec + i * 0.37;
          vis.innerPlumeMat.uniforms.uIntensity.value = power;
        } else {
          vis.plumeGroup.visible = false;
        }
      } else {
        vis.logoMesh.visible = false;
        vis.plumeGroup.visible = false;
      }

      const burning = ac.lifeState === 'DYING' || ac.engineHp < 42 || ac.airframeHp < 35;
      vis.fireMesh.visible = burning;
      if (burning) {
        const s = (ac.lifeState === 'DYING' ? 1.55 : 0.75) + Math.sin(timeSec * 28 + i) * 0.28;
        vis.fireMesh.scale.setScalar(s);
        vis.fireMesh.rotation.set(timeSec * 4, timeSec * 5, i);
      }
    }
  }
}
