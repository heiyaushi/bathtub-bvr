import * as THREE from 'three';
import { MAX_TOTAL_AIRCRAFT, MISSILE_POOL_SIZE } from '../core/constants';
import type { Aircraft, Missile } from '../core/types';

/**
 * High-performance pooled trail renderer using just TWO LineSegments draw calls:
 * 1) All 32 aircraft contrails / burning smoke trails
 * 2) All 340 missiles' bright curving Fox-3 smoke arcs
 *
 * Uses pre-allocated Float32Arrays with zero runtime allocations!
 */
function createTrailMaterial(opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: opacity },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 aColor;
      varying vec4 vColor;
      void main() {
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float uOpacity;
      varying vec4 vColor;
      void main() {
        #include <logdepthbuf_fragment>
        gl_FragColor = vec4(vColor.rgb, vColor.a * uOpacity);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

export class TrailSystem {
  private jetSegs = 28;
  private mslSegs = 34;

  private jetPosBuf: Float32Array;
  private jetColBuf: Float32Array;
  private jetGeo: THREE.BufferGeometry;
  private jetLines: THREE.LineSegments;
  private jetHistory: Float32Array; // [id * (jetSegs+1) * 3]
  private jetCounts: Uint16Array;

  private mslPosBuf: Float32Array;
  private mslColBuf: Float32Array;
  private mslGeo: THREE.BufferGeometry;
  private mslLines: THREE.LineSegments;
  private mslHistory: Float32Array;
  private mslCounts: Uint16Array;

  private sampleAccum = 0;
  private ecoMode = false;

  constructor(scene: THREE.Scene) {
    // Aircraft contrail buffer (sized for up to 32v32 = 64 aircraft!)
    const jetVertCount = MAX_TOTAL_AIRCRAFT * this.jetSegs * 2;
    this.jetPosBuf = new Float32Array(jetVertCount * 3);
    this.jetColBuf = new Float32Array(jetVertCount * 4);
    this.jetHistory = new Float32Array(MAX_TOTAL_AIRCRAFT * (this.jetSegs + 1) * 3);
    this.jetCounts = new Uint16Array(MAX_TOTAL_AIRCRAFT);

    this.jetGeo = new THREE.BufferGeometry();
    this.jetGeo.setAttribute('position', new THREE.BufferAttribute(this.jetPosBuf, 3));
    this.jetGeo.setAttribute('aColor', new THREE.BufferAttribute(this.jetColBuf, 4));
    this.jetGeo.setDrawRange(0, 0);

    const jetMat = createTrailMaterial(0.65);
    this.jetLines = new THREE.LineSegments(this.jetGeo, jetMat);
    this.jetLines.frustumCulled = false;
    scene.add(this.jetLines);

    // Missile smoke trail buffer
    const mslVertCount = MISSILE_POOL_SIZE * this.mslSegs * 2;
    this.mslPosBuf = new Float32Array(mslVertCount * 3);
    this.mslColBuf = new Float32Array(mslVertCount * 4);
    this.mslHistory = new Float32Array(MISSILE_POOL_SIZE * (this.mslSegs + 1) * 3);
    this.mslCounts = new Uint16Array(MISSILE_POOL_SIZE);

    this.mslGeo = new THREE.BufferGeometry();
    this.mslGeo.setAttribute('position', new THREE.BufferAttribute(this.mslPosBuf, 3));
    this.mslGeo.setAttribute('aColor', new THREE.BufferAttribute(this.mslColBuf, 4));
    this.mslGeo.setDrawRange(0, 0);

    const mslMat = createTrailMaterial(0.85);
    this.mslLines = new THREE.LineSegments(this.mslGeo, mslMat);
    this.mslLines.frustumCulled = false;
    scene.add(this.mslLines);
  }

  public setEcoMode(eco: boolean): void {
    this.ecoMode = eco;
  }

  public clear(): void {
    this.jetCounts.fill(0);
    this.mslCounts.fill(0);
    this.jetGeo.setDrawRange(0, 0);
    this.mslGeo.setDrawRange(0, 0);
  }

  /**
   * Sample positions at ~10 Hz (or ~6 Hz in Eco Mode) and rebuild line vertex buffers.
   */
  public update(aircraft: Aircraft[], missiles: Missile[], dt: number): void {
    this.sampleAccum += dt;
    const interval = this.ecoMode ? 0.16 : 0.10;
    if (this.sampleAccum < interval) return;
    this.sampleAccum = 0;

    // 1. Update Aircraft contrails
    const maxJetPts = this.jetSegs + 1;
    let jetVerts = 0;

    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      if (ac.lifeState === 'DEAD' || ac.rtbState === 'REARMING') {
        this.jetCounts[i] = 0;
        continue;
      }

      const base = i * maxJetPts * 3;
      let cnt = this.jetCounts[i];
      if (cnt > 0) {
        // Check for large teleport (respawn) -> reset trail
        const dx = ac.pos.x - this.jetHistory[base];
        const dy = ac.pos.y - this.jetHistory[base + 1];
        const dz = ac.pos.z - this.jetHistory[base + 2];
        if (dx * dx + dy * dy + dz * dz > 2000 * 2000) {
          cnt = 0;
        }
      }

      const keep = Math.min(cnt, this.jetSegs);
      // Shift history back by 1 point
      for (let k = keep; k >= 1; k--) {
        const dst = base + k * 3;
        const src = base + (k - 1) * 3;
        this.jetHistory[dst] = this.jetHistory[src];
        this.jetHistory[dst + 1] = this.jetHistory[src + 1];
        this.jetHistory[dst + 2] = this.jetHistory[src + 2];
      }
      this.jetHistory[base] = ac.pos.x;
      this.jetHistory[base + 1] = ac.pos.y;
      this.jetHistory[base + 2] = ac.pos.z;
      cnt = Math.min(maxJetPts, cnt + 1);
      this.jetCounts[i] = cnt;

      // Only draw contrails at high alt (>4200m), high G (>5G), or when burning/damaged
      const burning = ac.lifeState === 'DYING' || ac.engineHp < 45;
      const showTrail = burning || ac.pos.y > 4000 || ac.currentG > 4.5;
      if (!showTrail || cnt < 2) continue;

      const rCol = burning ? 0.22 : 0.96;
      const gCol = burning ? 0.16 : 0.97;
      const bCol = burning ? 0.14 : 1.0;

      const limitSegs = this.ecoMode ? Math.min(cnt - 1, 14) : cnt - 1;
      for (let s = 0; s < limitSegs; s++) {
        const p0 = base + s * 3;
        const p1 = base + (s + 1) * 3;
        const f0 = 1 - s / limitSegs;
        const f1 = 1 - (s + 1) / limitSegs;

        const out = jetVerts * 3;
        const cOut = jetVerts * 4;
        this.jetPosBuf[out] = this.jetHistory[p0];
        this.jetPosBuf[out + 1] = this.jetHistory[p0 + 1];
        this.jetPosBuf[out + 2] = this.jetHistory[p0 + 2];
        this.jetColBuf[cOut] = rCol;
        this.jetColBuf[cOut + 1] = gCol;
        this.jetColBuf[cOut + 2] = bCol;
        this.jetColBuf[cOut + 3] = f0;

        this.jetPosBuf[out + 3] = this.jetHistory[p1];
        this.jetPosBuf[out + 4] = this.jetHistory[p1 + 1];
        this.jetPosBuf[out + 5] = this.jetHistory[p1 + 2];
        this.jetColBuf[cOut + 4] = rCol;
        this.jetColBuf[cOut + 5] = gCol;
        this.jetColBuf[cOut + 6] = bCol;
        this.jetColBuf[cOut + 7] = f1;

        jetVerts += 2;
      }
    }

    this.jetGeo.setDrawRange(0, jetVerts);
    (this.jetGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.jetGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;

    // 2. Update Missile smoke trails (iconic BVR sky arcs!)
    const maxMslPts = this.mslSegs + 1;
    let mslVerts = 0;

    for (let i = 0; i < missiles.length; i++) {
      const m = missiles[i];
      if (!m.active) {
        this.mslCounts[i] = 0;
        continue;
      }

      const base = i * maxMslPts * 3;
      let cnt = this.mslCounts[i];
      if (cnt > 0) {
        const dx = m.pos.x - this.mslHistory[base];
        const dy = m.pos.y - this.mslHistory[base + 1];
        const dz = m.pos.z - this.mslHistory[base + 2];
        if (dx * dx + dy * dy + dz * dz > 1500 * 1500) {
          cnt = 0;
        }
      }

      const keep = Math.min(cnt, this.mslSegs);
      for (let k = keep; k >= 1; k--) {
        const dst = base + k * 3;
        const src = base + (k - 1) * 3;
        this.mslHistory[dst] = this.mslHistory[src];
        this.mslHistory[dst + 1] = this.mslHistory[src + 1];
        this.mslHistory[dst + 2] = this.mslHistory[src + 2];
      }
      this.mslHistory[base] = m.pos.x;
      this.mslHistory[base + 1] = m.pos.y;
      this.mslHistory[base + 2] = m.pos.z;
      cnt = Math.min(maxMslPts, cnt + 1);
      this.mslCounts[i] = cnt;

      if (cnt < 2) continue;

      // Crisp dense white/grey rocket smoke trail highly visible against bright daytime sky!
      const burnBoost = m.motorBurning ? 1.0 : 0.72;
      const rCol = m.kind === 'SAM' ? 1.0 : m.team === 0 ? 0.96 : 0.98;
      const gCol = m.kind === 'SAM' ? 0.86 : m.team === 0 ? 0.97 : 0.86;
      const bCol = m.kind === 'SAM' ? 0.35 : m.team === 0 ? 1.0 : 0.82;

      const limitSegs = this.ecoMode ? Math.min(cnt - 1, 16) : cnt - 1;
      for (let s = 0; s < limitSegs; s++) {
        const p0 = base + s * 3;
        const p1 = base + (s + 1) * 3;
        const f0 = (1 - s / limitSegs) * burnBoost;
        const f1 = (1 - (s + 1) / limitSegs) * burnBoost;

        const out = mslVerts * 3;
        const cOut = mslVerts * 4;
        this.mslPosBuf[out] = this.mslHistory[p0];
        this.mslPosBuf[out + 1] = this.mslHistory[p0 + 1];
        this.mslPosBuf[out + 2] = this.mslHistory[p0 + 2];
        this.mslColBuf[cOut] = rCol;
        this.mslColBuf[cOut + 1] = gCol;
        this.mslColBuf[cOut + 2] = bCol;
        this.mslColBuf[cOut + 3] = f0;

        this.mslPosBuf[out + 3] = this.mslHistory[p1];
        this.mslPosBuf[out + 4] = this.mslHistory[p1 + 1];
        this.mslPosBuf[out + 5] = this.mslHistory[p1 + 2];
        this.mslColBuf[cOut + 4] = rCol;
        this.mslColBuf[cOut + 5] = gCol;
        this.mslColBuf[cOut + 6] = bCol;
        this.mslColBuf[cOut + 7] = f1;

        mslVerts += 2;
      }
    }

    this.mslGeo.setDrawRange(0, mslVerts);
    (this.mslGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.mslGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
  }
}
