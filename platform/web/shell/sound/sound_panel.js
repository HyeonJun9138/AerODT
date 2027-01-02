// Power, master volume and the collapsible mixer share the same settings as the audio engines.
import {buildElement} from '../../dom_builder.js';
import {slider, toggle} from '../../design_system/parts.js';
import {SOUND_ITEMS, SOUND_WORDS} from './sound_settings.js';
import {soundCue} from './cue.js';

const LOUDNESS = {ko: '전체 음량', en: 'Master volume'}, PARTS = {ko: '소리별 음량', en: 'Mixer'};

export class SoundPanel {
  // settings: the page's SoundSettings. items: which levels (all of them unless told).
  constructor({document = globalThis.document, settings, language = 'ko', items = SOUND_ITEMS.map(([key]) => key)} = {}) {
    Object.assign(this, {document, settings, items, language: language === 'en' ? 'en' : 'ko'});
    this.node = buildElement(document, 'div', {class: 'set-rows'});
    this.build();
    this.stop = settings.watch(() => this.paint());
  }
  build() {
    const {document, settings, language} = this, english = language === 'en';
    this.power = toggle(document, {label: SOUND_WORDS[language].sound, onChange: on => { settings.set({enabled: on}); }});
    this.switch = this.power.root;
    this.rows = new Map();
    for (const [key, ko, en] of SOUND_ITEMS.filter(([key]) => this.items.includes(key))) {
      this.rows.set(key, slider(document, {label: key === 'master' ? LOUDNESS[language] : english ? en : ko, max: 100, step: 5, unit: '%',
        onInput: value => settings.set({[key]: value / 100}),
        // Preview on release only. Aircraft and environment levels use the scene itself.
        onChange: () => {
          if ((key === 'master' || key === 'interface') && settings.value.enabled && settings.value.master && settings.value.interface)
            soundCue('ui.tab', {}, document);
        }}));
    }
    const kinds = [...this.rows].filter(([key]) => key !== 'master').map(([, part]) => part.root);
    this.fold = kinds.length ? buildElement(document, 'details', {class: 'set-fold', open: this.fold?.open === false ? null : ''}, buildElement(document, 'summary', {text: PARTS[language]}), buildElement(document, 'div', {class: 'set-rows'}, ...kinds)) : null;
    this.node.replaceChildren(...[this.switch, this.rows.get('master')?.root, this.fold].filter(Boolean));
    this.paint();
  }
  setLanguage(language) {
    if ((language === 'en' ? 'en' : 'ko') === this.language) return;
    this.language = language === 'en' ? 'en' : 'ko'; this.build();
  }
  paint() {
    const settings = this.settings.value;
    this.power.set(settings.enabled);
    for (const [key, part] of this.rows) {
      const percent = Math.round(settings[key] * 100);
      if (part.value !== percent) part.set(percent);
      part.enable(settings.enabled);
    }
  }
  destroy() { this.stop?.(); this.node.remove?.(); }
}
