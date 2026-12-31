import {
  parseImportedSettingsJson,
  sanitizePlayerCallsign,
  serializeSettingsExport,
} from '../core/settingsStorage';
import type { GameSettings } from '../core/types';
import { t } from '../i18n';

export interface PauseMenuCallbacks {
  onResume: () => void;
  onRestart: () => void;
  onMainMenu: () => void;
  onOpenAiGuide: () => void;
  onOpenAiOrder: () => void;
  onSettingsChanged: (settings: GameSettings) => void;
  onSettingsImported?: (settings: GameSettings) => void;
  onSpectatorSpeedChanged?: (speed: number) => void;
}

export class PauseMenuUI {
  private overlay = document.getElementById('pause-overlay')!;
  private titleEl = document.querySelector('#pause-overlay h2')!;
  private playerIdRow = document.getElementById('opt-player-id-row')!;
  private playerIdInput = document.getElementById('opt-player-id') as HTMLInputElement;
  private spectatorSpeedRow = document.getElementById('opt-spectator-speed-row')!;
  private spectatorSpeedSelect = document.getElementById('opt-spectator-speed') as HTMLSelectElement;
  private radarMissilesInput = document.getElementById('opt-radar-missiles') as HTMLInputElement;
  private holdSteerInput = document.getElementById('opt-hold-steer') as HTMLInputElement;
  private invertPitchInput = document.getElementById('opt-invert-pitch') as HTMLInputElement;
  private radarModeSelect = document.getElementById('opt-radar-mode') as HTMLSelectElement;
  private ecoInput = document.getElementById('opt-eco') as HTMLInputElement;
  private fpsSelect = document.getElementById('opt-fps') as HTMLSelectElement;
  private simHzSelect = document.getElementById('opt-sim-hz') as HTMLSelectElement;
  private sensInput = document.getElementById('opt-sens') as HTMLInputElement;
  private volInput = document.getElementById('opt-vol') as HTMLInputElement;
  private ffInput = document.getElementById('opt-ff') as HTMLInputElement;
  private openAiOrderBtn = document.getElementById('btn-open-ai-order')!;
  private settingsIoWrap = document.getElementById('pause-settings-io-wrap')!;
  private exportSettingsBtn = document.getElementById('btn-settings-export')!;
  private importSettingsBtn = document.getElementById('btn-settings-import')!;
  private importSettingsFileInput = document.getElementById('input-settings-import-file') as HTMLInputElement;
  private settingsStatusEl = document.getElementById('pause-settings-status')!;
  private resumeBtn = document.getElementById('btn-resume')!;
  private aiGuideBtn = document.getElementById('btn-pause-ai-guide')!;
  private restartBtn = document.getElementById('btn-restart')!;
  private mainMenuBtn = document.getElementById('btn-main-menu')!;

  private settings: GameSettings;
  private cb: PauseMenuCallbacks;
  private fromMainMenu = false;
  private isReplayMode = false;

  constructor(settings: GameSettings, cb: PauseMenuCallbacks) {
    this.settings = settings;
    this.cb = cb;

    this.playerIdInput.value = sanitizePlayerCallsign(settings.playerCallsign);
    this.radarMissilesInput.checked = settings.radarTrackMissiles;
    this.holdSteerInput.checked = settings.holdToSteer;
    this.invertPitchInput.checked = settings.invertPitch;
    this.radarModeSelect.value = settings.radarMode;
    this.ecoInput.checked = settings.ecoMode;
    this.fpsSelect.value = String(settings.fpsCap);
    this.simHzSelect.value = String(settings.simHz);
    this.sensInput.value = String(settings.mouseSensitivity);
    this.volInput.value = String(settings.audioVolume);
    this.ffInput.checked = settings.friendlyPitbull;

    const sync = () => {
      this.settings.playerCallsign = sanitizePlayerCallsign(this.playerIdInput.value);
      this.settings.radarTrackMissiles = this.radarMissilesInput.checked;
      this.settings.holdToSteer = this.holdSteerInput.checked;
      this.settings.invertPitch = this.invertPitchInput.checked;
      this.settings.radarMode = this.radarModeSelect.value === 'PPI' ? 'PPI' : 'B_SCOPE';
      this.settings.ecoMode = this.ecoInput.checked;
      this.settings.fpsCap = Number(this.fpsSelect.value) === 30 ? 30 : 60;
      this.settings.simHz = Number(this.simHzSelect.value) === 30 ? 30 : 60;
      this.settings.mouseSensitivity = Number(this.sensInput.value);
      this.settings.audioVolume = Number(this.volInput.value);
      this.settings.friendlyPitbull = this.ffInput.checked;
      this.cb.onSettingsChanged(this.settings);
    };

    this.playerIdInput.addEventListener('input', sync);
    this.playerIdInput.addEventListener('blur', () => {
      this.settings.playerCallsign = sanitizePlayerCallsign(this.playerIdInput.value);
      this.playerIdInput.value = this.settings.playerCallsign;
      this.cb.onSettingsChanged(this.settings);
    });
    this.spectatorSpeedSelect.addEventListener('change', () => {
      const speed = Number(this.spectatorSpeedSelect.value);
      if (Number.isFinite(speed) && speed > 0) {
        this.cb.onSpectatorSpeedChanged?.(speed);
      }
    });
    this.radarMissilesInput.addEventListener('change', sync);
    this.holdSteerInput.addEventListener('change', sync);
    this.invertPitchInput.addEventListener('change', sync);
    this.radarModeSelect.addEventListener('change', sync);
    this.ecoInput.addEventListener('change', sync);
    this.fpsSelect.addEventListener('change', sync);
    this.simHzSelect.addEventListener('change', sync);
    this.sensInput.addEventListener('input', sync);
    this.volInput.addEventListener('input', sync);
    this.ffInput.addEventListener('change', sync);

    this.openAiOrderBtn.addEventListener('click', () => this.cb.onOpenAiOrder());
    this.exportSettingsBtn.addEventListener('click', () => this.exportSettings());
    this.importSettingsBtn.addEventListener('click', () => {
      this.importSettingsFileInput.value = '';
      this.importSettingsFileInput.click();
    });
    this.importSettingsFileInput.addEventListener('change', async () => {
      const file = this.importSettingsFileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseImportedSettingsJson(text);
        if (!parsed.ok) {
          this.setStatus(
            t(parsed.error === 'invalidJson' ? 'pause.errInvalidJson' : 'pause.errInvalidFormat'),
            'error'
          );
          return;
        }
        Object.assign(this.settings, parsed.settings);
        this.syncInputsFromSettings();
        this.cb.onSettingsChanged(this.settings);
        this.cb.onSettingsImported?.(this.settings);
        this.setStatus(t('pause.okImported'), 'ok');
      } catch {
        this.setStatus(t('pause.errInvalidJson'), 'error');
      } finally {
        this.importSettingsFileInput.value = '';
      }
    });
    this.resumeBtn.addEventListener('click', () => this.cb.onResume());
    this.aiGuideBtn.addEventListener('click', () => this.cb.onOpenAiGuide());
    this.restartBtn.addEventListener('click', () => this.cb.onRestart());
    this.mainMenuBtn.addEventListener('click', () => this.cb.onMainMenu());
  }

  public refreshLanguage(): void {
    this.titleEl.textContent = this.fromMainMenu
      ? t('pause.optionsTitle')
      : this.isReplayMode
      ? t('replay.pauseTitle')
      : t('pause.pausedTitle');
    this.resumeBtn.textContent = this.fromMainMenu
      ? t('pause.returnMainBtn')
      : this.isReplayMode
      ? t('replay.pauseResume')
      : t('pause.resumeBtn');
    this.restartBtn.textContent = this.isReplayMode
      ? t('replay.pauseRestart')
      : t('pause.restartBtn');
    this.playerIdInput.placeholder = t('pause.optPlayerIdPlaceholder');
  }

  private syncInputsFromSettings(): void {
    this.playerIdInput.value = sanitizePlayerCallsign(this.settings.playerCallsign);
    this.radarMissilesInput.checked = this.settings.radarTrackMissiles;
    this.holdSteerInput.checked = this.settings.holdToSteer;
    this.invertPitchInput.checked = this.settings.invertPitch;
    this.radarModeSelect.value = this.settings.radarMode;
    this.ecoInput.checked = this.settings.ecoMode;
    this.fpsSelect.value = String(this.settings.fpsCap);
    this.simHzSelect.value = String(this.settings.simHz);
    this.sensInput.value = String(this.settings.mouseSensitivity);
    this.volInput.value = String(this.settings.audioVolume);
    this.ffInput.checked = this.settings.friendlyPitbull;
  }

  private setStatus(msg: string, kind: 'ok' | 'error'): void {
    this.settingsStatusEl.textContent = msg;
    this.settingsStatusEl.className = `custom-presets-status is-${kind}`;
  }

  private clearStatus(): void {
    this.settingsStatusEl.textContent = '';
    this.settingsStatusEl.className = 'custom-presets-status hidden';
  }

  private exportSettings(): void {
    const filename = 'bathtub-bvr-settings.json';
    const json = serializeSettingsExport(this.settings);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setStatus(t('pause.okExported', { filename }), 'ok');
  }

  public setSpectatorSpeed(speed: number): void {
    this.spectatorSpeedSelect.value = String(speed);
  }

  public setVisible(
    visible: boolean,
    fromMainMenu = false,
    isReplayMode = false,
    isSpectatorMode = false
  ): void {
    if (visible) {
      this.fromMainMenu = fromMainMenu;
      this.isReplayMode = isReplayMode;
      this.syncInputsFromSettings();
      this.playerIdRow.classList.toggle('hidden', !fromMainMenu);
      this.spectatorSpeedRow.classList.toggle(
        'hidden',
        fromMainMenu || isReplayMode || !isSpectatorMode
      );
      this.settingsIoWrap.classList.toggle('hidden', !fromMainMenu);
      this.clearStatus();
      this.refreshLanguage();
      this.restartBtn.classList.toggle('hidden', fromMainMenu);
      this.mainMenuBtn.classList.toggle('hidden', fromMainMenu);
    }
    this.overlay.classList.toggle('hidden', !visible);
  }
}
