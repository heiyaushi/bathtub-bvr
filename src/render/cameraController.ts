import * as THREE from 'three';
import { clamp, getTerrainHeight, lerp, lerpAngle, wrapAngle } from '../core/math';
import type { Aircraft } from '../core/types';

/**
 * 3rd-person mouse-orbit chase camera, plus dramatic wreck-tracking death cam & spectator cam.
 */
export class CameraController {
  public yawOffset = 0;      // World-space view yaw (relative to aircraft heading while pending initial alignment)
  public pitchOffset = 0.20; // Slightly above aircraft
  public distance = 36;
  public shakeIntensity = 0;

  private worldYaw = 0;
  private pendingHeadingAlign = true;
  private smoothYaw = 0;
  private smoothPitch = 0.2;
  private lookAtPos = new THREE.Vector3();
  private initialized = false;

  public addMouseDelta(dx: number, dy: number, sensitivity: number): void {
    const scale = 0.0026 * sensitivity;
    if (this.pendingHeadingAlign) {
      this.yawOffset = wrapAngle(this.yawOffset + dx * scale);
    } else {
      this.worldYaw = wrapAngle(this.worldYaw + dx * scale);
      this.yawOffset = this.worldYaw;
    }
    this.pitchOffset = clamp(this.pitchOffset + dy * scale, -1.15, 1.25);
  }

  public addShake(amount: number): void {
    this.shakeIntensity = Math.min(2.5, this.shakeIntensity + amount);
  }

  public resetBehindAircraft(): void {
    this.yawOffset = 0;
    this.pitchOffset = 0.20;
    this.pendingHeadingAlign = true;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    subject: Aircraft,
    alpha: number,
    dt: number,
    orbitOnly = false
  ): void {
    const sx = lerp(subject.prevPos.x, subject.pos.x, alpha);
    const sy = lerp(subject.prevPos.y, subject.pos.y, alpha);
    const sz = lerp(subject.prevPos.z, subject.pos.z, alpha);
    const sHeading = lerpAngle(subject.prevHeading, subject.heading, alpha);

    // Pull camera slightly further back when watching a tumbling wreck so the explosion & slide look cinematic!
    const desiredDist = subject.lifeState === 'DYING' ? 56 : 36;
    if (!orbitOnly) {
      this.distance = lerp(this.distance, desiredDist, clamp(dt * 4, 0, 1));
    }

    if (!this.initialized) {
      this.worldYaw = wrapAngle(sHeading + this.yawOffset);
      this.yawOffset = this.worldYaw;
      this.pendingHeadingAlign = false;
      this.smoothYaw = this.worldYaw;
      this.smoothPitch = this.pitchOffset;
      this.lookAtPos.set(sx, sy, sz);
      this.initialized = true;
    } else {
      if (this.pendingHeadingAlign && subject.lifeState !== 'DYING') {
        this.worldYaw = wrapAngle(sHeading + this.yawOffset);
        this.yawOffset = this.worldYaw;
        this.pendingHeadingAlign = false;
      }
      // Keep world yaw decoupled from aircraft heading so turning does not rotate the camera view direction;
      // when DYING (wreck tumbling), keep world yaw steady as well.
      const targetWorldYaw = subject.lifeState === 'DYING' ? this.smoothYaw : this.worldYaw;
      const followRate = subject.lifeState === 'DYING' ? 2.5 : 10.5;
      this.smoothYaw = lerpAngle(this.smoothYaw, targetWorldYaw, clamp(dt * followRate, 0, 1));
      this.smoothPitch = lerp(this.smoothPitch, this.pitchOffset, clamp(dt * 12, 0, 1));
    }

    // Spherical offset around aircraft (yaw 0 = behind -Z nose, positioned at +Z)
    const cp = Math.cos(this.smoothPitch);
    const offX = -Math.sin(this.smoothYaw) * cp * this.distance;
    const offY = Math.sin(this.smoothPitch) * this.distance + 4.5;
    const offZ = Math.cos(this.smoothYaw) * cp * this.distance;

    let camX = sx + offX;
    let camY = sy + offY;
    let camZ = sz + offZ;

    // Prevent camera from clipping below terrain
    const groundAtCam = getTerrainHeight(camX, camZ);
    if (camY < groundAtCam + 4.0) {
      camY = groundAtCam + 4.0;
    }

    // Apply subtle camera shake on missile launch / explosion / damage
    if (!orbitOnly && this.shakeIntensity > 0.01) {
      camX += (Math.random() - 0.5) * this.shakeIntensity * 2.2;
      camY += (Math.random() - 0.5) * this.shakeIntensity * 2.2;
      camZ += (Math.random() - 0.5) * this.shakeIntensity * 2.2;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 3.2);
    }

    camera.position.set(camX, camY, camZ);

    // Look slightly ahead along camera view direction (independent of aircraft heading)
    const lead = subject.lifeState === 'ALIVE' ? 18 : 0;
    const fwdX = Math.sin(this.smoothYaw) * lead;
    const fwdZ = -Math.cos(this.smoothYaw) * lead;
    this.lookAtPos.set(sx + fwdX, sy + 2.2, sz + fwdZ);
    camera.lookAt(this.lookAtPos);
  }
}
