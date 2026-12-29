// The strip along the bottom of the map that says what the selected aircraft
// is doing right now: name and phase, the handful of numbers an operator
// reads at a glance - height, speed, heading, battery, rotors - and the leg it
// is flying with how far along it is. The full inspection drawer with every
// field, fold and model credit is one press away ('상세'); so is the same
// card as its own window ('창').
//
// It reads what the selection drawer reads - the snapshot entity and the
// slower mission poll - and never asks the server itself. Nothing here is a
// second flight state: every number is the one the drawer would show.
import {describeFlightReadouts, describeMissionOverview, entitySpeed, FLIGHT_MODE, MISSION_STAGE} from './entity_details.js';
import {batteryLevel, flightReadings, heightOverGround, STANDING} from './flight_readouts.js';
import {iconLabel} from './shell/icons.js';
import {updateReadout as text, updateAttribute as attribute} from './dom_builder.js';

export const KIND_LABEL = {uam: 'UAM', aircraft: '항공기', helicopter: '헬기', drone: '드론', satellite: '위성', bird: '조류'};
export const CHARGE_LABEL = {disconnected: '충전기 미연결', connecting: '연결 준비', charging: '충전 중', complete: '충전 완료', unavailable: '충전기 없음'};

function make(document, tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node[key] = value;
    else node.setAttribute(key, String(value));
  }
  node.append(...children.filter(Boolean));
  return node;
}

// The strip is updated on every snapshot while an aircraft is selected.
const style = (node, property, value) => {if (node.style[property] !== value) node.style[property] = value;};
const hidden = (node, value) => {const next = Boolean(value); if (node.hidden !== next) node.hidden = next;};

const conciseLabel = (key, label) => {
  if (key === 'altitude' && label.includes('상태')) return label.includes('보정') ? '보정 고도' : '고도';
  if (key === 'speed' && label === '속력 (ECEF)') return '속력';
  if (key === 'heading' && label === '지상 진행 방향') return '진행 방향';
  if (key === 'heading' && label === '기수 방위') return '기수 방향';
  return label;
};

export class AircraftDashboard {
  constructor({document = globalThis.document, host = document.body, actions = {}, supportsCamera = () => false,
      fleetSummary = () => false, onFleet = () => {}, following = () => false, cockpitReady = () => false, followStyle = () => null, flownByHand = () => null, viewsInBar = () => false, groundAt = () => null} = {}) {
    Object.assign(this, {document, host, actions, supportsCamera, fleetSummary, onFleet, following, cockpitReady, followStyle, flownByHand, viewsInBar, groundAt});
    this.entity = null; this.mission = null; this.root = null; this.minimised = false;
    this.tiles = new Map();
    this.instruments = false;
    this.outside = event => {
      if (!this.menus?.some(menu => menu.contains?.(event.target))) this.closeMenus();
    };
  }

  el(tag, attrs, ...children) {return make(this.document, tag, attrs, ...children);}

  // Build once; every later show() only rewrites text and attributes, so the
  // strip does not flicker and its buttons keep focus across snapshots.
  build() {
    const e = this.el.bind(this);
    this.name = e('strong', {class: 'adb-name'});
    this.kind = e('span', {class: 'adb-kind'});
    this.phase = e('span', {class: 'adb-phase'});
    this.mode = e('span', {class: 'adb-mode'});
    this.quality = e('span', {class: 'adb-quality'});
    this.tileRow = e('div', {class: 'adb-tiles', role: 'list'});
    this.routeTag = e('span', {class:'adb-route-tag'});
    this.routeFrom = e('strong', {class: 'adb-from'});
    this.routeTo = e('strong', {class: 'adb-to'});
    this.routeSeparator = e('span', {class: 'adb-arrow', 'aria-hidden': 'true'});
    this.progressDone = e('span', {class: 'adb-progress-done'});
    this.progressPlanned = e('span', {class: 'adb-progress-planned'});
    this.progress = e('div', {class: 'adb-progress', role: 'progressbar', 'aria-label': '비행 진행률', 'aria-valuemin': 0, 'aria-valuemax': 100},
      this.progressDone, this.progressPlanned);
    this.eta = e('span', {class: 'adb-eta'});
    this.timing = e('span', {class: 'adb-timing'});
    this.warning = e('span', {class: 'adb-warning', role: 'status'});
    this.route = e('div', {class: 'adb-route'},
      e('div', {class: 'adb-route-ends'}, this.routeTag,
        e('span',{class:'adb-route-pair'},this.routeFrom,this.routeSeparator,this.routeTo)),
      this.progress, e('div', {class: 'adb-route-meta'}, this.eta, this.timing), this.warning);
    const button = (id, text, title, handler, extra = {}) =>
      e('button', {class: 'adb-button', type:'button', 'data-action': id, text, title, onclick: () => {
        this.finishMenuAction();
        this.actions[handler ?? id]?.(this.entity);
      }, ...extra});
    this.buttons = {
      expand: button('expand', '상세 정보', '기체 정보 열기'),
      window: button('window', '별도 창에서 보기', '이 정보를 별도 창으로 띄우기'),
      focus: button('focus', '기체 찾기', '카메라를 이 기체로 이동'),
      follow: button('follow', '추적', '카메라가 이 기체를 추적', 'follow', {'aria-pressed': 'false'}),
      cockpit: button('cockpit', '조종석', '조종석 시야로 전환'),
      camera: button('camera', '기체 영상', '이 기체 탑재 카메라의 실시간 영상 열기'),
      radar: button('radar', '주변 교통', '이 기체 주변 교통 레이더 열기'),
    };
    const icons={focus:'locate',follow:'focus',cockpit:'yoke',expand:'info',window:'external',camera:'camera',radar:'radar'};
    for(const [key,action] of Object.entries(this.buttons))iconLabel(this.document,action,icons[key],action.textContent);
    // How the camera follows (chase_follow.js): free, or held to the aircraft's heading. Choosing one also follows.
    this.followStyles = e('div', {class: 'adt-seg adb-follow-style', role: 'group', 'aria-label': '추적 시점', hidden: ''},
      ...[['heading', '진행 방향 고정'], ['free', '자유 시점']].map(([style, text]) => e('button', {type: 'button',
        'data-follow': style, 'aria-pressed': 'false', text, onclick: () => {
          this.finishMenuAction();
          this.actions.followStyle?.(style, this.entity);
        }})));
    const menu=(symbol,title,items)=>e('details',{class:'adb-menu'},
      iconLabel(this.document,e('summary'),symbol,title),e('div',{class:'adb-menu-items'},...items));
    this.viewExtra=e('div',{class:'adb-cockpit-extra'});this.displayExtra=e('div',{class:'adb-cockpit-extra'});
    // The injected cockpit buttons consume their click. Close the host
    // menu in capture so it cannot cover the instruments after changing seat.
    for(const slot of [this.viewExtra,this.displayExtra]){
      slot.addEventListener?.('click',event=>{
        const action=event.target.closest?.('button[data-action]');
        if(action&&!action.disabled)this.finishMenuAction();
      },true);
    }
    this.menus=[
      menu('eye',this.document.documentElement?.lang==='en'?'Camera':'시점',[this.buttons.focus,this.buttons.follow,this.followStyles,this.buttons.cockpit,this.viewExtra]),
      menu('info','더보기',[this.buttons.expand,this.buttons.window,this.buttons.camera,this.buttons.radar,this.displayExtra]),
    ];
    for (const group of this.menus) {
      group.ontoggle=()=>{
        if(group.open){
          this.closeMenus(group);
          this.onMenuOpen?.();
          for (const type of ['pointerdown','focusin']) this.document.addEventListener?.(type,this.outside,true);
        }else if(!this.menus.some(menu=>menu.open))this.closeMenus();
      };
      group.onkeydown=event=>{
        if(event.key!=='Escape'||!group.open)return;
        event.preventDefault();event.stopPropagation();this.closeMenus();
        group.querySelector('summary')?.focus?.({preventScroll:true});
      };
    }
    this.instrumentToggle=e('button',{type:'button','data-action':'instruments',class:'adb-instruments',
      text:'계기',title:'측정 기준과 세부 계기 보기','aria-controls':'adb-readouts','aria-pressed':'false',
      onclick:()=>this.setInstruments(!this.instruments)});
    iconLabel(this.document,this.instrumentToggle,'gauge','계기');
    this.tileRow.setAttribute('id','adb-readouts');
    this.actionGroups=[this.menus[0],this.instrumentToggle,this.menus[1]];
    this.manualHost=e('div',{class:'adb-manual',hidden:''});
    this.controlsHost = e('div', {class: 'adb-controls'});
    this.minimise = e('button', {class: 'adb-icon', 'data-action': 'minimise', 'aria-label': '요약 접기', 'aria-expanded': 'true', title: '요약 접기',
      onclick: () => this.setMinimised(!this.minimised)}, e('span', {class: 'adb-chevron', 'aria-hidden': 'true'}));
    this.close = iconLabel(this.document, e('button', {class: 'adb-icon adb-close', 'data-action': 'close', 'aria-label': '선택 해제', title: '선택 해제',
      onclick: () => this.actions.close?.(this.entity)}), 'close');
    // The handle is a tab for the panel's top edge: rounded at the top, open
    // at the bottom, shadow cast upward. The panel is docked to the bottom of
    // the screen, so in focus mode the column runs handle first -- collapsed,
    // it sits alone on the screen's bottom edge to be pulled up; expanded, it
    // rides on the panel's top edge. Appended last it came out underneath the
    // panel instead, a tab attached to nothing, hanging off the bottom.
    this.focusHandle=e('button',{class:'adb-focus-handle',type:'button','aria-label':'조작부 펼치기','aria-expanded':'false',onclick:()=>this.setFocusExpanded(!this.focusExpanded)},e('span',{class:'adb-focus-triangle','aria-hidden':'true'}));
    this.root = e('section', {id: 'aircraft-dashboard', class: 'aircraft-dashboard', role: 'region', 'aria-label': '선택한 대상 요약', 'data-minimised': 'false'},
      this.focusHandle,
      e('div', {class: 'adb-surface'},
        e('div', {class: 'adb-identity'},
          e('div', {class: 'adb-title'}, iconLabel(this.document,e('span',{class:'adb-plane','aria-hidden':'true'}),'plane'),
            this.kind, this.name, this.quality),
          e('div', {class: 'adb-state'}, this.phase, this.mode)),
        this.tileRow, this.route,
        // Manual control sits in the action row, not under it: it is four tight
        // controls, and a row of its own made the strip taller for no more
        // information. It wraps with the rest when the window is narrow.
        e('div', {class: 'adb-actions'}, ...this.actionGroups, this.controlsHost, this.manualHost,
          e('div', {class: 'adb-window-controls'}, this.minimise, this.close))));
    this.root.setAttribute('data-instruments',String(this.instruments));
    this.host.append(this.root);
    this.setFocusMode(this.focusActive??Boolean(this.document.body.getAttribute?.('data-focus')));
    // Keep the workspace shelf and attribution clear of either strip height.
    if (globalThis.ResizeObserver) {
      this.resizeObserver = new ResizeObserver(entries => {
        const height = entries[0]?.borderBoxSize?.[0]?.blockSize ?? this.root?.getBoundingClientRect().height ?? 0;
        this.document.body.style.setProperty('--aircraft-dashboard-height', `${Math.ceil(height)}px`);
      });
      this.resizeObserver.observe(this.root);
    }
  }

  setFocusMode(active) {
    this.focusActive=Boolean(active);
    this.setFocusExpanded(false);
  }
  setFocusExpanded(expanded) {
    this.focusExpanded=this.focusActive&&Boolean(expanded);
    if(!this.root)return;
    this.root.setAttribute('data-focus-expanded',String(this.focusExpanded));
    this.root.querySelector('.adb-surface').inert=this.focusActive&&!this.focusExpanded;
    this.focusHandle.setAttribute('aria-expanded',String(this.focusExpanded));
    this.focusHandle.setAttribute('aria-label',this.focusExpanded?'조작부 접기':'조작부 펼치기');
  }

  setManualControls(toolbar) {
    if(!this.root)this.build();
    this.root.setAttribute('data-manual',String(Boolean(toolbar)));
    this.manualHost.hidden=!toolbar;
    this.manualToolbar=Boolean(toolbar);
    if(this.entity)this.syncFleet(this.entity);
    if(toolbar)this.manualHost.append(toolbar);
    else this.manualHost.replaceChildren();
  }

  finishMenuAction(){
    const menu=this.menus.find(group=>group.open);
    this.closeMenus();
    menu?.querySelector('summary')?.focus?.({preventScroll:true});
  }
  closeMenus(except=null){
    for(const menu of this.menus??[])if(menu!==except&&menu.open)menu.open=false;
    if(!except)for(const type of ['pointerdown','focusin'])this.document.removeEventListener?.(type,this.outside,true);
  }
  setInstruments(active){
    this.closeMenus();
    this.instruments=Boolean(active);
    attribute(this.root,'data-instruments',this.instruments);
    attribute(this.instrumentToggle,'aria-pressed',this.instruments);
    for(const [key,held] of this.tiles){
      text(held.label,this.instruments?held.fullLabel:conciseLabel(key,held.fullLabel));
    }
  }
  setControls(toolbar,{view,display,onMenuOpen}={}) {
    this.controls=toolbar;this.cockpitViewControls=view;this.cockpitDisplayControls=display;this.onMenuOpen=onMenuOpen;
    if(this.entity&&this.controlsHost)this.controlsHost.append(toolbar);
    this.mountCockpitMenus();
  }
  mountCockpitMenus(){
    const view=this.fleetSlot??this.viewExtra,display=this.fleetSlot??this.displayExtra;
    if(view&&this.cockpitViewControls&&this.cockpitViewControls.parentNode!==view)view.append(this.cockpitViewControls);
    if(display&&this.cockpitDisplayControls&&this.cockpitDisplayControls.parentNode!==display)display.append(this.cockpitDisplayControls);
  }

  tile(key, label) {
    let held = this.tiles.get(key);
    if (held) return held;
    const e = this.el.bind(this);
    held = {value: e('strong', {class: 'adb-value'}), unit: e('span', {class: 'adb-unit'}), sub: e('small', {class: 'adb-sub'}),
      label: e('span', {class: 'adb-label', text: label}), gauge: e('i', {class: 'adb-gauge-fill'}), arrow: e('i', {class: 'adb-arrow-mark', 'aria-hidden': 'true', text: '➤'})};
    held.node = e('div', {class: 'adb-tile', role: 'listitem', 'data-key': key}, held.label,
      e('div', {class: 'adb-reading'}, held.value, held.unit, held.arrow), e('span', {class: 'adb-gauge'}, held.gauge), held.sub);
    held.arrow.hidden = true;
    this.tiles.set(key, held);
    this.tileRow.append(held.node);
    return held;
  }

  paintTile(key, {label, value, unit = '', sub = '', angle = null, fill = null, level = null}) {
    // An aircraft flown by hand says its speed now, not the one of a record.
    if (key === 'speed' && this.ownFlight) label = '속력';
    const held = this.tile(key, label);
    hidden(held.node, false);
    held.fullLabel=label;
    text(held.label, this.instruments ? label : conciseLabel(key,label));
    text(held.value, value ?? '—');
    text(held.unit, unit);
    text(held.sub, sub);
    hidden(held.arrow, !Number.isFinite(angle));
    if (Number.isFinite(angle)) style(held.arrow, 'transform', `rotate(${angle - 90}deg)`);
    attribute(held.node, 'data-gauge', Number.isFinite(fill));
    if (Number.isFinite(fill)) style(held.gauge, 'width', `${Math.round(Math.max(0, Math.min(1, fill)) * 100)}%`);
    attribute(held.node, 'data-level', level ?? 'none');
    // A tile is a hundred pixels wide and the label or the sub can still be
    // the longer of the two; clipped text has to be readable somewhere.
    const note = String(sub ?? '').trim();
    const reading=[label, [value ?? '—', unit].filter(Boolean).join(' '), note && `(${note})`]
      .map(part => String(part ?? '').trim()).filter(Boolean).join(' ');
    attribute(held.node, 'title', reading);
    attribute(held.node, 'aria-label', reading);
    this.painted?.add(key);
  }

  syncFleet(entity){
    // The bar has the views of an aircraft of the day in either case. Flown by hand, the strip keeps its own buttons.
    const named=entity?.kind==='uam'&&entity.source==='scenario'&&this.fleetSummary()?entity.entity_id:null;
    const id=this.manualToolbar?null:named;
    if(id===(this.fleetId??null)&&named===(this.barId??null))return;
    const turned=id!==(this.fleetId??null);
    this.fleetId=id;this.barId=named;
    const slot=this.onFleet(named?entity:null);
    this.fleetSlot=id?slot:null;
    this.mountCockpitMenus();
    if(!turned)return;
    attribute(this.root,'data-fleet',Boolean(id));
    if(!id)this.setInstruments(false);
    // Folded for an aircraft of a large day, and in the seat until the seat is left.
    if(!id&&this.seated)this.unfolded=true;
    this.setMinimised(Boolean(id||this.seated));
    for(const menu of this.menus)hidden(menu,Boolean(id));
  }

  show(entity) {
    if (!entity) {this.hide(); return;}
    const scheduled = entity.source === 'scenario' && entity.kind === 'uam';
    if (!this.root) {
      this.build();
      // Only the initial fit. Subsequent reports must respect the pilot's choice.
      if (scheduled && this.document.defaultView?.matchMedia?.(
        '(pointer: coarse) and (max-height: 380px), (pointer: coarse) and (max-width: 360px) and (max-height: 650px)'
      )?.matches) this.setMinimised(true);
    }
    const changed = entity.entity_id !== this.entity?.entity_id;
    this.entity = entity;
    this.syncFleet(entity);
    if (this.controls && this.controls.parentNode !== this.controlsHost) this.controlsHost.append(this.controls);
    this.mountCockpitMenus();
    if (changed) {this.closeMenus(); this.mission = null; this.paintMission();}
    // Of an aircraft that somebody flies by hand the flight itself knows the battery and who is aboard; what the day
    // calculates for it is brought up to that only when the day takes it back.
    const flown = this.ownFlight = this.flownByHand(entity) ?? null;
    const view = describeFlightReadouts(Number.isFinite(flown?.battery_pct) ? {...entity, battery_pct: flown.battery_pct} : entity);
    text(this.kind, KIND_LABEL[entity.kind] ?? entity.kind ?? '');
    text(this.name, String(entity.name ?? entity.entity_id ?? '').split(/ · |, /)[0]);
    text(this.quality, view.quality);
    attribute(this.quality, 'data-quality', entity.quality ?? '');
    // The planned en-route leg can contain both wing and rotor-supported turns.
    // Read the same snapshot as the tilt gauge, never the slower mission poll.
    const enRoute = scheduled && entity.flight_phase === 'cruise' && Number.isFinite(view.tilt);
    const mode = view.mode === FLIGHT_MODE.transition ? '천이'
      : view.mode === FLIGHT_MODE.multirotor ? '회전익' : view.mode;
    const flight = view.mode === FLIGHT_MODE.fixed_wing ? '고정익 순항'
      : view.mode === FLIGHT_MODE.multirotor ? '회전익 비행' : mode;
    // Flown by hand: whether it is in the air. Between hovering and the wing it is said beside the button for it.
    // Down again after that flight it has arrived, while the day still has it before its departure.
    const leg = this.mission?.state?.flight_id ?? null;
    if (flown?.airborne) this.up = {id: entity.entity_id, leg: leg ?? this.up?.leg ?? null};
    const down = flown && !flown.airborne && this.up?.id === entity.entity_id && (leg === null || this.up.leg === null || leg === this.up.leg);
    this.downByHand = Boolean(down);
    text(this.phase, flown?.airborne ? '비행 중' : down ? MISSION_STAGE.gate_in : enRoute ? flight : view.phase);
    attribute(this.phase, 'data-phase', entity.flight_phase ?? '');
    text(this.mode,flown?'':entity.monitor_replay?(entity.motion_estimated?'기체 동작 추정':'운항 기록 재생'):
      enRoute ? `틸트 ${Math.round(view.tilt)}°` : (scheduled ? mode : view.mode) ?? view.source);
    // The tiles this pass does not paint are hidden after it, rather than every
    // tile being hidden first and most of them shown again a moment later:
    // that was two mutations per tile per snapshot for tiles that never moved.
    this.painted = new Set();
    const figures = entity.kind === 'uam' ? this.readings(entity, flown) : [];
    for (const card of view.cards) {
      const same = figures.find(figure => figure.key === card.key);
      if (same) {this.paintTile(card.key, same); continue;}
      if (card.key === 'battery'||(entity.monitor_replay&&card.key==='rotor'&&!Number.isFinite(entity.rotor_radps))) continue;
      this.paintTile(card.key, {label: card.label, value: card.value, unit: card.unit, sub: card.sub, angle: card.angle});
    }
    if (view.battery) {
      this.paintTile('battery', {label: '배터리', value: view.battery.value, unit: '%', sub: view.battery.sub,
        fill: view.battery.pct / 100, level: batteryLevel(view.battery.pct)});
    }
    if (Number.isFinite(view.tilt)) {
      this.paintTile('tilt', {label: '로터 틸트', value: String(Math.round(view.tilt)), unit: '°',
        sub: mode, fill: view.tilt / 90});
    }
    // The leg's own tile (who is aboard) comes from the mission poll, not the
    // snapshot: repainted here so a telemetry tick does not blink it away.
    if (this.mission) this.paintMission();
    for (const [key, held] of this.tiles) if (!this.painted.has(key)) hidden(held.node, true);
    this.painted = null;
    hidden(this.buttons.camera, !this.supportsCamera(entity));
    // The bar at the top has the views of the flight in the middle: here only the places inside the cabin are left.
    const barred = Boolean(this.viewsInBar(entity));
    for (const control of [this.buttons.focus, this.buttons.follow, this.buttons.cockpit]) attribute(control, 'data-in-bar', barred);
    attribute(this.menus[0], 'data-in-bar', barred);
    const en = this.document.documentElement?.lang === 'en';
    iconLabel(this.document, this.menus[0].children[0], 'eye', barred ? (en ? 'Cabin' : '기내') : en ? 'Camera' : '시점');
    hidden(this.buttons.cockpit, entity.kind !== 'uam');
    const cockpitDisabled = entity.kind === 'uam' && !this.cockpitReady(entity);
    if (this.buttons.cockpit.disabled !== cockpitDisabled) this.buttons.cockpit.disabled = cockpitDisabled;
    hidden(this.buttons.radar, !['uam', 'aircraft', 'helicopter', 'drone'].includes(entity.kind));
    attribute(this.buttons.follow, 'aria-pressed', Boolean(this.following(entity)));
    this.paintFollowStyle(entity);
    hidden(this.root, false);
    attribute(this.root, 'data-kind', entity.kind ?? '');
    attribute(this.root, 'data-scheduled', scheduled);
    attribute(this.root, 'data-open', 'true');
  }

  // Height, speed and battery of an air taxi in the words and units of every flight (flight_readouts.js). The ground
  // under the aircraft is asked for four times a second, not on every report.
  readings(entity, flown) {
    const now = globalThis.performance?.now?.() ?? 0, held = this.ground;
    if (held?.id !== entity.entity_id || now - held.at >= 250) this.ground = {id: entity.entity_id, at: now, height: this.groundAt(entity)};
    return flightReadings({altitude_m: entity.altitude_m, speed_mps: entitySpeed(entity), battery_pct: entity.battery_pct,
      height_m: heightOverGround({altitude_m: entity.altitude_m, ground_m: this.ground.height,
        standing: flown ? !flown.airborne : STANDING.has(entity.flight_phase)})});
  }

  // The camera's way of following, offered where the map offers it (UAM aircraft and the flight being flown).
  paintFollowStyle(entity = this.entity) {
    if (!this.followStyles) return;
    const style = entity ? this.followStyle(entity) : null;
    hidden(this.followStyles, !style || Boolean(this.viewsInBar(entity)));
    for (const button of this.followStyles.children) attribute(button, 'aria-pressed', button.getAttribute('data-follow') === style);
  }

  setMission(detail) {
    if (!this.root) return;
    if (detail && this.entity && detail.state?.aircraft_id && !String(this.entity.entity_id).endsWith(detail.state.aircraft_id)) return;
    this.mission = detail ?? null;
    this.paintMission();
  }

  paintMission() {
    if (!this.root) return;
    const flown = this.mission && this.ownFlight, onBoard = flown?.ground_handling?.passengers_remaining ?? flown?.passengers;
    const overview = describeMissionOverview(Number.isFinite(onBoard)
      ? {...this.mission, state: {...this.mission.state, on_board: onBoard, passenger_flow: null}} : this.mission);
    hidden(this.route, !overview);
    if (!overview) {
      const passengers=this.tiles.get('passengers');
      if(passengers)hidden(passengers.node,true);
      return;
    }
    // Use the mission response, never the flight name left by a previous
    // selection. On the ground the second endpoint is the parking stand.
    const flight=this.mission.state.flight_id;
    // Flown by hand and in the air, the day still has it on its stand: that is where it came from.
    const away=Boolean(flown?.airborne&&!flight),label=away?'출발 주기장':overview.routeLabel;
    text(this.routeTag,flight || label);
    attribute(this.routeTag,'title',flight ? label+', '+flight : label);
    attribute(this.route,'aria-label',label);
    attribute(this.route,'data-leg',Boolean(flight));
    text(this.routeFrom, overview.from);
    text(this.routeSeparator, overview.separator);
    text(this.routeTo, overview.to);
    attribute(this.routeFrom,'title',overview.from);
    attribute(this.routeTo,'title',overview.to);
    // The day still has a flight by hand before its departure: its share of the way (0%, 착륙까지 7분) and its delay are
    // not those of the aircraft that is in the air or has arrived.
    const byHand = Boolean(flown?.airborne || flown && this.downByHand);
    const percent = byHand ? NaN : parseInt(overview.progress, 10);
    hidden(this.progress, !Number.isFinite(percent));
    if (Number.isFinite(percent)) {
      attribute(this.progress, 'aria-valuenow', percent);
      style(this.progressDone, 'width', `${percent}%`);
      const planned = parseInt(String(overview.planned).replace(/[^\d]/g, ''), 10);
      hidden(this.progressPlanned, !Number.isFinite(planned));
      if (Number.isFinite(planned)) style(this.progressPlanned, 'left', `${planned}%`);
    }
    // Each line is written once, with what it will show. A replayed flight of the monitoring day shows only the
    // minutes to landing: writing the plan's wording first and that over it changed both lines twice on every
    // report (the timing line was emptied and filled again 25 times a second), and each such change of an element
    // being empty or not restyled the whole page through its `:has()` rules (2026-12-17, 45 whole-page style
    // passes in eight seconds on a phone-like page).
    const replayed=Boolean(this.entity?.monitor_replay),leg=this.mission.flight;
    text(this.eta, replayed
      ? (leg?.arrival!=null&&Number.isFinite(this.entity.state_time)&&leg.arrival>this.entity.state_time
        ?'착륙까지 '+Math.ceil((leg.arrival-this.entity.state_time)/60)+'분':'')
      : byHand ? '' : [overview.progress, overview.eta].filter(Boolean).join(', '));
    text(this.timing, replayed || byHand ? '' : overview.timing);
    attribute(this.timing, 'data-available', !byHand && Number.isFinite(this.mission.state.adherence?.delay_s));
    attribute(this.timing, 'data-level', overview.timingLevel ?? 'neutral');
    text(this.warning, overview.warning ?? '');
    const state=this.mission.state;
    const waiting=state.phase==='parked' && state.instruction?.action==='departure_wait' && !Number.isFinite(state.instruction.entry_s);
    attribute(this.warning,'data-level',state.pilot_failed?'error':waiting?'normal':'caution');
    hidden(this.warning, !overview.warning);
    if(this.entity?.monitor_replay&&!Number.isFinite(state.on_board))return;
    const aboard=this.document.documentElement?.lang==='en'?overview.passengers.replace(/명$/,''):overview.passengers;
    this.paintTile('passengers', {label: '탑승', value: aboard, sub: overview.flow || (overview.arrivalInfo !== '미배정' ? overview.arrivalInfo : ''),
      fill: Number.isFinite(overview.occupancy) ? overview.occupancy : null});
  }

  // In the seat the strip folds to its line: it lies over the lower screens of the panel. Unfolded there by hand it
  // stays so, and leaving the seat brings back what stood before.
  setSeated(seated) {
    if (this.seated === seated) return;
    this.seated = seated;
    if (seated) {this.unfolded = Boolean(this.root && !this.minimised); if (this.unfolded) this.setMinimised(true);}
    else if (this.unfolded) {this.unfolded = false; this.setMinimised(false);}
  }

  setMinimised(minimised) {
    this.minimised = Boolean(minimised);
    if (!this.root) return;
    this.closeMenus();
    if(this.fleetId)this.setInstruments(!this.minimised);
    hidden(this.instrumentToggle,Boolean(this.fleetId)||this.minimised);
    this.root.setAttribute('data-minimised', String(this.minimised));
    this.minimise.setAttribute('aria-label', this.minimised ? '요약 펼치기' : '요약 접기');
    this.minimise.setAttribute('title', this.minimised ? '요약 펼치기' : '요약 접기');
    this.minimise.setAttribute('aria-expanded', String(!this.minimised));
  }

  hide() {
    this.closeMenus();
    if(this.fleetId||this.barId)this.syncFleet(null);
    this.entity = null; this.mission = null;
    if (this.controls && this.controls.parentNode === this.controlsHost) this.document.body.append(this.controls);
    if (!this.root) return;
    this.root.hidden = true;
    this.root.setAttribute('data-open', 'false');
  }

  destroy() {this.hide(); this.resizeObserver?.disconnect(); this.document.body.style.removeProperty('--aircraft-dashboard-height'); this.root?.remove(); this.root = null; this.tiles.clear();}
}
