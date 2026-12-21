// The one sound control: a switch for all sound and a level for each kind of it, the same rows in the
// same order wherever it is shown (shell/sound/sound_settings.js). It only draws the set and changes
// it; who plays what is the engines' business, and they watch the same set.
import {SOUND_ITEMS, SOUND_WORDS} from './sound_settings.js';

export class SoundPanel {
  // settings: the page's SoundSettings. items: which rows (all of them unless told).
  constructor({document = globalThis.document, settings, language = 'ko', items = SOUND_ITEMS.map(([key]) => key)} = {}) {
    Object.assign(this, {document, settings, language: language === 'en' ? 'en' : 'ko'});
    const make = (tag, className) => {const node = document.createElement(tag); if (className) node.className = className; return node;};
    this.node = make('div', 'adt-sound');
    this.switchLabel = make('span');
    this.switch = make('button', 'adt-switch adt-sound__switch');
    this.switch.type = 'button';
    this.switch.setAttribute('role', 'switch');
    this.switch.append(this.switchLabel, make('i'));
    this.switch.onclick = () => this.settings.set({enabled: !this.settings.value.enabled});
    this.node.append(this.switch);
    this.rows = new Map();
    for (const [key] of SOUND_ITEMS.filter(([key]) => items.includes(key))) {
      const row = make('label', 'adt-sound__row'), name = make('span'), input = make('input'), readout = make('output');
      input.type = 'range'; input.min = '0'; input.max = '100'; input.step = '5';
      input.oninput = () => this.settings.set({[key]: Number(input.value) / 100});
      row.append(name, input, readout);
      this.rows.set(key, {row, name, input, readout});
      this.node.append(row);
    }
    this.stop = settings.watch(() => this.paint());
    this.paint();
  }

  setLanguage(language) {
    this.language = language === 'en' ? 'en' : 'ko';
    this.paint();
  }

  paint() {
    const settings = this.settings.value, english = this.language === 'en', words = SOUND_WORDS[this.language];
    if (this.switchLabel.textContent !== words.sound) this.switchLabel.textContent = words.sound;
    this.switch.setAttribute('aria-checked', String(settings.enabled));
    for (const [key, ko, en] of SOUND_ITEMS) {
      const entry = this.rows.get(key);
      if (!entry) continue;
      const label = english ? en : ko, percent = String(Math.round(settings[key] * 100));
      if (entry.name.textContent !== label) {entry.name.textContent = label; entry.input.setAttribute('aria-label', label);}
      // A level being dragged is the hand's; it is not written under it.
      if (this.document.activeElement !== entry.input && entry.input.value !== percent) entry.input.value = percent;
      entry.input.disabled = !settings.enabled;
      entry.readout.textContent = percent + '%';
    }
  }

  destroy() {
    this.stop?.();
    this.switch.onclick = null;
    for (const {input} of this.rows.values()) input.oninput = null;
    this.node.remove?.();
  }
}
