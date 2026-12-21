import {dailyTrips, DEFAULT_START, DEFAULT_END} from '../../../../../platform/web/demand_setup.js';

const MODES=[['saved','TrafficSim 설정 사용'],['capacity','시험 수송력의 비율'],['conversion','기준 교통량 × 전환율'],
  ['passengers','하루 여객 수 직접 입력'],['flights','하루 운항 편수 직접 입력']];
const SEED_MAX=2147483647;
const RANGE={flights:{min:1,max:20000,key:'daily_flights',label:'하루 운항 편수'},
  capacity:{min:1,max:100,key:'capacity_pct',label:'시험 최대 대비 목표 (%)'},
  passengers:{min:0,max:600000,key:'daily_passengers',label:'하루 여객 수'}};
const formatCount=value=>Number(value).toLocaleString('ko-KR');

function operatingMinutes(value,closing=false){
  value=String(value??'').trim();
  if(closing&&(value==='24:00'||value==='00:00'))return 1440;
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))throw new Error('운영 시간 24시간 형식 입력 필요');
  const [hours,minutes]=value.split(':').map(Number);
  return hours*60+minutes;
}

function timeText(minutes){
  return [Math.floor(minutes/60),minutes%60].map(value=>String(value).padStart(2,'0')).join(':');
}

function numeric(value,min,max,label,{integer=true}={}){
  const result=Number(value);
  if((typeof value!=='number'&&typeof value!=='string')||String(value).trim()===''||
    !Number.isFinite(result)||(integer&&!Number.isSafeInteger(result))||result<min||result>max){
    throw new Error(`${label}: ${formatCount(min)}~${formatCount(max)} 범위의 ${integer?'정수':'수치'} 입력 필요`);
  }
  return result;
}

function targetRange(mode,limits){
  const range=RANGE[mode];
  return {...range,max:Math.min(limits?.[range.key]??range.max,range.max)};
}

export function buildDemandOverrides({mode,start,end,seed,count,baseline,conversion,weights,limits}){
  if(mode==='saved')return {};
  const demand_mode=mode==='conversion'?'passengers':mode;
  if(!Object.hasOwn(RANGE,demand_mode))throw new Error('수요 입력 방식 선택 필요');
  const start_minutes=operatingMinutes(start),end_minutes=operatingMinutes(end,true);
  if(end_minutes<=start_minutes)throw new Error('운영 종료 시각은 시작 시각 이후로 설정 필요');
  if(end_minutes-start_minutes<30)throw new Error('운영 시간 30분 이상 필요');
  const {min,max,key,label}=targetRange(demand_mode,limits);
  if(mode==='conversion'){
    count=dailyTrips({baseline:numeric(baseline,0,Number.MAX_SAFE_INTEGER,'기준 교통량'),
      conversion_pct:numeric(conversion,0,100,'UAM 전환율',{integer:false})});
  }
  const traffic={demand_mode,[key]:numeric(count,min,max,label),start_minutes,end_minutes,
    seed:numeric(seed,0,SEED_MAX,'수요 시드')};
  if(weights)traffic.weights=Object.fromEntries(Object.entries(weights).map(([id,weight])=>[
    id,numeric(weight,0,1000,'버티포트 수요 비중',{integer:false}),
  ]));
  return traffic;
}

export function legacyPortWeights(answer,ids){
  const selected=new Set(ids),scale=answer?.default_weight;
  if(!Number.isFinite(scale)||scale<=0)return {};
  const rows=(answer?.vertiports??[]).filter(row=>selected.has(row.vertiport)&&row.known!==false&&
    [row.departure,row.arrival].every(weight=>Number.isFinite(weight)&&weight>=0));
  return Object.fromEntries(rows.map(row=>[row.vertiport,(row.departure+row.arrival)/(2*scale)]));
}

export class IntegratedDemand{
  constructor(studio,{onChange=()=>{},fetch=globalThis.fetch?.bind(globalThis)}={}){
    Object.assign(this,{studio,onChange,fetch});
    this.scopeVersion=0;
    this.weightRows=[];
    this.targets={};
    this.build();
  }

  build(){
    const h=this.studio.h.bind(this.studio);
    const field=(label,control)=>h('label',{class:'vio-field'},h('span',{text:label}),control);
    const input=(id,type,props={})=>h('input',{id,type,class:'vs-input',required:true,oninput:()=>this.changed(),...props});
    this.source=this.studio.dropdown(MODES.map(([id,label])=>({id,label})),'saved',()=>this.changeMode(),'수요 입력 방식');
    this.source.id='vio-demand-source';
    this.sourceInfo=h('p',{class:'vio-muted'});
    this.count=input('vio-daily-flights','number',{step:1});
    this.targetField=field('하루 운항 편수',this.count);
    this.baseline=input('vio-baseline-traffic','number',{min:0,max:Number.MAX_SAFE_INTEGER,step:1});
    this.conversion=input('vio-conversion-rate','number',{min:0,max:100,step:'any'});
    this.passengerOutput=h('output',{class:'vio-muted','aria-live':'polite','for':'vio-baseline-traffic vio-conversion-rate'});
    this.conversionFields=h('div',{class:'vio-custom-demand'},
      h('div',{class:'vio-field-row'},field('기준 교통량 (명/일)',this.baseline),field('UAM 전환율 (%)',this.conversion)),
      this.passengerOutput);
    this.start=input('vio-start-time','time');
    this.end=input('vio-end-time','text',{placeholder:'24:00',pattern:'(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00',
      title:'24시간 형식 입력, 자정은 24:00'});
    this.seed=input('vio-seed','number',{min:0,max:SEED_MAX,step:1});
    this.search=h('input',{type:'search',class:'vs-input vs-input--text',placeholder:'버티포트 검색',
      'aria-label':'수요 비중 버티포트 검색',oninput:()=>this.filterWeights(),
      onkeydown:event=>{if(event.key==='Enter')event.preventDefault();}});
    this.weightList=h('div',{class:'vio-demand-weight-list'});
    this.reference=this.studio.button('Simulation 참고 비중 적용',{onclick:()=>void this.loadReferenceWeights(),
      title:'Simulation 참고 자료의 출발과 도착 비중 평균을 각 버티포트에 적용'});
    this.referenceStatus=h('p',{class:'vio-message','aria-live':'polite'});
    this.weightCount=h('small');
    this.details=h('details',{class:'rs-disclosure vio-demand-weights'},
      h('summary',{text:'버티포트별 수요 비중'},this.weightCount),h('div',{class:'rs-disclosure__body'},
        h('p',{class:'vio-muted',text:'기본 비중 1, 0이면 자동 수요에서 제외'}),
        this.reference,this.referenceStatus,this.search,this.weightList));
    this.capacityHint=h('p',{class:'vio-muted',text:'기단과 PSU 규칙으로 요청량을 달리해 시험합니다. 가장 많이 태운 인원에 목표 비율을 적용합니다.'});
    this.custom=h('div',{class:'vio-custom-demand'},this.targetField,this.capacityHint,this.conversionFields,
      h('div',{class:'vio-field-row'},field('운영 시작',this.start),field('운영 종료',this.end)),
      field('수요 시드',this.seed),this.details);
    this.root=h('div',{class:'vio-form-section'},h('h3',{text:'운항 수요'}),field('수요 입력 방식',this.source),
      this.sourceInfo,this.custom);
    this.refresh();
  }

  refresh(options,study,region){
    if(typeof region==='string')region=study?.regions?.find(item=>item.id===region);
    if(this.options===options&&this.study===study&&this.region===region&&this.scopeVersion)return;
    this.options=options;this.study=study;this.region=region;this.scopeVersion++;
    const traffic={...options?.traffic_defaults,...options?.defaults?.traffic,...study?.traffic};
    const flights=targetRange('flights',options?.limits);
    const passengers=targetRange('passengers',options?.limits);
    this.targets={capacity:'80',flights:this.initialTarget(traffic.daily_flights,flights),
      passengers:this.initialTarget(traffic.daily_passengers,passengers)};
    this.baseline.value=traffic.baseline_trips??traffic.baseline??'';
    this.conversion.value=traffic.conversion_pct??'';
    this.start.value=traffic.start_minutes==null?DEFAULT_START:timeText(traffic.start_minutes);
    this.end.value=traffic.end_minutes==null?DEFAULT_END:timeText(traffic.end_minutes||1440);
    this.seed.value=traffic.seed??0;
    const savedDemand={
      flights:traffic.daily_flights!=null?`하루 ${formatCount(traffic.daily_flights)}편`:'',
      passengers:traffic.daily_passengers!=null?`하루 여객 ${formatCount(traffic.daily_passengers)}명`:'',
      schedule:Array.isArray(traffic.schedule)?`시간표 ${formatCount(traffic.schedule.length)}행`:'직접 편성 시간표',
    }[traffic.demand_mode??'flights'];
    this.sourceInfo.textContent=study?.traffic?
      [savedDemand,`${this.start.value}–${this.end.value}`].filter(Boolean).join(', '):'항로망의 기본 운항 조건 사용';
    this.renderWeights(region?.ports??study?.ports??[],traffic.weights??{});
    this.syncMode();
  }

  initialTarget(value,{min,max}){
    return value==null?'':String(Math.max(min,Math.min(value,max)));
  }

  changeMode(){
    const previous=this.countMode;
    if(previous)this.targets[previous]=this.count.value;
    this.syncMode();
    this.changed();
  }

  syncMode(){
    const mode=this.source.value,saved=mode==='saved',conversion=mode==='conversion';
    this.countMode=Object.hasOwn(RANGE,mode)?mode:null;
    this.sourceInfo.hidden=!saved;
    this.custom.hidden=saved;
    this.conversionFields.hidden=!conversion;
    this.capacityHint.hidden=mode!=='capacity';
    this.targetField.hidden=!this.countMode;
    this.count.disabled=!this.countMode;
    this.baseline.disabled=this.conversion.disabled=!conversion;
    this.start.disabled=this.end.disabled=this.seed.disabled=saved;
    for(const {input} of this.weightRows)input.disabled=saved;
    if(this.countMode){
      const {min,max,label}=targetRange(this.countMode,this.options?.limits);
      this.count.min=min;this.count.max=max;
      this.count.value=this.targets[this.countMode]??'';
      this.targetField.firstChild.textContent=label;
    }
    this.paintConverted();
  }

  changed(){
    this.paintConverted();
    this.onChange();
  }

  paintConverted(){
    if(this.source.value!=='conversion')return;
    const baseline=this.baseline.value,conversion=this.conversion.value;
    const target=dailyTrips({baseline,conversion_pct:conversion});
    const {max}=targetRange('passengers',this.options?.limits);
    this.passengerOutput.textContent=baseline===''||conversion===''?'교통량과 전환율 입력 시 하루 여객 수 계산':
      target>max?`하루 예상 여객 ${formatCount(target)}명 (설정 가능 최대 ${formatCount(max)}명)`:
      `하루 예상 여객 ${formatCount(target)}명`;
  }

  renderWeights(ports,weights){
    const h=this.studio.h.bind(this.studio);
    this.weightsEdited=false;
    this.details.open=false;this.details.hidden=!ports.length;
    this.search.value='';this.search.hidden=ports.length<=8;
    this.reference.hidden=this.study?.id!=='existing'||!this.fetch;
    this.reference.disabled=false;this.referenceStatus.textContent='';
    this.weightCount.textContent=`${formatCount(ports.length)}곳`;
    this.weightRows=ports.map(({id,name,weight})=>{
      const input=h('input',{type:'number',class:'vs-input',min:0,max:1000,step:'any',required:true,
        value:weights[id]??weight??1,'aria-label':`${name??id} 수요 비중`,oninput:()=>{this.weightsEdited=true;this.changed();},
        oninvalid:()=>{this.details.open=true;this.search.value='';this.filterWeights();}});
      return {id,input,name:name??id,row:this.studio.field(name??id,input)};
    });
    this.weightList.replaceChildren(...this.weightRows.map(item=>item.row));
  }

  filterWeights(){
    const query=this.search.value.trim().toLocaleLowerCase('ko-KR');
    for(const {id,name,row} of this.weightRows)row.hidden=!`${name} ${id}`.toLocaleLowerCase('ko-KR').includes(query);
  }

  async loadReferenceWeights(){
    const version=this.scopeVersion;
    this.reference.disabled=true;
    this.referenceStatus.textContent='참고 비중 불러오는 중';
    try{
      const response=await this.fetch('/api/simulation/demand/defaults');
      if(!response.ok)throw new Error();
      const weights=legacyPortWeights(await response.json(),this.weightRows.map(({id})=>id));
      if(version!==this.scopeVersion)return;
      if(this.source.value==='saved'){
        this.referenceStatus.textContent='';
        return;
      }
      const matches=Object.keys(weights).length;
      if(matches){
        for(const {id,input} of this.weightRows)if(Object.hasOwn(weights,id))input.value=weights[id];
        this.weightsEdited=true;
        this.changed();
      }
      this.referenceStatus.textContent=matches?`출발과 도착 참고 비중 평균 ${formatCount(matches)}곳 적용`:
        '이 항로망과 일치하는 참고 비중 없음';
    }catch{
      if(version===this.scopeVersion)this.referenceStatus.textContent='참고 비중 불러오기 실패';
    }finally{
      if(version===this.scopeVersion)this.reference.disabled=false;
    }
  }

  request(){
    return buildDemandOverrides({mode:this.source.value,start:this.start.value,end:this.end.value,
      seed:this.seed.value,count:this.count.value,baseline:this.baseline.value,conversion:this.conversion.value,
      limits:this.options?.limits,weights:this.weightsEdited?
        Object.fromEntries(this.weightRows.map(({id,input})=>[id,input.value])):undefined});
  }
}
