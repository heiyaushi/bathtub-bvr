import type { AircraftType, AIStrategy, Language } from '../core/types';
import {
  getActiveAiStrategies,
  getActiveLocales,
  getAircraftEntryById,
} from '../mods/registry';

let currentLang: Language = 'zh';

export function getLanguage(): Language {
  return currentLang;
}

export function setLanguage(lang: Language): void {
  currentLang = lang === 'en' ? 'en' : 'zh';
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
    document.title = t('pageTitle');
  }
}

export function getLocale(): Record<string, unknown> {
  const locales = getActiveLocales();
  return locales[currentLang] ?? locales.zh ?? {};
}

function resolveKey(dict: unknown, key: string): string | undefined {
  const parts = key.split('.');
  let cur: unknown = dict;
  for (let i = 0; i < parts.length; i++) {
    if (cur && typeof cur === 'object' && parts[i] in cur) {
      cur = (cur as Record<string, unknown>)[parts[i]];
    } else {
      return undefined;
    }
  }
  return typeof cur === 'string' ? cur : undefined;
}

/**
 * Look up a localized string by dot-separated key (e.g. "alerts.holdRtbStart")
 * and substitute `{placeholder}` tokens from `vars`.
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const locales = getActiveLocales();
  let str = resolveKey(locales[currentLang], key) ?? resolveKey(locales.zh, key) ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}

export function getAircraftLabel(aircraft: AircraftType): string {
  const fromLocale = resolveKey(getLocale(), `aircraft.${aircraft}`);
  if (fromLocale) return fromLocale;
  const entry = getAircraftEntryById(aircraft);
  if (entry && entry.id === aircraft) {
    return entry.name[currentLang] ?? entry.name.zh ?? entry.name.en ?? aircraft;
  }
  return aircraft;
}

export function getStrategyLabel(strategy: AIStrategy): string {
  const fromLocale = resolveKey(getLocale(), `strategies.${strategy}`);
  if (fromLocale) return fromLocale;
  const mod = getActiveAiStrategies().get(strategy);
  if (mod?.label) return mod.label[currentLang] ?? mod.label.zh ?? mod.label.en;
  if (mod?.shortLabel) return mod.shortLabel[currentLang] ?? mod.shortLabel.zh ?? mod.shortLabel.en;
  return strategy;
}

export function getStrategyShortLabel(strategy: AIStrategy): string {
  const fromLocale = resolveKey(getLocale(), `strategyShort.${strategy}`);
  if (fromLocale) return fromLocale;
  const mod = getActiveAiStrategies().get(strategy);
  if (mod?.shortLabel) return mod.shortLabel[currentLang] ?? mod.shortLabel.zh ?? mod.shortLabel.en;
  if (mod?.label) return mod.label[currentLang] ?? mod.label.zh ?? mod.label.en;
  return strategy;
}

export function getStrategyBadgeLabel(strategy: AIStrategy): string {
  const fromLocale = resolveKey(getLocale(), `strategyBadge.${strategy}`);
  if (fromLocale) return fromLocale;
  const mod = getActiveAiStrategies().get(strategy);
  if (mod?.shortLabel) return mod.shortLabel[currentLang] ?? mod.shortLabel.zh ?? mod.shortLabel.en;
  if (mod?.label) return mod.label[currentLang] ?? mod.label.zh ?? mod.label.en;
  return strategy;
}

/**
 * Apply translations to all elements annotated with `data-i18n` or `data-i18n-html`.
 */
export function applyStaticI18n(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => {
    const key = el.dataset.i18nHtml;
    if (key) el.innerHTML = t(key);
  });
}
