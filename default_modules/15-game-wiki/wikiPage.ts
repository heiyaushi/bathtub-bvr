import { getLanguage, t } from '../../src/i18n';
import { modRegistry } from '../../src/mods/registry';
import type { WikiController } from '../../src/mods/types';
import {
  buildWikiSections,
  getWikiAiCards,
  getWikiUiStrings,
  type WikiBlock,
  type WikiSection,
} from './wikiContent';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function renderBlock(block: WikiBlock, isZh: boolean): HTMLElement {
  switch (block.type) {
    case 'p': {
      const p = document.createElement('p');
      p.className = 'mr-wiki-p';
      p.innerHTML = block.html;
      return p;
    }
    case 'h3': {
      const h3 = document.createElement('h3');
      h3.className = 'mr-wiki-subsection-title';
      h3.textContent = block.text;
      return h3;
    }
    case 'kpis': {
      const grid = document.createElement('div');
      grid.className = 'mr-wiki-kpi-grid';
      for (const item of block.items) {
        const card = document.createElement('div');
        card.className = 'mr-wiki-kpi';
        card.innerHTML =
          `<div class="mr-wiki-kpi-label">${escapeHtml(item.label)}</div>` +
          `<div class="mr-wiki-kpi-val">${escapeHtml(item.value)}</div>` +
          (item.sub ? `<div class="mr-wiki-kpi-sub">${escapeHtml(item.sub)}</div>` : '');
        grid.appendChild(card);
      }
      return grid;
    }
    case 'table': {
      const wrap = document.createElement('div');
      wrap.className = 'mr-wiki-table-wrap';
      const table = document.createElement('table');
      table.className = 'mr-wiki-table';
      const thead = document.createElement('thead');
      const headTr = document.createElement('tr');
      for (const h of block.headers) {
        const th = document.createElement('th');
        th.innerHTML = h;
        headTr.appendChild(th);
      }
      thead.appendChild(headTr);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const row of block.rows) {
        const tr = document.createElement('tr');
        for (const cell of row) {
          const td = document.createElement('td');
          td.innerHTML = cell;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      return wrap;
    }
    case 'callout': {
      const div = document.createElement('div');
      div.className = `mr-wiki-callout is-${block.tone}`;
      div.innerHTML = block.html;
      return div;
    }
    case 'formula': {
      const pre = document.createElement('pre');
      pre.className = 'mr-wiki-formula';
      pre.innerHTML =
        `<span class="mr-wiki-formula-label">${escapeHtml(block.label)}</span>` +
        escapeHtml(block.text);
      return pre;
    }
    case 'list': {
      const ul = document.createElement('ul');
      ul.className = 'mr-wiki-list';
      for (const item of block.items) {
        const li = document.createElement('li');
        li.innerHTML = item;
        ul.appendChild(li);
      }
      return ul;
    }
    case 'flow': {
      const flow = document.createElement('div');
      flow.className = 'mr-wiki-flow';
      block.steps.forEach((step, idx) => {
        if (idx > 0) {
          const arrow = document.createElement('div');
          arrow.className = 'mr-wiki-flow-arrow';
          arrow.textContent = '→';
          flow.appendChild(arrow);
        }
        const box = document.createElement('div');
        box.className = 'mr-wiki-flow-step';
        box.innerHTML = `<strong>${escapeHtml(step.title)}</strong><span>${step.detail}</span>`;
        flow.appendChild(box);
      });
      return flow;
    }
    case 'chips': {
      const wrap = document.createElement('div');
      wrap.className = 'mr-wiki-chips';
      for (const chip of block.items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mr-wiki-chip-link';
        btn.dataset.jumpTarget = chip.targetSectionId;
        btn.textContent = chip.label;
        wrap.appendChild(btn);
      }
      return wrap;
    }
    case 'ai-profiles': {
      const cards = getWikiAiCards();
      const container = document.createElement('div');

      // Summary comparison table first
      const wrap = document.createElement('div');
      wrap.className = 'mr-wiki-table-wrap';
      wrap.style.marginBottom = '12px';
      const table = document.createElement('table');
      table.className = 'mr-wiki-table';
      const headers = isZh
        ? ['策略 ID', '名称', '默认随机池', '混挂 红外-1M', '主动扫弹', '首波齐射']
        : ['Strategy ID', 'Name', 'Random Pool', 'IRS-1M Mix', 'Missile Scan', 'Init Volley'];
      table.innerHTML =
        `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>` +
        `<tbody>${cards
          .map(
            (c) =>
              `<tr>` +
              `<td><code>${escapeHtml(c.id)}</code></td>` +
              `<td><strong>${escapeHtml(t(`strategyShort.${c.id}`))}</strong></td>` +
              `<td><span class="mr-wiki-tag ${c.inRandomPool ? 'yes' : 'no'}">${
                c.inRandomPool ? (isZh ? '是' : 'Yes') : isZh ? '仅自定义' : 'Custom only'
              }</span></td>` +
              `<td><span class="mr-wiki-tag ${c.supportsMixedLoadout ? 'yes' : 'no'}">${
                c.supportsMixedLoadout ? (isZh ? '50% 概率' : '50%') : isZh ? '否' : 'No'
              }</span></td>` +
              `<td><span class="mr-wiki-tag ${c.scansMissiles ? 'yes' : 'no'}">${
                c.scansMissiles ? (isZh ? '是' : 'Yes') : isZh ? '否' : 'No'
              }</span></td>` +
              `<td>${c.initialVolley}</td>` +
              `</tr>`
          )
          .join('')}</tbody>`;
      wrap.appendChild(table);
      container.appendChild(wrap);

      // Detailed AI profile cards
      const grid = document.createElement('div');
      grid.className = 'mr-wiki-ai-grid';
      for (const c of cards) {
        const card = document.createElement('div');
        card.className = `mr-wiki-ai-card ${c.styleClass}`;
        const metaParts = [
          c.id,
          c.inRandomPool
            ? isZh
              ? '默认随机池'
              : 'Random Pool'
            : isZh
              ? '仅限自定义'
              : 'Custom Only',
        ];
        if (c.scansMissiles) metaParts.push(isZh ? '扫弹' : 'MSL Scan');
        if (c.supportsMixedLoadout) metaParts.push(isZh ? '可混挂 红外-1M' : 'Mixed Loadout');
        card.innerHTML =
          `<div class="mr-wiki-ai-top">` +
          `<span class="mr-wiki-ai-name">${escapeHtml(c.title)}</span>` +
          `<span class="mr-wiki-ai-badge">${escapeHtml(c.badge)}</span>` +
          `</div>` +
          `<div class="mr-wiki-ai-meta">${escapeHtml(metaParts.join(' · '))}</div>` +
          `<div class="mr-wiki-ai-desc">${c.descHtml}</div>`;
        grid.appendChild(card);
      }
      container.appendChild(grid);
      return container;
    }
    case 'mods-table': {
      const lang = getLanguage();
      const allMods = modRegistry.getAllMods();
      const wrap = document.createElement('div');
      wrap.className = 'mr-wiki-table-wrap';
      const table = document.createElement('table');
      table.className = 'mr-wiki-table';
      const headers = isZh
        ? ['编号', '模组名称', '类别', '类型 / 状态', '简介']
        : ['#', 'Module Name', 'Category', 'Type / Status', 'Description'];
      const thead = document.createElement('thead');
      thead.innerHTML = `<tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr>`;
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const reg of allMods) {
        const m = reg.module.manifest;
        const enabled = modRegistry.isModEnabled(reg.id);
        const typeLabel =
          reg.source === 'default'
            ? isZh
              ? '默认·锁定'
              : 'Default·Locked'
            : enabled
              ? isZh
                ? '外部·已启用'
                : 'Ext·Enabled'
              : isZh
                ? '外部·已禁用'
                : 'Ext·Disabled';
        const tr = document.createElement('tr');
        tr.innerHTML =
          `<td><code>${escapeHtml(m.number ?? '-')}</code></td>` +
          `<td><strong>${escapeHtml(m.name[lang] ?? m.name.zh)}</strong><br/><span style="font-size:10.5px;color:#64748b">${escapeHtml(reg.source === 'default' ? 'default_modules' : 'external_modules')}/${escapeHtml(reg.dirName)}</span></td>` +
          `<td>${escapeHtml(t(`mods.categories.${m.category}`))}</td>` +
          `<td><span class="mr-wiki-tag ${reg.source === 'default' ? 'lock' : enabled ? 'ext' : 'no'}">${escapeHtml(typeLabel)}</span></td>` +
          `<td>${escapeHtml(m.description[lang] ?? m.description.zh)}</td>`;
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      return wrap;
    }
  }
}

function sectionSearchText(section: WikiSection): string {
  const chunks: string[] = [section.num, section.title, section.lead];
  for (const b of section.blocks) {
    switch (b.type) {
      case 'p':
        chunks.push(stripTags(b.html));
        break;
      case 'h3':
        chunks.push(b.text);
        break;
      case 'kpis':
        for (const k of b.items) chunks.push(k.label, k.value, k.sub ?? '');
        break;
      case 'table':
        chunks.push(...b.headers.map(stripTags));
        for (const r of b.rows) chunks.push(...r.map(stripTags));
        break;
      case 'callout':
        chunks.push(stripTags(b.html));
        break;
      case 'formula':
        chunks.push(b.label, b.text);
        break;
      case 'list':
        chunks.push(...b.items.map(stripTags));
        break;
      case 'flow':
        for (const s of b.steps) chunks.push(s.title, stripTags(s.detail));
        break;
      case 'chips':
        for (const c of b.items) chunks.push(c.label);
        break;
      case 'ai-profiles':
        for (const c of getWikiAiCards()) {
          chunks.push(c.id, c.title, c.badge, stripTags(c.descHtml));
        }
        break;
      case 'mods-table':
        for (const reg of modRegistry.getAllMods()) {
          chunks.push(
            reg.id,
            reg.dirName,
            reg.module.manifest.name.zh,
            reg.module.manifest.name.en,
            reg.module.manifest.description.zh,
            reg.module.manifest.description.en
          );
        }
        break;
    }
  }
  return chunks.join(' ').toLowerCase();
}

export function createWikiController(container: HTMLElement): WikiController {
  const overlay = document.createElement('div');
  overlay.id = 'mr-wiki-overlay';
  overlay.className = 'hidden';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const shell = document.createElement('div');
  shell.className = 'mr-wiki-shell';

  // Top bar
  const topbar = document.createElement('div');
  topbar.className = 'mr-wiki-topbar';

  const brand = document.createElement('div');
  brand.className = 'mr-wiki-brand';
  const badgeEl = document.createElement('span');
  badgeEl.className = 'mr-wiki-badge';
  const titleGroup = document.createElement('div');
  titleGroup.className = 'mr-wiki-title-group';
  const titleEl = document.createElement('div');
  titleEl.className = 'mr-wiki-title';
  const subtitleEl = document.createElement('div');
  subtitleEl.className = 'mr-wiki-subtitle';
  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(subtitleEl);
  brand.appendChild(badgeEl);
  brand.appendChild(titleGroup);

  const actions = document.createElement('div');
  actions.className = 'mr-wiki-topbar-actions';
  const searchWrap = document.createElement('div');
  searchWrap.className = 'mr-wiki-search-wrap';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'mr-wiki-search';
  const clearSearchBtn = document.createElement('button');
  clearSearchBtn.type = 'button';
  clearSearchBtn.className = 'mr-wiki-search-clear hidden';
  clearSearchBtn.textContent = '×';
  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(clearSearchBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'mr-wiki-close-btn';
  actions.appendChild(searchWrap);
  actions.appendChild(closeBtn);

  topbar.appendChild(brand);
  topbar.appendChild(actions);

  // Body (sidebar + scrollable content)
  const body = document.createElement('div');
  body.className = 'mr-wiki-body';

  const sidebar = document.createElement('nav');
  sidebar.className = 'mr-wiki-sidebar';
  const navHeader = document.createElement('div');
  navHeader.className = 'mr-wiki-nav-header';
  const navList = document.createElement('div');
  navList.style.display = 'contents';
  const sidebarFoot = document.createElement('div');
  sidebarFoot.className = 'mr-wiki-sidebar-foot';
  sidebar.appendChild(navHeader);
  sidebar.appendChild(navList);
  sidebar.appendChild(sidebarFoot);

  const content = document.createElement('main');
  content.className = 'mr-wiki-content';

  body.appendChild(sidebar);
  body.appendChild(content);

  shell.appendChild(topbar);
  shell.appendChild(body);
  overlay.appendChild(shell);
  container.appendChild(overlay);

  let visible = false;
  let activeSectionId = 'overview';
  let currentQuery = '';
  let sectionElements = new Map<string, HTMLElement>();
  let navButtons = new Map<string, HTMLButtonElement>();
  let searchIndex = new Map<string, string>();
  let scrollSpyRaf = 0;

  const setActiveNav = (id: string) => {
    activeSectionId = id;
    for (const [secId, btn] of navButtons.entries()) {
      btn.classList.toggle('active', secId === id);
    }
  };

  const jumpToSection = (id: string) => {
    const el = sectionElements.get(id);
    if (!el || el.classList.contains('hidden')) return;
    setActiveNav(id);
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const applyFilter = () => {
    const q = currentQuery.trim().toLowerCase();
    clearSearchBtn.classList.toggle('hidden', q.length === 0);

    let firstMatchId: string | null = null;
    let visibleCount = 0;

    for (const [id, el] of sectionElements.entries()) {
      const hay = searchIndex.get(id) ?? '';
      const matched = q.length === 0 || hay.includes(q);
      el.classList.toggle('hidden', !matched);
      const navBtn = navButtons.get(id);
      if (navBtn) navBtn.classList.toggle('is-empty', !matched);
      if (matched) {
        if (!firstMatchId) firstMatchId = id;
        visibleCount++;
      }
    }

    const oldEmpty = content.querySelector('.mr-wiki-empty-search');
    if (oldEmpty) oldEmpty.remove();

    if (visibleCount === 0) {
      const strings = getWikiUiStrings(getLanguage());
      const empty = document.createElement('div');
      empty.className = 'mr-wiki-empty-search';
      empty.textContent = strings.noResults;
      content.appendChild(empty);
    } else if (firstMatchId && (!sectionElements.get(activeSectionId) || sectionElements.get(activeSectionId)!.classList.contains('hidden'))) {
      setActiveNav(firstMatchId);
    }
  };

  const renderAll = () => {
    const lang = getLanguage();
    const isZh = lang === 'zh';
    const ui = getWikiUiStrings(lang);

    badgeEl.textContent = ui.badge;
    titleEl.textContent = ui.title;
    subtitleEl.textContent = ui.subtitle;
    searchInput.placeholder = ui.searchPlaceholder;
    clearSearchBtn.title = ui.clearSearch;
    clearSearchBtn.setAttribute('aria-label', ui.clearSearch);
    closeBtn.textContent = ui.closeBtn;
    navHeader.textContent = ui.navHeader;
    sidebarFoot.textContent = ui.sidebarFoot;

    const sections = buildWikiSections(lang);
    navList.innerHTML = '';
    content.innerHTML = '';
    sectionElements.clear();
    navButtons.clear();
    searchIndex.clear();

    for (const sec of sections) {
      const navBtn = document.createElement('button');
      navBtn.type = 'button';
      navBtn.className = 'mr-wiki-nav-item';
      navBtn.dataset.sectionId = sec.id;
      navBtn.innerHTML =
        `<span class="mr-wiki-nav-num">${escapeHtml(sec.num)}</span>` +
        `<span>${escapeHtml(sec.title)}</span>`;
      navBtn.addEventListener('click', () => {
        if (currentQuery.trim().length > 0 && navBtn.classList.contains('is-empty')) {
          currentQuery = '';
          searchInput.value = '';
          applyFilter();
        }
        jumpToSection(sec.id);
      });
      navList.appendChild(navBtn);
      navButtons.set(sec.id, navBtn);

      const secEl = document.createElement('section');
      secEl.className = 'mr-wiki-section';
      secEl.id = `mr-wiki-sec-${sec.id}`;

      const head = document.createElement('div');
      head.className = 'mr-wiki-section-head';
      head.innerHTML =
        `<span class="mr-wiki-section-num">${escapeHtml(sec.num)}</span>` +
        `<h2 class="mr-wiki-section-title">${escapeHtml(sec.title)}</h2>`;
      secEl.appendChild(head);

      const lead = document.createElement('p');
      lead.className = 'mr-wiki-section-lead';
      lead.innerHTML = sec.lead;
      secEl.appendChild(lead);

      for (const block of sec.blocks) {
        secEl.appendChild(renderBlock(block, isZh));
      }

      content.appendChild(secEl);
      sectionElements.set(sec.id, secEl);
      searchIndex.set(sec.id, sectionSearchText(sec));
    }

    if (!sectionElements.has(activeSectionId) && sections.length > 0) {
      activeSectionId = sections[0].id;
    }
    setActiveNav(activeSectionId);
    applyFilter();
  };

  // Delegated cross-link chip clicks
  content.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const chip = target.closest<HTMLButtonElement>('[data-jump-target]');
    if (!chip) return;
    const targetId = chip.dataset.jumpTarget;
    if (!targetId) return;
    if (currentQuery.trim().length > 0) {
      currentQuery = '';
      searchInput.value = '';
      applyFilter();
    }
    jumpToSection(targetId);
  });

  // Search filtering
  searchInput.addEventListener('input', () => {
    currentQuery = searchInput.value;
    applyFilter();
  });

  clearSearchBtn.addEventListener('click', () => {
    currentQuery = '';
    searchInput.value = '';
    applyFilter();
    searchInput.focus();
  });

  // Prevent game hotkeys while typing in the wiki search input
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (searchInput.value.length > 0) {
        e.stopPropagation();
        currentQuery = '';
        searchInput.value = '';
        applyFilter();
      }
      return;
    }
    e.stopPropagation();
  });

  // Scroll-spy for sidebar highlight
  content.addEventListener('scroll', () => {
    if (scrollSpyRaf !== 0) return;
    scrollSpyRaf = requestAnimationFrame(() => {
      scrollSpyRaf = 0;
      const top = content.scrollTop + 48;
      let bestId = activeSectionId;
      for (const [id, el] of sectionElements.entries()) {
        if (el.classList.contains('hidden')) continue;
        if (el.offsetTop <= top) {
          bestId = id;
        }
      }
      if (bestId !== activeSectionId) {
        setActiveNav(bestId);
      }
    });
  });

  const setVisible = (next: boolean) => {
    visible = next;
    if (next) {
      renderAll();
      overlay.classList.remove('hidden');
      content.scrollTop = 0;
    } else {
      overlay.classList.add('hidden');
    }
  };

  closeBtn.addEventListener('click', () => setVisible(false));
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) setVisible(false);
  });

  return {
    isVisible: () => visible,
    setVisible,
    refreshLanguage: () => {
      if (visible) renderAll();
    },
    refreshData: () => {
      if (visible) renderAll();
    },
  };
}
