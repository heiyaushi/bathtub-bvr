import type { GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';
import './wiki.css';
import { createWikiController } from './wikiPage';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  i18n: {
    locales: {
      zh: {
        start: {
          btnAiGuide: '游戏百科 · 机制说明 (Wiki)',
        },
        wiki: {
          startBtn: '游戏百科 · 机制说明 (Wiki)',
        },
        mods: {
          categories: {
            wiki: '游戏百科',
          },
        },
      },
      en: {
        start: {
          btnAiGuide: 'Game Wiki & Mechanics',
        },
        wiki: {
          startBtn: 'Game Wiki & Mechanics',
        },
        mods: {
          categories: {
            wiki: 'Game Wiki',
          },
        },
      },
    },
  },
  wiki: {
    startButtonLabelKey: 'wiki.startBtn',
    mount: (container) => createWikiController(container),
  },
};

export default mod;
