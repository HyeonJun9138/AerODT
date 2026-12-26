// User goals describe how to judge an analysis. They never enter the run configuration.
import {DESIGN_FIELDS,MAX_SATELLITES,analysisRequest,satelliteCount} from './orbit_design_model.js';
import {PATTERNS,template} from './constellation_layout.js';

export const MISSIONS=[
  {id:'observe',title:'지구 관측',line:'짧은 재방문 간격',criteria:{revisit:120,passes:10},priority:'revisit'},
  {id:'ground',title:'지상국 통신',line:'긴 접속과 짧은 공백',criteria:{contact:360,gap:120},priority:'contact'},
  {id:'relay',title:'위성 간 통신',line:'링크와 지상 도달',criteria:{links:80,reach:5},priority:'links'},
  {id:'sun',title:'주간 관측',line:'햇빛이 드는 시간대',criteria:{duration:20,passes:5},priority:'duration',light:'day'},
  {id:'urgent',title:'긴급 관측, 중계',line:'관측 후 지상 연결',criteria:{revisit:180,wait:30},priority:'wait',relay:true},
  {id:'custom',title:'사용자 정의',line:'여러 요구사항 조합',criteria:{revisit:180,contact:240},priority:'fleet'},
];

export const METRICS={
  revisit:{label:'최대 재방문 간격',short:'재방문 공백',unit:'분',group:'target',max:4320,minimise:true,initial:120},
  passes:{label:'최소 통과 횟수',short:'통과 횟수',unit:'회',group:'target',max:4320,initial:10,integer:true},
  duration:{label:'하루 최소 통과 시간',short:'하루 통과',unit:'분',group:'target',max:1440,initial:30},
  contact:{label:'하루 최소 접속 시간',short:'하루 접속',unit:'분',group:'station',max:1440,initial:360},
  gap:{label:'최대 접속 공백',short:'접속 공백',unit:'분',group:'station',max:4320,minimise:true,initial:60},
  wait:{label:'관측 후 최대 연결 대기',short:'최대 연결 대기',unit:'분',group:'both',max:4320,minimise:true,initial:30},
  links:{label:'최소 링크 가용률',short:'링크 가용률',unit:'%',max:100,initial:80},
  reach:{label:'최소 지상 도달 비율',short:'지상 도달 비율',unit:'%',max:100,initial:25},
  shadow:{label:'최대 음영 비율',short:'음영 비율',unit:'%',max:100,minimise:true,initial:30},
};
export const needs=(plan,group)=>Object.keys(plan.criteria).some(k=>[group,'both'].includes(METRICS[k]?.group));
export function missionPlan(source,config,hours=24){
  return {source:source.id,name:'',criteria:{...source.criteria},priority:source.priority,light:source.light??'all',
    relay:!!source.relay,limit:MAX_SATELLITES,hours,target:config?.targets?.[0]?.id??'',station:config?.stations?.[0]?.id??''};
}
export function planError(p,config){
  if(!p||!p.criteria||typeof p.criteria!=='object'||!Object.keys(p.criteria).length)return '요구사항을 하나 이상 추가하세요.';
  if(!Number.isInteger(p.limit)||p.limit<1||p.limit>MAX_SATELLITES)return '위성 수 상한은 1~120 사이의 정수로 입력하세요.';
  if(!Number.isFinite(p.hours)||p.hours<1||p.hours>72)return '분석 기간은 1~72시간으로 입력하세요.';
  for(const [key,value] of Object.entries(p.criteria)){
    const m=METRICS[key];
    if(!Object.hasOwn(METRICS,key)||!Number.isFinite(value)||value<0||value>m.max||(m.integer&&!Number.isInteger(value)))return '각 요구사항의 숫자와 허용 범위를 확인하세요.';
  }
  if(!['all','day','night'].includes(p.light)||typeof p.relay!=='boolean'||!['fleet',...Object.keys(p.criteria)].includes(p.priority))return '설계 조건을 확인하세요.';
  if(needs(p,'target')&&!config?.targets?.some(t=>t.id===p.target))return '현재 시나리오의 관측 대상을 선택하세요.';
  if(needs(p,'station')&&!config?.stations?.some(t=>t.id===p.station))return '현재 시나리오의 지상국을 선택하세요.';
  return '';
}
export function opportunity(p){
  const wait='wait' in p.criteria;
  if(!wait&&(!needs(p,'target')||p.light==='all'))return null;
  return {target_id:p.target,station_id:wait?p.station:null,light:p.light,relay:wait&&p.relay};
}
export function withOpportunity(body,p){
  const extra=p&&opportunity(p);
  return extra?{...body,opportunity:extra}:body;
}

// Four recognisable families. Respect both the fleet budget and the pattern's
// nominal size. An explicit formation has four named members, never a partial pair.
export function candidates(config,design,p){
  // Use exactly the field order of readDesign so selecting a measured row reuses
  // that result, including the run's Walker fallback for individually listed orbits.
  const fields=shell=>Object.fromEntries(DESIGN_FIELDS.filter(f=>f.key!=='hours'&&Number.isFinite(shell[f.key])).map(f=>[f.key,shell[f.key]]));
  const choices=PATTERNS.map(item=>{
    const shell=template(item.id);
    if(shell.layout==='orbits'){
      return {...item,shell:{...fields(config.constellation),...shell}};
    }
    shell.planes=Math.min(p.limit,shell.planes);
    shell.per_plane=Math.min(shell.per_plane,Math.floor(p.limit/shell.planes));
    if(shell.planes===1)shell.phasing=0;
    return {...item,shell:fields(shell)};
  });
  if(!choices.some(c=>sameLayout(c.shell,design.constellation)))choices.push({id:'current',title:'비교 전 배치',shell:design.constellation});
  return choices.map(c=>({...c,total:satelliteCount(c.shell),
    body:withOpportunity(analysisRequest(config,{...design,hours:p.hours,constellation:c.shell}),p)}));
}
export function sameLayout(a,b){
  if(!a||!b)return false;
  if(a.layout==='orbits'||b.layout==='orbits')return a.layout===b.layout&&JSON.stringify(a.orbits)===JSON.stringify(b.orbits);
  return ['planes','per_plane','altitude_km','inclination_deg','phasing','raan_spread_deg','raan_offset_deg'].every(k=>a[k]===b[k]);
}
export function measurements(p,result){
  const extra=opportunity(p);
  const access=extra&&Object.entries(extra).every(([key,value])=>result?.opportunity?.[key]===value)?result.opportunity:null;
  const target=extra&&p.light!=='all'?access:result?.targets?.find(t=>t.id===p.target);
  const station=result?.stations?.find(s=>s.id===p.station);
  return {revisit:target?.count?target.max_gap_minutes:null,passes:target?.count,duration:target?.minutes_per_day,
    contact:station?.minutes_per_day,gap:station?.count?station.max_gap_minutes:null,
    wait:access?.events&&!access.unresolved?access.max_wait_minutes:null,
    links:result?.network?.isl_pairs?result.network.isl_availability_pct:null,
    reach:result?.network?.ground_reach_pct,shadow:result?.orbit?.shadow_pct};
}
export function evaluate(p,result,total){
  const values=measurements(p,result);
  const checks=Object.entries(p.criteria).map(([key,goal])=>{
    const m=METRICS[key],value=values[key],known=Number.isFinite(value);
    const deficit=known?Math.max(0,m.minimise?value-goal:goal-value):Infinity;
    return {key,goal,value:known?value:null,met:deficit===0,deficit};
  });
  const passed=checks.filter(c=>c.met).length;
  const eligible=total<=p.limit;
  const penalty=checks.reduce((sum,c)=>sum+(c.met?0:!Number.isFinite(c.deficit)?1:c.deficit/Math.max(1,c.goal,c.value)),0);
  const value=p.priority==='fleet'?total:values[p.priority];
  const order=Number.isFinite(value)?(p.priority==='fleet'||METRICS[p.priority].minimise?value:-value):Infinity;
  return {checks,passed,eligible,complete:eligible&&passed===checks.length,penalty,order};
}
// Rank measured alternatives only. Infeasible choices have no recommendation.
export function compare(p,entries){
  const rows=entries.map(entry=>({...entry,score:entry.result?evaluate(p,entry.result,entry.total):null}));
  const ranked=rows.filter(r=>r.score?.eligible).sort((a,b)=>
    b.score.passed-a.score.passed||a.score.penalty-b.score.penalty||a.score.order-b.score.order||a.total-b.total);
  const best=ranked[0];
  return {rows,best,recommended:best?.score.complete?best:null};
}

const BOOK='aerodt.satellite.orbit_missions.v1';
export function savedPlans(storage){
  try{
    const list=JSON.parse(storage?.getItem(BOOK)??'[]');
    if(!Array.isArray(list))return [];
    return list.filter(p=>p&&typeof p.name==='string'&&p.name.trim()&&p.name.length<=50&&MISSIONS.some(m=>m.id===p.source)&&
      typeof p.station==='string'&&typeof p.target==='string'&&
      !planError(p,{stations:[{id:p.station}],targets:[{id:p.target}]}));
  }catch{return [];}
}
export function storePlans(storage,plans){
  try{
    if(!storage)return false;
    storage.setItem(BOOK,JSON.stringify(plans));
    return true;
  }catch{return false;}
}
