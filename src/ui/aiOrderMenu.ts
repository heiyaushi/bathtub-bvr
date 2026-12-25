import {
  getDefaultAiStrategyOrder,
  sanitizeAiDisabledStrategies,
  sanitizeAiStrategyOrder,
} from '../core/settingsStorage';
import type { AIStrategy } from '../core/types';
import { getStrategyLabel, t } from '../i18n';

export interface AiOrderMenuCallbacks {
  onOrderChanged: (nextOrder: AIStrategy[], nextDisabled: AIStrategy[]) => void;
  onClose: () => void;
}

export class AiOrderMenuUI {
  private overlay = document.getElementById('ai-order-overlay')!;
  private listEl = document.getElementById('ai-order-list')!;
  private resetBtn = document.getElementById('btn-ai-order-reset')!;
  private closeBtn = document.getElementById('btn-ai-order-close')!;

  private order: AIStrategy[];
  private disabled: Set<AIStrategy>;
  private cb: AiOrderMenuCallbacks;
  private isOpen = false;
  private draggingIdx: number | null = null;

  constructor(
    initialOrder: readonly AIStrategy[],
    initialDisabled: readonly AIStrategy[],
    cb: AiOrderMenuCallbacks
  ) {
    this.order = sanitizeAiStrategyOrder(initialOrder);
    this.disabled = new Set(sanitizeAiDisabledStrategies(initialDisabled));
    this.cb = cb;

    this.resetBtn.addEventListener('click', () => {
      this.order = getDefaultAiStrategyOrder();
      this.disabled.clear();
      this.emitChange();
      this.render();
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

  public refreshLanguage(): void {
    this.render();
  }

  public setOrder(order: readonly AIStrategy[], disabled?: readonly AIStrategy[]): void {
    this.order = sanitizeAiStrategyOrder(order);
    if (disabled) {
      this.disabled = new Set(sanitizeAiDisabledStrategies(disabled));
    }
    if (this.isOpen) this.render();
  }

  public setVisible(
    visible: boolean,
    currentOrder?: readonly AIStrategy[],
    currentDisabled?: readonly AIStrategy[]
  ): void {
    this.isOpen = visible;
    if (visible) {
      if (currentOrder) {
        this.order = sanitizeAiStrategyOrder(currentOrder);
      }
      if (currentDisabled) {
        this.disabled = new Set(sanitizeAiDisabledStrategies(currentDisabled));
      }
      this.render();
    }
    this.overlay.classList.toggle('hidden', !visible);
  }

  private emitChange(): void {
    this.cb.onOrderChanged([...this.order], [...this.disabled]);
  }

  private moveItem(fromIdx: number, toIdx: number): void {
    if (
      fromIdx < 0 ||
      fromIdx >= this.order.length ||
      toIdx < 0 ||
      toIdx >= this.order.length ||
      fromIdx === toIdx
    ) {
      return;
    }
    const [item] = this.order.splice(fromIdx, 1);
    this.order.splice(toIdx, 0, item);
    this.emitChange();
    this.render();
  }

  private toggleDisabled(strategy: AIStrategy): void {
    if (this.disabled.has(strategy)) {
      this.disabled.delete(strategy);
    } else {
      const enabledCount = this.order.length - this.disabled.size;
      if (enabledCount <= 1) return;
      this.disabled.add(strategy);
    }
    this.emitChange();
    this.render();
  }

  private render(): void {
    this.listEl.innerHTML = '';
    const enabledCount = this.order.length - this.disabled.size;
    let enabledRank = 0;

    for (let i = 0; i < this.order.length; i++) {
      const strategy = this.order[i];
      const isDisabled = this.disabled.has(strategy);
      const isLastEnabled = !isDisabled && enabledCount <= 1;

      const row = document.createElement('div');
      row.className = isDisabled ? 'ai-order-item is-disabled' : 'ai-order-item';
      row.draggable = true;
      row.dataset.index = String(i);

      const handle = document.createElement('span');
      handle.className = 'ai-order-handle';
      handle.textContent = '⋮⋮';
      handle.title = t('aiOrder.dragTitle');

      const rank = document.createElement('span');
      rank.className = isDisabled ? 'ai-order-rank is-disabled' : 'ai-order-rank';
      if (isDisabled) {
        rank.textContent = '—';
      } else {
        enabledRank += 1;
        rank.textContent = `#${enabledRank}`;
      }

      const info = document.createElement('div');
      info.className = 'ai-order-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'ai-order-name';
      nameEl.textContent = getStrategyLabel(strategy);

      const codeEl = document.createElement('div');
      codeEl.className = 'ai-order-code';
      codeEl.textContent = strategy;

      info.appendChild(nameEl);
      info.appendChild(codeEl);

      const actions = document.createElement('div');
      actions.className = 'ai-order-actions';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = isDisabled
        ? 'mini-btn ai-order-toggle-btn is-off'
        : 'mini-btn ai-order-toggle-btn';
      toggleBtn.textContent = isDisabled ? t('aiOrder.enable') : t('aiOrder.disable');
      toggleBtn.disabled = isLastEnabled;
      if (isLastEnabled) {
        toggleBtn.title = t('aiOrder.keepOneEnabled');
      }
      toggleBtn.addEventListener('click', () => this.toggleDisabled(strategy));

      const topBtn = document.createElement('button');
      topBtn.type = 'button';
      topBtn.className = 'mini-btn';
      topBtn.textContent = t('aiOrder.pinTop');
      topBtn.disabled = i === 0;
      topBtn.addEventListener('click', () => this.moveItem(i, 0));

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'step-btn';
      upBtn.textContent = '↑';
      upBtn.title = t('aiOrder.moveUp');
      upBtn.disabled = i === 0;
      upBtn.addEventListener('click', () => this.moveItem(i, i - 1));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'step-btn';
      downBtn.textContent = '↓';
      downBtn.title = t('aiOrder.moveDown');
      downBtn.disabled = i === this.order.length - 1;
      downBtn.addEventListener('click', () => this.moveItem(i, i + 1));

      actions.appendChild(toggleBtn);
      actions.appendChild(topBtn);
      actions.appendChild(upBtn);
      actions.appendChild(downBtn);

      row.appendChild(handle);
      row.appendChild(rank);
      row.appendChild(info);
      row.appendChild(actions);

      // Native drag-and-drop support
      row.addEventListener('dragstart', (e) => {
        this.draggingIdx = i;
        row.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(i));
        }
      });

      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        row.classList.add('drag-over');
      });

      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over');
      });

      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const from =
          this.draggingIdx !== null
            ? this.draggingIdx
            : Number(e.dataTransfer?.getData('text/plain'));
        this.draggingIdx = null;
        if (Number.isInteger(from)) {
          this.moveItem(from, i);
        }
      });

      row.addEventListener('dragend', () => {
        this.draggingIdx = null;
        row.classList.remove('dragging');
        this.listEl
          .querySelectorAll('.drag-over')
          .forEach((el) => el.classList.remove('drag-over'));
      });

      this.listEl.appendChild(row);
    }
  }
}
