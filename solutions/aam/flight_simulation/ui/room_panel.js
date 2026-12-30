// The one panel of a flight room, 비행 정보 (DESIGN.md "패널"): what the flight is doing in figures, who flies beside it, and
// folded under 고급 how it is computed; the second tab holds the recorded data. The room paints it while it is open.
import {buildElement, updateReadout as write} from '../../../../platform/web/dom_builder.js';
import {button, line, picker, sidePanel} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {vdtSolver} from './vdt_telemetry.js';

const show = (node, on) => { if (node.hidden === on) node.hidden = !on; };

export class RoomPanel {
  constructor(room, stage) {
    const {document} = room, say = this.say = (ko, en) => room.text(ko, en);
    Object.assign(this, {room, document, values: new Map(), tab: 'flight'});
    this.panel = sidePanel(document, stage, {id: 'flight-analysis', title: say('비행 정보', 'Flight info'), width: '384px', open: false,
      tabs: this.hasData ? [{id: 'flight', label: say('비행', 'Flight')}, {id: 'data', label: say('데이터', 'Data')}] : null, value: 'flight',
      onTab: id => this.show(id), onToggle: on => this.toggled(on)});
    this.flight = buildElement(document, 'div', {class: 'room-panel'});
    this.data = buildElement(document, 'div', {class: 'room-panel room-panel--data'});
    if (room.instruments) {
      this.wide = button(document, {label: say('넓게', 'Wider'), icon: 'expand', kind: 'bare', size: 's', iconOnly: true, press: () => this.widen(!this.isWide)});
      this.panel.actions.append(this.wide); this.wide.hidden = true;
    }
    this.build();
    this.panel.body.append(this.flight);
  }
  // The recorded signals of the KP-2 line, the sensors of a drone; the practice aircraft have neither.
  get hasData() { return Boolean(this.room.instruments) || !this.room.model.aam_practice; }
  get isOpen() { return this.panel.isOpen; }
  section(title, ...nodes) {
    const node = buildElement(this.document, 'section', {}, title ? buildElement(this.document, 'h3', {text: title}) : null, ...nodes);
    this.flight.append(node); return node;
  }
  row(id, ko, en) {
    const value = buildElement(this.document, 'b', {text: '—'}), root = line(this.document, this.say(ko, en), value);
    this.values.set(id, {root, value}); return root;
  }
  // text: null takes the row away.
  put(id, text) { const row = this.values.get(id); if (!row) return; show(row.root, text !== null); if (text !== null) write(row.value, text); }

  build() {
    const {room, say, document} = this, {panel: p} = room;
    if (room.prepared?.together) {
      this.pilots = buildElement(document, 'ul', {class: 'room-pilots'});
      this.section(say('함께 비행', 'Together'), this.pilots);
    }
    this.missionBox = this.section(say('임무', 'Mission'));
    if (room.config.scenarios?.length > 1 && !room.test) {
      this.mission = picker(document, {label: say('비행 임무', 'Mission'), id: room.controlId('scenario'), value: room.scenarioId,
        options: room.config.scenarios.map(item => ({value: item.id, label: room.label(item)})), onChange: id => room.chooseScenario(id)});
      this.missionBox.append(this.mission.root);
    }
    this.missionBox.append(this.row('task', '지금 할 일', 'Now'), this.row('bearing', '방향', 'Direction'));
    this.section(say('비행 상태', 'Flight'), this.row('height', '지상고', 'Height AGL'), this.row('altitude', '해발고도', 'Altitude MSL'), this.row('climb', '상승률', 'Climb rate'),
      this.row('ground', '대지속도', 'Ground speed'), this.row('home', '출발점 거리', 'Home distance'), this.row('throttle', '출력', 'Power'), this.row('runway', '남은 활주로', 'Runway left'));
    if (room.model.cruise_supported) {
      this.section(say('순항 전환', 'Cruise'), this.row('regime', '상태', 'State'), this.row('tilt', '틸트', 'Tilt'), this.row('hold', '유지 속도', 'Held speed'), this.row('stop', '정지 거리', 'Stopping distance'),
        ...(p.transitionStatus ? [p.transitionStatus] : []));
    }
    this.sight = this.section(say('육안 시야', 'Naked eye'), p.sight); this.sight.hidden = true;
    if (room.instruments && !room.test) this.advanced();
    if (!room.instruments && this.hasData) this.data.append(p.sensors);
  }
  // How the flight is computed. A flight that has not left its stand starts again with the choice; one in the air keeps
  // what it flies with, the next one takes it (drone_studio.js applyNext).
  advanced() {
    const {room, say, document} = this, rows = [], {prepared} = room;
    if (prepared?.setups?.length > 1) {
      this.setup = picker(document, {label: say('기체 설정', 'Setup'), value: prepared.setupName ?? '', options: prepared.setups.map(({name}) => ({value: name, label: name || say('기본', 'Default')})), onChange: name => void room.chooseSetup(name)});
      rows.push(this.setup.root);
    }
    const solvers = ['python', 'kfds', 'vdt_dynamic'].filter(id => id !== 'vdt_dynamic' || room.config.vdt_dynamic_available);
    this.drive = picker(document, {label: say('계산 방식', 'Solver'), id: 'vdt-solver', value: room.powertrain,
      options: solvers.map(id => ({value: id, label: vdtSolver(id) + (id === 'kfds' && !room.config.kfds_available ? say(' (설치 필요)', ' (installation required)') : ''), disabled: id === 'kfds' && !room.config.kfds_available})),
      onChange: id => room.applyNext(() => { room.powertrain = id; this.solver(); })});
    this.aero = picker(document, {label: say('공력 자료', 'Aerodynamics'), id: 'vdt-aero', value: room.aeroSetup, options: [{value: 'flight_trim', label: say('추정 트림 보정', 'Estimated flight trim')}, {value: 'source', label: say('원본 모멘트표', 'Source moment table')}],
      onChange: id => room.applyNext(() => { room.aeroSetup = id; })});
    rows.push(this.drive.root, this.aero.root, room.panel.transitionControls);
    this.flight.append(buildElement(document, 'details', {class: 'room-fold'}, buildElement(document, 'summary', {}, buildElement(document, 'span', {text: say('고급', 'Advanced')}), iconNode(document, 'down', {size: 16, className: 'adt-icon'})), buildElement(document, 'div', {}, ...rows.filter(Boolean))));
    this.solver();
  }
  solver() { if (this.aero) this.aero.root.hidden = !this.room.canTrim; }

  open(tab = this.tab) { if (tab !== this.tab && this.hasData) { this.panel.tabs.set(tab); this.show(tab); } this.panel.open(); }
  toggle() { this.panel.toggle(); }
  close() { this.panel.close(); }
  show(tab) {
    this.tab = tab;
    const data = tab === 'data';
    if (this.wide) { this.wide.hidden = !data; if (!data) this.widen(false); }
    this.panel.body.replaceChildren(data ? this.data : this.flight);
    this.panel.body.classList.toggle('room-data', data && Boolean(this.room.instruments));
    if (this.room.instruments) { if (data && this.isOpen) this.room.instruments.open(); else this.room.instruments.close(); }
    this.room.paintPanel();
  }
  widen(on) {
    this.isWide = on; this.panel.root.toggleAttribute('data-wide', on);
    const label = on ? this.say('좁게', 'Narrower') : this.say('넓게', 'Wider');
    this.wide.title = label; this.wide.setAttribute('aria-label', label);
    this.wide.querySelector('.adt-icon')?.replaceWith(iconNode(this.document, on ? 'contract' : 'expand', {size: 18, className: 'adt-icon'}));
    this.room.instruments.setLayout(!on);
  }
  toggled(on) {
    if (this.room.instruments && this.tab === 'data') { if (on) this.room.instruments.open(); else this.room.instruments.close(); }
    this.room.panelToggled(on);
  }
  // names: the pilots in the room, one's own first; null once the line to them is gone.
  setPilots(names, lost) {
    if (!this.pilots) return;
    const key = JSON.stringify([names, lost]); if (this.pilotKey === key) return; this.pilotKey = key;
    this.pilots.replaceChildren(...(lost ? [buildElement(this.document, 'li', {text: this.say('연결 끊김', 'Disconnected')})] : names.map((name, index) =>
      buildElement(this.document, 'li', {'data-own': index === 0 ? '' : null, 'data-language': 'keep'}, buildElement(this.document, 'i', {}), buildElement(this.document, 'span', {text: name})))));
  }
  destroy() { this.panel.destroy(); }
}
