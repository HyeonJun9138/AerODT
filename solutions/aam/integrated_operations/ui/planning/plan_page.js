// 비행 조건, the page of 계획 비행 (2026-12-26). It holds the form (vehicle_vdt/plan_setup.js) and the one button that
// goes on: 시뮬레이션 시작 saves the plan, has it calculated and opens the map with the flight, in one press. The
// page itself needs neither the map nor its data. A day of many aircraft that is running stays running: the page says
// so, and leads back to it.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {PlanSetup} from '../../../aircraft_analysis/ui/vehicle_vdt/plan_setup.js';
import {Kit} from '../../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';

const BUSY_MS = 1000;
export class PlanPage {
  // `busy()`: whether a day runs. `onStart(request, aircraft)` opens the map with the flight and rejects with the
  // server's words when it cannot be flown. `onReturn()` goes back to the running day.
  constructor({document, window, host, service, choice = null, language = 'ko', busy = () => false, onStart, onReturn = () => {}}) {
    Object.assign(this, {document, window, host, language, busy, onStart, onReturn});
    this.starting = false; this.blocked = false; this.active = true;
    const english = this.english = language === 'en', el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
    const kit = new Kit(document);
    this.setup = new PlanSetup({kit, window, service, choice, onChange: () => this.paint()});
    this.returnButton = kit.button(english ? 'Back to multiple flights' : '다수 비행으로 돌아가기', () => this.onReturn(), {icon: 'back'});
    this.runningText = english ? 'Multiple flights running' : '다수 비행 진행 중';
    this.running = el('div', {class: 'pf-notice', role: 'status', 'data-day-running': ''}, el('strong', {text: this.runningText}), this.returnButton);
    this.running.hidden = true;
    this.note = el('div', {class: 'pf-notice', role: 'alert', 'data-tone': 'danger'});
    this.note.hidden = true;
    this.startButton = kit.button(english ? 'Start simulation' : '시뮬레이션 시작', () => void this.begin(), {icon: 'start', kind: 'primary', small: false});
    this.startButton.dataset.planStart = '';
    this.root = el('div', {class: 'pf-page'}, this.running, this.note, this.setup.render());
  }
  start() {
    this.host.append(this.root);
    this.startButton.setAttribute('class', this.startButton.getAttribute('class') + ' fc-bar');
    (this.host.studioFrame?.tools ?? this.host).append(this.startButton);
    this.watch();
    this.paint();
    return this;
  }
  activate(choice) {
    this.active = true;
    if (choice) this.setup.choose(choice);
    // The lists are read again: a design or a route made meanwhile is there.
    this.setup.root.replaceWith(this.setup.render());
    this.watch(); this.paint();
  }
  deactivate() {
    this.active = false; this.stopWatch(); this.setup.leave();
  }
  destroy() {
    this.deactivate();
    this.startButton.remove(); this.root.remove();
  }
  watch() {
    this.stopWatch();
    this.timer = this.window.setInterval(() => {if (Boolean(this.busy()) !== this.blocked) this.paint();}, BUSY_MS);
  }
  stopWatch() {this.window.clearInterval(this.timer); this.timer = null;}
  paint() {
    this.blocked = Boolean(this.busy());
    this.running.hidden = !this.blocked;
    this.startButton.disabled = this.starting || this.blocked || !this.setup.ready;
    this.startButton.title = this.blocked ? this.runningText : '';
  }
  say(text) {
    this.note.textContent = text ?? '';
    this.note.hidden = !text;
  }
  async begin() {
    if (this.starting || this.busy()) return this.paint();
    const request = this.setup.request();
    if (!request) return this.say(this.setup.problem);
    const {aircraft} = this.setup;
    this.starting = true; this.say(''); this.paint();
    try {await this.onStart(request, aircraft);}
    catch (error) {this.say(error?.message || (this.english ? 'The flight could not be started' : '비행 시작 실패'));}
    finally {this.starting = false; this.paint();}
  }
}
