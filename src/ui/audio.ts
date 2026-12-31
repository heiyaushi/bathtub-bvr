import { ENGINE_OFF_THRESHOLD, ENGINE_WEP_THRESHOLD } from '../core/constants';
import { clamp } from '../core/math';
import type { Aircraft, Missile } from '../core/types';

/**
 * Lightweight zero-asset procedural Web Audio synthesizer for RWR warnings,
 * Fox-3 missile launches/flybys, jet engine & afterburner roar, chaff bursts,
 * and proximity explosions.
 */
export class TacticalAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  private volume = 0.45;
  private rwrBeepTimer = 0;
  private searchBeepTimer = 0;
  private lastDistantLaunchTime = 0;
  private lastExplosionTime = 0;
  private lastFlybyTime = 0;
  private lastHoverSoundTime = 0;
  private flybyCooldowns = new Map<number, number>();

  // Continuous jet engine nodes (created lazily on unlock)
  private engineStarted = false;
  private engineMaster: GainNode | null = null;
  private engineRoarFilter: BiquadFilterNode | null = null;
  private engineRoarGain: GainNode | null = null;
  private engineSubOsc: OscillatorNode | null = null;
  private engineSubGain: GainNode | null = null;
  private engineWhineOsc: OscillatorNode | null = null;
  private engineWhineGain: GainNode | null = null;
  private afterburnerFilter: BiquadFilterNode | null = null;
  private afterburnerGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private engineDamageWobble = 0;

  // Continuous nearby missile roar node
  private mslLoopFilter: BiquadFilterNode | null = null;
  private mslLoopGain: GainNode | null = null;

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.12;
      this.compressor.connect(this.ctx.destination);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.compressor);

      this.buildNoiseBuffers();
      this.initContinuousLoops();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private buildNoiseBuffers(): void {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;
    const len = sr * 2; // 2-second seamless looping buffers

    // White noise buffer (rocket cracks, afterburner edge, wind, explosions)
    const white = this.ctx.createBuffer(1, len, sr);
    const wData = white.getChannelData(0);
    for (let i = 0; i < len; i++) {
      wData[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = white;

    // Smooth pink-ish noise buffer (deep jet exhaust roar & rumble)
    const pink = this.ctx.createBuffer(1, len, sr);
    const pData = pink.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.14;
      b6 = w * 0.115926;
    }
    this.pinkNoiseBuffer = pink;
  }

  private initContinuousLoops(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || !this.pinkNoiseBuffer) return;
    if (this.engineStarted) return;
    this.engineStarted = true;

    const now = this.ctx.currentTime;

    this.engineMaster = this.ctx.createGain();
    this.engineMaster.gain.value = 0;
    this.engineMaster.connect(this.masterGain);

    // 1. Jet exhaust core roar (pink noise -> lowpass)
    const roarSrc = this.ctx.createBufferSource();
    roarSrc.buffer = this.pinkNoiseBuffer;
    roarSrc.loop = true;
    this.engineRoarFilter = this.ctx.createBiquadFilter();
    this.engineRoarFilter.type = 'lowpass';
    this.engineRoarFilter.frequency.value = 260;
    this.engineRoarFilter.Q.value = 0.9;
    this.engineRoarGain = this.ctx.createGain();
    this.engineRoarGain.gain.value = 0;
    roarSrc.connect(this.engineRoarFilter);
    this.engineRoarFilter.connect(this.engineRoarGain);
    this.engineRoarGain.connect(this.engineMaster);
    roarSrc.start(now);

    // 2. Afterburner (WEP) crackle / mid-high jetwash
    const abSrc = this.ctx.createBufferSource();
    abSrc.buffer = this.noiseBuffer;
    abSrc.loop = true;
    this.afterburnerFilter = this.ctx.createBiquadFilter();
    this.afterburnerFilter.type = 'bandpass';
    this.afterburnerFilter.frequency.value = 520;
    this.afterburnerFilter.Q.value = 0.7;
    this.afterburnerGain = this.ctx.createGain();
    this.afterburnerGain.gain.value = 0;
    abSrc.connect(this.afterburnerFilter);
    this.afterburnerFilter.connect(this.afterburnerGain);
    this.afterburnerGain.connect(this.engineMaster);
    abSrc.start(now);

    // 3. Deep sub-bass thrust rumble (felt especially in afterburner)
    this.engineSubOsc = this.ctx.createOscillator();
    this.engineSubOsc.type = 'triangle';
    this.engineSubOsc.frequency.value = 62;
    this.engineSubGain = this.ctx.createGain();
    this.engineSubGain.gain.value = 0;
    this.engineSubOsc.connect(this.engineSubGain);
    this.engineSubGain.connect(this.engineMaster);
    this.engineSubOsc.start(now);

    // 4. Subtle turbine compressor whine (tracks RPM / throttle)
    this.engineWhineOsc = this.ctx.createOscillator();
    this.engineWhineOsc.type = 'sine';
    this.engineWhineOsc.frequency.value = 340;
    this.engineWhineGain = this.ctx.createGain();
    this.engineWhineGain.gain.value = 0;
    this.engineWhineOsc.connect(this.engineWhineGain);
    this.engineWhineGain.connect(this.engineMaster);
    this.engineWhineOsc.start(now);

    // 5. Aerodynamic slipstream wind rush (tracks IAS / speed even when gliding engine-off)
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 850;
    this.windFilter.Q.value = 1.1;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.engineMaster);
    windSrc.start(now);

    // 6. Continuous nearby missile rocket/flyby roar
    const mslSrc = this.ctx.createBufferSource();
    mslSrc.buffer = this.noiseBuffer;
    mslSrc.loop = true;
    this.mslLoopFilter = this.ctx.createBiquadFilter();
    this.mslLoopFilter.type = 'bandpass';
    this.mslLoopFilter.frequency.value = 900;
    this.mslLoopFilter.Q.value = 1.4;
    this.mslLoopGain = this.ctx.createGain();
    this.mslLoopGain.gain.value = 0;
    mslSrc.connect(this.mslLoopFilter);
    this.mslLoopFilter.connect(this.mslLoopGain);
    this.mslLoopGain.connect(this.masterGain);
    mslSrc.start(now);
  }

  public setVolume(vol: number): void {
    this.volume = vol;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.03);
    }
  }

  /**
   * Smoothly silence all continuous loops (e.g. when paused or returning to main menu).
   */
  public silenceLoops(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.engineMaster) {
      this.engineMaster.gain.setTargetAtTime(0, now, 0.08);
    }
    if (this.mslLoopGain) {
      this.mslLoopGain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  /**
   * Update twin-engine jet roar, afterburner crackle, turbine whine, and slipstream wind.
   */
  public updateEngine(subject: Aircraft | null, active: boolean, dt: number): void {
    if (!this.ctx || !this.engineMaster || !this.engineRoarFilter || !this.engineRoarGain) return;
    if (!this.afterburnerFilter || !this.afterburnerGain || !this.engineSubOsc || !this.engineSubGain) return;
    if (!this.engineWhineOsc || !this.engineWhineGain || !this.windFilter || !this.windGain) return;

    const now = this.ctx.currentTime;
    if (
      !active ||
      !subject ||
      this.volume <= 0.01 ||
      subject.lifeState !== 'ALIVE' ||
      subject.rtbState === 'REARMING'
    ) {
      this.engineMaster.gain.setTargetAtTime(0, now, 0.12);
      return;
    }

    this.engineMaster.gain.setTargetAtTime(1.0, now, 0.08);

    const throttle = clamp(subject.throttle, 0, 1);
    const engineAlive = subject.engineHp > 0.1;
    const engineOn = engineAlive && throttle > ENGINE_OFF_THRESHOLD;
    const effThrottle = engineOn ? throttle : 0;
    const wepActive = engineOn && throttle >= ENGINE_WEP_THRESHOLD;
    const speedRatio = clamp(subject.speed / 650, 0, 1.3);
    const iasRatio = clamp(subject.ias / 1500, 0, 1.2);
    const machBoost = clamp((subject.mach - 0.8) * 0.4, 0, 0.4);

    // Subtle coughing roughness if engine is heavily damaged (< 55% HP)
    let damageFlutter = 1.0;
    if (engineOn && subject.engineHp < 55) {
      this.engineDamageWobble += dt * (18 + (55 - subject.engineHp) * 0.35);
      const depth = clamp((55 - subject.engineHp) / 55, 0, 0.45);
      damageFlutter = 1 - depth * (0.5 + 0.5 * Math.sin(this.engineDamageWobble));
    }

    // 1. Core jet exhaust roar
    const roarCutoff = engineOn ? 180 + effThrottle * 880 + (wepActive ? 420 : 0) + machBoost * 320 : 120;
    const roarAmp = engineOn ? (0.045 + effThrottle * 0.115 + (wepActive ? 0.065 : 0)) * damageFlutter : 0;
    this.engineRoarFilter.frequency.setTargetAtTime(roarCutoff, now, 0.09);
    this.engineRoarGain.gain.setTargetAtTime(roarAmp, now, 0.11);

    // 2. Afterburner (WEP) crackle layer
    const abBlend = wepActive ? 1 : clamp((effThrottle - 0.82) / 0.13, 0, 1) * 0.45;
    const abFreq = 420 + speedRatio * 240 + (wepActive ? 180 : 0);
    const abAmp = engineOn ? abBlend * 0.095 * damageFlutter : 0;
    this.afterburnerFilter.frequency.setTargetAtTime(abFreq, now, 0.08);
    this.afterburnerGain.gain.setTargetAtTime(abAmp, now, 0.10);

    // 3. Deep sub-bass thrust rumble
    const subFreq = engineOn ? 46 + effThrottle * 32 + (wepActive ? 14 : 0) : 40;
    const subAmp = engineOn ? (0.015 + effThrottle * 0.032 + (wepActive ? 0.03 : 0)) * damageFlutter : 0;
    this.engineSubOsc.frequency.setTargetAtTime(subFreq, now, 0.10);
    this.engineSubGain.gain.setTargetAtTime(subAmp, now, 0.12);

    // 4. Subtle high-bypass/fighter turbine whine (gentle so it isn't tiring)
    const engineRatio = clamp(subject.engineHp / 100, 0.2, 1);
    const whineFreq = engineOn ? (220 + effThrottle * 280) * (0.85 + 0.15 * engineRatio) : 160;
    const whineAmp = engineOn ? (0.008 + effThrottle * 0.013) * damageFlutter : 0;
    this.engineWhineOsc.frequency.setTargetAtTime(whineFreq, now, 0.14);
    this.engineWhineGain.gain.setTargetAtTime(whineAmp, now, 0.15);

    // 5. Aerodynamic slipstream wind (stronger at high IAS, audible when gliding engine-off)
    const windFreq = 520 + iasRatio * 780;
    const windAmp = clamp(iasRatio * 0.065, 0, 0.075) * (engineOn ? 0.65 : 1.0);
    this.windFilter.frequency.setTargetAtTime(windFreq, now, 0.10);
    this.windGain.gain.setTargetAtTime(windAmp, now, 0.12);
  }

  /**
   * Update continuous rocket/flyby roar from the closest nearby missile and trigger supersonic pass whooshes.
   */
  public updateNearbyMissiles(subject: Aircraft | null, missiles: Missile[], active: boolean): void {
    if (!this.ctx || !this.mslLoopFilter || !this.mslLoopGain) return;
    const now = this.ctx.currentTime;

    if (!active || !subject || this.volume <= 0.01) {
      this.mslLoopGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const maxRange = 2800;
    let closestDist = maxRange;
    let closestMsl: Missile | null = null;
    let closestClosing = 0;

    for (let i = 0; i < missiles.length; i++) {
      const m = missiles[i];
      if (!m.active) continue;
      // Ignore camera subject's own missile right off the rail (launch SFX already covers it)
      if (m.shooterId === subject.id && m.age < 0.75) continue;

      const dx = m.pos.x - subject.pos.x;
      const dy = m.pos.y - subject.pos.y;
      const dz = m.pos.z - subject.pos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > maxRange * maxRange || distSq < 1) continue;

      const dist = Math.sqrt(distSq);
      if (dist < closestDist) {
        closestDist = dist;
        closestMsl = m;
        const rvx = m.vel.x - subject.vel.x;
        const rvy = m.vel.y - subject.vel.y;
        const rvz = m.vel.z - subject.vel.z;
        closestClosing = -(dx * rvx + dy * rvy + dz * rvz) / dist;
      }

      // Trigger one-shot supersonic flyby whoosh when a missile zips very close past the jet
      if (dist < 380 && now - this.lastFlybyTime > 0.22) {
        const lastPass = this.flybyCooldowns.get(m.id) ?? -10;
        if (now - lastPass > 3.0) {
          this.flybyCooldowns.set(m.id, now);
          this.lastFlybyTime = now;
          this.playMissileFlyby(dist, m.motorBurning);
        }
      }
    }

    if (this.flybyCooldowns.size > 64) {
      this.flybyCooldowns.forEach((t, id) => {
        if (now - t > 6) this.flybyCooldowns.delete(id);
      });
    }

    if (!closestMsl) {
      this.mslLoopGain.gain.setTargetAtTime(0, now, 0.12);
      return;
    }

    const prox = Math.pow(clamp(1 - closestDist / maxRange, 0, 1), 1.65);
    const dopplerNorm = clamp(closestClosing / 1200, -1, 1);
    const burnBoost = closestMsl.motorBurning ? 1.35 : 0.72;

    const filterFreq = clamp((closestMsl.motorBurning ? 920 : 1280) * (1 + dopplerNorm * 0.42), 280, 2900);
    const amp = clamp(prox * 0.24 * burnBoost, 0, 0.28);

    this.mslLoopFilter.frequency.setTargetAtTime(filterFreq, now, 0.06);
    this.mslLoopGain.gain.setTargetAtTime(amp, now, 0.07);
  }

  public updateRWR(hasMissileLock: boolean, hasSearchPing: boolean, dt: number): void {
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;

    if (hasMissileLock) {
      this.rwrBeepTimer -= dt;
      if (this.rwrBeepTimer <= 0) {
        this.rwrBeepTimer = 0.19; // Urgent rapid War Thunder Pitbull warning tone
        this.playTone(1480, 0.075, 'square', 0.16);
      }
      return;
    }

    if (hasSearchPing) {
      this.searchBeepTimer -= dt;
      if (this.searchBeepTimer <= 0) {
        this.searchBeepTimer = 1.6;
        this.playTone(760, 0.045, 'sine', 0.055);
      }
    }
  }

  /**
   * Layered ARM-1D / SAM launch SFX:
   * - Local jet launch: pneumatic rail kick + sharp ignition crack + deep body boom + rocket roar tail
   * - Nearby external launch: distance-attenuated muffled rocket whoosh
   */
  public playMissileLaunch(distanceMeters = 0, isSam = false): void {
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;
    const now = this.ctx.currentTime;
    const isLocal = distanceMeters < 40;

    if (!isLocal) {
      if (distanceMeters > 5500) return;
      if (now - this.lastDistantLaunchTime < 0.11) return;
      this.lastDistantLaunchTime = now;
      const atten = Math.pow(clamp(1 - distanceMeters / 5500, 0, 1), 1.45);
      this.playNoiseBurst(
        this.pinkNoiseBuffer ?? this.noiseBuffer,
        isSam ? 0.85 : 0.65,
        'bandpass',
        isSam ? 480 : 680,
        isSam ? 180 : 240,
        0.9,
        (isSam ? 0.28 : 0.22) * atten
      );
      return;
    }

    // 1. Pylon rail release punch (metallic thump)
    const kickOsc = this.ctx.createOscillator();
    kickOsc.type = 'triangle';
    kickOsc.frequency.setValueAtTime(195, now);
    kickOsc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
    const kickGain = this.ctx.createGain();
    kickGain.gain.setValueAtTime(0.32, now);
    kickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.10);
    kickOsc.connect(kickGain);
    kickGain.connect(this.masterGain);
    kickOsc.start(now);
    kickOsc.stop(now + 0.11);

    // 2. Deep ignition boom
    const boomOsc = this.ctx.createOscillator();
    boomOsc.type = 'sine';
    boomOsc.frequency.setValueAtTime(108, now + 0.02);
    boomOsc.frequency.exponentialRampToValueAtTime(34, now + 0.36);
    const boomGain = this.ctx.createGain();
    boomGain.gain.setValueAtTime(0.001, now);
    boomGain.gain.linearRampToValueAtTime(0.28, now + 0.03);
    boomGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    boomOsc.connect(boomGain);
    boomGain.connect(this.masterGain);
    boomOsc.start(now);
    boomOsc.stop(now + 0.45);

    // 3. Sharp high-pressure rocket ignition crack (white noise tearing sweep)
    this.playNoiseBurst(this.noiseBuffer, 0.72, 'bandpass', 2400, 520, 0.95, 0.30, 0.015);

    // 4. Sustained solid-motor roar tail rushing ahead of the jet
    this.playNoiseBurst(
      this.pinkNoiseBuffer ?? this.noiseBuffer,
      1.15,
      'lowpass',
      1150,
      240,
      0.8,
      0.34,
      0.04
    );
  }

  /**
   * Short supersonic Doppler "SHWOOOSH" pass when a missile flies right past the camera aircraft.
   */
  private playMissileFlyby(distanceMeters: number, motorBurning: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const atten = clamp(1 - distanceMeters / 420, 0.2, 1.0);
    const now = this.ctx.currentTime;
    const dur = motorBurning ? 0.38 : 0.26;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(motorBurning ? 2200 : 2800, now);
    filter.frequency.exponentialRampToValueAtTime(motorBurning ? 320 : 480, now + dur);
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime((motorBurning ? 0.34 : 0.24) * atten, now + dur * 0.28);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 0.8, dur);
  }

  public playChaff(): void {
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;
    this.playTone(2200, 0.03, 'triangle', 0.04);
  }

  public playExplosion(distanceMeters: number, isKill: boolean): void {
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;
    if (distanceMeters > 14000) return;
    const now = this.ctx.currentTime;
    if (!isKill && now - this.lastExplosionTime < 0.07) return;
    this.lastExplosionTime = now;

    const atten = Math.pow(Math.max(0.04, 1 - distanceMeters / 14000), 1.35);
    const dur = isKill ? 0.72 : 0.42;

    // 1. Sub-bass shockwave thump
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(isKill ? 118 : 152, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + dur);

    const oscFilter = this.ctx.createBiquadFilter();
    oscFilter.type = 'lowpass';
    oscFilter.frequency.value = isKill ? 420 : 520;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime((isKill ? 0.36 : 0.22) * atten, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(oscFilter);
    oscFilter.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur);

    // 2. Filtered noise blast crack (sharper up close, muffled distant thunder far away)
    const startFreq = clamp(2400 - (distanceMeters / 14000) * 1950, 380, 2400);
    this.playNoiseBurst(
      this.pinkNoiseBuffer ?? this.noiseBuffer,
      isKill ? 0.85 : 0.48,
      'lowpass',
      startFreq,
      140,
      0.8,
      (isKill ? 0.42 : 0.28) * atten
    );
  }

  public playTargetSwitch(): void {
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;
    this.playTone(980, 0.03, 'sine', 0.05);
  }

  /**
   * Crisp War Thunder-inspired metallic crystalline "叮!" kill chime.
   */
  public playKillDing(isIntercept = false): void {
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;
    const now = this.ctx.currentTime;
    const baseFreq = isIntercept ? 2093 : 1760; // C7 for intercept, A6 for aircraft kill

    // Fundamental bell ring
    const fundOsc = this.ctx.createOscillator();
    fundOsc.type = 'sine';
    fundOsc.frequency.setValueAtTime(baseFreq, now);
    const fundGain = this.ctx.createGain();
    fundGain.gain.setValueAtTime(0.001, now);
    fundGain.gain.linearRampToValueAtTime(isIntercept ? 0.24 : 0.34, now + 0.006);
    fundGain.gain.exponentialRampToValueAtTime(0.001, now + (isIntercept ? 0.45 : 0.72));
    fundOsc.connect(fundGain);
    fundGain.connect(this.masterGain);
    fundOsc.start(now);
    fundOsc.stop(now + 0.75);

    // Bright octave metallic overtone (gives the crisp "叮" sparkle)
    const overOsc = this.ctx.createOscillator();
    overOsc.type = 'triangle';
    overOsc.frequency.setValueAtTime(baseFreq * 2, now);
    const overGain = this.ctx.createGain();
    overGain.gain.setValueAtTime(0.001, now);
    overGain.gain.linearRampToValueAtTime(isIntercept ? 0.14 : 0.2, now + 0.004);
    overGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    overOsc.connect(overGain);
    overGain.connect(this.masterGain);
    overOsc.start(now);
    overOsc.stop(now + 0.34);

    // Subtle fifth harmonic shimmer
    const fifthOsc = this.ctx.createOscillator();
    fifthOsc.type = 'sine';
    fifthOsc.frequency.setValueAtTime(baseFreq * 1.5, now + 0.01);
    const fifthGain = this.ctx.createGain();
    fifthGain.gain.setValueAtTime(0.001, now + 0.01);
    fifthGain.gain.linearRampToValueAtTime(isIntercept ? 0.08 : 0.12, now + 0.016);
    fifthGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    fifthOsc.connect(fifthGain);
    fifthGain.connect(this.masterGain);
    fifthOsc.start(now + 0.01);
    fifthOsc.stop(now + 0.45);
  }

  /**
   * Subtle high-tech tick when hovering over UI buttons.
   * Only plays if the AudioContext is already unlocked/running (no autoplay warnings).
   */
  public playButtonHover(): void {
    if (!this.ctx || this.ctx.state !== 'running' || !this.masterGain || this.volume <= 0.01) {
      return;
    }
    const now = this.ctx.currentTime;
    if (now - this.lastHoverSoundTime < 0.035) return;
    this.lastHoverSoundTime = now;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(1260, now + 0.028);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.034);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.038);
  }

  /**
   * Crisp tactile click when pressing UI buttons.
   */
  public playButtonClick(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.volume <= 0.01) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(540, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.052);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.13, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.065);

    this.playNoiseBurst(this.noiseBuffer, 0.018, 'bandpass', 2600, 1400, 1.8, 0.055);
  }

  private playNoiseBurst(
    buffer: AudioBuffer | null,
    duration: number,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    q: number,
    amp: number,
    delay = 0
  ): void {
    if (!this.ctx || !this.masterGain || !buffer || amp <= 0.002) return;
    const now = this.ctx.currentTime + delay;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(startFreq, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    filter.Q.value = q;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(amp, now + Math.min(0.025, duration * 0.15));
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    const offset = Math.random() * Math.max(0, buffer.duration - duration - 0.05);
    src.start(now, offset, duration);
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType,
    amp: number
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(amp, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + duration);
  }
}
