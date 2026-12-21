import {endpoint,escapeText as esc,btn,ico,icon,choices,fact,stages,layoutNames,smart,num} from './instruments.js';
import {recordTilt,nextTilt,sweepPeriod} from './tilt_survey.js';
import {isDriven} from './powered_wake.js';
import {volumeLegend,labelGrid} from './volume_display.js';
import {changeInlet,syncInlet,inletLabel} from './wind_controls.js';
import {inletVector} from './section_geometry.js';
import {flightField} from './flight_flow.js';
import {showFlightReadings} from './flight_wind.js';
import {defaultDrive,changeDrive,driveBar,updatePowered} from './powered_controls.js';
import {showSurface,showProbe,pressureReference,previewTunnel} from './pressure_display.js';
import {compareBar,hasProposal,isStudy,canApply} from './design_comparison.js';
import {readProgress} from './tuning_review.js';
import {staticThrust,hoverSetting,showThrust,thrustBar,adjustStand,changeLoad} from './thrust_test.js';
import {articleName,changeArticle,specimenReadings} from './test_article.js';
import {inspection} from './inspection.js';
import {pollQueue} from './controller_review.js';
import {openDesign,wantedDesign} from '../../../../platform/web/shell/flight_lab_link.js';
import {LabSound} from './lab_sound.js';

const theme=new URL('./studio.css',import.meta.url).href;
export function labStyle(document,signal){
  const found=document.querySelector('link[data-flight-lab]');
  if(found?.sheet)return;
  const link=found??document.createElement('link');
  return new Promise((resolve,reject)=>{
    const opts={once:true,signal};
    link.addEventListener('load',resolve,opts);
    link.addEventListener('error',()=>{
      link.remove();reject(new Error('studio.css'));
    },opts);
    if(!found){
      link.rel='stylesheet';link.href=theme;link.dataset.flightLab='';
      document.head.append(link);
    }
  });
}
const copy=value=>JSON.parse(JSON.stringify(value));
const same=(a,b)=>Object.keys(a??{}).every(k=>a[k]===b?.[k])&&Object.keys(a??{}).length===Object.keys(b??{}).length;
const modelKeys=new Set(['name','accent','skin','airframe','shell','body_style','blade_set','seats','length_m','width_m','span_m','area_m2',
  'diameter_m','cg_pct','wing_pct','wing_height','dihedral_deg','incidence_deg','sweep_deg','fin_ratio','tail_ratio']);
const casesNoTilt=new Set(['transition','reverse']);

export async function request(action,payload,signal,onProgress){
  const r=await fetch(endpoint+action,{signal,cache:'no-store',...(payload?{method:'POST',
    headers:{'Content-Type':'application/json',...(onProgress?{Accept:'application/x-ndjson'}:{})},body:JSON.stringify(payload)}:{})});
  if(!r.ok){
    const problem=await r.json().catch(()=>({}));
    throw Error(problem.detail??problem.message??('Aircraft Analysis · HTTP '+r.status));
  }
  if(onProgress&&r.headers.get('content-type')?.startsWith('application/x-ndjson'))return readProgress(r,onProgress);
  return action==='portrait'?r.blob():action==='preview'?r.arrayBuffer():r.json();
}

export function sampleAt(trial,time){
  const index=time*10-1;
  const i=Math.max(0,Math.min(trial.frames.length-1,Math.abs(index-Math.round(index))<1e-8?Math.round(index):index));
  const a=trial.frames[Math.floor(i)],b=trial.frames[Math.ceil(i)],k=i-Math.floor(i);
  if(!k||a.stage!==b.stage)return a;
  const f={...a,time_s:time};
  for(const key of ['tilt_deg','roll_deg','pitch_deg','altitude_m','speed_mps','power_kw','alpha_deg','battery_pct','saturation',
                    'east_m','north_m','downwash_mps','climb_mps','north_mps','east_mps','wing_lift_n']){
    if(Number.isFinite(a[key])&&Number.isFinite(b[key]))f[key]=a[key]+(b[key]-a[key])*k;
  }
  const turn=(b.heading_deg-a.heading_deg+540)%360-180;
  f.heading_deg=(a.heading_deg+turn*k+360)%360;
  if(a.rotors_rpm&&b.rotors_rpm&&a.failed_motor===b.failed_motor){
    for(const field of ['rotors_rpm','rotor_thrust_n','rotor_induced_mps']){
      if(a[field]&&b[field])f[field]=a[field].map((v,j)=>v+(b[field][j]-v)*k);
    }
  }
  if(f.wind_ned_mps){
    const [n,e,d]=f.wind_ned_mps;
    f.airspeed_mps=Math.hypot(f.north_mps-n,f.east_mps-e,f.climb_mps+d);
  }
  return f;
}

export class FlightLab{
  constructor({document,window,host,language}){
    Object.assign(this,{document,window,host});
    this.lang=language==='en'?'en':'ko';
    this.t=(ko,en)=>this.lang==='en'?en:ko;
    this.tab='models';this.part='body';this.scope='all';this.chart='altitude_m';
    this.options={elevation:0,temp:15,alpha:4,case:'mission',wind:0,height:20,motor:1,tilt:0,goal:'range'};
    this.marks=false;this.spin=false;this.flow=false;this.flowStyle='line';this.tunnelStyle='line';this.pressure=true;this.rake='overview';
    this.alive=true;this.playing=false;this.playhead=0;this.rate=2;
    this.undo=[];this.redo=[];this.generation=0;
    this.events=new AbortController();
  }
  get wakeEnabled(){
    return this.tab==='tunnel'&&this.flow&&(this.piece?.speed??this.stats?.tunnel?.speed)>.04&&
      (!!this.piece||!['front','rotor'].includes(this.rake));
  }
  get inSection(){return this.wakeEnabled&&this.stage?.navigation.view==='section';}
  get unsaved(){return !this.saved||!same(this.saved.design,this.d);}
  get modified(){return !same(this.base,this.d);}
  get frame(){return this.trial&&this.tab==='flight'?sampleAt(this.trial,this.playhead):null;}
  query(s){return this.root.querySelector(s);}
  async start(){
    this.host.studioFrame?.scene();
    const t=this.t;
    this.root=this.document.createElement('section');this.root.className='fl-studio';this.root.lang=this.lang;
    this.root.innerHTML=`<section class="fl-stage">
      <div class="fl-view" aria-label="${t('3D 풍동','3D test section')}"></div>
      <div class="fl-hint-walk" role="status" hidden></div>
      <header class="fl-cap"><div class="fl-title"></div>
        <div class="fl-tools">
          ${ico('view:orbit',t('3D 보기','3D view'),'cube')}${btn('view:section',t('단면','Slice'),'layers','fl-slice','hidden')}<details class="fl-views">
            <summary aria-label="${t('시점 선택','Choose view')}" title="${t('시점 선택','Choose view')}">${icon('camera')}</summary>
            <div>
              ${btn('view:top',t('위에서','Top'),'layers')}
              ${btn('view:front',t('정면','Front'),'plane')}
              ${btn('view:side',t('측면','Side'),'eye')}
              ${btn('view:inlet',t('송풍구','Inlet'),'camera')}
              ${btn('view:walk','<span>'+t('실내 이동','Explore')+'</span>','orbit','fl-explore')}
            </div>
          </details>
          <i></i>${ico('flow',t('유선 표시','Show airflow'),'forecast')}${ico('marks',t('무게중심과 회전면','CG and rotor disks'),'locate')}
          ${ico('expand',t('화면 확장','Expand stage'),'expand')}
        </div></header>
      <div class="fl-overlays"></div><div class="fl-volume" hidden></div><div class="fl-base"></div>
      <div class="fl-cp-scale" hidden></div><div class="fl-probe" role="status" hidden></div>
      <div class="fl-message" role="status" aria-live="polite" hidden></div>
    </section>
    <section class="fl-panel">
      <header class="fl-file">${btn('shelf',t('내 설계','My designs'),'library','fl-plain')}
        <span></span>${ico('undo',t('실행 취소','Undo'),'undo')}${ico('redo',t('다시 실행','Redo'),'redo')}
        ${btn('save',t('저장','Save'),'save','fl-save')}</header>
      <nav class="fl-tabs"></nav>
      <div class="fl-scroll"><div class="fl-controls"></div></div>
      <footer class="fl-footer"></footer>
      <div class="fl-wait" hidden><div class="fl-spinner"></div><span role="status"></span></div>
    </section>`;
    this.host.append(this.root);
    this.sound=new LabSound({window:this.window,document:this.document,lab:this,root:this.root});
    const opts={signal:this.events.signal};
    // A value is committed on blur. Don't remove the button under a pointer
    // when the server answers between pointerdown and click.
    const views=this.query('.fl-views');
    this.root.addEventListener('pointerdown',e=>{
      this.pressing=!!e.target.closest('[data-do]');
      if(!views.contains(e.target))views.open=false;
    },opts);
    views.addEventListener('focusout',e=>{if(e.relatedTarget&&!views.contains(e.relatedTarget))views.open=false;},opts);
    for(const name of ['pointerup','pointercancel'])this.window.addEventListener(name,()=>{this.pressing=false;},opts);
    this.root.addEventListener('click',e=>{
      const plot=e.target.closest('[data-flight-plot]');
      if(plot&&this.frame){
        const rect=plot.getBoundingClientRect();
        this.playhead=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*this.trial.result.duration_s;
        this.playing=false;this.telemetry(true);this.pose();return;
      }
      const target=e.target.closest('[data-do]');if(target&&!target.disabled)this.act(target.dataset.do);
    },opts);
    this.root.addEventListener('change',e=>this.changed(e.target,true),opts);
    this.root.addEventListener('toggle',e=>{
      if(e.target.open&&e.target.matches('.fl-rotor-results'))updatePowered(this);
    },{...opts,capture:true});
    this.root.addEventListener('input',e=>this.changed(e.target,false),opts);
    this.root.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&e.target.matches('input:not([type=range])'))e.target.blur();
    },opts);
    this.window.addEventListener('keydown',e=>{
      if(this.host.hidden||e.key!=='Escape')return;
      if(views.open){
        e.preventDefault();e.stopImmediatePropagation();views.open=false;views.querySelector('summary').focus();
      }else if(this.stage?.navigation.walking){
        e.preventDefault();e.stopImmediatePropagation();this.stage.look('orbit');
      }else if(this.root.dataset.large){
        e.preventDefault();e.stopImmediatePropagation();this.act('expand');
      }
    },{...opts,capture:true});
    this.document.addEventListener('visibilitychange',()=>{
      if(this.document.hidden)this.stage?.pause();else if(!this.suspended)this.stage?.resume();
      this.previewClock();
      if(!this.document.hidden)void pollQueue(this,request);
    },opts);
    const prepare=async()=>{
      const engine=import('./tunnel.js').catch(()=>null);
      // Size the viewport only after its grid is laid out. An unstyled canvas
      // otherwise produces a valid but 150-pixel-high first frame on a slow link.
      const [book,module]=await Promise.all([request('catalog',null,opts.signal),engine,
        labStyle(this.document,opts.signal)]);
      this.book=book;
      if(!this.alive)return;
      if(module){
        try{
          const prepared=await module.prepareChamber(opts.signal);
          this.stage=new module.Tunnel(prepared,this.query('.fl-view'),dt=>this.tick(dt),id=>this.cameraMode(id),
            data=>{
              if(!this.alive)return;
              if(this.spin&&this.tab==='tunnel'){
                // The sweep may have requested the next pose by the time
                // the current frame paints. Show the completed angle only.
                if(this.pendingTilt!=null&&data.tilt===this.pendingTilt&&data.tilt===this.options.tilt){
                  for(const el of this.root.querySelectorAll('input[data-key="tilt"]'))el.value=data.tilt;
                }
                this.pendingTilt=null;
                recordTilt(this,data);
              }
              showSurface(this);
            },hit=>showProbe(this,hit),index=>{
              if(!this.alive||this.tab!=='thrust'||this.busy)return;
              const s=this.stand;
              s.auto=s.paused=false;
              s.target=s.target===String(index)?'all':String(index);
              showThrust(this,true);
            },()=>{
              if(!this.alive)return;
              if(this.stage.navigation.view==='section')this.stage.look('orbit');
              this.query('[data-do="view:section"]').disabled=true;
              this.notify(t('단면 와류 계산을 중지했습니다. 유선과 연무는 계속 사용할 수 있습니다.',
                'Section wake stopped. Lines and smoke remain available.'),true);
            });
          this.stage.renderer.domElement.setAttribute('aria-label',t('3D 풍동 내부','3D wind tunnel interior'));
        }
        catch(error){
          if(!this.alive)return;
          console.warn('Flight Lab WebGL:',error.message);
        }
      }
      if(!this.stage){
        this.root.dataset.preview='true';
        this.query('.fl-view').innerHTML=`<img class="fl-fallback" alt=""><p>${t('WebGL을 사용할 수 없어 미리보기로 표시합니다.','WebGL unavailable. Showing a preview.')}</p>`;
      }
      const wanted=wantedDesign(this.window,'test');
      const incoming=this.book.designs.find(m=>m.id===wanted);
      if(book.shared)this.query('[data-do="shelf"]').lastChild.textContent=t('공유 설계','Shared');
      await this.select(incoming??book.presets.find(row=>row.id==='kp2a')??book.presets[0],!!incoming);
      if(wanted&&!incoming)this.notify(t('이 계정에서 저장한 기체를 찾을 수 없습니다.','Saved aircraft not found for this account.'),true);
      this.enteredAt=Date.now();
      void pollQueue(this,request);
      if(!this.alive)return;
      if(this.stage){
        await this.stage.firstFrame;
        if(this.alive)this.stage.prepareTunnel();
      }
      else await this.query('.fl-fallback')?.decode?.();
    };
    // If a request stalls, let the shell offer a retry before the page's boot deadline.
    let timer;
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error(t('기체 준비 시간 초과','Aircraft preparation timed out'))),25000);
    });
    try{
      await Promise.race([prepare(),timeout]);
      return this;
    }catch(error){
      this.destroy();
      error.uiHint=t('비행체 분석 자료를 열 수 없습니다. 서버와 화면 버전을 확인하세요.','Could not open Aircraft Analysis. Check the dashboard version.')+' '+error.message;
      throw error;
    }finally{clearTimeout(timer);}
  }
  cameraMode(id){
    const view=this.query('.fl-view'),wasSection=view.dataset.view==='section';
    view.dataset.view=id;
    if(this.stage&&this.stats&&(wasSection||id==='section')){
      this.stage.surface.probe?.(null);
      this.top();showSurface(this);
    }
    this.root.querySelectorAll('.fl-tools [data-do^="view:"]').forEach(btn=>{
      btn.setAttribute('aria-pressed',String(btn.dataset.do==='view:'+id));
    });
    const tip=this.query('.fl-hint-walk');
    tip.hidden=id!=='walk';
    const title=this.query('.fl-explore span');
    title.textContent=tip.hidden?this.t('실내 이동','Explore'):this.t('이동 종료','Exit');
    if(!tip.hidden)tip.textContent=this.window.matchMedia('(pointer: coarse)').matches?
      this.t('왼쪽 드래그 이동 · 오른쪽 드래그 둘러보기','Drag left to move · Drag right to look'):
      this.t('WASD 이동 · Q/E 높이 · 드래그 둘러보기 · Esc 복귀','WASD move · Q/E height · Drag to look · Esc exit');
  }
  async select(item,saved=false,duplicate=false){
    this.piece=null;this.editing=false;this.preset=saved?null:item.id;
    this.saved=saved&&!duplicate?copy(item):null;
    this.d=copy(item.design);
    if(duplicate)this.d.name=this.d.name.slice(0,27)+' 02';
    this.base=copy(this.d);
    this.undo=[];this.redo=[];this.history=[];
    this.inlet={azimuth:0,elevation:0};this.draggingInlet=false;
    this.weather={speed:0,azimuth:-90,elevation:0};
    this.flightArrows=true;this.flightPressure=false;
    this.rake='overview';this.cpBase=null;this.cpStation=null;this.stand=null;
    this.drive=defaultDrive(this.d);this.sweep=null;this.survey=null;this.draggingDrive=false;
    this.part='body';this.tab='models';this.review=null;this.flow=false;this.spin=false;this.lastSpeed=this.d.cruise_mps;
    Object.assign(this.options,{speed:this.d.cruise_mps,motor:1,tilt:0,case:'mission'});
    this.clearTrial();
    this.query('.fl-scroll').scrollTop=0;
    await this.refresh(true,true);
    if(this.saved)this.fetchHistory();
  }
  async fetchHistory(){
    const id=this.saved?.id;
    if(!id)return;
    const list=await request('designs/'+id+'/tests',null,this.events.signal).catch(()=>[]);
    if(this.alive&&this.saved?.id===id){this.history=list;if(this.tab==='flight')this.panel();}
  }
  remember(){
    this.undo.push(copy(this.d));if(this.undo.length>40)this.undo.shift();this.redo=[];
  }
  apply(d){
    if(same(d,this.d)){
      if(this.review){this.review=null;this.panel();}
      return;
    }
    this.remember();this.d=copy(d);
    this.options.motor=1;this.options.speed=this.d.cruise_mps;
    this.review=null;this.clearTrial();
    void this.refresh(true,true);
  }
  clearTrial(){
    if(this.tab==='flight')this.flow=false;
    this.upcoming=[];this.playing=false;this.trial=null;this.playhead=0;this.previewClock();
  }
  resetWeather(){
    if(this.trial){
      this.clearTrial();
      this.pose();this.panel(true);this.bottom();
    }
  }
  changed(el,final){
    const {key,choice}=el.dataset;
    if(!this.d||this.busy)return;
    if(el.dataset.article)return changeArticle(this,el,final);
    if((this.tab==='tunnel'||this.tab==='flight')&&el.dataset.inlet){
      changeInlet(this,el,final);
      if(final&&this.tab==='tunnel')this.panel();
      return;
    }
    if(this.tab==='flight'&&key==='wind_speed_mps'){
      if(el.type==='number'&&!final)return;
      if(!el.validity.valid||!Number.isFinite(el.valueAsNumber)){
        el.value=this.weather.speed;
        this.notify(this.t('외부 풍속 범위','Wind speed range')+' 0–14 m/s',true);return;
      }
      this.weather.speed=el.valueAsNumber;
      for(const e of this.root.querySelectorAll('[data-key="wind_speed_mps"]'))if(e!==el)e.value=el.value;
      if(final)this.resetWeather();
      return;
    }
    if(this.tab==='tunnel'&&this.spin&&el.dataset.wake)return changeDrive(this,el,final);
    if(key==='tilt'){
      this.pendingTilt=null;
      if(this.sweep)this.stopSweep();
    }
    if(this.tab==='thrust'&&el.dataset.stand)return adjustStand(this,el,final);
    if(el.dataset.seek!==undefined){
      this.playhead=Number(el.value);this.playing=false;this.telemetry(true);this.pose();return;
    }
    if(choice&&final){
      if(choice==='volume'){
        this.stage.volume.choose(Number(el.value));this.pose();this.panel();
      }
      if(choice==='rake'){this.rake=el.value;this.pose();this.panel();}
      if(choice==='layout')this.layout(el.value);
      if(choice==='body_style'||choice==='blade_set'){
        const next=copy(this.d);
        if(el.value)next[choice]=el.value;else delete next[choice];
        this.apply(next);
      }
      if(choice==='motor'){this.options.motor=Number(el.value);this.clearTrial();this.panel();this.bottom();this.pose();}
      return;
    }
    if(!key)return;
    let value=el.value;
    if(key==='name'){
      if(!final)return;
      value=value.trim();
      if(!value||!/^[\p{L}\p{N}_ .·+\-]{1,32}$/u.test(value)){
        el.value=this.d.name;this.notify(this.t('기체명은 문자와 숫자, 공백, . · + - _ 로 작성하세요.','Use letters, numbers, spaces and . · + - _.'),true);return;
      }
    }else if(el.type!=='color'){
      if(el.type==='number'&&!final)return;
      if(!value||!el.validity.valid||key==='seats'&&!Number.isInteger(Number(value))){
        el.value=(this.d[key]??this.options[key])*Number(el.dataset.factor);
        this.notify(this.t('허용 범위를 확인하세요.','Check the limits.')+' '+el.min+'–'+el.max,true);return;
      }
      const linked=this.query('#fl-'+key);
      if(linked!==el&&linked)linked.value=value;
      value=Number(value)/Number(el.dataset.factor);
    }
    if(Object.hasOwn(this.d,key)){
      if(this.d[key]!==value){
        if(!this.editing)this.remember();
        this.editing=!final;this.d[key]=value;
        this.changedMesh||=modelKeys.has(key);
        if(key==='cruise_mps')this.options.speed=value;
        if(key==='seats'&&!value)delete this.d.body_style;
        if(key==='seats'&&this.d.shell&&!this.book.presets.some(p=>p.design.shell===this.d.shell&&p.design.seats===value)){
          this.detachShell(this.d);
          this.notify(this.t('좌석 수에 맞춰 맞춤형 동체로 변경했습니다.','Switched to a custom fuselage for this seat count.'));
        }
      }
    }else this.options[key]=value;
    if(final)this.editing=false;
    this.clearTrial();clearTimeout(this.changeTimer);
    this.draggingWind=false;
    if(this.tab==='tunnel'&&this.stage&&!this.changedMesh&&el.type==='range'&&['alpha','speed','tilt'].includes(key)&&!final){
      this.draggingWind=true;
      return;
    }
    if(!final)this.changeTimer=setTimeout(()=>this.refresh(this.changedMesh,false),110);
    else void this.refresh(this.changedMesh,true);
  }
  detachShell(d){
    // Retain the donor cabin and gear when only the lift layout changes.
    if(d.seats&&this.book.visual_parts?.body_style?.includes(d.shell))d.body_style=d.shell;
    delete d.shell;
  }
  layout(value){
    const preset=this.book.presets.find(p=>p.design.airframe===value);
    if(!preset)return;
    const src=this.d;
    // Within a family compare arrangements at equal geometry. Crossing to a winged
    // configuration sizes an initial wing by the reference's similarity ratios.
    const d={...src,airframe:value};
    if(value!==src.airframe)this.detachShell(d);
    if(!value.startsWith('vtol-'))d.area_m2=0;
    else if(!d.area_m2){
      const ref=preset.design;
      d.area_m2=Math.min(145,Math.max(.025,+(ref.area_m2*(src.span_m/ref.span_m)**2).toFixed(3)));
    }
    this.preset=null;this.apply(d);
  }
  async refresh(mesh=true,redraw=true){
    this.draggingWind=false;
    clearTimeout(this.changeTimer);
    const seq=++this.generation;
    this.calc?.abort();this.calc=new AbortController();
    const {signal}=this.calc;
    const active=()=>this.alive&&this.generation===seq;
    const d=copy(this.d),body={design:d,options:{...this.options}};
    const visual=mesh||this.changedMesh||(this.stage?!this.stage.model:!this.portrait);
    if(visual)this.changedMesh=true;
    try{
      const [r,model]=await Promise.all([request('examine',body,signal),visual?request(this.stage?'preview':'portrait',body,signal):null]);
      if(!active())return;
      if(r.geometry.tilt_count===0&&casesNoTilt.has(this.options.case))this.options.case='mission';
      if(!r.geometry.wing&&this.part==='wing')this.part='body';
      if(!r.geometry.wing&&['wing','tail'].includes(this.rake))this.rake='all';
      if(model&&this.stage){
        // The warm-up and the first interactive solve must see the same
        // inlet. Read it again after load in case the user moved it.
        r.tunnel.inlet=this.inlet;
        await this.stage.load(model,d,r,active);
      }
      if(!active())return;
      r.tunnel.inlet=this.inlet;
      this.stats=r;this.changedMesh=false;this.stage?.update(r,d);
      if(model&&!this.stage){
        if(this.portrait)URL.revokeObjectURL(this.portrait);
        this.portrait=URL.createObjectURL(model);
        const img=this.query('.fl-fallback');
        img.alt=d.name;img.src=this.portrait;
      }
      const focus=this.document.activeElement;
      if(redraw&&!this.pressing&&!focus?.matches('.fl-controls input[data-key]:not([type=range])')){
        // Pointer and keyboard ranges keep their focus after change. Repaint
        // the load charts and numbers for the committed value as well.
        const slider=focus?.matches('.fl-controls input[type=range]')?focus.dataset.key:null;
        this.panel();
        if(slider)this.query('input[type=range][data-key="'+slider+'"]')?.focus({preventScroll:true});
      }
      this.top();this.bottom();this.pose();
    }catch(error){
      if(!active()||error.name==='AbortError')return;
      this.notify(error.message,true);
      if(!this.stats)throw error;
    }
  }

  top(){
    const {t,d,stats:r}=this;
    this.query('.fl-title').innerHTML=`<small>${layoutNames(t)[d.airframe]} <i></i> ${d.seats?d.seats+t('인승',' seats'):t('무인','Uncrewed')}</small>
      <h1>${esc(d.name)}${this.modified?'<sup>•</sup>':''}</h1>`;
    const hint=[];
    let rotorHint;
    if(this.piece){
      this.query('.fl-title').innerHTML='<small>'+t('풍동 · 단독 시험','Tunnel · Isolated model')+'</small><h1>'+
        esc(articleName(this))+'</h1>';
    }
    this.root.toggleAttribute('data-piece',!!this.piece);
    this.query('[data-do="view:section"]').hidden=!this.wakeEnabled;
    if(this.inSection){
      hint.push(t('시계 방향','Clockwise'));
      rotorHint=t('반시계 방향','Counterclockwise');hint.push(rotorHint);
    }else if(this.piece){
      if(this.flow)hint.push(this.piece.speed?t('정면 송풍','Axial wind'):t('송풍 정지','Blower off'));
    }else if(this.tab==='thrust'&&this.stage){
      if(this.stand.arrows)hint.push(t('추력 방향','Thrust'));
      if(this.flow){rotorHint=t('유입류와 후류','Inflow and wake');hint.push(rotorHint);}
    }else if(this.flow&&this.stage){
      if(this.frame?.wind_ned_mps){
        hint.push(t('상대풍 · 감속 표시','Relative flow · slowed'));
        rotorHint=t('로터 후류','Rotor wake');hint.push(rotorHint);
      }else if(this.tab==='tunnel'&&this.rake==='front'){
        rotorHint=t('전방 로터 후류 · 감속 표시','Front wake · slowed');hint.push(rotorHint);
      }else if(this.tab==='tunnel'&&r.tunnel.speed>0){
        hint.push(inletLabel(t,this.inlet)+t(' · 감속 표시',' · slowed'));
        if(['overview','all','rotor'].includes(this.rake)){
          rotorHint=this.spin&&this.drive.power>0?t('로터 후류','Rotor wake'):t('로터 유입류','Rotor inflow');
          hint.push(rotorHint);
        }
      }
      else if(this.frame||r.tunnel.speed>0||this.spin)hint.push(t('추정 흐름 · 감속 표시','Estimated flow · slowed'));
      else hint.push(t('송풍 정지','Blower off'));
    }
    if(this.marks&&!this.piece){
      hint.push(t('무게중심','CG'));if(r.geometry.wing)hint.push(t('주익 공력중심','Wing AC'));
    }
    this.query('.fl-overlays').innerHTML=hint.map(label=>
      `<span${label===rotorHint?' data-flow="rotor"':''}>${label}</span>`).join('');
    if(this.frame?.wind_ned_mps)this.wakeLegend(this.frame);
    for(const action of ['flow','marks','expand']){
      const node=this.query('[data-do="'+action+'"]');
      node.setAttribute('aria-pressed',String(action==='expand'?!!this.root.dataset.large:this[action]));
      if(action==='expand')node.innerHTML=icon(this.root.dataset.large?'contract':'expand');
    }
    for(const k of ['undo','redo'])this.query('[data-do="'+k+'"]').disabled=!this[k].length;
    this.query('[data-do="save"]').disabled=!this.unsaved||!this.book.can_save||!!this.review;
    for(const name of ['flow','marks']){
      const tool=this.query('.fl-tools [data-do="'+name+'"]');
      if(tool)tool.disabled=!!this.stage?.proposal;
    }
    this.query('.fl-file>span').textContent=this.saved?'R'+this.saved.revision:'';
  }
  panel(reset=false){
    // The scroll container survives inspection changes. Reset it before
    // replacing its children to avoid a forced layout of every chart.
    if(reset)this.query('.fl-scroll').scrollTop=0;
    const t=this.t;
    const tabs=[['models',t('기체','Fleet'),'drone'],['tunnel',t('풍동','Tunnel'),'forecast'],
                ['control',t('제어','Control'),'yoke'],['flight',t('시험','Tests'),'play']];
    const active=this.tab==='shelf'||this.tab==='connect'?'models':this.tab==='thrust'?'tunnel':this.tab;
    this.query('.fl-tabs').innerHTML=tabs.map(([id,name,i])=>btn('tab:'+id,name,i,'',`aria-pressed="${active===id}"`)).join('');
    this.plotObserver?.disconnect();
    this.plotHidden=false;
    const open=reset?[]:[...this.root.querySelectorAll('details[data-fold][open]')].map(n=>n.dataset.fold);
    this.query('.fl-controls').innerHTML=inspection(this);
    for(const el of this.root.querySelectorAll('details[data-fold]'))el.open=open.includes(el.dataset.fold);
    if(this.piece)this.bottom();
    if(this.tab==='tunnel')syncInlet(this);
    const plot=this.query('.fl-section-output');
    if(plot&&this.window.IntersectionObserver){
      this.plotObserver??=new this.window.IntersectionObserver(entries=>{
        const latest=entries.at(-1);
        if(!this.alive||latest?.target!==this.query('.fl-section-output'))return;
        const redraw=this.plotHidden&&latest.isIntersecting;
        this.plotHidden=!latest.isIntersecting;
        if(redraw&&this.sweep)showSurface(this);
      },{root:this.query('.fl-scroll'),rootMargin:'120px'});
      this.plotObserver.observe(plot);
    }
    showThrust(this);
    showSurface(this);
    if(this.frame)this.telemetry(true);
    const links=this.unsaved?t('저장 후 열기','Save & open'):t('다른 화면에서 열기','Open in');
    const i=tabs.findIndex(([id])=>id===active);
    const next=tabs[i+1];
    this.query('.fl-footer').innerHTML=this.review?.archived?
      btn('dismiss',t('제어로 돌아가기','Back to control'),'back','fl-wide'):
      this.review?.fromServer&&hasProposal(this)?
      btn('dismiss',t('돌아가기','Back'),'back')+btn('adopt',t('적용 및 저장','Apply & save'),'check','fl-accent'):
      this.review&&hasProposal(this)&&canApply(this.review)?
      btn('dismiss',t('돌아가기','Back'),'back')+btn('accept',t('적용','Apply'),'check','fl-accent'):
      this.review||this.tab==='connect'?
      btn('dismiss',t('편집으로 돌아가기','Back to editing'),'back','fl-wide'):
      (this.tab==='shelf'?btn('tab:models',t('기본 기체 선택','Browse templates'),'drone','fl-wide'):
      (next?btn('tab:'+next[0],next[1]+' '+icon('forward'),'', 'fl-accent'):'')+
      btn('connect',links,'external',next?'':'fl-accent',this.unsaved&&!this.book.can_save?'disabled':''));
    this.top();
  }
  bottom(){
    const {t,stats:r,d}=this;
    const node=this.query('.fl-base');
    if(this.piece){node.innerHTML=specimenReadings(this);return;}
    if(this.tab==='tunnel'&&this.spin){
      node.innerHTML=driveBar(t);updatePowered(this);return;
    }
    if(this.tab==='thrust'){
      node.innerHTML=thrustBar(t,!!this.stage);
      showThrust(this);
      return;
    }
    if(isStudy(this.review)&&this.stage?.proposal){
      node.innerHTML=compareBar(this);
      return;
    }
    if(this.frame){
      const duration=this.trial.result.duration_s;
      node.innerHTML=`<div class="fl-inflight"></div>
        <section class="fl-player">
        <div class="fl-playline">${btn('play','','play','fl-icon')}<strong></strong><span></span>
          ${choices('rate',[[1,'1×'],[2,'2×'],[4,'4×'],[8,'8×']],this.rate)}</div>
        <input aria-label="${t('시험 시각','Test time')}" data-seek type="range" min="0" step=".05" max="${duration}" value="${this.playhead}">
        <div class="fl-segments">${this.trial.segments.map(s=>btn('seek:'+s.start_s,stages(t)[s.stage],'','',`style="flex:${Math.max(.12,(s.end_s-s.start_s)/duration)}"`)).join('')}</div>
        </section>`;
      this.telemetry(true);
      return;
    }
    const air=this.tab==='tunnel'&&inletVector(r.tunnel,0);
    const cells=air?
      [[t('풍속','Wind'),smart(r.tunnel.speed),'m/s'],
       [air.along>=0?t('맞바람','Headwind'):t('뒷바람','Tailwind'),smart(Math.abs(air.along)*r.tunnel.speed),'m/s'],
       [air.w>0?t('왼쪽에서','From left'):t('오른쪽에서','From right'),smart(Math.abs(air.w)*r.tunnel.speed),'m/s'],
       [air.vertical>0?t('상승풍','Updraft'):t('하강풍','Downdraft'),smart(Math.abs(air.vertical)*r.tunnel.speed),'m/s']]:
      this.tab==='tunnel'?
      [[t('풍속','Wind'),smart(r.tunnel.speed),'m/s'],
       [t('동압','Dynamic pressure'),smart(r.tunnel.dynamic_pa),'Pa'],
       ...(r.geometry.wing?[[t('주익 양력','Wing lift'),smart(r.tunnel.lift_n),'N']]:[[t('공기 밀도','Density'),num(r.rho,3),'kg/m³']]),
       [t('항력','Drag'),smart(r.tunnel.drag_n),'N']]:
      [['MTOW',smart(d.mtow_kg,Number.isInteger(d.mtow_kg)?0:1),'kg'],
      [t('추력 중량비','Thrust / weight'),num(r.thrust_weight,2),'×'],
      [t('예상 체공','Hover estimate'),smart(r.hover_min),'min'],[t('예상 항속','Range estimate'),smart(r.range_km),'km']];
    node.innerHTML=`<div class="fl-inflight">${cells.map(c=>fact(...c)).join('')}</div>`+
      `<div class="fl-footnote"><span>${r.ready?icon('check'):icon('info')}${r.ready?t('개념 설계 · 추정값','Conceptual estimates'):t('설계 조건 확인','Review constraints')}</span>
        <span>${this.stage?t('드래그 회전 · 스크롤 확대','Drag to orbit · Scroll to zoom'):''}</span></div>`;
  }
  pose(continuous=false){
    const frame=this.frame,stepping=this.pendingTilt!=null;
    this.previewClock();
    this.upcoming=[];this.flightElapsed=0;
    if(!this.wakeEnabled&&this.stage?.navigation.view==='section')this.stage.look('orbit');
    if(this.piece){
      this.stage.setSpecimen(this.piece,this.flow?this.flowStyle:'off',this.pressure);
      showSurface(this);return;
    }
    if(frame)this.stage?.surface.cancelSweep();
    if(!this.stats.tunnel.speed&&!['front','overview'].includes(this.rake))this.rake='all';
    if(this.rake==='front'&&(!this.spin||!this.drive.power||
      !this.stats.geometry.motors.some((m,i)=>m.x>0&&!m.pusher&&isDriven(m,i,this.drive.target))))this.rake='all';
    const stand=this.tab==='thrust'?staticThrust(this.d,this.stats,this.stand):null;
    this.stage?.setFrame({frame,stand,drive:this.tab==='tunnel'&&this.spin?this.drive:null,arrows:frame?this.flightArrows:this.stand?.arrows,diskPressure:this.stand?.diskPressure,
      tilt:this.tab==='tunnel'?this.options.tilt:0,spin:frame?this.playing:this.spin,flow:this.flow,marks:this.marks,
      testing:this.tab==='tunnel',pressure:frame?this.flightPressure:this.pressure,rake:this.rake,lightFlow:this.tab==='models',wind:this.options.wind,smoke:this.flowStyle==='smoke',
      gustStart:this.trial?.segments.find(s=>s.stage==='gust')?.start_s??0,rate:this.rate});
    // During a sweep the complete field callback owns the readouts.
    // Rebuilding them for the previous angle on every request flickers.
    if(!continuous||!stepping&&!this.stage?.surface.busy)showSurface(this);
  }
  previewClock(){
    if(this.stage)return;
    this.window.cancelAnimationFrame(this.previewFrame);
    if(!this.alive||this.document.hidden||this.suspended||!this.playing||!this.frame)return;
    let last=performance.now();
    const advance=now=>{
      this.tick(Math.min(.1,Math.max(0,now-last)/1000));last=now;
      if(this.alive&&this.playing&&!this.suspended&&!this.document.hidden)this.previewFrame=this.window.requestAnimationFrame(advance);
    };
    this.previewFrame=this.window.requestAnimationFrame(advance);
  }
  wakeLegend(f){
    const key=this.query('.fl-overlays [data-flow="rotor"]');
    if(key)key.hidden=!f.rotor_induced_mps.some(speed=>speed>0);
  }
  telemetry(force=false){
    const f=this.frame;if(!f)return;
    const {t}=this;
    const now=performance.now();
    if(!force&&!f.wind_ned_mps&&now-this.shownAt<95)return;
    this.shownAt=now;
    const out=this.query('.fl-inflight');
    if(f.wind_ned_mps){this.wakeLegend(f);showFlightReadings(this,f);}
    const cells=f.wind_ned_mps?
      [[t('고도','Height'),num(f.altitude_m),'m'],[t('지상속도','Ground speed'),num(f.speed_mps),'m/s'],
       [t('대기속도','Airspeed'),num(f.airspeed_mps),'m/s'],[t('외부 풍속','Wind speed'),num(Math.hypot(...f.wind_ned_mps)),'m/s']]:
      [[t('고도','Height'),num(f.altitude_m),'m'],[t('수평 속도','Ground speed'),num(f.speed_mps),'m/s'],
       [t('출력','Power'),smart(f.power_kw),'kW'],[t('배터리','Battery'),num(f.battery_pct),'%']];
    if(force||out.children.length!==4)out.innerHTML=cells.map(c=>fact(...c)).join('');
    else cells.forEach((a,i)=>{
      const label=out.children[i].querySelector('b');
      if(label.textContent!==a[1])label.textContent=a[1];
    });
    const marker=this.query('.fl-cursor');
    marker?.setAttribute('transform','translate('+(2+291*this.playhead/this.trial.result.duration_s)+' 0)');
    this.root.querySelectorAll('[data-motor]').forEach((node,i)=>{
      const rpm=i===f.failed_motor?'OFF':num(f.rotors_rpm[i],0);
      if(node.textContent!==rpm)node.textContent=rpm;
      const failed=String(i===f.failed_motor);
      if(node.parentElement.dataset.failed!==failed)node.parentElement.dataset.failed=failed;
    });
    const player=this.query('.fl-player');
    if(!player)return;
    player.querySelector('input').value=this.playhead;
    if(force||player.dataset.phase!==f.stage){
      player.dataset.phase=f.stage;
      player.querySelector('strong').textContent=stages(t)[f.stage]+(f.failed_motor!=null?' · M'+(f.failed_motor+1)+' OFF':'');
      player.querySelectorAll('.fl-segments button').forEach((b,i)=>b.setAttribute('aria-pressed',String(this.trial.segments[i].stage===f.stage)));
    }
    player.querySelector('.fl-playline>span').textContent=num(this.playhead)+' / '+num(this.trial.result.duration_s)+' s';
    const toggle=player.querySelector('[data-do=play]');
    if(force){
      toggle.innerHTML=icon(this.playing?'pause':'play');
      toggle.setAttribute('aria-label',this.playing?t('일시정지','Pause'):t('재생','Play'));
    }
  }
  stopSweep(finished=false){
    if(!finished)this.stage?.surface.cancelSweep();
    this.sweep=null;
    const button=this.query('[data-do="wake:sweep"]');
    if(button)button.innerHTML=icon('play')+this.t('틸트 왕복','Tilt sweep');
  }
  advanceTilt(dt){
    const {sweep,stage:{surface}}=this;
    if(this.draggingWind||this.draggingDrive||this.draggingInlet){sweep.elapsed=0;return;}
    // Preserve fractional display time across frames. Keep any debt bounded
    // on slow devices so a stalled or background tab cannot fast-forward.
    sweep.elapsed=Math.min(2*sweepPeriod,sweep.elapsed+dt);
    if(surface.busy)return;
    const rate=Math.min(18,Math.max(4,this.d.tilt_rate||12));
    const next=nextTilt(sweep.angle??this.options.tilt,sweep.dir,rate);
    const after=next.done?null:nextTilt(next.angle,next.dir,rate);
    if(!surface.prepareSweep(this.stats,this.drive,next.tilt,after?.tilt)||sweep.elapsed+1e-9<sweepPeriod)return;
    sweep.elapsed-=sweepPeriod;
    sweep.angle=next.angle;sweep.dir=next.dir;
    this.pendingTilt=this.options.tilt=next.tilt;
    if(next.done){
      if(this.survey)this.survey.last=true;
      this.stopSweep(true);
    }
    this.pose(true);
    if(after&&!surface.busy){
      const following=after.done?null:nextTilt(after.angle,after.dir,rate);
      surface.prepareSweep(this.stats,this.drive,after.tilt,following?.tilt);
    }
  }
  advanceFlight(dt){
    const stage=this.stage,surface=stage.surface,queue=this.upcoming;
    const period=surface.noWorker ? .1 : sweepPeriod;
    const max=this.trial.result.duration_s;
    if(surface.busy)return;
    this.flightElapsed=Math.min(period*2,this.flightElapsed+dt);
    const fill=()=>{
      let time=queue.at(-1)?.time??this.playhead;
      while(queue.length<2&&time<max){
        time=Math.min(max,time+period*this.rate);
        const sample=sampleAt(this.trial,time);
        queue.push({time,sample,condition:flightField(this.stats,sample,this.d.area_m2)});
      }
      return queue.length&&surface.preparePair(queue[0].condition,queue[1]?.condition);
    };
    if(!fill()||this.flightElapsed+1e-9<period)return;
    this.flightElapsed-=period;
    const {time,sample,condition}=queue.shift();
    this.playhead=time;
    if(time>=max){
      this.playing=false;this.pose();this.telemetry(true);return;
    }
    stage.setReplay(sample,condition);
    if(!surface.busy)fill();
    this.telemetry();
  }
  tick(dt){
    this.sound?.update(dt);
    const volume=this.stage?.volume;
    if(volume){
      const active=volume.active&&!this.inSection;
      const changed=active!==this.gpuActive;
      if(changed||active&&performance.now()>(this.nextGauge??0)){
        this.gpuActive=active;
        this.nextGauge=performance.now()+140;
        const node=this.query('.fl-volume');
        node.hidden=!active;
        if(active)node.innerHTML=volumeLegend(this.t,volume);
        if(changed&&this.tab==='tunnel'){
          showSurface(this);
          if(active)labelGrid(this.t,volume,this.query('[data-choice="volume"]'));
        }
      }
    }
    if(this.tab==='tunnel'&&this.spin){
      if(this.sweep)this.advanceTilt(dt);
      if(this.draggingDrive&&!this.stage.surface.busy){
        this.draggingDrive=false;this.pose(true);
      }
    }
    // Coalesce pointer events at the solver boundary. Do not starve the
    // worker by superseding every result before it can become visible.
    if(this.draggingInlet&&this.tab==='tunnel'&&!this.stage?.surface.busy){
      this.draggingInlet=false;this.pose(true);this.top();
      if(!this.spin)this.bottom();
    }
    if(this.draggingWind&&this.tab==='tunnel'&&!this.stage?.surface.busy){
      this.draggingWind=false;
      this.stats=previewTunnel(this.d,this.stats,this.options);
      this.stage.update(this.stats);
      if(!this.spin)this.bottom();
      this.pose(true);
    }
    if(this.tab==='thrust'&&this.stand.auto){
      this.stand.power=Math.min(100,this.stand.power+dt*10);
      this.stand.auto=this.stand.power<100;
      showThrust(this);
    }
    if(!this.playing||!this.trial||this.tab!=='flight')return;
    if(this.stage?.replay)return this.advanceFlight(dt);
    const max=this.trial.result.duration_s;
    this.playhead=Math.min(max,this.playhead+dt*this.rate);
    if(this.playhead>=max){this.playing=false;this.pose();}
    if(this.stage)this.stage.sample=this.frame;
    this.telemetry(!this.playing);
  }
  notify(message,error=false){
    const node=this.query('.fl-message');if(!node)return;
    clearTimeout(this.toast);node.hidden=false;node.dataset.error=String(error);node.textContent=message;
    this.toast=setTimeout(()=>node.hidden=true,error?6500:2900);
  }
  waiting(label){
    this.busy=!!label;
    const node=this.query('.fl-wait');node.hidden=!label;
    node.querySelector('span').textContent=label||'';
    if(!node.querySelector('progress'))node.append(this.document.createElement('progress'));
    if(!label)node.querySelector('progress').removeAttribute('value');
    this.query('.fl-scroll').inert=this.busy;
    this.query('.fl-panel').setAttribute('aria-busy',String(this.busy));
  }
  async run(action){
    const t=this.t;
    this.waiting(({avl:t('AVL 해석 중','Solving in AVL'),optimize:t('DESAIN · 형상 최적화 중','DESAIN · Optimizing geometry'),
      trial:t('6자유도 비행 계산 중','Integrating 6-DOF flight'),tune:t('제어기 응답 비교 중','Comparing controller responses'),
      suggest:t('형상과 추진 조합 비교 중','Evaluating geometry and drives')})[action]);
    try{
      const payload={design:this.d,options:this.options,...(!this.unsaved?{id:this.saved.id}:{})};
      if(action==='trial'&&this.book.directional_wind){
        const {speed,azimuth,elevation}=this.weather;
        payload.options={...this.options,wind_speed_mps:speed,wind_azimuth_deg:azimuth,wind_elevation_deg:elevation};
        delete payload.options.wind;
      }
      const progress=action==='optimize'?e=>{
        if(!this.alive)return;
        const check=e.phase==='verify';
        const caption=check?t('AVL · 설계값 재검증','AVL · Checking designs'):t('DESAIN · 후보 생성','DESAIN · Generating shapes');
        this.waiting(caption+' · '+e.completed+' / '+e.total);
        this.query('.fl-wait progress').value=((check?1:0)+e.completed/e.total)/2;
      }:action==='tune'&&this.book.tuning_cases?e=>{
        if(!this.alive)return;
        this.waiting(t('후보','Candidate')+' '+e.candidate+' / '+e.candidates+' · '+stages(t)[e.case]+
          ' · '+e.completed+' / '+e.total+t('회 완료',' flights'));
        this.query('.fl-wait progress').value=e.completed/e.total;
      }:null;
      const data=await request(action,payload,this.events.signal,progress);
      if(!this.alive)return;
      if(action==='trial'){
        this.trial=data;this.playing=true;this.playhead=0;this.flow=true;
        this.bottom();this.pose();if(data.recorded)this.fetchHistory();
      }else{
        this.review={kind:action,data,after:false};
        if(isStudy(this.review)&&hasProposal(this)&&this.stage){
          try{
            const bytes=await request('preview',{design:data.design},this.events.signal);
            await this.stage.prepareProposal(bytes);
            if(!this.alive)return;
            this.flow=false;this.marks=false;this.spin=false;this.review.after=true;
            this.pose();
          }catch(error){
            if(!this.alive)return;
            this.notify(t('3D 비교를 열 수 없어 수치와 배치도를 표시합니다.','Showing numbers and plans. 3D comparison unavailable.'),true);
          }
        }
        this.bottom();
      }
      this.panel(true);
    }catch(e){if(this.alive)this.notify(e.message,true);}
    finally{if(this.alive)this.waiting('');}
  }
  async save(open){
    this.waiting(this.t('저장 중','Saving'));
    try{
      if(this.unsaved){
        const m=await request('save',{design:this.d,id:this.saved?.id},this.events.signal);
        this.d=copy(m.design);this.base=copy(m.design);this.saved=m;this.history=[];
        this.book.designs=[m,...this.book.designs.filter(row=>row.root!==m.root)];
        this.notify(this.t('저장 완료','Saved')+' · '+m.name+' R'+m.revision);
      }
      if(open){this.lastTab=this.tab;this.tab='connect';this.playing=false;this.bottom();this.pose();}
      this.panel(open);
    }catch(e){this.notify(e.message,true);}
    finally{this.waiting('');}
  }
  async controllerAction(key,id){
    const {t}=this,signal=this.events.signal;
    try{
      if(key==='qualify'){
        if(this.unsaved)await this.save(false);
        if(this.unsaved||!this.alive)return;
        this.waiting(t('서버에 접수 중','Submitting'));
        this.queue=await request('qualify',{id:this.saved.id},signal);
        this.notify(t('정밀 튜닝을 접수했습니다.','Controller study queued.'));
        this.panel();void pollQueue(this,request);
      }else if(key==='report'){
        this.waiting(t('결과 확인 중','Opening result'));
        const {aircraft,report}=await request('controllers/'+id,null,signal);
        await this.loadShelf();
        const current=this.book.designs.find(item=>item.id===aircraft);
        if(!current){
          // Keep earlier studies inspectable after adoption, never apply old gains to a new shape.
          this.tab='control';this.review={kind:'tune',data:report,archived:true};
          this.panel(true);this.bottom();return;
        }
        if(this.modified&&!this.window.confirm(t('저장하지 않은 제어값을 버릴까요?','Discard unsaved changes?')))return;
        if(this.saved?.id!==aircraft||this.unsaved)await this.select(current,true);
        this.tab='control';this.review={kind:'tune',data:report,fromServer:aircraft};
        this.pose();this.panel(true);this.bottom();
      }else if(this.review?.fromServer===this.saved?.id&&this.review?.data?.design&&!this.unsaved){
        const proposal=this.review.data.design;
        this.waiting(t('검증 결과 저장 중','Saving verified gains'));
        const m=await request('save',{design:proposal,id:this.saved.id},signal);
        this.book.designs=[m,...this.book.designs.filter(row=>row.root!==m.root)];
        await this.select(m,true);
        this.tab='control';this.panel(true);this.bottom();
        this.notify(t('검증값 저장 완료','Verified gains saved')+' · '+m.name+' R'+m.revision);
      }
    }catch(e){if(this.alive)this.notify(e.message,true);}
    finally{if(this.alive)this.waiting('');}
  }
  async act(action){
    const [key,requested]=action.split(':');
    const powered=key==='tab'&&requested==='powered';
    const airborne=key==='tab'&&requested==='airborne';
    const value=powered?'tunnel':airborne?'flight':requested;
    if(!this.d||this.busy)return;
    const {t}=this;
    if(key==='designer'){
      if(!this.saved&&this.preset&&!this.modified){
        openDesign(this.window,'design','preset_'+this.preset);return;
      }
      if(this.unsaved){
        await this.save(false);
        if(this.unsaved)return;
      }
      openDesign(this.window,'design',this.saved.id);return;
    }
    if(key==='qualify'||key==='report'||key==='adopt'){
      return this.controllerAction(key,value);
    }
    if(key==='inlet'&&(this.tab==='tunnel'||this.tab==='flight')){
      changeInlet(this,value);
      if(this.tab==='tunnel')this.panel();
      return;
    }
    if(key==='flight'&&this.tab==='flight'){
      if(value==='arrows')this.flightArrows=!this.flightArrows;
      if(value==='pressure')this.flightPressure=!this.flightPressure;
      this.pose();this.panel();return;
    }
    if(key==='tilt-at'&&this.tab==='tunnel'&&this.spin&&this.survey?.points.has(Number(value))){
      this.stopSweep();
      this.options.tilt=Number(value);
      for(const el of this.root.querySelectorAll('input[data-key="tilt"]'))el.value=value;
      this.pose();return;
    }
    if((key==='map'||key==='wake'&&value==='grid')&&this.tab==='tunnel'){
      this.stage.volume.pressure=value==='grid';
      if(value!=='grid'&&this.spin)this.drive.difference=value==='change';
      this.pose();this.panel();return;
    }
    if(key==='wake'&&this.tab==='tunnel'&&this.spin){
      if(value==='sweep'){
        if(this.sweep){this.stopSweep();showSurface(this);return;}
        this.survey=null;this.sweep={dir:this.options.tilt<90?1:-1,elapsed:0};
        if(!this.stage.surface.busy)recordTilt(this,this.stage.surface.result);
        this.advanceTilt(0);
      }else if(value==='cp'||value==='change'){
        this.stage.volume.pressure=false;this.drive.difference=value==='change';
      }
      else if(['arrows','ground','interact'].includes(value))this.drive[value]=!this.drive[value];
      this.pose();this.panel();return;
    }
    if(this.tab==='thrust'&&key==='load')return changeLoad(this,value);
    if(key==='tab'&&this.tab===value&&value==='thrust')return;
    if(this.tab==='thrust'&&['tab','connect','save','undo','redo'].includes(key))this.stand.auto=this.stand.paused=false;
    if(key==='compare'&&isStudy(this.review)&&this.stage?.proposal){
      this.review.after=value==='after';
      this.stage.chooseProposal(this.review.after);this.bottom();this.panel();return;
    }
    if(key==='accept'&&(!this.review||this.review.fromServer||this.review.archived||!canApply(this.review)))return;
    if(this.stage?.proposal&&['tab','shelf','dismiss','accept','undo','redo'].includes(key)){
      this.stage.clearProposal();
    }
    if(key==='tab'){
      this.piece=null;
      if(this.stage?.navigation.view==='section')this.stage.look('orbit');
      if(airborne){
        const {speed}=this.weather;
        this.weather={...this.inlet,speed:speed||5};
        this.clearTrial();
      }
      this.stage?.surface.cancelSweep();
      this.sweep=null;this.survey=null;this.draggingDrive=false;this.pendingTilt=null;
      if(powered&&this.tab==='thrust'){
        const {target,power,tilt}=this.stand;
        Object.assign(this.drive,{target,power:Number(power.toFixed(2))});
        this.options.tilt=tilt;
      }
      if(this.tab!==value){
        this.playing=false;
        if(this.stage?.navigation.view==='inlet'&&value!=='flight'&&value!=='tunnel')this.stage.look('orbit');
      }
      this.draggingWind=false;this.draggingInlet=false;this.review=null;this.tab=value;
      this.flowStyle=value==='tunnel'?this.tunnelStyle:value==='flight'?'smoke':'line';
      if(value==='thrust'){
        this.stand={...hoverSetting(this.stats.geometry,this.stats),arrows:true,diskPressure:true,auto:false,paused:false};
      }
      this.spin=powered;this.flow=value==='tunnel'||value==='thrust'||(value==='flight'&&!!this.trial);
      if(powered&&!this.options.speed){
        this.options.speed=this.lastSpeed||this.d.cruise_mps;
        this.stats=previewTunnel(this.d,this.stats,this.options);this.stage.update(this.stats);
        void this.refresh(false,true);
      }
      if(value==='shelf')await this.loadShelf();
      if(value==='control')void pollQueue(this,request);
      this.pose();this.panel(true);this.bottom();
    }else if(key==='shelf')await this.act('tab:shelf');
    else if(key==='filter'){this.scope=value;this.panel();}
    else if(key==='profile'&&this.review?.kind==='tune'){this.review.scene=value;this.panel();}
    else if(key==='part'){this.part=value;this.panel();}
    else if(key==='view'){
      const menu=this.query('.fl-views');
      if(menu.open){
        menu.open=false;
        menu.querySelector('summary').focus({preventScroll:true});
      }
      this.stage?.look(value);
    }
    else if(key==='expand'){
      if(this.root.dataset.large)delete this.root.dataset.large;else this.root.dataset.large='true';
      this.top();
    }else if(key==='cp-base'){
      if(this.cpBase){this.cpBase=null;this.cpStation=null;}
      else this.cpBase=pressureReference(this);
      showSurface(this);
    }else if(key==='cp-station'){
      this.cpStation=value;showSurface(this);
    }else if(key==='cp-plot'){
      this.cpStation=this.query('[data-do^="cp-station:"][aria-pressed="true"]')?.dataset.do.split(':')[1]??'body';
      showSurface(this);
      const node=this.query('.fl-section-output');
      const box=this.query('.fl-scroll');
      box.scrollTop+=node.getBoundingClientRect().top-box.getBoundingClientRect().top-12;
    }else if(key==='pressure'){
      this.pressure=!this.pressure;this.pose();this.panel();
    }else if(key==='tracer'){
      this.flow=value!=='off';
      if(this.flow){
        this.flowStyle=value;
        if(this.piece)this.piece.style=value;
        else if(this.tab==='tunnel'&&!this.spin)this.tunnelStyle=value;
      }
      // pose() leaves the section only when its source is switched off.
      this.pose();this.panel();
    }else if(key==='blower'){
      const current=this.options.speed;
      if(current>0)this.lastSpeed=current;
      this.options.speed=current>0?0:this.lastSpeed||this.d.cruise_mps;
      await this.refresh(false,true);
    }else if(['flow','marks'].includes(key)){
      this[key]=!this[key];this.pose();this.panel();
    }else if(key==='preset'||key==='load'||key==='copy'){
      if(this.modified&&!this.window.confirm(t('저장하지 않은 수정을 버리고 기체를 바꿀까요?','Discard unsaved changes and switch aircraft?')))return;
      const list=key==='preset'?this.book.presets:this.book.designs;
      const item=list.find(x=>x.id===value);
      if(item)await this.select(item,key!=='preset',key==='copy');
    }else if(key==='shell'){
      const d=copy(this.d);
      const stock=this.book.presets.find(p=>p.design.shell===value&&p.design.airframe===d.airframe&&p.design.seats===d.seats);
      if(stock){d.shell=value;delete d.body_style;}else this.detachShell(d);
      this.apply(d);
    }else if(key==='paint'){
      const [skin,accent]=value.split(',');this.apply({...this.d,skin,accent});
    }else if(key==='undo'||key==='redo'){
      const other=key==='undo'?'redo':'undo';
      if(!this[key].length)return;
      this[other].push(copy(this.d));this.d=this[key].pop();this.review=null;this.clearTrial();this.options.motor=1;this.options.speed=this.d.cruise_mps;
      if(this.tab==='thrust')this.stand.target='all';
      if(this.drive)this.drive.target='all';
      await this.refresh(true,true);
    }else if(key==='case'){
      this.options.case=value;this.clearTrial();this.panel();this.bottom();this.pose();
    }else if(key==='goal'){this.options.goal=value;this.panel();}
    else if(key==='run')await this.run(value);
    else if(key==='chart'){this.chart=value;this.panel();}
    else if(key==='rate'){this.rate=Number(value);this.bottom();this.pose();}
    else if(key==='play'){
      if(this.playhead>=this.trial.result.duration_s)this.playhead=0;
      this.playing=!this.playing;this.pose();this.telemetry(true);
    }else if(key==='inspect'){
      const f=this.trial?.frames[Number(value)];
      if(!f)return;
      this.playing=false;this.playhead=f.time_s;
      this.pose();this.telemetry(true);
    }else if(key==='seek'){
      this.playhead=Math.min(Number(value)+.10001,this.trial.result.duration_s);this.pose();this.telemetry(true);
    }else if(key==='accept'){
      this.apply(this.review.data.design);
      this.notify(t('추천값을 적용했습니다.','Recommendation applied.'));
    }else if(key==='dismiss'){
      this.review=null;
      if(this.tab==='connect')this.tab=this.lastTab??'models';
      this.panel(true);this.bottom();this.pose();
    }else if(key==='archive'){
      if(!this.window.confirm(t('이 설계를 목록에서 제거할까요? 이전 비행 기록은 유지됩니다.','Remove this design from the list? Flight records remain.')))return;
      try{await request('archive',{id:value},this.events.signal);
        this.book.designs=this.book.designs.filter(d=>d.id!==value);
        if(this.saved?.id===value)this.saved=null;
        this.panel();
      }catch(e){this.notify(e.message,true);}
    }else if(key==='connect'||key==='save')await this.save(key==='connect');
    else if(key==='go'&&this.saved)openDesign(this.window,value,this.saved.id);
  }
  async loadShelf(){
    try{this.book.designs=await request('designs',null,this.events.signal);}
    catch(e){if(this.alive)this.notify(e.message,true);}
  }
  deactivate(){
    clearTimeout(this.queueTimer);this.suspended=true;this.stage?.pause();this.previewClock();this.sound?.setHidden(true);
  }
  activate(){
    this.suspended=false;void pollQueue(this,request);this.stage?.resume();this.previewClock();this.sound?.setHidden(this.document.hidden);
    this.loadShelf().then(()=>{if(this.alive)this.panel();});
  }
  destroy(){
    clearTimeout(this.queueTimer);this.alive=false;this.events.abort();this.calc?.abort();clearTimeout(this.toast);clearTimeout(this.changeTimer);
    this.previewClock();if(this.portrait)URL.revokeObjectURL(this.portrait);
    this.plotObserver?.disconnect();this.sound?.destroy();
    this.stage?.destroy();this.root?.remove();
  }
}
