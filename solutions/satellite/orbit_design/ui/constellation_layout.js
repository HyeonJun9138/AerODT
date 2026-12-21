// Editing aids only. The analysed scene, contacts and network figures always come from OrbitSim.
import {CLUSTER,EARTH_RADIUS_M,MAX_SATELLITES} from './orbit_design_model.js';

export const PATTERNS=[
  {id:'delta',title:'경사 궤도망',line:'여러 방향으로 분산',planes:3,per_plane:10,altitude_km:550,inclination_deg:53,raan_spread_deg:360,phasing:1},
  {id:'polar',title:'극지 궤도망',line:'남북으로 촘촘하게',planes:6,per_plane:8,altitude_km:600,inclination_deg:86,raan_spread_deg:180,phasing:1},
  {id:'ring',title:'단일 고리',line:'한 궤도에 같은 간격',planes:1,per_plane:8,altitude_km:550,inclination_deg:53,raan_spread_deg:360,phasing:0},
  {id:'cluster',title:'근접 편대',line:'두 궤도에 두 기씩'},
];
// Same spherical Earth as simulation/sdc/orbit.py. Distance is a chord, not the ground track or a radio range.
const RADIUS_KM=EARTH_RADIUS_M/1000;
const wrap=angle=>((angle%360)+360)%360;
const equal=(a,b)=>Math.abs(a-b)<1e-7;
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
export const perPlaneLimit=planes=>Math.min(60,Math.floor(MAX_SATELLITES/planes));
export const planeLimit=count=>Math.min(60,Math.floor(MAX_SATELLITES/count));
const gapKm=(height,angle)=>2*(RADIUS_KM+height)*Math.sin(angle*Math.PI/360);
export function template(id){
  if(id==='cluster')return {layout:'orbits',orbits:CLUSTER.map(row=>({...row}))};
  const item=PATTERNS.find(p=>p.id===id);
  if(!item)return null;
  const {planes,per_plane,altitude_km,inclination_deg,raan_spread_deg,phasing}=item;
  return {planes,per_plane,altitude_km,inclination_deg,raan_spread_deg,phasing,raan_offset_deg:160};
}
// An edited/imported set must not acquire symmetrical constraints just because it contains four satellites.
export function isPairFormation(rows){
  if(rows?.length!==4||!rows.every((r,i)=>r.id===CLUSTER[i].id&&r.plane===CLUSTER[i].plane&&
    equal(r.inclination_deg,rows[0].inclination_deg)&&equal(r.altitude_km,rows[0].altitude_km)))return false;
  const [a,b,c,d]=rows,angle=wrap(b.phase_deg-a.phase_deg);
  return equal(a.raan_deg,b.raan_deg)&&equal(c.raan_deg,d.raan_deg)&&angle>0&&angle<=180&&
    equal(angle,wrap(d.phase_deg-c.phase_deg))&&wrap(c.raan_deg-a.raan_deg)>0&&wrap(c.raan_deg-a.raan_deg)<=180;
}
export function spacing(shell){
  if(!shell)return null;
  if(shell.layout==='orbits'){
    if(!isPairFormation(shell.orbits))return null;
    const [a,b,c]=shell.orbits,angle=wrap(b.phase_deg-a.phase_deg);
    return {paired:true,height:a.altitude_km,tilt:a.inclination_deg,planes:2,count:2,angle,
      distance:gapKm(a.altitude_km,angle),planeGap:wrap(c.raan_deg-a.raan_deg)};
  }
  const {planes,per_plane:count,altitude_km:height,inclination_deg:tilt}=shell;
  const angle=count===1?null:360/count;
  return {paired:false,height,tilt,planes,count,angle,distance:angle===null?null:gapKm(height,angle),
    planeGap:planes===1?null:shell.raan_spread_deg/planes};
}
export function editSpacing(shell,key,value){
  const s=spacing(shell);
  if(!s||!Number.isFinite(value))return shell;
  if(s.paired){
    const orbits=shell.orbits.map((row,i)=>{
      const r={...row};
      if(key==='height')r.altitude_km=clamp(value,300,2000);
      if(key==='tilt')r.inclination_deg=clamp(value,0,180);
      if(key==='planeGap'&&i>=2)r.raan_deg=wrap(shell.orbits[0].raan_deg+clamp(value,.01,180));
      if(key==='distance'&&i%2){
        const angle=Math.asin(clamp(value,1,2*(RADIUS_KM+s.height))/(2*(RADIUS_KM+s.height)))*360/Math.PI;
        r.phase_deg=wrap(shell.orbits[i-1].phase_deg+angle);
      }
      return r;
    });
    return {...shell,orbits};
  }
  const next={...shell};
  if(key==='height')next.altitude_km=clamp(value,300,2000);
  if(key==='tilt')next.inclination_deg=clamp(value,0,180);
  if(key==='planeGap')next.raan_spread_deg=clamp(value*s.planes,1,360);
  if(key==='planes')next.planes=clamp(Math.round(value),1,planeLimit(s.count));
  if(key==='count')next.per_plane=clamp(Math.round(value),1,perPlaneLimit(s.planes));
  if(key==='distance'&&value>0){
    // Snap to the nearest realizable chord, including at the fleet limit.
    const choices=Array.from({length:perPlaneLimit(s.planes)-1},(_,i)=>i+2);
    const error=n=>Math.abs(value-gapKm(s.height,360/n));
    if(choices.length)next.per_plane=choices.reduce((best,n)=>error(n)<error(best)?n:best);
  }
  return next;
}
export function missionFigures(mission,result,place){
  if(!result)return [];
  if(!mission)return [['주기',result.orbit?.period_min,'분'],['음영 비율',result.orbit?.shadow_pct,'%'],['지상 도달 비율',result.network?.ground_reach_pct,'%']];
  if(mission==='relay'){
    const n=result.network;
    return [['위성 간 링크 수',n?.isl_pairs,'개'],['링크 가용률',n?.isl_availability_pct,'%'],['지상 도달 비율',n?.ground_reach_pct,'%']];
  }
  const ground=mission==='ground',list=(ground?result.stations:result.targets)??[];
  const p=place?list.find(row=>row.id===place):list[0];
  if(!p)return [];
  return ground?[['접속 횟수',p.count,'회'],['하루 접속',p.minutes_per_day,'분'],['최대 공백',p.max_gap_minutes,'분']]:
    [['통과 횟수',p.count,'회'],['최대 재방문 간격',p.max_gap_minutes,'분'],['주간 통과',p.daylight_minutes_per_day,'분/일']];
}
