// The strip of a running day, everything that has to do with its time: pause, the clock, how many fly, the day as a curve
// with the present on it, the speed and the end. What it shows is the status of scenario_control.js.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {ask, bottomStrip, button, enable, openMenu, reading} from '../../../../../platform/web/design_system/parts.js';
import {DayCurve} from '../integrated_operations/day_strip.js';
import {SPEEDS} from './scenario_control.js';

const count = value => Number(value ?? 0).toLocaleString('ko-KR');

export class RunningStrip {
  // control: the day. onEnd(): it is to be ended and its result shown.
  constructor({document = globalThis.document, host, control, onEnd = () => {}}) {
    Object.assign(this, {document, control, onEnd});
    this.strip = bottomStrip(document, host, {label: '운항', id: 'day-strip'}); this.root = this.strip.root; this.root.classList.add('day-strip-bar');
    this.toggle = button(document, {label: '일시정지', icon: 'pause', kind: 'bare', iconOnly: true, press: () => this.control.togglePlay()});
    this.time = reading(document, '시각'); this.flying = reading(document, '비행 중', '대'); this.done = reading(document, '도착', '편');
    this.done.root.classList.add('day-strip-bar__done');
    this.curve = new DayCurve({document, english: document.documentElement.lang === 'en'});
    this.curveBox = buildElement(document, 'div', {class: 'day-strip-bar__curve'}, this.curve.day);
    this.speed = button(document, {label: '×1', title: '배속', press: () => openMenu(this.speed, () => this.speedRows(), {label: '배속', side: 'above', align: 'end'})});
    this.speed.append(iconNode(document, 'down', {size: 14, className: 'adt-icon adt-btn__down'})); this.speed.setAttribute('aria-haspopup', 'menu');
    // The right button is the way back to real time without the menu.
    this.speed.oncontextmenu = event => {event.preventDefault(); void this.control.setSpeed(1);};
    this.end = button(document, {label: document.documentElement.lang === 'en' ? 'End day' : '운항 종료', press: () => void this.askEnd()});
    this.strip.add(this.toggle, this.time.root, this.flying.root, this.done.root, this.curveBox); this.again = button(document, {label: '처음부터', press: () => void this.control.restart()}); this.again.hidden = true; this.strip.add(this.speed, this.again, this.end);
  }
  setDay(whole) {
    this.curveBox.hidden = !whole;
    if (whole) {this.curve.setDay({start: 0, counts: whole.counts}); if (this.at !== undefined) this.curve.place(this.at);}
  }
  clock(text) {this.time.set(text);}
  speedRows() {
    const {status} = this.control, playable = new Set(this.control.playableSpeeds()), own = status?.requested_speed ?? status?.speed;
    return SPEEDS.map(speed => ({label: `×${speed}`, checked: speed === own, disabled: !playable.has(speed) || Boolean(status?.manual_aircraft),
      reason: status?.manual_aircraft ? '직접 조종 중 ×1 유지' : '이 컴퓨터의 계산 한계', press: () => {this.control.stepCue(speed); void this.control.setSpeed(speed);}}));
  }
  paint(status) {
    const playing = status.state === 'playing', word = playing ? '일시정지' : '재생';
    if (this.toggle.dataset.word !== word) {
      this.toggle.dataset.word = this.toggle.title = word; this.toggle.setAttribute('aria-label', word);
      this.toggle.replaceChildren(iconNode(this.document, playing ? 'pause' : 'start', {size: 20, className: 'adt-icon'}));
    }
    enable(this.toggle, playing || this.control.playable, status.pilot_failures ? '비행 오류로 멈춤' : '운항 종료됨');
    this.again.hidden = !status.pilot_failures;
    this.flying.set(count(status.airborne ?? status.active)); this.done.set(`${count(status.flights_completed)} / ${count(status.flights)}`);
    const asked = this.control.requestedSpeed, limited = status.speed_limited && !status.manual_aircraft && asked == null;
    this.speed.querySelector('.adt-btn__label').textContent = `×${asked ?? status.speed ?? 1}`;
    this.speed.title = limited ? `배속, 요청 ×${status.requested_speed}` : '배속';
    if (Number.isFinite(status.time_s)) {this.at = status.time_s; this.curve.place(status.time_s);}
  }
  async askEnd() {
    const {status} = this.control, left = Math.max(0, (status?.flights ?? 0) - (status?.flights_completed ?? 0) - (status?.cancelled ?? 0));
    if (await ask(this.document, {title: this.document.documentElement.lang === 'en' ? 'End day' : '운항 종료', detail: left ? `남은 비행편 ${count(left)}편, 지금까지의 기록 저장` : '운항 기록 저장', action: '종료하고 결과 보기'})) this.onEnd();
  }
  destroy() {this.curve.destroy(); this.strip.destroy();}
}
