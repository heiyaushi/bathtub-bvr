import { getLanguage, t } from '../i18n';
import { getActiveNpcCallsigns, modRegistry } from '../mods/registry';
import type { NpcNamesMergeMode, RegisteredMod } from '../mods/types';

export interface ModManagerMenuCallbacks {
  onModsChanged: () => void;
  onClose: () => void;
}

export class ModManagerMenuUI {
  private overlay = document.getElementById('mod-manager-overlay')!;
  private summaryEl = document.getElementById('mod-manager-summary')!;
  private externalListEl = document.getElementById('mod-list-external')!;
  private defaultListEl = document.getElementById('mod-list-default')!;
  private resetBtn = document.getElementById('btn-mods-reset')!;
  private closeBtn = document.getElementById('btn-mods-close')!;

  private cb: ModManagerMenuCallbacks;
  private isOpen = false;

  constructor(cb: ModManagerMenuCallbacks) {
    this.cb = cb;

    this.resetBtn.addEventListener('click', () => {
      modRegistry.resetToDefaults(true);
      this.render();
      this.cb.onModsChanged();
    });

    this.closeBtn.addEventListener('click', () => this.cb.onClose());
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) this.cb.onClose();
    });

    this.render();
  }

  public isVisible(): boolean {
    return this.isOpen;
  }

  public setVisible(visible: boolean): void {
    this.isOpen = visible;
    if (visible) this.render();
    this.overlay.classList.toggle('hidden', !visible);
  }

  public refreshLanguage(): void {
    this.render();
  }

  private render(): void {
    const lang = getLanguage();
    const allMods = modRegistry.getAllMods();
    const defaultMods = modRegistry.getModsBySource('default');
    const externalMods = modRegistry.getModsBySource('external');

    const activeCount = modRegistry.getActiveMods().length;
    const extActive = externalMods.filter((m) => modRegistry.isModEnabled(m.id)).length;
    const callsignCount = getActiveNpcCallsigns().length;

    this.summaryEl.textContent = t('mods.summary', {
      active: activeCount,
      total: allMods.length,
      defaultCount: defaultMods.length,
      extActive,
      extTotal: externalMods.length,
      callsignCount,
    });

    this.externalListEl.innerHTML = '';
    if (externalMods.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mod-empty-msg';
      empty.textContent = t('mods.emptyExternal');
      this.externalListEl.appendChild(empty);
    } else {
      for (let i = 0; i < externalMods.length; i++) {
        this.externalListEl.appendChild(this.createModRow(externalMods[i], lang));
      }
    }

    this.defaultListEl.innerHTML = '';
    for (let i = 0; i < defaultMods.length; i++) {
      this.defaultListEl.appendChild(this.createModRow(defaultMods[i], lang));
    }
  }

  private createModRow(reg: RegisteredMod, lang: 'zh' | 'en'): HTMLElement {
    const manifest = reg.module.manifest;
    const enabled = modRegistry.isModEnabled(reg.id);

    const row = document.createElement('div');
    row.className = [
      'mod-item',
      reg.source === 'default' ? 'is-default' : 'is-external',
      enabled ? 'is-enabled' : 'is-disabled',
    ].join(' ');
    row.dataset.modId = reg.id;

    // Top row: main metadata + right-hand status/toggle
    const main = document.createElement('div');
    main.className = 'mod-item-main';

    const left = document.createElement('div');
    left.className = 'mod-item-info';

    const titleRow = document.createElement('div');
    titleRow.className = 'mod-item-title-row';

    if (manifest.number) {
      const numBadge = document.createElement('span');
      numBadge.className =
        reg.source === 'default' ? 'mod-num-badge is-default' : 'mod-num-badge is-external';
      numBadge.textContent = manifest.number;
      titleRow.appendChild(numBadge);
    }

    const nameEl = document.createElement('span');
    nameEl.className = 'mod-item-name';
    nameEl.textContent = manifest.name[lang] ?? manifest.name.zh;
    titleRow.appendChild(nameEl);

    const catTag = document.createElement('span');
    catTag.className = 'mod-cat-tag';
    catTag.textContent = t(`mods.categories.${manifest.category}`);
    titleRow.appendChild(catTag);

    const metaEl = document.createElement('div');
    metaEl.className = 'mod-item-meta';
    const dirPrefix = reg.source === 'default' ? 'default_modules' : 'external_modules';
    metaEl.textContent = `${dirPrefix}/${reg.dirName} · v${manifest.version}`;

    const descEl = document.createElement('div');
    descEl.className = 'mod-item-desc';
    descEl.textContent = manifest.description[lang] ?? manifest.description.zh;

    left.appendChild(titleRow);
    left.appendChild(metaEl);
    left.appendChild(descEl);

    const controls = document.createElement('div');
    controls.className = 'mod-item-controls';

    if (!reg.canDisable) {
      const lockBadge = document.createElement('span');
      lockBadge.className = 'mod-lock-badge';
      lockBadge.textContent = t('mods.badgeDefaultLocked');
      controls.appendChild(lockBadge);
    } else {
      const stateBadge = document.createElement('span');
      stateBadge.className = enabled ? 'mod-state-badge is-on' : 'mod-state-badge is-off';
      stateBadge.textContent = enabled ? t('mods.badgeEnabled') : t('mods.badgeDisabled');

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = enabled ? 'mini-btn mod-toggle-btn is-on' : 'mini-btn mod-toggle-btn is-off';
      toggleBtn.textContent = enabled ? t('mods.btnDisable') : t('mods.btnEnable');
      toggleBtn.addEventListener('click', () => {
        modRegistry.setModEnabled(reg.id, !enabled, true);
        this.render();
        this.cb.onModsChanged();
      });

      controls.appendChild(stateBadge);
      controls.appendChild(toggleBtn);
    }

    main.appendChild(left);
    main.appendChild(controls);
    row.appendChild(main);

    // Optional Coexist / Override selector for external NPC name packs (e.g., Ext1)
    if (manifest.supportsNpcNameMode && reg.module.npcNames) {
      const currentMode = modRegistry.getNpcNamesMode(reg.id);
      const modeBar = document.createElement('div');
      modeBar.className = enabled ? 'mod-npc-mode-bar' : 'mod-npc-mode-bar is-muted';

      const label = document.createElement('span');
      label.className = 'mod-npc-mode-label';
      label.textContent = t('mods.npcModeLabel');
      modeBar.appendChild(label);

      const pills = document.createElement('div');
      pills.className = 'mod-npc-mode-pills';

      const modes: Array<{ mode: NpcNamesMergeMode; labelKey: string }> = [
        { mode: 'coexist', labelKey: 'mods.npcModeCoexist' },
        { mode: 'override', labelKey: 'mods.npcModeOverride' },
      ];

      for (let i = 0; i < modes.length; i++) {
        const { mode, labelKey } = modes[i];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          currentMode === mode ? 'mod-mode-pill active' : 'mod-mode-pill';
        btn.dataset.mode = mode;
        btn.textContent = t(labelKey);
        btn.addEventListener('click', () => {
          modRegistry.setNpcNamesMode(reg.id, mode, true);
          this.render();
          this.cb.onModsChanged();
        });
        pills.appendChild(btn);
      }

      modeBar.appendChild(pills);
      row.appendChild(modeBar);
    }

    return row;
  }
}
