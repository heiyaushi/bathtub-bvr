import { t } from '../../src/i18n';
import type {
  ReplayAudioHooks,
  ReplayController,
  ReplayHostWorld,
  ReplayMountContext,
  ReplayResult,
} from '../../src/mods/types';
import {
  buildStoreZip,
  collectDistinctTeamSizes,
  createDefaultHistoryQuery,
  filterAndSortHistory,
  isHistoryQueryDefault,
  type HistoryDurationFilter,
  type HistoryQueryState,
  type HistorySortField,
  type HistoryTimeFilter,
} from './historyUtils';
import { BattleReplayPlayer } from './player';
import { BattleRecorder } from './recorder';
import {
  loadRecordEnabledPref,
  ReplayStore,
  saveRecordEnabledPref,
  triggerDownloadBytes,
} from './storage';
import { REPLAY_FILE_EXT, type DecodedReplay, type ReplayIndexEntry } from './types';

const PLAYBACK_SPEEDS = [0.5, 1, 2, 4] as const;

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins < 10 ? '0' : ''}${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

function formatDateTime(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTeamLabel(name: string, team: 0 | 1): string {
  if (team === 0 && name === 'BLUE') return t('common.blue');
  if (team === 1 && name === 'RED') return t('common.red');
  return name;
}

function formatResultInfo(entry: ReplayIndexEntry): { text: string; cls: string } {
  switch (entry.result) {
    case 'BLUE_WIN':
      return {
        text: t('replay.results.teamWin', { team: formatTeamLabel(entry.teamNames[0], 0) }),
        cls: 'res-blue',
      };
    case 'RED_WIN':
      return {
        text: t('replay.results.teamWin', { team: formatTeamLabel(entry.teamNames[1], 1) }),
        cls: 'res-red',
      };
    case 'DRAW':
      return { text: t('replay.results.draw'), cls: 'res-draw' };
    case 'ABORTED_RESTART':
      return { text: t('replay.results.abortedRestart'), cls: 'res-restart' };
    case 'ABORTED_EXIT':
    default:
      return { text: t('replay.results.abortedExit'), cls: 'res-exit' };
  }
}

export function createReplayController(
  ctx: ReplayMountContext,
  store = new ReplayStore()
): ReplayController {
  const recorder = new BattleRecorder();
  const player = new BattleReplayPlayer();

  let recordEnabled = loadRecordEnabledPref();
  let historyOpen = false;
  let cachedEntries: ReplayIndexEntry[] = [];
  let visibleEntries: ReplayIndexEntry[] = [];
  const selectedIds = new Set<string>();
  const query: HistoryQueryState = createDefaultHistoryQuery();
  let pendingDeleteIds: string[] | null = null;
  let activeWorldRef: ReplayHostWorld | null = null;
  let speedIndex = 1; // 1x
  let scrubbing = false;

  // -------------------------------------------------------------------------
  // 1. Mount Main Menu bar: [History] on LEFT, [✓ Record Battle] on RIGHT
  // -------------------------------------------------------------------------
  const startBar = document.createElement('div');
  startBar.className = 'replay-start-bar';
  startBar.id = 'replay-start-bar';

  const historyBtn = document.createElement('button');
  historyBtn.type = 'button';
  historyBtn.id = 'btn-replay-history';
  historyBtn.className = 'replay-history-btn';

  const historyBtnText = document.createElement('span');
  const historyCountBadge = document.createElement('span');
  historyCountBadge.className = 'replay-history-count hidden';
  historyBtn.appendChild(historyBtnText);
  historyBtn.appendChild(historyCountBadge);

  const recordLabel = document.createElement('label');
  recordLabel.className = 'replay-record-toggle';
  const recordInput = document.createElement('input');
  recordInput.type = 'checkbox';
  recordInput.id = 'opt-record-battle';
  recordInput.checked = recordEnabled;
  const recordDot = document.createElement('span');
  recordDot.className = 'replay-record-dot';
  const recordText = document.createElement('span');
  recordLabel.appendChild(recordInput);
  recordLabel.appendChild(recordDot);
  recordLabel.appendChild(recordText);

  startBar.appendChild(recordLabel);
  startBar.appendChild(historyBtn);

  // Insert directly below #btn-start-custom (above .start-secondary-buttons)
  const customBtnEl = ctx.startCardEl.querySelector('#btn-start-custom');
  const secondaryButtonsEl = ctx.startCardEl.querySelector('.start-secondary-buttons');
  if (customBtnEl && customBtnEl.parentElement === ctx.startCardEl) {
    customBtnEl.insertAdjacentElement('afterend', startBar);
  } else if (secondaryButtonsEl && secondaryButtonsEl.parentElement === ctx.startCardEl) {
    ctx.startCardEl.insertBefore(startBar, secondaryButtonsEl);
  } else {
    ctx.startCardEl.appendChild(startBar);
  }

  // -------------------------------------------------------------------------
  // 2. Mount Recording REC indicator badge
  // -------------------------------------------------------------------------
  const recBadge = document.createElement('div');
  recBadge.id = 'replay-rec-badge';
  recBadge.className = 'hidden';
  recBadge.textContent = 'REC';
  ctx.appEl.appendChild(recBadge);

  // -------------------------------------------------------------------------
  // 3. Mount History Modal
  // -------------------------------------------------------------------------
  const historyOverlay = document.createElement('div');
  historyOverlay.id = 'replay-history-overlay';
  historyOverlay.className = 'hidden';

  const historyCard = document.createElement('div');
  historyCard.className = 'replay-history-card';

  const historyHeader = document.createElement('div');
  historyHeader.className = 'replay-history-header';

  const headerLeft = document.createElement('div');
  const historyTitleEl = document.createElement('h2');
  const historySummaryEl = document.createElement('div');
  historySummaryEl.className = 'replay-history-summary';
  headerLeft.appendChild(historyTitleEl);
  headerLeft.appendChild(historySummaryEl);

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.id = 'btn-replay-import';
  importBtn.className = 'replay-import-btn';

  const importInput = document.createElement('input');
  importInput.type = 'file';
  importInput.accept = REPLAY_FILE_EXT;
  importInput.multiple = true;
  importInput.className = 'hidden';

  historyHeader.appendChild(headerLeft);
  historyHeader.appendChild(importBtn);
  historyHeader.appendChild(importInput);

  // Filter, Search & Sort Toolbar
  const toolbarEl = document.createElement('div');
  toolbarEl.className = 'replay-toolbar';

  const filterRow = document.createElement('div');
  filterRow.className = 'replay-toolbar-row';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.id = 'replay-search-input';
  searchInput.className = 'replay-search-input';

  interface MultiSelectOption<T extends string> {
    value: T;
    label: string;
  }

  interface MultiSelectWidget<T extends string> {
    wrap: HTMLDivElement;
    isOpen: () => boolean;
    close: () => void;
    render: (allLabel: string, options: readonly MultiSelectOption<T>[], selected: readonly T[]) => void;
  }

  const allDropdowns: MultiSelectWidget<string>[] = [];
  const closeAllDropdowns = (except?: MultiSelectWidget<string>) => {
    for (let i = 0; i < allDropdowns.length; i++) {
      if (allDropdowns[i] !== except) allDropdowns[i].close();
    }
  };

  function createMultiSelectFilter<T extends string>(
    id: string,
    onToggleValue: (value: T, checked: boolean) => void,
    onClearAll: () => void
  ): MultiSelectWidget<T> {
    const wrap = document.createElement('div');
    wrap.className = 'replay-ms-wrap';
    wrap.id = id;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'replay-ms-btn';
    const labelSpan = document.createElement('span');
    const caretSpan = document.createElement('span');
    caretSpan.className = 'replay-ms-caret';
    caretSpan.textContent = '▾';
    btn.appendChild(labelSpan);
    btn.appendChild(caretSpan);

    const menu = document.createElement('div');
    menu.className = 'replay-ms-menu hidden';

    wrap.appendChild(btn);
    wrap.appendChild(menu);

    let open = false;

    const widget: MultiSelectWidget<T> = {
      wrap,
      isOpen: () => open,
      close: () => {
        open = false;
        menu.classList.add('hidden');
      },
      render: (allLabel, options, selected) => {
        const selectedSet = new Set<string>(selected);
        if (selected.length === 0) {
          labelSpan.textContent = allLabel;
          btn.classList.remove('has-selection');
        } else if (selected.length === 1) {
          const found = options.find((o) => o.value === selected[0]);
          labelSpan.textContent = found ? found.label : selected[0];
          btn.classList.add('has-selection');
        } else {
          const first = options.find((o) => o.value === selected[0]);
          const prefix = first ? first.label : selected[0];
          labelSpan.textContent = `${prefix} +${selected.length - 1}`;
          btn.classList.add('has-selection');
        }

        menu.innerHTML = '';
        for (let i = 0; i < options.length; i++) {
          const opt = options[i];
          const item = document.createElement('label');
          item.className = 'replay-ms-item';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = selectedSet.has(opt.value);
          cb.addEventListener('change', () => {
            onToggleValue(opt.value, cb.checked);
          });
          const txt = document.createElement('span');
          txt.textContent = opt.label;
          item.appendChild(cb);
          item.appendChild(txt);
          menu.appendChild(item);
        }

        if (selected.length > 0) {
          const clearItem = document.createElement('button');
          clearItem.type = 'button';
          clearItem.className = 'replay-ms-clear-item';
          clearItem.textContent = t('replay.filterClearThis');
          clearItem.addEventListener('click', (e) => {
            e.stopPropagation();
            onClearAll();
          });
          menu.appendChild(clearItem);
        }
      },
    };

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !open;
      closeAllDropdowns(widget as unknown as MultiSelectWidget<string>);
      open = willOpen;
      menu.classList.toggle('hidden', !open);
    });

    menu.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    allDropdowns.push(widget as unknown as MultiSelectWidget<string>);
    return widget;
  }

  const toggleInArray = <T extends string>(arr: T[], value: T, checked: boolean): T[] => {
    if (checked) {
      return arr.includes(value) ? arr : [...arr, value];
    }
    return arr.filter((v) => v !== value);
  };

  const timeFilterUi = createMultiSelectFilter<HistoryTimeFilter>(
    'replay-filter-time',
    (val, checked) => {
      query.timeFilters = toggleInArray(query.timeFilters, val, checked);
      renderHistoryList();
    },
    () => {
      query.timeFilters = [];
      renderHistoryList();
    }
  );

  const resultFilterUi = createMultiSelectFilter<ReplayResult>(
    'replay-filter-result',
    (val, checked) => {
      query.resultFilters = toggleInArray(query.resultFilters, val, checked);
      renderHistoryList();
    },
    () => {
      query.resultFilters = [];
      renderHistoryList();
    }
  );

  const sizeFilterUi = createMultiSelectFilter<string>(
    'replay-filter-size',
    (val, checked) => {
      query.sizeFilters = toggleInArray(query.sizeFilters, val, checked);
      renderHistoryList();
    },
    () => {
      query.sizeFilters = [];
      renderHistoryList();
    }
  );

  const durationFilterUi = createMultiSelectFilter<HistoryDurationFilter>(
    'replay-filter-duration',
    (val, checked) => {
      query.durationFilters = toggleInArray(query.durationFilters, val, checked);
      renderHistoryList();
    },
    () => {
      query.durationFilters = [];
      renderHistoryList();
    }
  );

  filterRow.appendChild(searchInput);
  filterRow.appendChild(timeFilterUi.wrap);
  filterRow.appendChild(resultFilterUi.wrap);
  filterRow.appendChild(sizeFilterUi.wrap);
  filterRow.appendChild(durationFilterUi.wrap);

  const sortRow = document.createElement('div');
  sortRow.className = 'replay-toolbar-row';

  const sortGroup = document.createElement('div');
  sortGroup.className = 'replay-sort-group';
  const sortLabelEl = document.createElement('span');
  sortLabelEl.className = 'replay-sort-label';
  const sortFieldSelect = document.createElement('select');
  sortFieldSelect.id = 'replay-sort-field';
  sortFieldSelect.className = 'replay-filter-select';
  const sortDirBtn = document.createElement('button');
  sortDirBtn.type = 'button';
  sortDirBtn.id = 'btn-replay-sort-dir';
  sortDirBtn.className = 'replay-sort-dir-btn';
  sortGroup.appendChild(sortLabelEl);
  sortGroup.appendChild(sortFieldSelect);
  sortGroup.appendChild(sortDirBtn);

  const clearFiltersBtn = document.createElement('button');
  clearFiltersBtn.type = 'button';
  clearFiltersBtn.id = 'btn-replay-clear-filters';
  clearFiltersBtn.className = 'replay-clear-btn';

  sortRow.appendChild(sortGroup);
  sortRow.appendChild(clearFiltersBtn);

  toolbarEl.appendChild(filterRow);
  toolbarEl.appendChild(sortRow);

  // Batch selection bar
  const batchBarEl = document.createElement('div');
  batchBarEl.className = 'replay-batch-bar';

  const batchLeft = document.createElement('div');
  const selectAllLabel = document.createElement('label');
  selectAllLabel.className = 'replay-select-all-label';
  const selectAllInput = document.createElement('input');
  selectAllInput.type = 'checkbox';
  selectAllInput.id = 'opt-replay-select-all';
  const selectAllText = document.createElement('span');
  selectAllLabel.appendChild(selectAllInput);
  selectAllLabel.appendChild(selectAllText);
  const selectedCountEl = document.createElement('span');
  selectedCountEl.id = 'replay-selected-count';
  selectedCountEl.className = 'replay-selected-count';
  batchLeft.appendChild(selectAllLabel);
  batchLeft.appendChild(selectedCountEl);

  const batchActions = document.createElement('div');
  batchActions.className = 'replay-batch-actions';
  const batchExportBtn = document.createElement('button');
  batchExportBtn.type = 'button';
  batchExportBtn.id = 'btn-replay-batch-export';
  batchExportBtn.className = 'replay-act-btn replay-act-export';
  const batchDeleteBtn = document.createElement('button');
  batchDeleteBtn.type = 'button';
  batchDeleteBtn.id = 'btn-replay-batch-delete';
  batchDeleteBtn.className = 'replay-act-btn replay-act-delete';
  batchActions.appendChild(batchExportBtn);
  batchActions.appendChild(batchDeleteBtn);

  batchBarEl.appendChild(batchLeft);
  batchBarEl.appendChild(batchActions);

  const historyListEl = document.createElement('div');
  historyListEl.id = 'replay-history-list';
  historyListEl.className = 'replay-history-list';

  const historyFooter = document.createElement('div');
  historyFooter.className = 'replay-history-footer';
  const localNoteEl = document.createElement('span');
  localNoteEl.className = 'replay-local-note';
  const closeHistoryBtn = document.createElement('button');
  closeHistoryBtn.type = 'button';
  closeHistoryBtn.id = 'btn-replay-history-close';
  closeHistoryBtn.className = 'primary-btn';
  historyFooter.appendChild(localNoteEl);
  historyFooter.appendChild(closeHistoryBtn);

  historyCard.appendChild(historyHeader);
  historyCard.appendChild(toolbarEl);
  historyCard.appendChild(batchBarEl);
  historyCard.appendChild(historyListEl);
  historyCard.appendChild(historyFooter);
  historyOverlay.appendChild(historyCard);
  ctx.appEl.appendChild(historyOverlay);

  // Delete Confirmation Overlay
  const confirmOverlay = document.createElement('div');
  confirmOverlay.id = 'replay-confirm-overlay';
  confirmOverlay.className = 'hidden';

  const confirmCard = document.createElement('div');
  confirmCard.className = 'replay-confirm-card';
  const confirmTitleEl = document.createElement('div');
  confirmTitleEl.className = 'replay-confirm-title';
  const confirmMsgEl = document.createElement('div');
  confirmMsgEl.className = 'replay-confirm-msg';
  const confirmActions = document.createElement('div');
  confirmActions.className = 'replay-confirm-actions';
  const confirmCancelBtn = document.createElement('button');
  confirmCancelBtn.type = 'button';
  confirmCancelBtn.id = 'btn-replay-confirm-cancel';
  confirmCancelBtn.className = 'replay-confirm-cancel';
  const confirmOkBtn = document.createElement('button');
  confirmOkBtn.type = 'button';
  confirmOkBtn.id = 'btn-replay-confirm-ok';
  confirmOkBtn.className = 'replay-confirm-danger';
  confirmActions.appendChild(confirmCancelBtn);
  confirmActions.appendChild(confirmOkBtn);
  confirmCard.appendChild(confirmTitleEl);
  confirmCard.appendChild(confirmMsgEl);
  confirmCard.appendChild(confirmActions);
  confirmOverlay.appendChild(confirmCard);
  ctx.appEl.appendChild(confirmOverlay);

  // -------------------------------------------------------------------------
  // 4. Mount In-Replay Progress Bar (positioned ABOVE #top-bar)
  // -------------------------------------------------------------------------
  const replayBar = document.createElement('div');
  replayBar.id = 'replay-bar';
  replayBar.className = 'hidden';

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.id = 'btn-replay-play';
  playBtn.className = 'replay-play-btn';
  playBtn.textContent = '⏸';

  const curTimeEl = document.createElement('span');
  curTimeEl.id = 'replay-cur-time';
  curTimeEl.className = 'replay-time-label';
  curTimeEl.textContent = '00:00';

  const trackWrap = document.createElement('div');
  trackWrap.id = 'replay-track-wrap';
  trackWrap.className = 'replay-track-wrap';

  const trackBg = document.createElement('div');
  trackBg.className = 'replay-track-bg';

  const trackFill = document.createElement('div');
  trackFill.id = 'replay-track-fill';
  trackFill.className = 'replay-track-fill';

  const deathMarkersEl = document.createElement('div');
  deathMarkersEl.id = 'replay-death-markers';
  deathMarkersEl.className = 'replay-death-markers';

  const trackThumb = document.createElement('div');
  trackThumb.id = 'replay-track-thumb';
  trackThumb.className = 'replay-track-thumb';

  trackBg.appendChild(trackFill);
  trackBg.appendChild(deathMarkersEl);
  trackBg.appendChild(trackThumb);
  trackWrap.appendChild(trackBg);

  const totalTimeEl = document.createElement('span');
  totalTimeEl.id = 'replay-total-time';
  totalTimeEl.className = 'replay-time-label';
  totalTimeEl.textContent = '00:00';

  const speedBtn = document.createElement('button');
  speedBtn.type = 'button';
  speedBtn.id = 'btn-replay-speed';
  speedBtn.className = 'replay-speed-btn';
  speedBtn.textContent = '1×';

  const statePill = document.createElement('span');
  statePill.id = 'replay-state-pill';
  statePill.className = 'replay-state-pill';

  replayBar.appendChild(playBtn);
  replayBar.appendChild(curTimeEl);
  replayBar.appendChild(trackWrap);
  replayBar.appendChild(totalTimeEl);
  replayBar.appendChild(speedBtn);
  replayBar.appendChild(statePill);
  ctx.appEl.appendChild(replayBar);

  // -------------------------------------------------------------------------
  // Helpers & UI updates
  // -------------------------------------------------------------------------

  const syncRecordCheckboxUi = () => {
    recordInput.checked = recordEnabled;
    recordLabel.classList.toggle('is-checked', recordEnabled);
  };

  const updateHistoryBadge = () => {
    if (cachedEntries.length > 0) {
      historyCountBadge.textContent = String(cachedEntries.length);
      historyCountBadge.classList.remove('hidden');
    } else {
      historyCountBadge.classList.add('hidden');
    }
  };

  const renderReplayBar = () => {
    const rep = player.getReplay();
    if (!rep) return;

    const dur = Math.max(0.001, player.getDurationSec());
    const cur = player.getCurrentTimeSec();
    const pct = Math.min(100, Math.max(0, (cur / dur) * 100));

    curTimeEl.textContent = formatClock(cur);
    totalTimeEl.textContent = formatClock(player.getDurationSec());
    trackFill.style.width = `${pct}%`;
    trackThumb.style.left = `${pct}%`;

    const isPaused = player.isPaused();
    const atEnd = player.isAtEnd();
    playBtn.textContent = isPaused ? '▶' : '⏸';
    speedBtn.textContent = `${player.getPlaybackSpeed()}×`;
    statePill.classList.toggle('is-ended', atEnd);
    statePill.textContent = atEnd
      ? t('replay.barEnded')
      : isPaused
      ? t('replay.barPaused')
      : t('replay.barPlaying');
  };

  const focusAircraft = (world: ReplayHostWorld, aircraftId: number): boolean => {
    if (aircraftId < 0 || aircraftId >= world.aircraft.length) return false;
    const ac = world.aircraft[aircraftId];
    if (!ac) return false;
    world.spectateTeam = ac.team;
    world.spectateId = ac.id;
    return true;
  };

  const renderDeathMarkers = (rep: DecodedReplay) => {
    deathMarkersEl.innerHTML = '';
    const durMs = Math.max(1, rep.header.durationMs);
    for (let i = 0; i < rep.deathMarkers.length; i++) {
      const dm = rep.deathMarkers[i];
      const pct = Math.min(100, Math.max(0, (dm.tMs / durMs) * 100));
      const pip = document.createElement('div');
      pip.className = dm.team === 0 ? 'replay-death-pip team-blue' : 'replay-death-pip team-red';
      pip.style.left = `${pct}%`;
      const hintLine =
        dm.killerId >= 0
          ? t('replay.deathMarkerHintWithKiller')
          : t('replay.deathMarkerHintVictimOnly');
      pip.title = `${formatClock(dm.timeSec)} · ${dm.killerName} → ${dm.victimName} [${dm.weapon}]\n${hintLine}`;
      pip.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!activeWorldRef) return;

        let targetTimeSec = dm.timeSec;
        let switchedSubject = false;

        if (e.shiftKey) {
          // Shift+Click: switch to victim's view 10 seconds before death
          targetTimeSec = Math.max(0, dm.timeSec - 10);
          switchedSubject = focusAircraft(activeWorldRef, dm.victimId);
        } else if (e.ctrlKey) {
          // Ctrl+Click: switch to attacker's view 10 seconds before death
          targetTimeSec = Math.max(0, dm.timeSec - 10);
          switchedSubject = focusAircraft(activeWorldRef, dm.killerId);
        }

        const seeked = player.seek(activeWorldRef, targetTimeSec);
        if (seeked) ctx.onSeekClearedTrails();
        if (switchedSubject) ctx.onCameraSubjectSwitched?.();
        renderReplayBar();
      });
      deathMarkersEl.appendChild(pip);
    }
  };

  const startReplayFromDecoded = (rep: DecodedReplay) => {
    setHistoryOpen(false);
    speedIndex = 1;
    ctx.onEnterReplay((world) => {
      activeWorldRef = world;
      player.load(rep, world);
      player.setPlaybackSpeed(PLAYBACK_SPEEDS[speedIndex]);
      ctx.appEl.classList.add('replay-active');
      replayBar.classList.remove('hidden');
      renderDeathMarkers(rep);
      renderReplayBar();
      ctx.onPauseChanged(false);
    });
  };

  const populateSelectOptions = (
    select: HTMLSelectElement,
    options: readonly { value: string; label: string }[],
    selectedValue: string
  ) => {
    select.innerHTML = '';
    for (let i = 0; i < options.length; i++) {
      const opt = document.createElement('option');
      opt.value = options[i].value;
      opt.textContent = options[i].label;
      select.appendChild(opt);
    }
    const exists = options.some((o) => o.value === selectedValue);
    select.value = exists ? selectedValue : options[0]?.value ?? '';
  };

  const syncToolbarLabels = () => {
    searchInput.placeholder = t('replay.searchPlaceholder');
    if (searchInput.value !== query.search) {
      searchInput.value = query.search;
    }

    timeFilterUi.render(
      t('replay.filterTimeAll'),
      [
        { value: 'LAST_1H', label: t('replay.filterTime1h') },
        { value: 'TODAY', label: t('replay.filterTimeToday') },
        { value: 'LAST_7D', label: t('replay.filterTime7d') },
        { value: 'LAST_30D', label: t('replay.filterTime30d') },
      ],
      query.timeFilters
    );

    resultFilterUi.render(
      t('replay.filterResultAll'),
      [
        { value: 'BLUE_WIN', label: t('replay.filterResultBlue') },
        { value: 'RED_WIN', label: t('replay.filterResultRed') },
        { value: 'DRAW', label: t('replay.results.draw') },
        { value: 'ABORTED_RESTART', label: t('replay.results.abortedRestart') },
        { value: 'ABORTED_EXIT', label: t('replay.results.abortedExit') },
      ],
      query.resultFilters
    );

    const distinctSizes = collectDistinctTeamSizes(cachedEntries);
    query.sizeFilters = query.sizeFilters.filter((sz) => distinctSizes.includes(sz));
    sizeFilterUi.render(
      t('replay.filterSizeAll'),
      distinctSizes.map((sz) => ({ value: sz, label: sz })),
      query.sizeFilters
    );

    durationFilterUi.render(
      t('replay.filterDurationAll'),
      [
        { value: 'UNDER_1M', label: t('replay.filterDurUnder1m') },
        { value: '1M_3M', label: t('replay.filterDur1m3m') },
        { value: '3M_5M', label: t('replay.filterDur3m5m') },
        { value: '5M_10M', label: t('replay.filterDur5m10m') },
        { value: 'OVER_10M', label: t('replay.filterDurOver10m') },
      ],
      query.durationFilters
    );

    sortLabelEl.textContent = t('replay.sortLabel');
    populateSelectOptions(
      sortFieldSelect,
      [
        { value: 'startedAt', label: t('replay.sortStartedAt') },
        { value: 'result', label: t('replay.sortResult') },
        { value: 'players', label: t('replay.sortPlayers') },
        { value: 'duration', label: t('replay.sortDuration') },
      ],
      query.sortField
    );

    sortDirBtn.textContent =
      query.sortDir === 'desc' ? t('replay.sortDirDesc') : t('replay.sortDirAsc');
    clearFiltersBtn.textContent = t('replay.btnClearFilters');
    clearFiltersBtn.disabled = isHistoryQueryDefault(query);

    selectAllText.textContent = t('replay.selectAll');
    confirmTitleEl.textContent = t('replay.confirmDeleteTitle');
    confirmCancelBtn.textContent = t('replay.btnCancel');
    confirmOkBtn.textContent = t('replay.btnConfirmDelete');
  };

  const syncBatchBarUi = () => {
    const visibleSelectedCount = visibleEntries.filter((e) => selectedIds.has(e.id)).length;
    const totalSelectedCount = selectedIds.size;

    selectAllInput.disabled = visibleEntries.length === 0;
    selectAllInput.checked =
      visibleEntries.length > 0 && visibleSelectedCount === visibleEntries.length;
    selectAllInput.indeterminate =
      visibleSelectedCount > 0 && visibleSelectedCount < visibleEntries.length;

    selectedCountEl.textContent =
      totalSelectedCount > 0 ? t('replay.selectedCount', { n: totalSelectedCount }) : '';
    batchExportBtn.textContent =
      totalSelectedCount > 0
        ? `${t('replay.btnBatchExport')} (${totalSelectedCount})`
        : t('replay.btnBatchExport');
    batchDeleteBtn.textContent =
      totalSelectedCount > 0
        ? `${t('replay.btnBatchDelete')} (${totalSelectedCount})`
        : t('replay.btnBatchDelete');
    batchExportBtn.disabled = totalSelectedCount === 0;
    batchDeleteBtn.disabled = totalSelectedCount === 0;
  };

  const closeConfirmDialog = () => {
    pendingDeleteIds = null;
    confirmOverlay.classList.add('hidden');
  };

  const openConfirmDelete = (ids: string[], singleEntry?: ReplayIndexEntry) => {
    if (ids.length === 0) return;
    pendingDeleteIds = [...ids];
    confirmTitleEl.textContent = t('replay.confirmDeleteTitle');
    confirmCancelBtn.textContent = t('replay.btnCancel');
    confirmOkBtn.textContent = t('replay.btnConfirmDelete');
    if (ids.length === 1 && singleEntry) {
      const blueLabel = formatTeamLabel(singleEntry.teamNames[0], 0);
      const redLabel = formatTeamLabel(singleEntry.teamNames[1], 1);
      const res = formatResultInfo(singleEntry);
      confirmMsgEl.textContent = t('replay.confirmDeleteSingle', {
        time: formatDateTime(singleEntry.startedAtMs),
        teams: `${blueLabel} ${singleEntry.teamSizes[0]}v${singleEntry.teamSizes[1]} ${redLabel}`,
        result: res.text,
      });
    } else {
      confirmMsgEl.textContent = t('replay.confirmDeleteBatch', { count: ids.length });
    }
    confirmOverlay.classList.remove('hidden');
  };

  const renderHistoryList = () => {
    // Prune any stale selection IDs that no longer exist
    const existingSet = new Set(cachedEntries.map((e) => e.id));
    for (const id of [...selectedIds]) {
      if (!existingSet.has(id)) selectedIds.delete(id);
    }

    syncToolbarLabels();

    visibleEntries = filterAndSortHistory(
      cachedEntries,
      query,
      Date.now(),
      (name, team) => formatTeamLabel(name, team)
    );

    const totalBytes = cachedEntries.reduce((acc, e) => acc + e.byteSize, 0);
    const filteredActive = visibleEntries.length !== cachedEntries.length;
    historySummaryEl.textContent = filteredActive
      ? t('replay.historySummaryFiltered', {
          shown: visibleEntries.length,
          count: cachedEntries.length,
          size: formatByteSize(totalBytes),
        })
      : t('replay.historySummary', {
          count: cachedEntries.length,
          size: formatByteSize(totalBytes),
        });

    syncBatchBarUi();

    historyListEl.innerHTML = '';
    if (cachedEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'replay-history-empty';
      const msg = document.createElement('div');
      msg.textContent = t('replay.historyEmpty');
      const sub = document.createElement('div');
      sub.className = 'replay-history-empty-sub';
      sub.textContent = t('replay.historyEmptySub');
      empty.appendChild(msg);
      empty.appendChild(sub);
      historyListEl.appendChild(empty);
      return;
    }

    if (visibleEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'replay-history-empty';
      const msg = document.createElement('div');
      msg.textContent = t('replay.historyNoMatch');
      const sub = document.createElement('div');
      sub.className = 'replay-history-empty-sub';
      sub.textContent = t('replay.historyNoMatchSub');
      empty.appendChild(msg);
      empty.appendChild(sub);
      historyListEl.appendChild(empty);
      return;
    }

    for (let i = 0; i < visibleEntries.length; i++) {
      const entry = visibleEntries[i];
      const isSelected = selectedIds.has(entry.id);

      const row = document.createElement('div');
      row.className = isSelected ? 'replay-row is-selected' : 'replay-row';
      row.dataset.replayId = entry.id;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'replay-row-checkbox';
      cb.checked = isSelected;
      cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(entry.id);
        else selectedIds.delete(entry.id);
        row.classList.toggle('is-selected', cb.checked);
        syncBatchBarUi();
      });

      const info = document.createElement('div');
      info.className = 'replay-row-info';

      const top = document.createElement('div');
      top.className = 'replay-row-top';

      const timeEl = document.createElement('span');
      timeEl.className = 'replay-row-time';
      timeEl.textContent = formatDateTime(entry.startedAtMs);

      const res = formatResultInfo(entry);
      const badge = document.createElement('span');
      badge.className = `replay-result-badge ${res.cls}`;
      badge.textContent = res.text;

      top.appendChild(timeEl);
      top.appendChild(badge);

      const meta = document.createElement('div');
      meta.className = 'replay-row-meta';
      const blueLabel = formatTeamLabel(entry.teamNames[0], 0);
      const redLabel = formatTeamLabel(entry.teamNames[1], 1);
      const specSuffix = entry.spectatorMode ? ` · ${t('replay.tagSpectator')}` : '';
      meta.textContent = `${blueLabel} ${entry.teamSizes[0]}v${entry.teamSizes[1]} ${redLabel} · ${t(
        'replay.durationLabel',
        { time: formatClock(entry.durationMs / 1000) }
      )} · ${formatByteSize(entry.byteSize)}${specSuffix}`;

      info.appendChild(top);
      info.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'replay-row-actions';

      const btnPlay = document.createElement('button');
      btnPlay.type = 'button';
      btnPlay.className = 'replay-act-btn replay-act-play';
      btnPlay.textContent = t('replay.btnReplay');
      btnPlay.addEventListener('click', async () => {
        try {
          const decoded = await store.loadReplay(entry.id);
          if (decoded) {
            startReplayFromDecoded(decoded);
          }
        } catch (err) {
          console.error('Failed to load replay:', err);
        }
      });

      const btnExport = document.createElement('button');
      btnExport.type = 'button';
      btnExport.className = 'replay-act-btn replay-act-export';
      btnExport.textContent = t('replay.btnExport');
      btnExport.addEventListener('click', async () => {
        const raw = await store.loadRawBytes(entry.id);
        if (raw) {
          triggerDownloadBytes(raw, entry.fileName);
        }
      });

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'replay-act-btn replay-act-delete';
      btnDel.textContent = t('replay.btnDelete');
      btnDel.addEventListener('click', () => {
        openConfirmDelete([entry.id], entry);
      });

      actions.appendChild(btnPlay);
      actions.appendChild(btnExport);
      actions.appendChild(btnDel);

      row.appendChild(cb);
      row.appendChild(info);
      row.appendChild(actions);
      historyListEl.appendChild(row);
    }
  };

  const refreshHistoryList = async (): Promise<void> => {
    try {
      cachedEntries = await store.list();
    } catch {
      cachedEntries = [];
    }
    updateHistoryBadge();
    if (historyOpen) {
      renderHistoryList();
    }
  };

  const setHistoryOpen = (open: boolean): void => {
    if (!open && pendingDeleteIds !== null) {
      // Pressing ESC while delete confirmation popup is open closes the confirmation first
      closeConfirmDialog();
      return;
    }
    if (!open && allDropdowns.some((d) => d.isOpen())) {
      closeAllDropdowns();
      return;
    }
    historyOpen = open;
    historyOverlay.classList.toggle('hidden', !open);
    if (!open) {
      closeAllDropdowns();
      closeConfirmDialog();
    } else {
      void refreshHistoryList().then(() => renderHistoryList());
    }
  };

  const refreshLanguage = (): void => {
    historyBtnText.textContent = t('replay.btnHistory');
    recordText.textContent = t('replay.chkRecord');
    historyTitleEl.textContent = t('replay.historyTitle');
    localNoteEl.textContent = t('replay.localStorageNote');
    importBtn.textContent = t('replay.btnImport');
    closeHistoryBtn.textContent = t('replay.btnClose');
    syncToolbarLabels();
    if (historyOpen) renderHistoryList();
    if (player.isLoaded()) {
      const rep = player.getReplay();
      if (rep) renderDeathMarkers(rep);
      renderReplayBar();
    }
  };

  // -------------------------------------------------------------------------
  // Event Listeners
  // -------------------------------------------------------------------------

  recordInput.addEventListener('change', () => {
    recordEnabled = recordInput.checked;
    saveRecordEnabledPref(recordEnabled);
    syncRecordCheckboxUi();
  });

  historyBtn.addEventListener('click', () => setHistoryOpen(true));
  closeHistoryBtn.addEventListener('click', () => {
    closeConfirmDialog();
    setHistoryOpen(false);
  });
  historyOverlay.addEventListener('click', (e) => {
    if (e.target === historyOverlay) {
      closeConfirmDialog();
      setHistoryOpen(false);
    }
  });

  historyCard.addEventListener('click', () => {
    closeAllDropdowns();
  });

  // Search, filter & sort listeners
  searchInput.addEventListener('input', () => {
    query.search = searchInput.value;
    renderHistoryList();
  });
  sortFieldSelect.addEventListener('change', () => {
    query.sortField = sortFieldSelect.value as HistorySortField;
    renderHistoryList();
  });
  sortDirBtn.addEventListener('click', () => {
    query.sortDir = query.sortDir === 'desc' ? 'asc' : 'desc';
    renderHistoryList();
  });
  clearFiltersBtn.addEventListener('click', () => {
    closeAllDropdowns();
    Object.assign(query, createDefaultHistoryQuery());
    renderHistoryList();
  });

  // Multi-select batch listeners
  selectAllInput.addEventListener('change', () => {
    if (selectAllInput.checked) {
      for (let i = 0; i < visibleEntries.length; i++) {
        selectedIds.add(visibleEntries[i].id);
      }
    } else {
      for (let i = 0; i < visibleEntries.length; i++) {
        selectedIds.delete(visibleEntries[i].id);
      }
    }
    renderHistoryList();
  });

  batchExportBtn.addEventListener('click', async () => {
    const selectedEntries = cachedEntries.filter((e) => selectedIds.has(e.id));
    if (selectedEntries.length === 0) return;

    if (selectedEntries.length === 1) {
      const single = selectedEntries[0];
      const raw = await store.loadRawBytes(single.id);
      if (raw) triggerDownloadBytes(raw, single.fileName);
      return;
    }

    const zipFiles: { name: string; data: Uint8Array; mtimeMs: number }[] = [];
    for (let i = 0; i < selectedEntries.length; i++) {
      const entry = selectedEntries[i];
      const raw = await store.loadRawBytes(entry.id);
      if (raw) {
        zipFiles.push({ name: entry.fileName, data: raw, mtimeMs: entry.startedAtMs });
      }
    }
    if (zipFiles.length === 0) return;
    if (zipFiles.length === 1) {
      triggerDownloadBytes(zipFiles[0].data, zipFiles[0].name);
      return;
    }

    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(
      d.getHours()
    )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const zipBytes = buildStoreZip(zipFiles);
    triggerDownloadBytes(zipBytes, `battles_${stamp}_${zipFiles.length}files.zip`);
  });

  batchDeleteBtn.addEventListener('click', () => {
    const ids = cachedEntries.filter((e) => selectedIds.has(e.id)).map((e) => e.id);
    if (ids.length === 0) return;
    const singleEntry =
      ids.length === 1 ? cachedEntries.find((e) => e.id === ids[0]) : undefined;
    openConfirmDelete(ids, singleEntry);
  });

  // Delete confirmation modal listeners
  confirmCancelBtn.addEventListener('click', () => closeConfirmDialog());
  confirmOverlay.addEventListener('click', (e) => {
    if (e.target === confirmOverlay) closeConfirmDialog();
  });
  confirmOkBtn.addEventListener('click', async () => {
    const ids = pendingDeleteIds;
    closeConfirmDialog();
    if (!ids || ids.length === 0) return;
    for (let i = 0; i < ids.length; i++) {
      await store.remove(ids[i]);
      selectedIds.delete(ids[i]);
    }
    await refreshHistoryList();
  });

  importBtn.addEventListener('click', () => {
    importInput.value = '';
    importInput.click();
  });
  importInput.addEventListener('change', async () => {
    const files = importInput.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        await store.importReplayBytes(buf, file.name);
      } catch (err) {
        console.error('Failed to import replay file:', err);
      }
    }
    await refreshHistoryList();
  });

  // Replay bar interactions
  const seekFromClientX = (clientX: number) => {
    if (!activeWorldRef || !player.isLoaded()) return;
    const rect = trackBg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const targetSec = ratio * player.getDurationSec();
    const seeked = player.seek(activeWorldRef, targetSec);
    if (seeked) ctx.onSeekClearedTrails();
    renderReplayBar();
  };

  trackWrap.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    scrubbing = true;
    trackWrap.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  });

  trackWrap.addEventListener('pointermove', (e) => {
    if (!scrubbing) return;
    e.stopPropagation();
    seekFromClientX(e.clientX);
  });

  const endScrub = (e: PointerEvent) => {
    if (!scrubbing) return;
    scrubbing = false;
    try {
      trackWrap.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };
  trackWrap.addEventListener('pointerup', endScrub);
  trackWrap.addEventListener('pointercancel', endScrub);

  const toggleReplayPause = (): boolean => {
    if (!player.isLoaded()) return false;
    if (player.isPaused()) {
      if (player.isAtEnd() && activeWorldRef) {
        const seeked = player.seek(activeWorldRef, 0);
        if (seeked) ctx.onSeekClearedTrails();
      }
      player.setPaused(false);
    } else {
      player.setPaused(true);
    }
    renderReplayBar();
    ctx.onPauseChanged(player.isPaused());
    return player.isPaused();
  };

  playBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    playBtn.blur();
    toggleReplayPause();
  });

  speedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    speedBtn.blur();
    speedIndex = (speedIndex + 1) % PLAYBACK_SPEEDS.length;
    player.setPlaybackSpeed(PLAYBACK_SPEEDS[speedIndex]);
    renderReplayBar();
  });

  // Initial state sync
  syncRecordCheckboxUi();
  refreshLanguage();
  void refreshHistoryList();

  return {
    isRecordingEnabled: () => recordEnabled,
    isRecording: () => recorder.isActive(),
    isReplaying: () => player.isLoaded(),
    isReplayPaused: () => player.isPaused(),
    isHistoryOpen: () => historyOpen,
    setHistoryOpen,
    refreshLanguage,

    onMatchStart: (world) => {
      if (!recordEnabled) {
        recorder.cancel();
        recBadge.classList.add('hidden');
        return;
      }
      recorder.start(world, Date.now());
      recBadge.classList.remove('hidden');
    },
    onSimTick: (world) => {
      recorder.onSimTick(world);
    },
    onAircraftRespawn: (world, ac) => {
      recorder.onAircraftRespawn(world, ac);
    },
    onAircraftDamaged: (world, victim, shooterId, weaponName, airframeDmg, engineDmg, killed, pos) => {
      recorder.onAircraftDamaged(
        world,
        victim,
        shooterId,
        weaponName,
        airframeDmg,
        engineDmg,
        killed,
        pos
      );
    },
    onAirfieldStopped: (world, ac) => {
      recorder.onAirfieldStopped(world, ac);
    },
    onMissileFired: (world, msl, shooter) => {
      recorder.onMissileFired(world, msl, shooter);
    },
    onMissileEnded: (world, msl, pos, exploded, scale, isKill) => {
      recorder.onMissileEnded(world, msl, pos, exploded, scale, isKill);
    },
    onExplosion: (world, pos, scale, isKill) => {
      recorder.onExplosion(world, pos, scale, isKill);
    },
    onChaffDispensed: (world, ac) => {
      recorder.onChaffDispensed(world, ac);
    },
    onMissileIntercepted: (world, shooter, victimTeam) => {
      recorder.onMissileIntercepted(world, shooter, victimTeam);
    },
    finalizeRecording: async (world, result: ReplayResult) => {
      recBadge.classList.add('hidden');
      if (!recorder.isActive()) return;
      const decoded = recorder.finalize(world, result);
      if (!decoded) return;
      try {
        await store.saveReplay(decoded);
        await refreshHistoryList();
      } catch (err) {
        console.error('Failed to save battle replay:', err);
      }
    },

    stepReplay: (world: ReplayHostWorld, dt: number, audioHooks?: ReplayAudioHooks) => {
      activeWorldRef = world;
      const res = player.step(world, dt, audioHooks);
      if (res.advanced || res.endedNow) {
        renderReplayBar();
      }
      if (res.endedNow) {
        ctx.onPauseChanged(true);
      }
      return res;
    },
    toggleReplayPause,
    setReplayPaused: (paused: boolean) => {
      if (!player.isLoaded()) return;
      player.setPaused(paused);
      renderReplayBar();
      ctx.onPauseChanged(paused);
    },
    seekReplayBy: (deltaSec: number) => {
      if (!player.isLoaded() || !activeWorldRef) return;
      const seeked = player.seek(activeWorldRef, player.getCurrentTimeSec() + deltaSec);
      if (seeked) ctx.onSeekClearedTrails();
      renderReplayBar();
    },
    restartReplay: () => {
      if (!player.isLoaded() || !activeWorldRef) return;
      const seeked = player.seek(activeWorldRef, 0);
      if (seeked) ctx.onSeekClearedTrails();
      player.setPaused(false);
      renderReplayBar();
      ctx.onPauseChanged(false);
    },
    stopReplay: () => {
      player.unload();
      activeWorldRef = null;
      scrubbing = false;
      ctx.appEl.classList.remove('replay-active');
      replayBar.classList.add('hidden');
    },
  };
}
