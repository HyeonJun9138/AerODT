// A summary comparison needs only the manifest. Request states only for an
// explicit plot or replay. Inspecting a plot never touches the replay player.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {formatKstClock} from '../../../../../platform/web/hud.js';
import {clock,metres} from '../../../../../platform/web/flight_plan.js';
import {flightProfiles,profileSamples} from './flight_profiles.js';

const pageSize=24;
const metrics=[
  ['duration_s','총 경과 시간','s'],
  ['flight_duration_s','공중 비행 시간','s'],
  ['distance_m','전체 이동 거리','m'],
  ['max_speed_mps','최고 속도','m/s'],
  ['max_altitude_m','최고 고도','m'],
  ['battery_min_pct','최저 배터리','%'],
];
// Only summary.flight_duration_s is airborne time. The plan totals use the
// gate-to-gate duration under that name and cannot fill a missing value.
function engineName(run){
  const id=run.summary?.engine;
  if(id==='native-fastphysics-simpleflight')return 'FastPhysics + SimpleFlight';
  if(id==='vdt-jsbsim-aerodt')return 'VDT 6자유도 (JSBSim) + AeroDT VDT 제어기';
  if(id==='kinematic-plan-integrator')return '계획 적분 (동역학 없음)';
  return id||'계산 방식 미기록';
}
const recorded=value=>Number.isFinite(value);
const fixed=value=>recorded(value)?value.toFixed(1):'—';
const delta=(a,b)=>{
  if(!recorded(a)||!recorded(b))return '—';
  const d=Number((b-a).toFixed(1));
  return (d>0?'+':'')+d.toFixed(1);
};
const stamp=run=>{
  const date=new Date(run.created_at);
  return run.created_at&&Number.isFinite(date.getTime())?formatKstClock(date.getTime()):run.run_id;
};
const route=run=>run.label||[run.departure?.name,run.arrival?.name].filter(Boolean).join(' → ')||run.run_id;
const name=run=>[route(run),stamp(run)].join(' / ');
export const replayable=run=>{
  const execution=run?.summary?.execution;
  return Boolean(run?.run_id&&(execution?.mode==='batch_precleared'||(!execution?.mode&&execution?.plan_id)));
};

function comparison(el,pair,onRemove){
  const wrap=el('section',{class:'record-comparison',tabindex:-1,'aria-label':'기록 비교'});
  if(!pair.length)return wrap;
  for(const [i,run] of pair.entries()){
    const key=i?'B':'A';
    const remove=el('button',{type:'button','aria-label':key+' 비교에서 제외',text:'×',title:'비교에서 제외',onclick:()=>onRemove(run)});
    wrap.append(el('div',{class:'record-reference'},el('b',{text:key}),
      el('div',{},el('strong',{text:route(run)}),el('span',{class:'record-model',text:run.vehicle?.label||run.vehicle?.id||'—'}),
        el('small',{text:stamp(run),title:run.run_id}),
        el('small',{class:'record-engine',text:engineName(run)})),remove));
  }
  if(pair.length===1){
    wrap.append(el('p',{text:'비교할 기록을 하나 더 선택하세요.'}));return wrap;
  }
  const [first,second]=pair.map(run=>run.summary?.engine);
  if(first&&second&&first!==second)wrap.append(el('p',{class:'record-engine-note',text:'계산 방식이 다릅니다. 같은 조건에서도 결과가 달라질 수 있습니다.'}));
  const head=el('thead',{},el('tr',{},...['기록 지표','A','B','B − A'].map(text=>el('th',{scope:'col',text}))));
  const body=el('tbody');
  for(const [id,label,unit] of metrics){
    const [a,b]=pair.map(run=>run.summary?.[id]);
    body.append(el('tr',{},el('th',{scope:'row'},el('span',{text:label}),el('small',{text:unit})),
      ...[fixed(a),fixed(b),delta(a,b)].map(text=>el('td',{text}))));
  }
  wrap.append(el('table',{id:'record-metrics','aria-label':'두 비행 기록의 지표 차이'},head,body),
    el('small',{text:'배터리 차이는 %p, 값이 없는 항목은 —'}));
  return wrap;
}

export function mountFlightRecords({document,host,list,readSeries,onOpen,current}){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  let records=[],selected=[],limit=pageSize,loading=false,loaded=false;
  const picks=new Map(),samples=new Map();
  let revision=0;
  const search=el('input',{type:'search',id:'record-search',placeholder:'항로, 기체 또는 기록 ID','aria-label':'비행 기록 검색',
    oninput:()=>{limit=pageSize;paint();}});
  const refresh=el('button',{type:'button',id:'record-refresh',text:'새로 고침',onclick:()=>load()});
  const status=el('p',{role:'status',class:'record-status'});
  const compare=el('div',{class:'record-selected'});
  const listHost=el('div',{class:'record-list'});
  host.append(el('div',{class:'record-search'},search,refresh),status,compare,listHost);

  function select(run){
    const present=selected.includes(run);
    if(!present&&selected.length===2)return;
    selected=present?selected.filter(other=>other!==run):[...selected,run];
    const box=paintSelection();
    paint();
    if(selected.length===2)box.focus?.();
    else (picks.get(run)??search).focus?.({preventScroll:true});
  }
  function paintSelection(){
    const version=++revision;
    for(const key of samples.keys())if(!selected.includes(key))samples.delete(key);
    if(!selected.length){compare.replaceChildren();return;}
    const box=comparison(el,selected,select);
    compare.replaceChildren(box);
    if(!readSeries)return box;
    const chart=el('div',{class:'record-chart'});
    const status=el('p',{class:'record-profile-status',role:'status'});
    const show=el('button',{type:'button',id:'record-show-profiles',class:'adt-btn',text:'비행 그래프 보기',onclick:async()=>{
      if(show.disabled||version!==revision||!current())return;
      show.disabled=true;status.textContent='비행 그래프를 불러오는 중…';
      try{
        const series=await Promise.all(selected.map(async run=>{
          if(samples.has(run))return samples.get(run);
          const raw=await readSeries(run.run_id);
          if(!current()||revision!==version)return;
          const profile=profileSamples(run.run_id,raw);
          samples.set(run,profile);
          return profile;
        }));
        if(!current()||version!==revision)return;
        const view=flightProfiles(document,series);
        chart.replaceChildren(view);view.focus?.();
        view.scrollIntoView?.({block:'nearest'});
      }catch{
        if(!current()||version!==revision)return;
        samples.clear();show.disabled=false;
        status.textContent='비행 그래프를 읽지 못했습니다. 다시 시도하세요.';
      }
    }});
    chart.append(show,status);box.append(chart);
    return box;
  }
  function row(run){
    const summary=run.summary;
    const time=recorded(summary.flight_duration_s)?clock(summary.flight_duration_s):'—';
    const total=recorded(summary.duration_s)?clock(summary.duration_s):'—';
    const distance=recorded(summary.distance_m)?metres(summary.distance_m):'—';
    const index=selected.indexOf(run);
    const pick=el('button',{id:'record-compare-'+run.run_id,type:'button',class:'record-pick',
      'aria-pressed':String(index>=0),'aria-label':'비교 / '+name(run),title:index<0&&selected.length===2?'비교에서 한 건을 먼저 제외하세요.':name(run),
      text:index<0?'비교':index?'B':'A',onclick:()=>select(run)});
    picks.set(run,pick);pick.disabled=index<0&&selected.length===2;
    const open=el('button',{type:'button',id:'plan-open-'+run.run_id,class:'record-open',text:'다시 보기',
      'aria-label':'기록 열기 / '+name(run),title:'저장된 기록을 첫 장면에서 열기',onclick:()=>onOpen(run.run_id)});
    return el('article',{class:'record-row','data-selected':String(index>=0)},
      el('div',{class:'record-route'},el('strong',{text:route(run)}),el('small',{text:stamp(run),title:run.run_id})),
      el('div',{class:'record-actions'},pick,open),
      el('div',{class:'record-aircraft',title:engineName(run)},el('span',{text:run.vehicle?.label||run.vehicle?.id||'—'}),
        summary.engine==='native-fastphysics-simpleflight'?null:
          el('span',{text:summary.engine==='kinematic-plan-integrator'?'경로만 계산':engineName(run)})),
      el('div',{class:'record-values'},
        el('span',{title:'지상 이동과 충전을 포함합니다.'},el('span',{text:'총 경과 시간'}),el('b',{text:total})),
        el('span',{},el('span',{text:'공중 비행 시간'}),el('b',{text:time})),
        el('span',{},el('span',{text:'전체 이동 거리'}),el('b',{text:distance}))));
  }
  function paint(){
    picks.clear();
    const term=search.value.trim().toLowerCase();
    const matches=term?records.filter(run=>[name(run),run.vehicle?.label,run.vehicle?.id,run.run_id,engineName(run)]
      .join(' ').toLowerCase().includes(term)):records;
    if(!matches.length)status.textContent=records.length?'검색 결과가 없습니다.':'저장된 자동 비행 기록이 없습니다.';
    else status.textContent='비행 기록 '+matches.length+'건';
    const nodes=matches.slice(0,limit).map(row);
    if(matches.length>limit)nodes.push(el('button',{type:'button',class:'record-more',text:'더 보기',onclick:()=>{
      const next=matches[limit];limit+=pageSize;paint();
      picks.get(next)?.focus?.();
    }}));
    listHost.replaceChildren(...nodes);
  }
  async function load(){
    if(loading||!current())return;
    loading=true;refresh.disabled=true;search.disabled=true;status.textContent='기록을 불러오는 중…';
    try{
      const {runs}=await list();
      if(!current())return;
      if(!Array.isArray(runs))throw Error('Invalid record list');
      records=runs.filter(replayable);loaded=true;
      selected=selected.map(old=>records.find(r=>r.run_id===old.run_id)).filter(Boolean);
      limit=pageSize;paintSelection();paint();
    }catch{
      if(current())status.textContent=loaded?'새로 고침 실패. 이전 목록을 표시합니다.':'기록 목록을 읽지 못했습니다. 다시 시도하세요.';
    }finally{
      loading=false;refresh.disabled=false;search.disabled=!loaded;
    }
  }
  return load();
}
