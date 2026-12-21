import {StudioKit} from '../studio_kit.js';
import {buildDemandOverrides,IntegratedDemand} from './integrated_demand.js';
import {IntegratedMap} from './integrated_operations_map.js';

const API='/api/v1/integrated-operations';
const PAGE_SIZE=10;
const STEPS=[['environment','운항 환경'],['demand','수요 생성'],['plan','비행계획']];
const RUN_STATUS={ready:'재생 준비',playing:'재생 중',paused:'일시정지',finished:'운항 종료',complete:'운항 종료',error:'실행 오류',closed:'실행 종료'};
const number=value=>Number(value??0).toLocaleString('ko-KR');
const clock=value=>{
  const seconds=Math.floor(Math.max(0,value??0));
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
};

export function createOperationsApi(fetch=globalThis.fetch.bind(globalThis)){
  async function call(path,body,keepalive=false,signal){
    const response=await fetch(API+path,body===undefined?undefined:{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive,signal,
    });
    const result=await response.json().catch(()=>null);
    if(!response.ok)throw Object.assign(new Error(result?.message||(typeof result?.detail==='string'?result.detail:`HTTP ${response.status}`)),{status:response.status});
    return result;
  }
  const runPath=id=>'/runs/'+encodeURIComponent(id);
  return {
    options:()=>call('/options'),environment:(request,signal)=>call('/environment',request,false,signal),
    demand:request=>call('/demand',request),
    plan:request=>call('/plan',request),start:plan_id=>call('/start',{plan_id}),
    status:id=>call(runPath(id)),control:(id,body,keepalive)=>call(runPath(id)+'/control',body,keepalive),
  };
}

export function buildPlanRequest({route_study,region,rulebook,traffic,...demand}){
  if(!route_study)throw new Error('TrafficSim 항로망 선택 필요');
  if(!rulebook)throw new Error('PSU 규칙 선택 필요');
  return {route_study,rulebook,...(region?{region}:{}),traffic:traffic??buildDemandOverrides(demand)};
}

export function runtimeAircraft(rows=[]){
  return rows.map(craft=>({
    ...craft,id:craft.id??craft.aircraft_id,latitude:craft.latitude??craft.latitude_deg,longitude:craft.longitude??craft.longitude_deg,
    heading:craft.heading_deg??craft.heading??0,state:craft.state??craft.phase,
  })).filter(craft=>craft.id&&Number.isFinite(craft.latitude)&&Number.isFinite(craft.longitude));
}

export class IntegratedOperations extends StudioKit{
  constructor({document=globalThis.document,window:win=globalThis.window,host,mountGlobe,api=createOperationsApi()}){
    super();
    Object.assign(this,{document,window:win,host,mountGlobe,api});
    this.active=true;this.disposed=false;this.plan=null;this.run=null;this.regions=new Map();
    this.pollTimer=null;this.pollVersion=0;this.pending=null;this.map=null;this.page=0;
    this.build();
  }

  async start(){
    if(this.loadingOptions)return this;
    this.loadingOptions=true;
    this.refreshButtons();
    try{
      const options=await this.api.options();
      if(this.disposed)return this;
      const {route_studies:studies=[],rulebooks:books=[],defaults={}}=options;
      const previousStudy=this.study,previousRule=this.rulebook.value;
      const defaultStudy=studies.some(study=>study.id==='existing')?'existing':defaults.route_study;
      const isPreset=row=>row.id==='existing'||row.id==='example';
      this.fillOptions(this.environment,studies,this.environment.value||defaultStudy,[
        ['기존 환경과 예시',studies.filter(isPreset)],['TrafficSim 저장 설계',studies.filter(row=>!isPreset(row))],
      ]);
      this.fillOptions(this.rulebook,books,previousRule||defaults.rulebook);
      const changed=!this.options||JSON.stringify(previousStudy)!==JSON.stringify(studies.find(row=>row.id===this.environment.value));
      this.options=options;
      this.updateEnvironment(changed);
      if(changed||previousRule!==this.rulebook.value)this.invalidateDemand();
      this.retry.hidden=true;
      this.say(this.environmentMessage,studies.length&&books.length?'':'불러올 항로망과 규칙 확인 필요');
    }catch(error){
      this.say(this.environmentMessage,`설정 목록 불러오기 실패: ${error.message}`,true);
      this.retry.hidden=false;
    }finally{
      this.loadingOptions=false;
      this.refreshButtons();
    }
    return this;
  }

  fillOptions(select,rows,preferred,groups){
    const options=items=>items.map(row=>this.h('option',{value:row.id,text:row.name??row.label??row.id}));
    select.replaceChildren(...(groups?groups.filter(([,items])=>items.length)
      .map(([label,items])=>this.h('optgroup',{label},...options(items))):options(rows)));
    select.value=rows.some(row=>row.id===preferred)?preferred:rows[0]?.id??'';
  }

  updateEnvironment(refreshDemand=true){
    this.study=this.options?.route_studies?.find(row=>row.id===this.environment.value);
    const regions=this.study?.regions??[];
    this.regionField.hidden=!regions.length;
    this.fillOptions(this.region,regions.length?[...regions,{id:'',name:'전체 지역'}]:[],
      this.regions.get(this.environment.value)??'seoul');
    this.updateScope(refreshDemand);
  }

  updateScope(refreshDemand=true){
    const selected=this.study?.regions?.find(row=>row.id===this.region.value);
    const portCount=selected?.vertiports??this.study?.ports?.length;
    const linkCount=selected?.links??this.study?.links;
    this.scopeInfo.textContent=[portCount!=null?`버티포트 ${number(portCount)}곳`:'',
      Number.isFinite(linkCount)?`항로 연결 ${number(linkCount)}개`:''].filter(Boolean).join(', ');
    if(refreshDemand){
      this.demand.refresh(this.options,this.study,selected);
      void this.loadEnvironment(selected);
    }
    this.context.textContent=[selected?.name??this.study?.name,this.rulebook.selectedOptions[0]?.text].filter(Boolean).join(', ');
  }

  async loadEnvironment(selected){
    this.environmentRequest?.abort();
    if(!this.study)return;
    const abort=this.environmentRequest=new AbortController();
    const id=this.study.id;
    this.environmentScene=null;
    this.map.markLoading(selected?.name??this.study.name);
    try{
      const scene=await this.api.environment({route_study:id,region:selected?.id??''},abort.signal);
      if(abort.signal.aborted||this.disposed)return;
      this.environmentScene=scene;this.syncMap();
    }catch(error){
      if(!abort.signal.aborted&&!this.disposed)this.map.message.textContent='운항 환경 불러오기 실패: '+error.message;
    }
  }

  build(){
    const h=this.h.bind(this);
    const make=(label,control)=>h('label',{class:'vio-field'},h('span',{text:label}),control);
    this.root=h('div',{class:'vs-root rs-root vio-root'});
    this.environment=h('select',{id:'vio-environment',class:'vs-select',required:true,
      onchange:()=>{this.updateEnvironment();this.invalidateDemand();}});
    this.region=h('select',{id:'vio-region',class:'vs-select',onchange:()=>{
      this.regions.set(this.environment.value,this.region.value);this.updateScope();this.invalidateDemand();
    }});
    this.regionField=make('운항 영역',this.region);
    this.scopeInfo=h('p',{class:'vio-muted'});
    this.rulebook=h('select',{id:'vio-rulebook',class:'vs-select',required:true,onchange:()=>{
      this.updateScope(false);this.invalidateDemand();
    }});
    this.demand=new IntegratedDemand(this,{onChange:()=>this.invalidateDemand()});
    this.environmentMessage=h('p',{class:'vio-message',role:'status'});
    this.demandMessage=h('p',{class:'vio-message',role:'status'});
    this.planMessage=h('p',{class:'vio-message',role:'status'});
    this.environmentNext=this.action('수요 설정으로','environment-next',{primary:true,onclick:()=>this.showStep('demand')});
    this.demandButton=this.action('수요 생성','demand',{icon:'chart'});
    this.demandButton.type='submit';
    this.demandNext=this.action('비행계획으로','demand-next',{primary:true,onclick:()=>this.showStep('plan')});
    this.planButton=this.action('비행계획 생성','plan',{icon:'taxiway',onclick:()=>void this.generate()});
    this.startButton=this.action('가상 통합 운용 시작','start',{primary:true,icon:'play',onclick:()=>void this.prepare()});
    this.retry=this.button('다시 불러오기',{onclick:()=>{this.retry.hidden=true;void this.start();}});
    this.retry.hidden=true;
    this.environmentFields=h('fieldset',{class:'vio-fields vio-environment-fields'},
      make('운항 환경',this.environment),this.regionField,this.scopeInfo,make('PSUSim 규칙',this.rulebook));
    this.demandFields=h('fieldset',{class:'vio-fields'},this.demand.root);
    this.demandBrief=h('div',{class:'vio-brief'});
    this.brief=h('div',{class:'vio-brief'});
    const heading=(id,text,note)=>h('header',{class:'vio-section-heading'},
      h('h2',{id:`vio-title-${id}`,text,tabIndex:-1}),h('p',{text:note}));
    const step=(id,...content)=>h('section',{class:'vio-step','aria-labelledby':`vio-title-${id}`},...content);
    const back=(label,id)=>this.action(label,`${id}-back`,{quiet:true,onclick:()=>this.showStep(id)});
    const actions=(...items)=>h('div',{class:'vio-step-actions'},...items);
    this.steps={
      environment:step('environment',heading('environment','운항 환경 선택','기존 시뮬레이션 환경 또는 TrafficSim 저장 설계'),
        h('div',{class:'vio-panel vio-form'},this.environmentFields,this.environmentMessage,this.retry),actions(this.environmentNext)),
      demand:step('demand',heading('demand','운항 수요 생성','선택한 환경의 수요 설정과 시간대별 요청 확인'),
        h('div',{class:'vio-setup-grid'},
          h('form',{class:'vio-panel vio-form',onsubmit:event=>{event.preventDefault();void this.generateDemand();}},this.demandFields,this.demandButton,this.demandMessage),
          h('section',{class:'vio-panel vio-preview','aria-label':'생성된 수요'},h('h3',{text:'수요 미리보기'}),this.demandBrief)),
        actions(back('운항 환경으로','environment'),this.demandNext)),
      plan:step('plan',heading('plan','비행계획 편성','생성한 수요에 기체, 항로, PSU 운항 규칙 배정'),
        h('section',{class:'vio-panel vio-preview','aria-label':'생성된 비행계획'},this.brief,this.planMessage,this.planButton),
        actions(back('수요 설정으로','demand'),this.startButton)),
    };
    this.context=h('p',{class:'vio-context'});
    this.indicators=new Map(STEPS.map(([id,label])=>[id,h('li',{},h('span',{text:label}))]));
    this.setup=h('div',{class:'vio-setup'},h('div',{class:'vio-setup-content'},
      h('div',{class:'vio-wizard-bar'},h('ol',{class:'vio-wizard','aria-label':'운항 준비 단계'},...this.indicators.values()),this.context),
      ...Object.values(this.steps)));
    this.stage=h('section',{class:'vio-stage',hidden:true,'aria-label':'가상 통합 운용 재생'});
    this.mapHost=h('div',{class:'vio-map','aria-label':'운항 환경 지도'});
    this.root.append(this.mapHost,this.setup,this.stage);this.host.append(this.root);
    this.map=new IntegratedMap({studio:this,host:this.mapHost,mountGlobe:this.mountGlobe});
    this.map.activate();
    this.renderDemand();this.renderPlan();this.showStep('environment',false);
  }

  showStep(id,focus=true){
    if(this.pending||this.disposed)return;
    const refreshCatalog=id==='environment'&&this.options&&this.root.dataset.stage!==id;
    const index=STEPS.findIndex(([key])=>key===id);
    this.root.dataset.stage=id;
    this.stage.hidden=true;this.setup.hidden=false;
    for(const [i,[key]] of STEPS.entries()){
      this.steps[key].hidden=key!==id;
      const indicator=this.indicators.get(key);
      indicator.dataset.state=i<index?'complete':i===index?'current':'';
      if(i===index)indicator.setAttribute('aria-current','step');else indicator.removeAttribute('aria-current');
    }
    this.context.hidden=id==='environment';
    this.syncMap();
    this.setup.scrollTop=0;
    if(focus)this.steps[id].querySelector('h2')?.focus({preventScroll:true});
    this.refreshButtons();
    if(refreshCatalog)void this.start();
  }

  action(text,action,options){
    const button=this.button(text,{small:false,...options});button.dataset.vioAction=action;return button;
  }

  say(target,message,error=false){
    target.textContent=message;target.dataset.level=error?'error':'';
  }

  refreshButtons(){
    const busy=Boolean(this.pending);
    this.environmentFields.disabled=busy||this.loadingOptions||!this.options;
    this.environmentNext.disabled=this.environmentFields.disabled||!this.environment.value||!this.rulebook.value;
    this.demandFields.disabled=busy;
    this.demandButton.disabled=busy;
    this.demandNext.disabled=busy||!this.demandPreview?.reachable;
    this.planButton.disabled=busy||!this.demandRequest;
    this.startButton.disabled=busy||!this.plan?.plan_id||!this.plan?.summary?.planned;
    for(const button of this.setup.querySelectorAll('[data-vio-action$="-back"]'))button.disabled=busy;
    if(!this.run||!this.playButton)return;
    this.playButton.disabled=busy||!['ready','playing','paused'].includes(this.run.status);
    this.speed.disabled=busy||['closed','error'].includes(this.run.status);
    this.resetButton.disabled=busy;
    this.settingsButton.disabled=busy;
  }

  invalidateDemand(){
    this.demandPreview=null;this.demandRequest=null;this.plan=null;this.selectedFlight=null;
    this.renderDemand();this.renderPlan();this.refreshButtons();
    this.say(this.demandMessage,'');this.say(this.planMessage,'');
    this.syncMap();
  }

  syncMap(){
    const stage=this.root.dataset.stage;
    const usingPlan=this.plan&&['plan','run'].includes(stage);
    const source=usingPlan?this.plan:this.environmentScene;
    if(source)this.map.showScene(source,stage==='run');
    this.map.showOverlays({pairs:stage==='demand'?this.demandPreview?.pairs:[],flight:stage==='plan'?this.selectedFlight:null});
  }

  async task(work,onError){
    if(this.pending||this.disposed)return;
    this.pending=Promise.resolve().then(work);this.refreshButtons();
    try{await this.pending;}
    catch(error){if(!this.disposed)onError(error);}
    finally{this.pending=null;if(!this.disposed)this.refreshButtons();}
  }

  async generateDemand(){
    if(this.pending)return;
    this.invalidateDemand();
    this.say(this.demandMessage,this.demand.source.value==='capacity'?'수송력 계산 중':'시간대별 운항 수요 생성 중…');
    await this.task(async()=>{
      const request=buildPlanRequest({route_study:this.environment.value,region:this.region.value,
        rulebook:this.rulebook.value,traffic:this.demand.request()});
      const preview=await this.api.demand(request);
      if(this.disposed)return;
      this.demandRequest=request;this.demandPreview=preview;this.renderDemand();this.syncMap();
      this.say(this.demandMessage,preview.reachable?'':'연결된 운항 요청 없음, 수요 또는 항로망 확인 필요',!preview.reachable);
    },error=>this.say(this.demandMessage,error.message,true));
  }

  renderDemand(){
    const h=this.h.bind(this),preview=this.demandPreview;
    if(!preview){
      this.demandBrief.replaceChildren(h('p',{class:'vio-muted',text:'수요 생성 후 요청 편수와 항로 연결 여부 표시'}));
      return;
    }
    const hours=preview.hours??[],highest=Math.max(1,...hours.map(row=>row.requested));
    const hourRows=hours.map(row=>h('li',{},
      h('span',{text:clock(row.start_s).slice(0,5)}),
      h('meter',{min:0,max:highest,value:row.requested,'aria-label':`${clock(row.start_s).slice(0,5)}부터 요청 편수`}),
      h('strong',{text:`${number(row.requested)}편`})));
    const names=new Map((this.study?.ports??[]).map(port=>[port.id,port.name]));
    const pairs=[...(preview.pairs??[])].sort((a,b)=>b.requested-a.requested);
    const pairRows=pairs.map(pair=>h('li',{},
      h('span',{text:`${names.get(pair.origin)??pair.origin} → ${names.get(pair.destination)??pair.destination}`}),
      h('strong',{text:`${number(pair.requested)}편`}),
      pair.reachable<pair.requested?h('small',{text:`연결 없음 ${number(pair.requested-pair.reachable)}편`}):null));
    const capacity=preview.capacity;
    this.demandBrief.replaceChildren(this.metrics(capacity?[
      ['시험 최대',capacity.reference_passengers,'명'],['목표 인원',capacity.target_passengers,'명'],
      ['탑승 배정',capacity.assigned_passengers,'명'],['편성',preview.requested,'편'],
    ]:[
      ['요청',preview.requested,'편'],['여객',preview.passengers,'명'],
      ['항로 연결',preview.reachable,'편'],['연결 없음',preview.unreachable,'편'],
    ]),h('p',{class:'vio-muted',text:`운영 시간 ${clock(preview.start_s).slice(0,5)}–${clock(preview.end_s).slice(0,5)}`}),
      ...(capacity?[h('details',{class:'rs-disclosure'},h('summary',{text:'수송력 시험 비교'}),
        h('p',{class:'vio-muted',text:'각 시험의 요청 편수와 배정된 탑승 인원입니다. 관제 규칙과 기체 배치를 유지합니다.'}),
        h('ol',{class:'vio-demand-pairs'},...capacity.trials.map(t=>h('li',{},
          h('span',{text:`${number(t.requests)}편`}),h('strong',{text:`${number(t.passengers)}명`})))))]:[]),
      hourRows.length?h('details',{class:'rs-disclosure',open:true},h('summary',{text:capacity?'시간대별 편성':'시간대별 요청 편수'}),
        h('ol',{class:'vio-demand-hours'},...hourRows)):null,
      pairRows.length?h('details',{class:'rs-disclosure'},h('summary',{text:`출발지와 도착지별 요청${number(pairRows.length)}쌍`}),
        h('ol',{class:'vio-demand-pairs'},...pairRows)):null);
  }

  async generate(){
    if(this.pending||!this.demandRequest)return;
    this.plan=null;this.selectedFlight=null;this.renderPlan();this.syncMap();this.say(this.planMessage,'기체와 항로 배정 중…');
    await this.task(async()=>{
      const plan=await this.api.plan(this.demandRequest);
      if(this.disposed)return;
      this.plan=plan;this.selectedFlight=plan.flights.find(flight=>flight.aircraft_id);this.page=0;this.renderPlan();this.syncMap();
      this.say(this.planMessage,plan.summary?.planned?'':'편성된 비행 없음, 수요와 운항 환경 확인 필요',!plan.summary?.planned);
    },error=>this.say(this.planMessage,error.message,true));
  }

  metrics(rows){
    const h=this.h.bind(this);
    return h('dl',{class:'vio-metrics'},...rows.map(([label,value,unit])=>h('div',{},
      h('dt',{text:label}),h('dd',{},h('strong',{text:number(value)}),h('span',{text:unit})))));
  }

  renderPlan(){
    const h=this.h.bind(this);
    if(!this.plan){
      this.brief.replaceChildren(h('div',{class:'vio-empty'},this.icon('taxiway',28),
        h('p',{text:'비행계획 생성 후 출발 시각과 배정 기체 표시'})));
      return;
    }
    const {summary={},rulebook_name,flights=[],network,warnings=[]}=this.plan;
    const names=new Map((network?.vertiports??[]).map(port=>[port.id,port.name]));
    const metrics=this.metrics(summary.capacity?[
      ['시험 최대',summary.capacity.reference_passengers,'명'],['목표 인원',summary.capacity.target_passengers,'명'],
      ['탑승객',summary.passengers,'명'],['편성',summary.planned,'편'],
    ]:[
      ['요청',summary.requested,'편'],['편성',summary.planned,'편'],['미배정',summary.unserved,'편'],['탑승객',summary.passengers,'명'],
    ]);
    const last=Math.max(0,Math.ceil(flights.length/PAGE_SIZE)-1);
    const first=this.page*PAGE_SIZE;
    const models=new Map((summary.by_aircraft_model??[]).map(m=>[m.asset_id,m.name]));
    const rows=flights.slice(first,first+PAGE_SIZE).map(flight=>{
      const from=names.get(flight.origin)??flight.origin,to=names.get(flight.destination)??flight.destination;
      const departed=Number.isFinite(flight.departure_s);
      const timing=departed?clock(flight.departure_s):'미배정';
      const id=flight.id??flight.flight_id;
      if(!flight.aircraft_id && flight.reason){
        return h('tr',{},h('th',{scope:'row'},id),h('td',{text:`${from} → ${to}`}),
          h('td',{text:'미배정'}),h('td',{colspan:'3',class:'vio-muted',text:flight.reason}));
      }
      const model=models.get(flight.aircraft_asset_id);
      const tail=model?h('td',{},flight.aircraft_id,h('br'),h('small',{
        text:model+(flight.ground_mode==='carrier'?' (KADA)':'')})):h('td',{text:flight.aircraft_id??'—'});
      const flightId=flight.aircraft_id?h('button',{type:'button',class:'vio-flight-pick',text:id,
        'aria-label':`${id} 편성 항로 지도에서 보기`,'aria-pressed':String(this.selectedFlight===flight),
        onclick:event=>{
          this.selectedFlight=flight;this.syncMap();
          for(const button of this.brief.querySelectorAll('.vio-flight-pick'))button.setAttribute('aria-pressed',String(button===event.currentTarget));
        }}):id;
      return h('tr',{title:flight.reason??''},h('th',{scope:'row'},flightId),h('td',{text:`${from} → ${to}`}),
        h('td',{text:timing}),h('td',{text:Number.isFinite(flight.arrival_s)?clock(flight.arrival_s):'—'}),
        tail,h('td',{text:departed?number(flight.scheduled_passengers??flight.passengers):'—'}));
    });
    const paging=h('div',{class:'vio-paging'},h('span',{text:`${first+1}–${Math.min(first+PAGE_SIZE,flights.length)} / ${flights.length}편`}),
      h('button',{type:'button',class:'adt-btn adt-btn--s',text:'이전',disabled:this.page===0,onclick:()=>{this.page--;this.renderPlan();}}),
      h('button',{type:'button',class:'adt-btn adt-btn--s',text:'다음',disabled:this.page===last,onclick:()=>{this.page++;this.renderPlan();}}));
    const notes=warnings.map(note=>typeof note==='string'?note:note.message).filter(Boolean);
    this.brief.replaceChildren(metrics,
      ...(Number.isFinite(summary.unserved_passengers)?[h('p',{class:'vio-muted'},
        h('span',{text:'배정 대상'}),` ${number(summary.requested_passengers)}명 · `,
        h('span',{text:'미배정'}),` ${number(summary.unserved_passengers)}명`)]:[]),
      h('p',{class:'vio-muted',text:[this.plan.region_name||network?.name||'',rulebook_name??'PSU 규칙',`판단 ${number(summary.rule_decisions)}건`].filter(Boolean).join(', ')}),
      notes.length?h('ul',{class:'vio-warnings'},...notes.map(note=>h('li',{text:note}))):h('p',{class:'vio-muted',text:'표의 시각은 편성 기준, 재생 시 실제 동역학과 운항 여건에 따라 변동 가능'}),
      h('div',{class:'vio-table-scroll',tabIndex:0},h('table',{class:'vio-timetable'},
        h('thead',{},h('tr',{},...['편명','운항 구간','출발','도착','배정 기체','여객'].map(label=>h('th',{scope:'col',text:label})))),
        h('tbody',{},...rows))),
      flights.length>PAGE_SIZE?paging:h('span',{hidden:true}));
  }

  async prepare(){
    if(this.pending||!this.plan?.plan_id)return;
    this.say(this.planMessage,'3D 운항 환경과 동역학 실행 준비 중…');
    await this.task(async()=>{
      const run=await this.api.start(this.plan.plan_id);
      if(this.disposed){void this.api.control(run.run_id,{action:'close'},true).catch(()=>{});return;}
      this.run=run;this.showRun();
    },error=>this.say(this.planMessage,error.message,true));
    if(this.active&&!this.disposed&&this.run)this.playButton.focus();
  }

  showRun(){
    const h=this.h.bind(this);
    this.firstDeparture=Math.min(...this.plan.flights.map(flight=>flight.departure_s).filter(Number.isFinite));
    this.setup.hidden=true;this.stage.hidden=false;this.root.dataset.stage='run';
    this.runStatus=h('span',{class:'vio-run-status',role:'status'});
    this.runEngine=h('span',{class:'vio-run-engine'});
    this.runClock=h('time',{class:'vio-clock'});
    this.overview=h('span',{class:'vio-overview'});
    this.progress=h('progress',{class:'vio-progress',max:1,value:0,'aria-label':'운항 진행률'});
    this.runMessage=h('p',{class:'vio-message vio-run-message',role:'status'});
    this.playButton=this.action('재생','play',{primary:true,icon:'play',onclick:()=>void this.control(this.run.status==='playing'?'pause':'play')});
    this.resetButton=this.action('재생 초기화','reset',{icon:'undo',onclick:()=>void this.control('reset')});
    this.settingsButton=this.action('비행계획으로','settings',{quiet:true,onclick:()=>void this.settings()});
    this.speed=h('select',{id:'vio-speed',class:'vs-select','aria-label':'재생 배속',onchange:()=>void this.control('speed',Number(this.speed.value))});
    this.fillOptions(this.speed,(this.run.speeds??this.options?.speeds??[1,2,4,6,8,10]).map(speed=>({id:String(speed),name:`${speed}×`})),String(this.run.speed));
    this.stage.replaceChildren(h('header',{class:'vio-run-heading'},
      h('div',{},h('h2',{text:this.plan.region_name||this.plan.network.name||'운항 지역'}),
        h('p',{text:`${this.plan.network.vertiports.length}개 버티포트, ${this.plan.network.links.length}개 항로 연결, ${this.run.rulebook_name??this.plan.rulebook_name}`})),
      h('div',{class:'vio-run-tags'},this.runEngine,this.runStatus)),this.runMessage,
      h('footer',{class:'vio-controls'},this.progress,
        h('div',{class:'vio-control-row'},this.playButton,this.resetButton,
          h('label',{class:'vio-speed-label'},h('span',{text:'배속'}),this.speed),
          h('div',{class:'vio-readout'},this.runClock,this.overview),this.settingsButton)));
    this.syncMap();
    this.paintRun();
  }

  paintRun(){
    const state=this.run,summary=state.summary??{},window=state.window??state;
    const playing=state.status==='playing',status=RUN_STATUS[state.status]??state.status;
    this.runStatus.textContent=status;this.runStatus.dataset.state=state.status;
    this.runEngine.hidden=summary.flight_engine!=='native-fastphysics-simpleflight';
    this.runEngine.textContent='FastPhysics + SimpleFlight';
    this.playButton.dataset.vioAction=playing?'pause':'play';
    this.playButton.title=playing?'일시정지':'재생';
    this.playButton.replaceChildren(this.icon(playing?'pause':'play',16),this.h('span',{text:this.playButton.title}));
    this.resetButton.lastElementChild.textContent=state.status==='closed'?'다시 준비':'재생 초기화';
    this.speed.value=String(state.speed??1);
    const end=window.end_s,start=window.start_s;
    this.progress.value=end>start?Math.max(0,Math.min(1,(state.time_s-start)/(end-start))):0;
    this.runClock.textContent=`${state.clock??clock(state.time_s)} / ${clock(end)}`;
    const completed=`${number(summary.flights_completed)} / ${number(summary.flights??this.plan.summary?.planned)}편 완료`;
    this.overview.textContent=`${completed}, 공중 ${number(summary.airborne)}대`;
    const firstDeparture=this.firstDeparture;
    const waiting=!summary.flights_started&&firstDeparture>state.time_s?`첫 출발 편성 시각 ${clock(firstDeparture)}`:'';
    const error=state.problem||(summary.pilot_failures?`동역학 실행 오류 ${number(summary.pilot_failures)}편`:'');
    this.say(this.runMessage,error||waiting,Boolean(error));
    this.map?.setAircraft(runtimeAircraft(state.aircraft),state);
    this.refreshButtons();
  }

  stopPoll(){
    if(this.pollTimer!==null)this.window.clearTimeout(this.pollTimer);
    this.pollTimer=null;this.pollVersion++;
  }

  queuePoll(){
    if(!this.active||this.disposed||this.pending||this.pollTimer!==null||this.run?.status!=='playing')return;
    const version=this.pollVersion;
    this.pollTimer=this.window.setTimeout(async()=>{
      this.pollTimer=null;
      try{
        const state=await this.api.status(this.run.run_id);
        if(version===this.pollVersion&&!this.disposed){this.run=state;this.paintRun();}
      }catch(error){
        if(version!==this.pollVersion||this.disposed)return;
        if(error.status===404)this.sessionClosed();
        else this.say(this.runMessage,error.message,true);
      }
      if(version===this.pollVersion)this.queuePoll();
    },500);
  }

  async control(action,speed){
    if(this.pending||!this.run)return;
    this.stopPoll();
    if(action==='reset')this.say(this.runMessage,'시작 시각과 초기 기체 배치로 복귀 중…');
    await this.task(async()=>{
      const state=await this.applyControl(action,speed);
      if(!state)return;
      if(this.disposed)return;
      this.run=state;this.paintRun();
    },error=>this.say(this.runMessage,error.message,true));
    this.queuePoll();
  }

  async applyControl(action,speed){
    const original=this.run;
    if(original.status!=='closed'){
      try{return await this.api.control(original.run_id,speed===undefined?{action}:{action,speed});}
      catch(error){if(error.status!==404)throw error;}
    }
    if(this.disposed)return null;
    this.sessionClosed();
    if(action!=='reset')return null;
    const state=await this.api.start(this.plan.plan_id);
    if(this.disposed){void this.api.control(state.run_id,{action:'close'},true).catch(()=>{});return null;}
    this.run=state;this.paintRun();
    return original.speed!==state.speed?this.api.control(state.run_id,{action:'speed',speed:original.speed}):state;
  }

  sessionClosed(){
    this.run={...this.run,status:'closed',problem:'운항 세션 종료, 다시 준비 시 이 비행계획의 처음부터 시작'};
    this.paintRun();
  }

  async settings(){
    if(this.pending||!this.run)return;
    this.stopPoll();
    await this.task(async()=>{
      try{await this.api.control(this.run.run_id,{action:'close'});}
      catch(error){if(error.status!==404)throw error;}
      if(this.disposed)return;
      this.run=null;this.map.clearAircraft();this.stage.replaceChildren();
      this.say(this.planMessage,'');
    },error=>this.say(this.runMessage,error.message,true));
    if(!this.run)this.showStep('plan',this.active);
    this.queuePoll();
  }

  activate(){
    const returning=!this.active;
    this.active=true;this.map?.activate();this.queuePoll();
    if(returning&&this.root.dataset.stage==='environment')void this.start();
  }
  deactivate(){
    this.active=false;this.stopPoll();this.map?.deactivate();
    void this.pauseHiddenRun();
  }
  async pauseHiddenRun(){
    if(this.pending){try{await this.pending;}catch{}}
    if(!this.active&&!this.disposed&&this.run?.status==='playing')await this.control('pause');
  }
  destroy(){
    this.disposed=true;this.stopPoll();this.environmentRequest?.abort();
    if(this.run)void this.api.control(this.run.run_id,{action:'close'},true).catch(()=>{});
    this.map?.destroy();this.root.remove();
  }
}
