import * as THREE from 'three';
import { CHAFF_POOL_SIZE, MISSILE_POOL_SIZE } from '../core/constants';
import { lerp } from '../core/math';
import type { ChaffCloud, ExplosionEvent, Missile, SamTurret } from '../core/types';
import { getActiveMissileModel, getActiveSamTurretModel } from '../mods/registry';
import type { MissileModelContribution } from '../mods/types';

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _color = new THREE.Color();

/**
 * Single-draw-call GPU InstancedMesh pools for:
 * - Up to 740 missiles (body + rocket motor flare, sourced from Mod 04 `04-missile-model`)
 * - Up to 960 chaff/flare clouds
 * - Dynamic explosions
 * - Airfield SAM launchers (sourced from Mod 07 `07-sam-turret-model`)
 */
export class InstancedEffectsManager {
  private scene: THREE.Scene;
  private missileBodies!: THREE.InstancedMesh;
  private missilePlumes!: THREE.InstancedMesh;
  private chaffMesh: THREE.InstancedMesh;
  private explosionMesh: THREE.InstancedMesh;
  private samTurretMesh!: THREE.InstancedMesh;
  private missileModel!: MissileModelContribution;

  private readonly maxExplosions = 64;

  constructor(scene: THREE.Scene, samTurrets: SamTurret[]) {
    this.scene = scene;

    // Chaff clouds (bright sunlit metallic shards visible in daytime)
    const chaffGeo = new THREE.OctahedronGeometry(3.5, 0);
    const chaffMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.chaffMesh = new THREE.InstancedMesh(chaffGeo, chaffMat, CHAFF_POOL_SIZE);
    this.chaffMesh.frustumCulled = false;
    this.chaffMesh.count = 0;
    scene.add(this.chaffMesh);

    // Explosions (vivid sunlit fireball)
    const expGeo = new THREE.IcosahedronGeometry(1.0, 1);
    const expMat = new THREE.MeshBasicMaterial({
      color: '#ff6a1a',
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.explosionMesh = new THREE.InstancedMesh(expGeo, expMat, this.maxExplosions);
    this.explosionMesh.frustumCulled = false;
    this.explosionMesh.count = 0;
    scene.add(this.explosionMesh);

    this.rebuildModdedModels(samTurrets);
  }

  public rebuildModdedModels(samTurrets: SamTurret[]): void {
    if (this.missileBodies) this.scene.remove(this.missileBodies);
    if (this.missilePlumes) this.scene.remove(this.missilePlumes);
    if (this.samTurretMesh) this.scene.remove(this.samTurretMesh);

    // 1 & 2. Missile body & motor plume from active Missile Model module (Mod 04)
    const mslModel = getActiveMissileModel();
    this.missileModel = mslModel;

    this.missileBodies = new THREE.InstancedMesh(
      mslModel.createBodyGeometry(),
      mslModel.createBodyMaterial(),
      MISSILE_POOL_SIZE
    );
    this.missileBodies.frustumCulled = false;
    this.missileBodies.count = 0;
    this.scene.add(this.missileBodies);

    this.missilePlumes = new THREE.InstancedMesh(
      mslModel.createPlumeGeometry(),
      mslModel.createPlumeMaterial(),
      MISSILE_POOL_SIZE
    );
    this.missilePlumes.frustumCulled = false;
    this.missilePlumes.count = 0;
    this.scene.add(this.missilePlumes);

    // 5. Static SAM launcher pads from active SAM Turret Model module (Mod 07)
    const samModel = getActiveSamTurretModel();
    this.samTurretMesh = new THREE.InstancedMesh(
      samModel.createGeometry(),
      samModel.createMaterial(),
      Math.max(1, samTurrets.length)
    );
    this.samTurretMesh.frustumCulled = false;
    this.samTurretMesh.count = samTurrets.length;
    for (let i = 0; i < samTurrets.length; i++) {
      const s = samTurrets[i];
      _pos.set(s.pos.x, s.pos.y + samModel.yOffset, s.pos.z);
      _quat.identity();
      _scale.set(1, 1, 1);
      _mat4.compose(_pos, _quat, _scale);
      this.samTurretMesh.setMatrixAt(i, _mat4);
      _color.set(samModel.getTeamColor(s.team));
      this.samTurretMesh.setColorAt(i, _color);
    }
    this.samTurretMesh.instanceMatrix.needsUpdate = true;
    if (this.samTurretMesh.instanceColor) this.samTurretMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.samTurretMesh);
  }

  public sync(
    missiles: Missile[],
    chaffPool: ChaffCloud[],
    explosions: ExplosionEvent[],
    alpha: number,
    timeSec: number
  ): void {
    const mslModel = this.missileModel;
    let bodyCount = 0;
    let plumeCount = 0;

    for (let i = 0; i < missiles.length; i++) {
      const m = missiles[i];
      if (!m.active) continue;

      const ix = lerp(m.prevPos.x, m.pos.x, alpha);
      const iy = lerp(m.prevPos.y, m.pos.y, alpha);
      const iz = lerp(m.prevPos.z, m.pos.z, alpha);
      _pos.set(ix, iy, iz);

      const sp = Math.max(1, m.speed);
      _dir.set(m.vel.x / sp, m.vel.y / sp, m.vel.z / sp);
      _quat.setFromUnitVectors(_up, _dir);

      const bodySc = mslModel.getBodyScale(m.kind);
      _scale.set(bodySc, bodySc, bodySc);
      _mat4.compose(_pos, _quat, _scale);
      this.missileBodies.setMatrixAt(bodyCount, _mat4);
      _color.set(mslModel.getBodyColor(m.kind, m.team));
      this.missileBodies.setColorAt(bodyCount, _color);
      bodyCount++;

      if (m.motorBurning) {
        const flicker = 0.85 + 0.3 * Math.sin(timeSec * 60 + i * 1.7);
        _scale.set(
          1.1 * flicker,
          mslModel.getPlumeLengthScale(m.kind) * flicker,
          1.1 * flicker
        );
        _mat4.compose(_pos, _quat, _scale);
        this.missilePlumes.setMatrixAt(plumeCount, _mat4);
        _color.set(mslModel.getPlumeColor(m.kind));
        this.missilePlumes.setColorAt(plumeCount, _color);
        plumeCount++;
      }
    }

    this.missileBodies.count = bodyCount;
    this.missileBodies.instanceMatrix.needsUpdate = true;
    if (this.missileBodies.instanceColor) this.missileBodies.instanceColor.needsUpdate = true;

    this.missilePlumes.count = plumeCount;
    this.missilePlumes.instanceMatrix.needsUpdate = true;
    if (this.missilePlumes.instanceColor) this.missilePlumes.instanceColor.needsUpdate = true;

    // Sync active chaff & flare clouds
    let chaffCount = 0;
    for (let i = 0; i < chaffPool.length; i++) {
      const ch = chaffPool[i];
      if (!ch.active) continue;
      const isFlare = ch.kind === 'FLARE';
      const life = 1 - ch.age / (isFlare ? 4.2 : 4.8);
      _pos.set(ch.pos.x, ch.pos.y, ch.pos.z);
      _quat.setFromEuler(new THREE.Euler(timeSec * 3 + i, timeSec * 4 + i, 0));
      const sc = isFlare
        ? (1.15 + ch.age * 0.35) * Math.max(0.15, life)
        : (0.8 + ch.age * 1.1) * Math.max(0.1, life);
      _scale.set(sc, isFlare ? sc : sc * 0.65, sc);
      _mat4.compose(_pos, _quat, _scale);
      this.chaffMesh.setMatrixAt(chaffCount, _mat4);
      if (isFlare) {
        _color.setRGB(1.0, 0.72 + 0.25 * Math.max(0, life), 0.18 + 0.35 * Math.max(0, life));
      } else {
        _color.setRGB(0.95, 0.97, 1.0);
      }
      this.chaffMesh.setColorAt(chaffCount, _color);
      chaffCount++;
    }
    this.chaffMesh.count = chaffCount;
    this.chaffMesh.instanceMatrix.needsUpdate = true;
    if (this.chaffMesh.instanceColor) this.chaffMesh.instanceColor.needsUpdate = true;

    // Sync explosions
    const expCount = Math.min(explosions.length, this.maxExplosions);
    for (let i = 0; i < expCount; i++) {
      const ex = explosions[i];
      const t = ex.age / ex.maxAge;
      const grow = Math.sin(Math.min(1, t * 2.2) * Math.PI * 0.5);
      const shrink = 1 - Math.pow(t, 1.6);
      const radius = Math.max(1, ex.scale * grow * (0.45 + 0.85 * shrink));
      _pos.set(ex.pos.x, ex.pos.y, ex.pos.z);
      _quat.setFromEuler(new THREE.Euler(t * 2 + i, t * 3, i));
      _scale.setScalar(radius);
      _mat4.compose(_pos, _quat, _scale);
      this.explosionMesh.setMatrixAt(i, _mat4);
      _color.setRGB(1.0, Math.max(0.15, 0.92 - t * 0.8), Math.max(0.02, 0.55 - t * 0.8));
      this.explosionMesh.setColorAt(i, _color);
    }
    this.explosionMesh.count = expCount;
    this.explosionMesh.instanceMatrix.needsUpdate = true;
    if (this.explosionMesh.instanceColor) this.explosionMesh.instanceColor.needsUpdate = true;
  }
}
