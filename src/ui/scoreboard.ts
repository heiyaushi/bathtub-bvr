import type { Aircraft, AIStrategy, Team } from '../core/types';
import { getStrategyBadgeLabel, t } from '../i18n';
import { getActiveAiStrategies } from '../mods/registry';

const STRATEGY_BADGE_CLS: Record<string, string> = {
  MAX: 'sb-ai-max',
  DS41F1214: 'sb-ai-ds41',
  DS41F1214_V3: 'sb-ai-ds41',
  GEMINI_NEON: 'sb-ai-neon',
  GEMINI_NEON_F2: 'sb-ai-neon-f2',
  BVR_SNIPER: 'sb-ai-sniper',
  MISSILE_INTERCEPTOR: 'sb-ai-interceptor',
  DEFENSIVE_NOTCHER: 'sb-ai-notcher',
  DECK_HUGGER: 'sb-ai-deck',
  FLANKER: 'sb-ai-flanker',
  RTB_OPPORTUNIST: 'sb-ai-rtb',
  TARGET_DRONE: 'sb-ai-drone',
};

export class ScoreboardUI {
  private overlay = document.getElementById('scoreboard-overlay')!;
  private titleEl = document.getElementById('match-result-title')!;
  private subEl = document.getElementById('match-result-sub')!;
  private blueNameEl = document.getElementById('sb-blue-name')!;
  private redNameEl = document.getElementById('sb-red-name')!;
  private blueScoreEl = document.getElementById('sb-blue-score')!;
  private redScoreEl = document.getElementById('sb-red-score')!;
  private blueCountEl = document.getElementById('sb-blue-count')!;
  private redCountEl = document.getElementById('sb-red-count')!;
  private blueBody = document.getElementById('sb-blue-body')!;
  private redBody = document.getElementById('sb-red-body')!;
  private endActions = document.getElementById('end-match-actions')!;
  private endBlueScoreEl = document.getElementById('end-blue-score')!;
  private endRedScoreEl = document.getElementById('end-red-score')!;
  private mvpLine = document.getElementById('end-mvp-line')!;
  private playAgainBtn = document.getElementById('btn-play-again')!;
  private endMainMenuBtn = document.getElementById('btn-end-main-menu')!;

  private lastRenderTime = 0;

  constructor(onPlayAgain: () => void, onMainMenu: () => void) {
    this.playAgainBtn.addEventListener('click', onPlayAgain);
    this.endMainMenuBtn.addEventListener('click', onMainMenu);
  }

  public refreshLanguage(): void {
    this.lastRenderTime = 0;
  }

  public setVisible(
    visible: boolean,
    winner: Team | null,
    aircraft: Aircraft[],
    simTime: number,
    playerAiControl = false,
    teamNames: readonly [string, string] = ['BLUE', 'RED'],
    spectatorMode = false
  ): void {
    if (!visible) {
      this.overlay.classList.add('hidden');
      return;
    }

    this.overlay.classList.remove('hidden');

    // Throttle DOM table rebuilds while holding Tab (5 Hz is plenty)
    const now = performance.now();
    if (winner === null && now - this.lastRenderTime < 200) return;
    this.lastRenderTime = now;

    const blue = aircraft.filter((a) => a.team === 0).sort((a, b) => b.score - a.score || b.kills - a.kills);
    const red = aircraft.filter((a) => a.team === 1).sort((a, b) => b.score - a.score || b.kills - a.kills);

    const blueAlive = blue.filter((a) => a.lifeState === 'ALIVE').length;
    const redAlive = red.filter((a) => a.lifeState === 'ALIVE').length;
    const blueTotalScore = blue.reduce((sum, a) => sum + a.score, 0);
    const redTotalScore = red.reduce((sum, a) => sum + a.score, 0);

    const blueLabel = teamNames[0] === 'BLUE' ? t('common.blueTeam') : teamNames[0];
    const redLabel = teamNames[1] === 'RED' ? t('common.redTeam') : teamNames[1];
    this.blueNameEl.textContent = blueLabel;
    this.redNameEl.textContent = redLabel;
    this.blueScoreEl.textContent = t('scoreboard.teamScore', { score: blueTotalScore });
    this.redScoreEl.textContent = t('scoreboard.teamScore', { score: redTotalScore });
    this.blueCountEl.textContent = `${blueAlive}/${blue.length}`;
    this.redCountEl.textContent = `${redAlive}/${red.length}`;

    this.blueBody.innerHTML = blue.map((ac) => renderRow(ac, playerAiControl)).join('');
    this.redBody.innerHTML = red.map((ac) => renderRow(ac, playerAiControl)).join('');

    if (winner !== null) {
      if (spectatorMode) {
        this.titleEl.textContent = t('scoreboard.specWin', { team: teamNames[winner] });
        this.titleEl.style.color = winner === 0 ? '#3333ff' : '#ff3333';
      } else {
        this.titleEl.textContent =
          winner === 0
            ? t('scoreboard.victory', { team: teamNames[0] })
            : t('scoreboard.defeat', { team: teamNames[0] });
        this.titleEl.style.color = winner === 0 ? '#059669' : '#ff3333';
      }
      const mins = Math.floor(simTime / 60);
      const secs = Math.floor(simTime % 60);
      this.subEl.textContent = t('scoreboard.endSub', { mins, secs });

      this.endBlueScoreEl.textContent = t('scoreboard.endTeamScore', {
        team: blueLabel,
        score: blueTotalScore,
      });
      this.endRedScoreEl.textContent = t('scoreboard.endTeamScore', {
        team: redLabel,
        score: redTotalScore,
      });

      const mvp = [...aircraft].sort((a, b) => b.score - a.score)[0];
      const mvpStrat = mvp.isPlayer && !playerAiControl ? t('common.player') : getStrategyBadgeLabel(mvp.strategy);
      this.mvpLine.textContent = t('scoreboard.mvp', {
        callsign: mvp.callsign,
        tail: mvp.tailNumber,
        strategy: mvpStrat,
        team: teamNames[mvp.team],
        kills: mvp.kills,
        evades: mvp.missilesEvaded,
        score: mvp.score,
      });
      this.endActions.classList.remove('hidden');
    } else {
      this.titleEl.textContent = spectatorMode ? t('scoreboard.spectatorTitle') : t('scoreboard.title');
      this.titleEl.style.color = '#0f172a';
      this.subEl.textContent = t('scoreboard.rules');
      this.endActions.classList.add('hidden');
    }
  }
}

function renderRow(ac: Aircraft, playerAiControl: boolean): string {
  const cls = [ac.isPlayer ? 'is-player' : '', ac.lifeState !== 'ALIVE' ? 'is-dead' : '']
    .filter(Boolean)
    .join(' ');
  const status =
    ac.lifeState !== 'ALIVE'
      ? t('scoreboard.statusKia')
      : ac.rtbState === 'REARMING'
      ? t('scoreboard.statusRearm')
      : ac.rtbState !== 'NONE'
      ? t('scoreboard.statusRtb')
      : t('scoreboard.statusMissiles', { n: ac.missilesLeft + ac.irs1mLeft });

  const modStrat = getActiveAiStrategies().get(ac.strategy);
  const badgeCls = modStrat?.badgeClass ?? STRATEGY_BADGE_CLS[ac.strategy] ?? 'sb-ai-neon';
  const label = getStrategyBadgeLabel(ac.strategy);
  const stratHtml = ac.isPlayer
    ? playerAiControl
      ? `<span class="sb-ai-pill ${badgeCls}">AI·${label}</span>`
      : `<span class="sb-ai-pill sb-ai-player">${t('common.player')}</span>`
    : `<span class="sb-ai-pill ${badgeCls}">${label}</span>`;

  return `<tr class="${cls}">
    <td>#${ac.tailNumber}</td>
    <td>${escapeHtml(ac.callsign)}</td>
    <td>${stratHtml}</td>
    <td>${status}</td>
    <td>${ac.kills}</td>
    <td>${ac.assists}</td>
    <td>${ac.missilesEvaded}</td>
    <td>${ac.score}</td>
  </tr>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
