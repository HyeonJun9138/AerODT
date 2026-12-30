import {value,minutes,clock,withCommas} from './operations_charts.js';
import {renderPlanFit} from './operations_plan_fit.js';

const BASE='/api/simulation/analysis/diagnostics';
const LEVEL={observed:'관측 사실',hypothesis:'검토 가설',insufficient:'자료 부족'};
const CAUSES={terminal_protection:'출발과 접근 보호',pad_occupancy:'FATO 차단',ground_conflict:'지상 경로',destination_admission:'목적지 수용',arrival_stand:'도착 주기장',slot_sequence:'슬롯 순서',charging:'충전 자원',airborne_hold:'공중 대기',mixed:'복합 (원인 중첩)',unknown:'원인 불명 (마지막 지시)'};
const blank=()=>({vertiport:'',aircraft:'',origin:'',destination:'',seats:''});

// Derived report only. No timer, simulation commands, or current-state ownership.
export class OperationsDiagnostics {
  constructor({view}){this.view=view;this.generation=0;this.filters=blank();this.page=1;}
  active(){return !this.destroyed&&this.tab&&this.view.window&&!this.view.doc.hidden;}
  activate(tab){this.tab=tab;this.mount();void this.refresh();}
  deactivate(){this.tab=null;this.generation++;this.pending=false;this.selected=null;this.detail=null;this.host=null;}
  choose(){this.generation++;this.pending=false;this.data=null;this.detail=null;this.selected=null;this.filters=blank();this.page=1;this.error='';this.host=null;}
  destroy(){this.deactivate();this.destroyed=true;this.data=null;}
  query(extra={}){return this.view.query({...Object.fromEntries(Object.entries(this.filters).filter(([,v])=>v!=='')),...extra});}
  options(name){
    const v=this.view;
    return name==='aircraft'?(v.report?.aircraft||[]).map(a=>[a.id,a.id]):name==='seats'?[[2,'2인승'],[4,'4인승'],[6,'6인승']]:
      (v.report?.vertiports||[]).map(p=>[p.id,p.name]);
  }
  fillOptions(){
    const v=this.view;
    for(const name of Object.keys(this.filters)){
      const select=this.form.querySelector(`[name=${name}]`),options=this.options(name),signature=JSON.stringify(options);
      if(select.optionSignature===signature)continue;
      const selected=select.value;
      select.replaceChildren(v.e('option',{value:'',text:'전체'}),...options.map(([id,text])=>v.e('option',{value:id,text})));
      select.value=selected;select.optionSignature=signature;
    }
  }
  mount(){
    if(!this.active())return;
    const v=this.view;
    if(this.host&&v.content.querySelector('.oa-diagnostic-filter')===this.form){this.fillOptions();this.paint();return;}
    const fields=[['버티포트','vertiport'],['기체','aircraft'],['출발지','origin'],['도착지','destination'],['좌석 수','seats']];
    this.form=v.e('form',{class:'oa-filter-form oa-diagnostic-filter',onsubmit:e=>{e.preventDefault();
      for(const [,name] of fields)this.filters[name]=this.form.querySelector(`[name=${name}]`).value.trim();
      this.page=1;this.search.open=false;
      this.search.querySelector('summary').textContent=this.filterTitle();
      void this.refresh(true);}},...fields.map(([label,name])=>{
        const options=this.options(name);
        const select=v.e('select',{name,'aria-label':label},v.e('option',{value:'',text:'전체'}),...options.map(([id,text])=>v.e('option',{value:id,text})));
        select.value=this.filters[name];return v.e('label',{class:'oa-filter-label'},v.e('span',{text:label}),select);
      }),v.e('button',{type:'submit',text:'조건 적용'}),v.button('조건 초기화',()=>{this.filters=blank();this.page=1;this.host=null;this.mount();void this.refresh(true);}));
    this.host=v.e('div',{class:'oa-diagnostic-results'});this.inspector=v.e('section',{class:'oa-card',hidden:true});
    this.search=v.e('details',{class:'oa-search'},v.e('summary',{text:this.filterTitle()}),this.form);
    v.content.replaceChildren(this.search,this.host,this.inspector);this.paint();
  }
  filterTitle(){
    const n=Object.values(this.filters).filter(Boolean).length;
    return n?`분석 조건, ${n}개 적용`:'분석 조건';
  }
  async refresh(force=false){
    if(!this.active()||(!force&&(this.pending||this.selected)))return;
    if(!force&&this.data&&Date.now()-this.updated<5000)return;
    if(force){this.selected=null;this.detail=null;this.inspector.hidden=true;}
    this.pending=true;const ticket=++this.generation,recording=this.view.recording,filters={...this.filters};
    this.paint();
    try{
      const data=await this.view.get(`${BASE}?${this.query({page:this.page})}`);
      if(!this.active()||ticket!==this.generation||recording!==this.view.recording)return;
      this.data=data;this.displayedFilters=filters;this.page=data.pagination?.page||1;this.updated=Date.now();this.error='';this.paint();
    }catch{if(this.active()&&ticket===this.generation){this.error='진단 조회 실패, 마지막 수신값 유지, 다시 불러오기 필요';this.paint();}}
    finally{if(ticket===this.generation)this.pending=false;}
  }
  paint(){
    if(!this.active()||!this.host)return;
    const v=this.view,d=this.data,scroll=v.content.scrollTop,focused=v.focusKey(this.host);
    const restore=v.tablePosition(this.host,[this.page,this.displayedFilters]);
    this.host.replaceChildren();
    if(this.error)this.host.append(v.e('p',{class:'oa-error',role:'status',text:this.error}));
    if(!d?.available){this.host.append(v.note(d?'운항 기록 미선택':'불러오는 중'),v.button('진단 다시 불러오기',()=>void this.refresh(true)));return;}
    if(JSON.stringify(this.filters)!==JSON.stringify(this.displayedFilters))this.host.append(v.note('이전 조회 조건의 결과, 새 조건 응답 대기'));
    this.host.append(v.e('div',{class:'oa-toolbar oa-diagnostic-head'},
      Object.assign(v.note(`${clock(d.meta.observed_s)} 기준, ${value(d.meta.selected_sorties)}편`),
      {title:`${d.meta.source_kind||'simulation'}, ${d.meta.snapshot_id}`}),
      v.button('JSON 내려받기',()=>void this.download())));
    if(this.tab==='plan_fit')this.host.append(renderPlanFit(v,d,{inspect:id=>void this.inspect(id)}));
    else this.paintDiagnosis(d);
    this.host.append(v.card('기록 품질과 판단 범위',['운항과 계획 변경 없는 분석','실제 점유율과 개선 효과 확인에는 별도 비교 실행 필요'],
      v.note(Object.entries(d.quality.counts).map(([k,n])=>`${k}: ${n}`).join(' / ')||'입력 사건 검증에서 제외된 기록 없음'),
      v.note(`품질 제한 관련 ${d.quality.affected_flights.length}편 (전체 기록 기준), 이전 기록: ${d.quality.legacy?'예':'아니요'}`)));
    restore();v.content.scrollTop=scroll||0;v.restoreFocus(this.host,focused);
  }
  paintDiagnosis(d){
    const v=this.view,s=d.wait_summary;
    this.host.append(v.kpis([['대기 합계',minutes(s.total_s),'겹친 시간은 한 번만 합산'],
      ['대기한 비행편',`${value(s.affected_sorties)}편`,`기체 ${value(s.affected_aircraft)}대`],
      ['가장 긴 대기',minutes(s.observed.max_s),'진행 중인 편 포함'],['진행 중 누적',minutes(s.ongoing_s),`${s.ongoing_sorties}편`]]),
      v.card('비행편별 대기 시간',['기체별 대기 시간을 더한 값','한 편에서 겹친 대기는 한 번만 셉니다. 진행 중인 편은 현재까지의 시간만 포함합니다.'],
        v.table(['표본','편수','평균','P50','P80','P95','최대'],[['진행 중 포함',s.observed],['대기 종료 편만',s.completed]].map(([label,r])=>[
          label,value(r.count),minutes(r.mean_s),minutes(r.p50_s),minutes(r.p80_s),minutes(r.p95_s),minutes(r.max_s)]))),
      v.card('기록된 대기 원인','동시 원인은 복합으로 합산, 원인 변경 뒤 미확인 지시는 불명',
        v.table(['분류','중복 제외 합계'],d.cause_rows.map(r=>[CAUSES[r.code]||r.code,minutes(r.total_s)]))),
      v.card('FATO 진입 대기','출발과 접근을 따로 집계합니다. 위 대기 합계와 겹칩니다.',
        v.table(['버티포트 / FATO','용도','합계','편 / 기체','평균 / P95','최대','진행 중'],d.fato_rows.map(r=>[
          `${v.portName(r.vertiport)} / ${r.fato||'—'}`,r.operation==='departure'?'출발':'접근',minutes(r.total_s),`${r.affected_sorties} / ${r.affected_aircraft}`,
          `${minutes(r.observed.mean_s)} / ${minutes(r.observed.p95_s)}`,minutes(r.observed.max_s),`${r.ongoing_sorties}편`]))));
    for(const f of d.findings){
      const evidence=v.e('details',{},v.e('summary',{text:`근거 ${f.evidence.length}건, 관련 ${f.affected_sorties}편`}),
        v.table(['사건','시각','순번','편 / 근거'],f.evidence.map(e=>[e.kind,clock(e.time_s),value(e.event_sequence),withCommas(e.reason)||e.flight_id||'—'])),
        ...f.flight_ids.map(id=>v.button(id,()=>void this.inspect(id))));
      this.host.append(v.card(`${LEVEL[f.evidence_level]||f.evidence_level}: ${f.title}`,f.detail,evidence,v.note(f.next_check),v.note(f.limitations)));
    }
    const prev=v.button('이전',()=>{this.page--;void this.refresh(true);}),next=v.button('다음',()=>{this.page++;void this.refresh(true);});
    prev.disabled=d.pagination.page<=1;next.disabled=d.pagination.page>=d.pagination.pages;
    if(d.pagination.pages>1)this.host.append(v.e('div',{class:'oa-pagination'},prev,v.note(`${d.pagination.page} / ${d.pagination.pages}`),next));
  }
  async inspect(id){
    if(!id||!this.active()||!this.data?.available)return;
    this.selected=id;const ticket=++this.generation,snapshot=this.data.meta.snapshot_id;this.pending=false;
    try{
      const d=await this.view.get(`${BASE}/sorties/${encodeURIComponent(id)}?${this.query({snapshot_id:snapshot})}`);
      if(!this.active()||ticket!==this.generation||snapshot!==d.meta.snapshot_id)return;
      const v=this.view,r=d.row;this.detail=d;this.inspector.hidden=false;
      this.inspector.replaceChildren(v.heading(`${r.plan.flight_id} 관측 구간`),v.note(`${clock(d.meta.observed_s)} 기준, 상세 보는 동안 요약 자동 갱신 멈춤`),
        v.table(['시작 → 종료','대기 분류','근거 수준'],r.waits.intervals.slice(0,200).map(i=>[
          `${clock(i.start_s)} → ${clock(i.end_s)}`,i.causes.map(c=>CAUSES[c]||c).join(', '),i.attribution==='recorded'?'기록된 지시':i.attribution==='mixed'?'복합':'마지막 지시만 확인'])),
        v.note(`관측 대기 구간 ${r.waits.intervals.length}개 중 최대 200개 표시`),
        v.table(['측정','계획','실제','진행 중 하한'],Object.entries(r.fit.metrics).map(([k,m])=>[k,minutes(m.planned_s),minutes(m.actual_s),minutes(m.elapsed_lower_bound_s)])),
        v.note(`보정 제외 사유: ${r.fit.exclusions.join(', ')||'없음 (정상 조건 검증은 별도)'}`));
      this.inspector.scrollIntoView?.({block:'nearest',behavior:'smooth'});
    }catch{if(this.active()&&ticket===this.generation){this.error='진단 기준 변경 또는 상세 조회 실패, 진단 새로고침 후 재확인';this.paint();}}
  }
  async download(){
    if(!this.active()||!this.data?.available)return;
    const ticket=this.generation;
    try{
      const query=this.view.query({...Object.fromEntries(Object.entries(this.displayedFilters||{}).filter(([,v])=>v!=='')),snapshot_id:this.data.meta.snapshot_id});
      const data=await this.view.get(`${BASE}/export?${query}`);
      if(!this.active()||ticket!==this.generation)return;
      const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      const a=this.view.e('a',{href:url,download:'operations-diagnostics.json'});a.click();URL.revokeObjectURL(url);
    }catch{if(this.active()&&ticket===this.generation){this.error='내려받기 실패, 진단 기준 변경 가능성, 새로고침 후 재시도';this.paint();}}
  }
}
