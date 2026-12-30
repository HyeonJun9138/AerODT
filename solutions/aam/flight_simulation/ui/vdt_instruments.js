import {iconNode} from '../../../../platform/web/shell/icons.js';
import {updateReadout} from '../../../../platform/web/dom_builder.js';
import {canResumeVdtLanding} from './drone_controls.js';
import {interiorText} from '../../../../platform/web/shell/interior_language.js';
import {VdtTelemetry, DRIVE_SIGNALS, PACK_SIGNALS, vdtSolver} from './vdt_telemetry.js';
import {VdtAnalysis, readNumber} from './vdt_analysis.js';

export const TEST_PHASES = {
  climb:['시험 고도로 상승','Climbing to test altitude'], hover:['제자리 비행 안정화','Stabilizing hover'],
  conversion:['순항으로 전환 중','Switching to cruise'],cruise:['순항 유지 측정','Measuring steady cruise'],
  step:['목표 상승률 1 m/s','1 m/s climb-rate step'],recover:['감속하며 수직 비행으로 전환','Slowing to a hover'],
  land:['수직 착륙','Vertical landing'],failed:['시험 조건 이탈','Test condition failed'],
  manual:['수동 조종','Manual flight'],complete:['시험 완료','Test complete'],
  depart_wait:['출발 FATO 대기','Departure pad standby'], depart_hover:['출발지 상공 대기','Departure hover hold'],
  rotor_climb:['로터 전진 상승','Rotor-borne climbing departure'], rotor_descent:['로터 전진 하강','Rotor-borne descending approach'],
  route_cruise:['서울 항로 순항','Seoul route cruise'], pad_approach:['도착 FATO 접근','Destination pad approach'],
  arrival_hover:['도착지 상공 대기','Arrival hover hold'], arrive_wait:['착륙 후 정지 대기','Parked standby'],
};
const FLIGHT_CHANNELS = [
  ['altitude_m','고도','Altitude','m'],['climb_mps','상승률','Climb rate','m/s'],
  ['vdt.control.climb_ref_mps','상승률 지령','Climb setpoint','m/s'],['airspeed_mps','대기속도','Airspeed','m/s'],
  ['roll_deg','롤','Roll','°'],['pitch_deg','피치','Pitch','°'],['heading_deg','방위','Heading','°'],
];
const SURFACE_CHANNELS = [
  ['vdt.surface_deg.0','에일러론','Aileron','°'],['vdt.surface_deg.1','왼쪽 러더베이터','Left ruddervator','°'],
  ['vdt.surface_deg.2','오른쪽 러더베이터','Right ruddervator','°'],
];
const WIND_CHANNELS = [
  ['vdt.wind.speed_mps','수평 풍속','Horizontal wind','m/s'],
  ['vdt.wind.from_deg','불어오는 방위','Wind from','°'],['vdt.wind.up_mps','상향 풍속','Wind upward','m/s'],
];
export const TILT_LIMITS = {
  none:['없음','None'],airspeed:['대기속도','Airspeed'],wing_lift:['날개 양력','Wing lift'],sink_rate:['하강률','Sink rate'],
  acceleration:['가속도','Acceleration'],
  transition_profile:['틸트 시나리오','Tilt scenario'],
};
const GAINS = {
  attitude_radps:['자세 고유진동수','Attitude frequency','rad/s'],yaw_radps:['요 고유진동수','Yaw frequency','rad/s'],
  damping:['감쇠비','Damping ratio',''],velocity_gain:['수평속도 이득','Velocity gain','1/s'],
  vertical_gain:['수직속도 이득','Climb gain','1/s'],tilt_rate_deg_s:['틸트 속도','Tilt slew','°/s'],
};
const gainSignature=gains=>Object.keys(GAINS).map(k=>gains?.[k]).join(',');
const val = (obj,path) => path.split('.').reduce((p,k)=>p?.[k],obj);
const fmt = n => typeof n==='boolean' ? (n?'●':'○') : readNumber(n);
// Single values take their names and units from the corresponding chart. Rows
// combining axes or rotors also state the order of the readings in that row.
const READOUTS = new Map([
  ['sensors.imu.specific_force_mps2',['IMU 비력, X/Y/Z','IMU specific force, X/Y/Z','m/s²']],
  ['sensors.imu.angular_velocity_radps',['IMU 각속도, X/Y/Z','IMU angular velocity, X/Y/Z','rad/s']],
  ['sensors.gps.velocity_ned_mps',['GPS 속도, 북/동/하','GPS velocity, N/E/D','m/s']],
  ['sensors.gps.geocentric_latitude_deg',['GPS 지심 위도','GPS geocentric latitude','°']],
  ['sensors.magnetometer.field_body_ut',['자기장, X/Y/Z','Magnetic field, X/Y/Z','μT']],
  ['vdt.aero.tas_mps',['진대기속도','True airspeed','m/s']],
  ['vdt.aero.force_body_n',['기체축 공력 X/Y/Z','Body-axis aerodynamic force X/Y/Z','N']],
  ['vdt.aero.moment_body_nm',['공력 모멘트, X/Y/Z','Aerodynamic moment, X/Y/Z','N·m']],
  ['vdt.gear_wow',['접지한 착륙장치','Landing gear on ground']],
  ['vdt.rates_deg_s',['롤 / 피치 / 요 각속도','Roll / pitch / yaw rates','°/s']],
  ['vdt.tilt_from_vertical_deg',['수직 기준 각도, 왼쪽/오른쪽','Tilt from vertical, left/right','°']],
  ['vdt.surface_deg',['조종면, 에일러론/왼쪽/오른쪽','Surfaces, aileron/left/right','°']],
  ['vdt.control.torque_ref_nm',['목표 모멘트, 롤/피치/요','Target moment, roll/pitch/yaw','N·m']],
  ['vdt.control.force_ref_n',['목표 힘, 전방/오른쪽/아래','Target force, forward/right/down','N']],
  ['vdt.control.thrust_limit_n',['가용 추력, M1~M4','Available thrust, M1–M4','N']],
  ['vdt.control.rotor_fraction',['추력 배분, M1~M4','Thrust fraction, M1–M4']],
  ['vdt.control.surface_cmd_norm',['조종면 지령 비율, 에일러론/왼쪽/오른쪽','Surface command ratio, aileron/left/right']],
  ['mission.metrics.peak_climb_mps',['최대 상승률','Peak climb rate','m/s']],
  ['mission.metrics.rise_90_s',['목표 상승률 90% 도달 시간','Time to 90% climb rate','s']],
  ['mission.metrics.integrated_abs_error_m',['상승률 절대 오차 적분','Integrated absolute climb-rate error','m']],
  ['mission.metrics.cruise_airspeed_mps',['순항 대기속도','Cruise airspeed','m/s']],
  ['mission.metrics.cruise_tilt_deg',['순항 로터 각도, 수평 기준','Cruise tilt from horizontal','°']],
]);
for(const [key,[ko,en,unit]] of Object.entries(GAINS)){
  READOUTS.set('vdt.control.gains.'+key,['적용한 '+ko,'Applied '+en.toLowerCase(),unit]);
}
const coordinate = new Intl.NumberFormat('en-US', {maximumFractionDigits: 6});
function saveFile(win, filename, data, type) {
  const url=win.URL.createObjectURL(new win.Blob(Array.isArray(data)?data:[data],{type}));
  const a=win.document.createElement('a'); a.href=url; a.download=filename; a.click();
  win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);
}

export class VdtInstruments {
  constructor(studio) {
    this.studio=studio;
    this.watch=new Set();
    this.telemetry=new VdtTelemetry();
    this.analysis=new VdtAnalysis(this,this.telemetry,(filename,data,type)=>saveFile(this.win,filename,data,type));
    this.tab='analysis';
  }
  label(ko,en) {return this.studio.text(ko,en);}
  el(tag,text,cls) {
    const n=this.doc.createElement(tag);
    if(text!==undefined)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  }
  button(label,fn) {
    const n=this.el('button',label);n.type='button';n.onclick=fn;return n;
  }
  focusTab() {
    const visible=this.tabSelect?.getClientRects?.().length?this.tabSelect:this.tabs.get(this.tab);
    visible?.focus?.({preventScroll:true});
  }
  open(tab = this.tab) {
    const changed = tab !== this.tab;
    this.tab = tab;
    if(this.active()){
      if(changed){this.buildTab();this.paint();}
      this.focusTab();
      return;
    }
    this.close();
    this.win=this.studio.window;
    this.doc=this.win.document;
    this.restoreFocus=this.doc.activeElement;
    this.root=this.el('section',undefined,'vdt-lab');
    this.root.setAttribute('aria-labelledby','vdt-data-title');
    // In a flight room it is the tab 데이터 of the panel 분석 (room_panel.js), whose head and close it takes.
    const place=this.studio.side?.data;
    this.root.toggleAttribute?.('data-embedded',Boolean(place));
    (place??this.studio.host??this.doc.body).append(this.root);
    this.root.onkeydown=event=>{
      if(event.key==='Escape'&&!event.defaultPrevented){
        event.preventDefault();event.stopPropagation();
        if(place)this.studio.side.close();else this.close();
      }
    };
    const header=this.el('header',undefined,'vdt-lab-head');
    const title=this.el('h1',this.label('비행 데이터 분석','Flight analysis'));
    title.id='vdt-data-title';
    this.subtitle=this.el('span',undefined,'vdt-lab-sub');
    this.connection=this.el('span',undefined,'vdt-connection');
    this.resizeButton=this.button('',()=>this.setLayout(this.root.dataset.layout!=='side'));
    this.resizeButton.className='vdt-lab-resize';
    this.setLayout(place?!this.studio.side.isWide:Boolean(this.side));
    const close=this.button('',()=>this.close());
    close.title=this.label('닫기','Close');
    close.setAttribute('aria-label',close.title);
    close.append(iconNode(this.doc,'close',{size:16})??'×');
    close.className='vdt-lab-close';
    header.append(title,this.subtitle,this.connection,this.resizeButton,close);
    this.root.append(header);
    const nav=this.el('nav');this.tabs=new Map();
    nav.setAttribute('aria-label',this.label('비행 데이터 보기','Flight data views'));
    const select=this.tabSelect=this.el('select',undefined,'vdt-tab-select');
    select.setAttribute('aria-label',nav.getAttribute('aria-label'));
    select.onchange=()=>this.tabs.get(select.value)?.click();
    for(const [id,ko,en] of [['analysis','그래프','Charts'],['flight','비행 상태','Flight'],['aero','공력과 착륙','Aerodynamics'],
        ['power','모터와 전력','Powertrain'],['control','제어기 설정','Controller'],['raw','센서와 신호','Signals']]){
      const b=this.button(this.label(ko,en),()=>{if(this.tab!==id){this.tab=id;this.buildTab();}});
      const option=this.el('option',b.textContent);option.value=id;select.append(option);
      this.tabs.set(id,b);nav.append(b);
    }
    nav.append(select);
    this.root.append(nav);this.content=this.el('section',undefined,'vdt-lab-content');this.message=this.el('p',undefined,'vdt-lab-message');
    this.message.setAttribute('role','status');this.root.append(this.content,this.message);
    this.buildTab();
    if(!place)this.focusTab();
  }
  setLayout(side) {
    this.side=side;
    this.root.dataset.layout=side?'side':'wide';
    const label=side?this.label('크게 보기','Expand'):this.label('비행과 함께 보기','Beside flight');
    this.resizeButton.title=label;
    this.resizeButton.setAttribute('aria-label',label);
    this.resizeButton.replaceChildren(iconNode(this.doc,side?'expand':'sidebar',{size:15})??'',this.el('span',label));
    this.resizeButton.setAttribute('aria-pressed',String(side));
    if(this.analysis.ui){
      if(side)this.analysis.ui.picker.open=false;
      this.analysis.queuePaint();
    }
  }
  close() {
    const focus=this.restoreFocus;this.restoreFocus=null;
    this.analysis.detach();
    this.root?.remove();
    this.root=this.win=this.doc=this.content=this.message=this.grid=this.diagram=this.thrustDiagram=this.driveTable=this.driveCells=null;
    this.resizeButton=this.tabSelect=this.tabs=this.values=this.presetButtons=this.tiltButtons=this.verticalTilt=this.subtitle=this.connection=null;
    if(focus?.isConnected)focus.focus({preventScroll:true});
  }
  reset() {
    this.meta=null;this.state=null;this.watch.clear();
    if(this.active())this.buildTab();
  }
  configure(meta) {
    this.meta=meta;this.state=null;this.lastPaint=null;this.watch.clear();
    this.telemetry.reset({model:this.studio.modelId,model_name:this.studio.model?.name,run_id:this.studio.runId,
      scenario:this.studio.scenario,powertrain:this.studio.powertrain,transition_modes:meta.transition_modes});
    this.analysis.newFlight();
    if(this.active()&&this.tab!=='analysis')this.buildTab();
  }
  active(){return this.root?.isConnected && this.win && !this.win.closed;}
  // Translate server messages before publishing them in the live region.
  notice(text){if(this.active())this.message.textContent=interiorText(text);}
  sample(state) {
    this.state=state;
    this.telemetry.capture(state);
    if(!this.active() || this.doc.hidden || !state.vdt)return;
    const now=this.win.performance.now();
    if(!this.lastPaint||now-this.lastPaint>=95){this.lastPaint=now;this.paint();}
  }
  buildTab(){
    if(!this.active())return;
    this.analysis.detach();
    if(this.content.dataset.tab!==this.tab)this.content.scrollTop=0;
    this.tabSelect.value=this.tab;
    this.content.replaceChildren();this.content.dataset.tab=this.tab;this.grid=this.diagram=this.thrustDiagram=this.driveCells=null;this.values=new Map();
    for(const [id,b] of this.tabs)b.setAttribute('aria-pressed',String(id===this.tab));
    if(this.tab==='analysis'){
      this.analysis.attach(this.content);this.paint();return;
    }
    if(this.tab==='control')this.controls();
    if(this.tab==='raw')this.signals();
    this.grid=this.el('dl',undefined,'vdt-grid');
    if(this.tab==='aero'||this.tab==='flight'){
      const group=this.el('div',undefined,'vdt-rotor-state');
      const figure=(ko,en)=>{
        const canvas=this.el('canvas',undefined,'vdt-airframe');
        canvas.width=canvas.height=400;
        canvas.setAttribute('role','img');
        canvas.setAttribute('aria-label',this.label(ko,en));
        group.append(canvas);
        return canvas;
      };
      this.diagram=figure('앞쪽 로터의 실제 각도와 목표 각도','Actual and target front rotor tilt');
      this.thrustDiagram=figure('로터별 추력과 조종면','Rotor thrust and control surfaces');
      this.rotorTable(group);
      this.content.append(group);
      this.airframeColors=null;
    }
    this.content.append(this.grid);
    if(this.tab==='power'){
      this.driveTable=this.el('table',undefined,'vdt-drive-table');const head=this.el('tr');
      this.driveTable.setAttribute('aria-label',this.label('모터별 측정값','Motor readings'));
      for(const title of ['',this.label('M1 앞우','M1 FR'),this.label('M2 뒤좌','M2 RL'),this.label('M3 앞좌','M3 FL'),this.label('M4 뒤우','M4 RR')]){
        const column=this.el('th',title);column.scope='col';head.append(column);
      }
      this.driveTable.append(head);this.driveCells=[];
      for(const [key,[ko,en,unit]] of Object.entries(DRIVE_SIGNALS)){
        const tr=this.el('tr'),label=this.el('th',this.label(ko,en)+(unit?' ('+unit+')':''));
        label.scope='row';tr.append(label);const cells=[];
        for(let i=0;i<4;i++){
          const cell=this.el('td','—');cell.dataset.column=head.children[i+1].textContent;
          cells.push(cell);tr.append(cell);
        }
        this.driveCells.push([key,cells]);this.driveTable.append(tr);
      }
      this.content.append(this.driveTable);
    }
    this.paint();
  }
  rotorTable(group){
    const table=this.el('table'), header=this.el('tr');
    table.setAttribute('aria-label',this.label('로터별 실측값','Measured rotor values'));
    const keys=['rpm','thrust_n','axial_inflow_mps'];
    for(const text of [this.label('로터','Rotor'),'rpm',this.label('추력 (N)','Thrust (N)'),this.label('축 유입 (m/s)','Inflow (m/s)')]){
      const cell=this.el('th',text);cell.scope='col';header.append(cell);
    }
    table.append(header);
    this.driveCells=keys.map(key=>[key,[]]);
    // Keep front-left and front-right in dial order. The engine order is FR, RL, FL, RR.
    for(const [i,ko,en] of [[2,'앞좌','FL'],[0,'앞우','FR'],[1,'뒤좌','RL'],[3,'뒤우','RR']]){
      const tr=this.el('tr'), label=this.el('th','M'+(i+1)+' '+this.label(ko,en));
      label.scope='row';tr.append(label);
      for(const [index,[,cells]] of this.driveCells.entries()){
        const cell=this.el('td','—');cell.dataset.column=header.children[index+1].textContent;
        cells[i]=cell;tr.append(cell);
      }
      table.append(tr);
    }
    group.append(table);
  }
  controls(){
    const st=this.studio, meta=this.meta, f=this.el('form',undefined,'vdt-form');
    this.presetButtons=[];
    if(!meta){this.content.append(this.el('p',this.label('비행 시작 후 설정 표시','Parameters shown after flight start')));return;}
    // Tuning presets of the model package; the server applies one only on the ground or in settled flight.
    const standard={id:'standard',name:'기본',name_en:'Standard',summary:'기체 기본 튜닝',summary_en:'The airframe default tuning'};
    this.presetButtons=(meta.presets?.length?[standard,...meta.presets]:[]).map(p=>{
      const b=this.button(this.label(p.name,p.name_en),()=>st.action('preset',p.id==='standard'?null:p.id));
      b.title=b.dataset.summary=this.label(p.summary,p.summary_en);b.dataset.preset=p.id;return b;
    });
    if(this.presetButtons.length){
      const row=this.el('div',undefined,'vdt-actions vdt-presets');row.setAttribute('role','group');
      row.setAttribute('aria-label',this.label('튜닝 프리셋','Tuning preset'));row.append(...this.presetButtons);this.content.append(row);
    }
    this.presetShown=this.state?.vdt?.control.preset??'standard';
    const inputs={},defaults=meta.defaults,current=this.state?.vdt?.control.gains??defaults;
    // The gains the inputs were built from, and the last gains this form sent. Flown gains that are neither
    // (a preset pressed again, or the standard after a manual tune) rebuild the inputs; see paint().
    this.gainsShown=gainSignature(current);this.gainsSent=null;
    for(const [k,[ko,en,u]] of Object.entries(GAINS)){
      const l=this.el('label',this.label(ko,en)+(u?' ('+u+')':'')),input=this.el('input');input.type='number';input.step='any';
      input.min=(defaults[k]*.4).toFixed(4);input.max=(defaults[k]*2).toFixed(4);input.value=current[k];
      input.required=true;input.name=k;inputs[k]=input;l.append(input);f.append(l);
    }
    const read=()=>Object.fromEntries(Object.entries(inputs).map(([k,n])=>[k,n.valueAsNumber]));
    const apply=this.el('button',this.label('이득 적용','Apply gains'));apply.type='submit';
    f.onsubmit=e=>{e.preventDefault();if(f.reportValidity()){const gains=read();this.gainsSent=gainSignature(gains);st.action('tune',gains);}};
    const actions=this.el('div',undefined,'vdt-actions');actions.append(apply,this.button(this.label('기본값 적용','Apply defaults'),()=>{
      for(const k in inputs)inputs[k].value=defaults[k];this.gainsSent=gainSignature(defaults);st.action('tune',defaults);
    }),this.button(this.label('설계 저장','Save design'),()=>{if(f.reportValidity())saveFile(this.win,st.modelId+'-controller.json',
      JSON.stringify({schema_version:1,model:st.modelId,gains:read()},null,2),'application/json');}));
    const file=this.el('input');file.type='file';file.accept='.json';file.hidden=true;
    file.onchange=async()=>{
      try{const spec=JSON.parse(await file.files[0].text());
        if(spec.schema_version!==1||spec.model!==st.modelId||Object.keys(inputs).some(k=>!Number.isFinite(spec.gains?.[k])))throw Error();
        for(const k in inputs)inputs[k].value=spec.gains[k];f.reportValidity();
      }catch{this.notice(this.label('기체와 설계 파일 확인 필요','Check model and design file'));}
      file.value='';
    };
    actions.append(this.button(this.label('설계 열기','Load design'),()=>file.click()),file);f.append(actions);this.content.append(f);
    const strip=this.el('div',undefined,'vdt-actions'),tilt=this.el('input');tilt.type='number';tilt.min=0;tilt.max=90;tilt.step='any';
    tilt.required=true;tilt.value=this.state?.vdt?.control.manual_tilt_deg??0;
    const l=this.el('label',this.label('전방 틸트, 수직 기준 (°)','Forward tilt from vertical (°)'));l.append(tilt);
    const request=degrees=>{tilt.value=degrees;st.action('tilt',degrees);};
    this.verticalTilt=this.button(this.label('수직 0°','Vertical 0°'),()=>{
      if(canResumeVdtLanding(this.state))st.action('cancel_assist');
      else request(0);
    });
    this.tiltButtons=[
      this.button(this.label('틸트 적용','Apply tilt'),()=>{if(tilt.reportValidity())request(tilt.valueAsNumber);}),
      this.verticalTilt,
      this.button(this.label('전방 90°','Forward 90°'),()=>request(90)),
      this.button(this.label('자동 틸트','Auto tilt'),()=>st.action('tilt',null)),
    ];
    strip.append(l,...this.tiltButtons);this.content.append(strip);
  }
  signals(){
    const search=this.el('input');search.type='search';search.placeholder=this.label('속성 이름 검색','Search property names');
    search.setAttribute('aria-label',search.placeholder);this.content.append(search);
    const select=this.el('select');select.size=5;select.setAttribute('aria-label',this.label('동역학 속성','Dynamics property'));
    const caption=this.el('p',undefined,'vdt-signal-caption');
    caption.setAttribute('role','status');
    const button=this.button(this.label('신호 추가','Add signal'),()=>add());
    const describe=()=>{
      const key=select.value, full=this.watch.size>=32;
      button.disabled=!key||full||this.watch.has(key);
      if(!key)caption.textContent=this.meta?this.label('검색 결과 없음','No matching signals'):
        this.label('비행 시작 후 신호 선택','Signals after the flight starts');
      else if(this.watch.has(key))caption.textContent=key+this.label(', 이미 추가됨',', already added');
      else if(full)caption.textContent=this.label('신호 32개 모두 사용 중, 제거 후 추가 가능',
        'All 32 slots used, remove one to add another');
      else caption.textContent=key;
    };
    const matches=()=>{
      const q=search.value.trim().toLowerCase(), previous=select.value;
      const names=(this.meta?.properties??[]).filter(k=>k.toLowerCase().includes(q));
      select.replaceChildren(...names.map(k=>{
        const o=this.el('option',k);o.value=k;o.title=k;return o;
      }));
      select.value=names.includes(previous)?previous:names[0]??'';
      describe();
    };
    const add=()=>{
      if(!select.value||this.watch.size>=32||this.watch.has(select.value))return;
      this.watch.add(select.value);this.telemetry.watch(select.value);update();
    };
    const tags=this.el('div',undefined,'vdt-actions');
    const render=()=>tags.replaceChildren(...Array.from(this.watch,k=>{
      const row=this.el('div',undefined,'vdt-watch-row');
      const remove=this.button(this.label('제거','Remove'),()=>{this.watch.delete(k);update();});
      const plot=this.button(this.label('그래프에 추가','Add to charts'),()=>this.analysis.showRaw(this.telemetry.watch(k)));
      row.append(this.el('code',k),plot,remove);return row;
    }));
    const update=()=>{this.studio.action('watch',[...this.watch]);render();describe();this.values.clear();this.grid.replaceChildren();};
    search.oninput=matches;select.onchange=describe;select.ondblclick=add;matches();render();
    this.content.append(select,caption,button,tags);
  }
  readout(id,value){
    const signal=this.telemetry.signals.get(id);
    const [ko,en,unit]=READOUTS.get(id)??(signal?[signal.ko,signal.en,signal.unit]:[id,id]);
    const name=this.label(ko,en)+(unit&&unit!=='0/1'?' ('+unit+')':'');
    const display=x=>{
      if(typeof x==='boolean'||(unit==='0/1'&&(x===0||x===1)))return x?this.label('예','Yes'):this.label('아니요','No');
      if(Number.isFinite(x)&&id.startsWith('sensors.gps.')&&unit==='°')return coordinate.format(x);
      return fmt(x);
    };
    if(id==='vdt.gear_wow'&&Array.isArray(value)&&value.length&&value.every(x=>typeof x==='boolean')){
      const contacts=value.flatMap((touching,i)=>touching?[this.label((i+1)+'번',String(i+1))]:[]);
      return [name,contacts.join(', ')||this.label('없음','None'),id];
    }
    return [name,Array.isArray(value)?value.map(display).join(' / '):display(value),id];
  }
  readouts(prefix,fields){
    return Object.entries(fields??{}).map(([key,value])=>this.readout(prefix+'.'+key,value));
  }
  setRows(pairs){
    // A sensor or test result may disappear between samples. Keep unchanged
    // rows in place, and never leave the last value of a missing signal.
    if(this.values.size!==pairs.length||pairs.some(([label])=>!this.values.has(label))){
      this.values.clear();
      this.grid.replaceChildren();
    }
    for(const [label,text,id] of pairs){
      let el=this.values.get(label);
      if(!el){
        const term=this.el('dt',label);
        if(id)term.title=id;
        el=this.el('dd');this.grid.append(term,el);this.values.set(label,el);
      }
      if(el.textContent!==text){
        updateReadout(el,text);
        const kind=text.includes(' / ')?'vdt-series':'';
        if(el.className!==kind)el.className=kind;
      }
    }
  }
  paint(){
    if(!this.active())return;const s=this.state,v=s?.vdt;
    const model=v?.model??this.telemetry.meta.model;
    const drive=v?.powertrain??this.telemetry.meta.powertrain;
    const binding=v?.dynamics;
    const solver=vdtSolver(drive,binding??{model:v?.aircraft});
    const phase=TEST_PHASES[s?.mission?.test_phase];
    const time=this.telemetry.lastTime;
    const subtitle=model?[this.telemetry.meta.model_name??model,time!==undefined&&time.toFixed(1)+' s',phase&&this.label(...phase)].filter(Boolean).join(', '):this.studio.model?.name??'';
    if(model&&this.subtitle.title!==solver)this.subtitle.title=solver;
    updateReadout(this.subtitle,subtitle);
    const status=v?(s.paused?'paused':'live'):(this.telemetry.length?'recorded':'waiting');
    if(this.connection.dataset.status!==status){
      this.connection.dataset.status=status;
      const label={live:['수신 중','Receiving'],paused:['일시정지','Paused'],recorded:['비행 기록','Flight recording'],waiting:['비행 시작 대기','Awaiting flight']};
      this.connection.textContent=this.label(...label[status]);
    }
    if(this.tab==='analysis'){this.analysis.queuePaint();return;}
    if(this.diagram)this.drawAirframe(v);
    if(!this.grid||!v)return;
    let out=[];
    if(this.tab==='flight')out=[
      [this.label('동역학 모델','Dynamics model'),solver],
      ...FLIGHT_CHANNELS.map(([k,ko,en,u])=>[this.label(ko,en)+' ('+u+')',fmt(val(s,k))]),
      ...Object.entries(s.sensors??{}).flatMap(([sensor,obj])=>this.readouts('sensors.'+sensor,obj))];
    if(this.tab==='aero')out=[...WIND_CHANNELS.map(([k,ko,en,u])=>
      [this.label(ko,en)+' ('+u+')',fmt(val(s,k))]),...this.readouts('vdt.aero',v.aero),
      ...['gear_wow','rates_deg_s','tilt_from_vertical_deg','surface_deg','reference_shift_chords'].map(key=>this.readout('vdt.'+key,v[key]))];
    if(this.tab==='power')out=Object.keys(PACK_SIGNALS).filter(key=>key in v.battery)
      .map(key=>this.readout('vdt.battery.'+key,v.battery[key]));
    for(const [key,cells] of this.driveCells??[])cells.forEach((cell,i)=>{
      updateReadout(cell,fmt(v.drives?.[i]?.[key]));
    });
    if(this.tab==='control'){
      const control=v.control,mode=this.studio.config.modes[s.mode];
      const limit=TILT_LIMITS[control.tilt_limit];
      const manual=['idle','manual','complete','failed'].includes(s.mission?.test_phase);
      const blocked=Boolean(s.paused||s.phase!=='flying'||!manual);
      for(const b of this.tiltButtons??[]){
        const disabled=blocked && !(b===this.verticalTilt && canResumeVdtLanding(s));
        if(b.disabled!==disabled)b.disabled=disabled;
      }
      const preset=control.preset??'standard',flown=gainSignature(control.gains??this.meta?.defaults);
      if(flown===this.gainsSent){this.gainsShown=flown;this.gainsSent=null;}
      // A preset brings its own gains, also when pressed again: rebuild the inputs from the flown values.
      // Gains this form sent itself do not rebuild, so unsent edits in other fields stay.
      if(this.presetButtons?.length&&(this.presetShown!==preset||flown!==this.gainsShown)){this.buildTab();return;}
      const locked=this.label('자동 시험 중 변경 불가','Fixed during an automatic test');
      for(const b of this.presetButtons??[]){
        const pressed=String(b.dataset.preset===preset), title=manual?b.dataset.summary:locked;
        if(b.getAttribute('aria-pressed')!==pressed)b.setAttribute('aria-pressed',pressed);
        if(b.disabled!==!manual)b.disabled=!manual;
        if(b.title!==title)b.title=title;
      }
      if(this.verticalTilt){
        const title=s.phase==='landing'?this.label('착륙 취소','Cancel landing'):this.label('수직 0°','Vertical 0°');
        if(this.verticalTilt.textContent!==title)this.verticalTilt.textContent=title;
      }
      out=[
        [this.label('조종 모드','Handling mode'),mode?this.studio.label(mode):'—'],
        [this.label('롤 지령 / 실제 (°)','Roll target / actual (°)'),fmt(control.roll_ref_deg)+' / '+fmt(s.roll_deg)],
        [this.label('피치 지령 / 실제 (°)','Pitch target / actual (°)'),fmt(control.pitch_ref_deg)+' / '+fmt(s.pitch_deg)],
        [this.label('방위 지령 / 실제 (°)','Heading target / actual (°)'),fmt(control.heading_ref_deg)+' / '+fmt(s.heading_deg)],
        [this.label('롤 / 피치 / 요 각속도 (°/s)','Roll / pitch / yaw rates (°/s)'),v.rates_deg_s.map(fmt).join(' / ')],
        [this.label('수동 틸트 요청 (°)','Manual tilt request (°)'),control.manual_tilt_deg==null?this.label('자동','Auto'):fmt(control.manual_tilt_deg)],
        [this.label('틸트 지령 (°)','Tilt target (°)'),fmt(control.tilt_ref_deg)],
        ...[this.label('왼쪽 목표 / 실제 (°)','Left target / actual (°)'),this.label('오른쪽 목표 / 실제 (°)','Right target / actual (°)')]
          .map((label,i)=>[label,fmt(v.tilt_target_from_vertical_deg?.[i])+' / '+fmt(v.tilt_from_vertical_deg[i])]),
        [this.label('왼쪽 / 오른쪽 힌지 속도 (°/s)','Left / right hinge rate (°/s)'),
          [0,1].map(i=>fmt(v.tilt_rate_deg_s?.[i])).join(' / ')],
        ...SURFACE_CHANNELS.map(([k,ko,en],i)=>
          [this.label(ko,en)+' '+this.label('지령 / 실제 (°)','target / actual (°)'),
           fmt(v.surface_cmd_deg?.[i])+' / '+fmt(val(s,k))]),
        [this.label('에일러론 / 왼쪽 / 오른쪽 한계 (°)','Aileron / left / right travel (°)'),
          v.surface_limit_deg?.map(value=>'±'+fmt(value)).join(' / ')??'—'],
        [this.label('틸트 제한 요인','Tilt limit'),limit?this.label(...limit):'—'],
        ...this.readouts('vdt.control',Object.fromEntries(Object.entries(control).filter(([k])=>
          !['gains','roll_ref_deg','pitch_ref_deg','heading_ref_deg','manual_tilt_deg','tilt_ref_deg','tilt_limit','preset','transition'].includes(k)))),
        ...this.readouts('vdt.control.gains',control.gains),...this.readouts('mission.metrics',s.mission?.metrics),
      ];
    }
    if(this.tab==='raw')out=Array.from(this.watch,k=>[k,fmt(v.raw[k])]);
    this.setRows(out);
  }
  drawAirframe(v){
    if(this.diagram.hidden!==!v)this.diagram.hidden=this.thrustDiagram.hidden=!v;
    if(!v)return;
    const drawing=canvas=>{
      const ctx=canvas.getContext('2d');
      ctx.setTransform(2,0,0,2,0,0);ctx.clearRect(0,0,200,200);
      ctx.lineJoin='round';ctx.lineCap='round';ctx.font='13px sans-serif';
      return ctx;
    };
    const c=drawing(this.diagram);
    const theme=this.doc.documentElement.dataset?.theme;
    if(!this.airframeColors||this.airframeColors.theme!==theme){
      const style=this.win.getComputedStyle?.(this.diagram);
      const color=name=>style?.getPropertyValue('--adt-color-'+name).trim()||'currentColor';
      this.airframeColors={theme,text:color('text-1'),axis:color('text-2'),actual:color('accent'),cue:color('status-ok')};
    }
    const {text,axis,actual}=this.airframeColors;
    // Front-left is M3, front-right is M1. Each dial is drawn from vertical.
    const radians=angle=>angle*Math.PI/180;
    for(const [i,x,label] of [[0,22,this.label('왼쪽','Left')+' M3'],[1,119,this.label('오른쪽','Right')+' M1']]){
      const tilt=v.tilt_from_vertical_deg[i],target=v.tilt_target_from_vertical_deg?.[i];
      c.save();c.translate(x,85);c.fillStyle=text;c.fillText(label,-6,-65);
      c.strokeStyle=axis;c.lineWidth=2;c.beginPath();c.arc(0,0,46,-Math.PI/2,0);c.stroke();
      for(let angle=0;angle<=90;angle+=15){
        c.save();c.rotate(radians(angle));c.beginPath();c.moveTo(0,-46);c.lineTo(0,angle%45?-49:-52);c.stroke();c.restore();
      }
      if(Number.isFinite(target)){
        c.save();c.rotate(radians(target));c.strokeStyle=text;c.lineWidth=3;
        c.beginPath();c.moveTo(0,-42);c.lineTo(0,-54);c.stroke();c.restore();
      }
      if(Number.isFinite(tilt)){
        c.save();c.rotate(radians(tilt));c.strokeStyle=actual;c.lineWidth=4;
        c.beginPath();c.moveTo(0,0);c.lineTo(0,-34);c.stroke();c.lineWidth=2;
        c.beginPath();c.moveTo(-11,-35);c.lineTo(11,-35);c.stroke();c.restore();
      }
      c.fillStyle=actual;c.font='bold 15px sans-serif';
      c.fillText(Number.isFinite(tilt)?tilt.toFixed(1)+'°':'—',-6,23);
      c.font='13px sans-serif';c.fillStyle=axis;
      const rate=v.tilt_rate_deg_s?.[i];
      c.fillText(Number.isFinite(rate)?rate.toFixed(1)+'°/s':'—',-6,40);
      c.fillStyle=text;
      c.fillText(Number.isFinite(target)?target.toFixed(1)+'°':'—',14,61);
      c.lineWidth=3;c.beginPath();c.moveTo(-4,56);c.lineTo(4,56);c.strokeStyle=text;c.stroke();
      c.restore();
    }
    c.fillStyle=actual;c.fillText(this.label('실제','Actual'),16,184);
    c.fillStyle=text;c.fillText(this.label('목표','Target'),70,184);
    c.fillStyle=axis;c.fillText(this.label('수직 기준','Vertical 0°'),124,184);
    this.drawThrust(drawing(this.thrustDiagram),v);
  }
  drawThrust(c,v){
    const {text,axis,actual,cue}=this.airframeColors;
    c.save();c.translate(100,88);
    c.strokeStyle=axis;c.lineWidth=2;c.beginPath();
    c.moveTo(0,-42);c.lineTo(0,43);c.moveTo(-70,0);c.lineTo(70,0);
    c.moveTo(-26,34);c.lineTo(0,46);c.lineTo(26,34);c.stroke();
    for(const [i,x,y] of [[0,43,-25],[1,-42,26],[2,-42,-25],[3,43,26]]){
      c.beginPath();c.ellipse(x,y,15,5,0,0,2*Math.PI);c.strokeStyle=axis;c.stroke();
      c.fillStyle=actual;const load=Math.min(1.3,Math.max(0,v.drives[i].thrust_n/(this.studio.model.mass_kg*9.80665/4)));
      c.fillRect(x-2,y-20*load,4,20*load);c.fillStyle=text;c.fillText('M'+(i+1),x+11,y-7);
    }
    const flap=(x,y,angle)=>{
      c.save();c.translate(x,y);c.rotate(angle*Math.PI/180);c.strokeStyle=cue;c.lineWidth=4;
      c.beginPath();c.moveTo(-9,0);c.lineTo(9,0);c.stroke();c.restore();
    };
    const [ail,left,right]=v.surface_deg;flap(-61,1,ail);flap(60,1,-ail);
    flap(-23,37,22+left);flap(23,37,-22-right);
    c.restore();
    c.textAlign='center';c.fillStyle=text;c.fillText(this.label('추력과 조종면','Thrust and surfaces'),100,184);
    c.textAlign='start';
  }
}
