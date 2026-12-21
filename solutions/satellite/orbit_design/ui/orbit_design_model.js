// What the orbit design page shows and asks, worked out from the run configuration
// (GET /api/sdc/configuration) and the analysis (POST /api/sdc/orbit-design). Nothing here
// touches the page or the network. A figure that was not worked out is null and is written
// as "—", never as zero.

import {NAMES,ORBITS,PLANES} from '../../verification/ui/odt/scenario/odt_scenario_data.js';

// The same limits as solutions/satellite/mission_simulation/configuration.py validate() and
// orbit_design.py analyse(); the server is still the one that decides.
export const MAX_SATELLITES=120;
export const DEFAULT_HOURS=24;
export const DESIGN_FIELDS=Object.freeze([
  {key:'altitude_km',label:'고도',unit:'km',min:300,max:2000,step:10},
  {key:'inclination_deg',label:'경사각',unit:'°',min:0,max:180,step:.1},
  {key:'planes',label:'궤도면 수',unit:'',min:1,max:60,step:1,integer:true},
  {key:'per_plane',label:'면당 위성 수',unit:'',min:1,max:60,step:1,integer:true},
  {key:'phasing',label:'위상 계수 F',unit:'',min:0,max:60,step:1},
  {key:'raan_spread_deg',label:'승교점 분포',unit:'°',min:1,max:360,step:1},
  {key:'raan_offset_deg',label:'첫 궤도면 승교점 적경',unit:'°',min:0,max:360,step:1},
  {key:'hours',label:'분석 기간',unit:'시간',min:1,max:72,step:1},
].map(Object.freeze));
// How the satellites are laid out: a Walker pattern from the figures above, or each orbit given
// (configuration.py LAYOUTS). Two satellites a plane in a Walker pattern sit on opposite sides
// of the Earth, so a close cluster is given orbit by orbit.
export const LAYOUTS=Object.freeze([['walker','Walker 배치'],['orbits','궤도 직접 입력']].map(Object.freeze));
// One orbit of the list: where its satellite is at the scenario's start (configuration.py _orbits()).
// The plane a satellite is in is the list's grouping, not a figure to type.
export const ORBIT_FIELDS=Object.freeze([
  {key:'altitude_km',label:'고도',unit:'km',min:300,max:2000,step:10},
  {key:'inclination_deg',label:'경사각',unit:'°',min:0,max:180,step:.001},
  {key:'raan_deg',label:'승교점 적경',unit:'°',min:0,max:360,step:.001},
  {key:'phase_deg',label:'위상',unit:'°',min:0,max:360,step:.001},
].map(Object.freeze));
// One ground station: where it is and how far over its horizon a satellite must be to be heard (configuration.py
// validate()). Its name and id stay as they are.
export const STATION_FIELDS=Object.freeze([
  {key:'latitude_deg',label:'위도',unit:'°',min:-90,max:90,step:.01},
  {key:'longitude_deg',label:'경도',unit:'°',min:-180,max:180,step:.01},
  {key:'min_elevation_deg',label:'앙각',unit:'°',min:0,max:90,step:1},
].map(Object.freeze));
// The ISDC cluster of the 운용 시나리오 viewer, the same orbits: A and B in 궤도면 1, C and D in 궤도면 2.
export const CLUSTER=Object.freeze(PLANES.flatMap((plane,index)=>plane.satellites.map(key=>
  Object.freeze({id:`SAT-${key}`,name:NAMES[key],plane:index+1,...ORBITS[key]}))));
// A cluster-sized network has its links listed one by one; a larger one is told in its four figures.
export const LISTED_LINKS=12;
const CODES={local_only:'이 PC의 화면에서만 변경 가능',same_origin_required:'이 대시보드 화면에서만 요청 가능'};

const known=value=>typeof value==='number'&&Number.isFinite(value);
// A number with thousands separated, or "—" when it is not known.
export function figure(value,digits=0){
  if(!known(value))return '—';
  const [whole,fraction]=Math.abs(value).toFixed(digits).split('.');
  const text=whole.replace(/\B(?=(\d{3})+$)/g,',')+(fraction?`.${fraction}`:'');
  return value<0&&Number(text.replace(/,/g,''))!==0?`-${text}`:text;
}

// ---- the design form
// What the inputs start with: the run's own constellation, looked over for a day.
export function formValues(configuration,hours=DEFAULT_HOURS){
  const shell=configuration?.constellation??{};
  return Object.fromEntries(DESIGN_FIELDS.map(field=>[field.key,String(field.key==='hours'?hours:shell[field.key]??'')]));
}
export function layoutOf(configuration){return configuration?.constellation?.layout==='orbits'?'orbits':'walker';}
// What the orbit list starts with: the run's own orbits when it lists them, else the ISDC cluster.
// A figure is shown to three places (an orbit 0.001° off is the same orbit at this scale); its exact
// value is kept beside it and is what is sent until the figure is typed over.
const shownAngle=value=>{const number=Number(value);return Number.isFinite(number)?String(Number(number.toFixed(3))):String(value??'');};
export function orbitValues(configuration){
  const listed=configuration?.constellation?.orbits;
  const rows=layoutOf(configuration)==='orbits'&&Array.isArray(listed)&&listed.length?listed:CLUSTER;
  return rows.map(row=>({id:String(row.id),name:String(row.name??row.id),plane:Number(row.plane),
    ...Object.fromEntries(ORBIT_FIELDS.map(field=>[field.key,{shown:shownAngle(row[field.key]),exact:row[field.key]}]))}));
}
// The run's ground stations as the station list starts, each figure as the orbit list shows one.
export function stationValues(configuration){
  return (Array.isArray(configuration?.stations)?configuration.stations:[]).filter(station=>station&&typeof station==='object')
    .map(station=>({id:String(station.id),name:String(station.name??station.id),station,
      ...Object.fromEntries(STATION_FIELDS.map(field=>[field.key,{shown:shownAngle(station[field.key]),exact:station[field.key]}]))}));
}
// What one input of the orbit list now holds: the exact figure while it still shows it, else what was typed.
export function orbitFigure(cell,typed){
  const text=String(typed??'').trim();
  return cell&&text===cell.shown&&Number.isFinite(Number(cell.exact))?String(cell.exact):text;
}
// The inputs as a design, or which of them cannot be used and why. With the orbit list
// (`layout` 'orbits'), the Walker figures are the run's own, kept as they were read. `stations`, when
// given, are the station list as typed ({...station, latitude_deg, longitude_deg, min_elevation_deg}).
export function readDesign(values,{layout='walker',orbits=[],base=null,stations}={}){
  const design=layout==='orbits'?readOrbits(values,orbits,base):readWalker(values);
  if(!Array.isArray(stations))return design;
  const errors={...design.errors},listed=stations.map((station,index)=>({...station,
    ...Object.fromEntries(STATION_FIELDS.map(field=>[field.key,readNumber(field,station[field.key],errors,`station:${index}:${field.key}`,station.name??station.id)]))}));
  const valid=Object.keys(errors).length===0;
  return {...design,valid,errors,message:Object.values(errors)[0]??'',constellation:valid?design.constellation:null,hours:valid?design.hours:null,
    stations:valid?listed:null};
}
function readWalker(values){
  const read={},errors={};
  for(const field of DESIGN_FIELDS){
    const raw=String(values?.[field.key]??'').trim(),value=raw===''?NaN:Number(raw);
    if(!Number.isFinite(value)||value<field.min||value>field.max||(field.integer&&!Number.isInteger(value)))
      errors[field.key]=`${field.label}: ${field.min}~${field.max} 사이의 ${field.integer?'정수':'수'}`;
    else read[field.key]=value;
  }
  const total='planes' in read&&'per_plane' in read?read.planes*read.per_plane:null;
  if(total!==null&&total>MAX_SATELLITES)errors.total=`위성 수: ${MAX_SATELLITES}기 이하`;
  const valid=Object.keys(errors).length===0,{hours,...constellation}=read;
  return {valid,errors,message:Object.values(errors)[0]??'',total,layout:'walker',constellation:valid?constellation:null,hours:valid?hours:null};
}
function readNumber(field,raw,errors,key,name=''){
  const text=String(raw??'').trim(),value=text===''?NaN:Number(text);
  if(!Number.isFinite(value)||value<field.min||value>field.max||(field.integer&&!Number.isInteger(value)))
    errors[key]=`${name?`${name} `:''}${field.label}: ${field.min}~${field.max} 사이의 ${field.integer?'정수':'수'}`;
  return value;
}
// `orbits` are the list's rows as typed: {id, name, plane, altitude_km, inclination_deg, raan_deg, phase_deg}.
function readOrbits(values,orbits,base){
  const errors={},hours=readNumber(DESIGN_FIELDS.find(field=>field.key==='hours'),values?.hours,errors,'hours');
  const listed=(orbits??[]).map((row,index)=>({id:row.id,name:row.name,plane:row.plane,
    ...Object.fromEntries(ORBIT_FIELDS.map(field=>[field.key,readNumber(field,row[field.key],errors,`orbit:${index}:${field.key}`,row.name)]))}));
  if(!listed.length)errors.total='위성: 한 기 이상';
  else if(listed.length>MAX_SATELLITES)errors.total=`위성 수: ${MAX_SATELLITES}기 이하`;
  const valid=Object.keys(errors).length===0;
  const shell=Object.fromEntries(DESIGN_FIELDS.filter(field=>field.key!=='hours'&&known(base?.[field.key])).map(field=>[field.key,base[field.key]]));
  return {valid,errors,message:Object.values(errors)[0]??'',total:listed.length,layout:'orbits',
    constellation:valid?{...shell,layout:'orbits',orbits:listed}:null,hours:valid?hours:null};
}
// How many satellites a constellation as sent holds.
export function satelliteCount(constellation){
  if(constellation?.layout==='orbits')return Array.isArray(constellation.orbits)?constellation.orbits.length:null;
  return known(constellation?.planes)&&known(constellation?.per_plane)?constellation.planes*constellation.per_plane:null;
}

// ---- what is asked of the server
// The analysis is given everything of the run that it reads, so that a design looked at
// here is judged with the run's own stations, targets, start time and model parameters.
export function analysisRequest(configuration,design){
  const body={constellation:design.constellation,stations:design.stations??configuration.stations,targets:configuration.targets,scenario:configuration.scenario};
  if(configuration.parameters)body.parameters=configuration.parameters;
  return {...body,hours:design.hours};
}
// The run configuration as it stands with the constellation replaced, and the ground stations when they were
// edited here. The server fills whatever a configuration leaves out with its defaults, so the rest is sent
// back as it was read rather than left out.
export function applyRequest(configuration,constellation,stations){
  return {...configuration,constellation:{...constellation},...(Array.isArray(stations)?{stations:stations.map(station=>({...station}))}:{})};
}
export function errorText(body,status){
  const said=typeof body?.error==='string'?body.error:'';
  if(/^모르는 항목: constellation\.(layout|orbits)$/.test(said))return '근접 편대와 개별 궤도를 사용하려면 서버를 새 버전으로 다시 시작하세요.';
  return CODES[said]??(said||`요청 처리 실패 (${status})`);
}
// A run that has already stepped is replaced by applying a design: say what would be lost.
export function replacedRun(status){
  const run=status?.run;
  if(!run||!(run.sequence>0))return null;
  const seconds=Math.max(0,Math.floor(known(run.sim_time_s)?run.sim_time_s:0)),two=value=>String(value).padStart(2,'0');
  return {steps:figure(run.sequence),elapsed:`${two(Math.floor(seconds/3600))}:${two(Math.floor(seconds/60)%60)}:${two(seconds%60)}`,
    state:{running:'실행 중',paused:'일시정지',finished:'종료'}[run.state]??'진행됨'};
}

// ---- where the analysis stands, in one word
export function runState({loading=false,running=false,invalid=false,error='',result=null}={}){
  if(loading)return {state:'loading',label:'실행 구성 읽는 중'};
  if(running)return {state:'running',label:'분석 중'};
  if(error)return {state:'failed',label:result?'분석 실패, 이전 결과':'분석 실패'};
  if(invalid)return {state:'invalid',label:result?'입력 확인, 이전 결과':'입력 확인'};
  return result?{state:'done',label:'분석 완료'}:{state:'idle',label:'분석 전'};
}

// ---- the figures
const tile=(key,label,value,digits,unit)=>({key,label,value:figure(value,digits),unit:known(value)?unit:''});
export function orbitFigures(result){
  const orbit=result?.orbit??{};
  return [tile('period','주기',orbit.period_min,2,'분'),tile('speed','속도',orbit.speed_km_s,3,'km/s'),
    tile('revolutions','하루 공전 수',orbit.revolutions_per_day,2,'회'),tile('node_drift','승교점 이동',orbit.node_drift_deg_per_day,3,'°/일'),
    tile('shadow','음영 비율',orbit.shadow_pct,1,'%'),tile('neighbour','면 안 이웃 거리',orbit.neighbour_range_km,1,'km')];
}
export function networkFigures(result){
  const network=result?.network??{};
  return [tile('isl_pairs','위성 간 링크 수',network.isl_pairs,0,'개'),tile('isl_availability','위성 간 링크 가용률',network.isl_availability_pct,1,'%'),
    tile('ground_reach','지상 도달 비율',network.ground_reach_pct,1,'%'),tile('hops','지상까지 평균 홉',network.mean_hops_to_ground,2,'홉')];
}
// Each link of a cluster-sized network: its two ends, its share of time up, how near and far they come.
export const LINK_COLUMNS=Object.freeze([{key:'pair',label:'링크'},{key:'available_pct',label:'가용률',unit:'%',digits:1},
  {key:'min_range_km',label:'최소 거리',unit:'km',digits:1},{key:'max_range_km',label:'최대 거리',unit:'km',digits:1}]);
export function linkRows(result){
  const links=result?.isl_links??[];
  if(!links.length||links.length>LISTED_LINKS)return null;
  const names=new Map((result?.satellites??[]).map(satellite=>[satellite.id,satellite.name??satellite.id]));
  const short=id=>{const name=names.get(id)??id;return name.replace(/^위성\s*/,'');};
  return links.map(link=>({id:`${link.a}|${link.b}`,name:`${short(link.a)}–${short(link.b)}`,
    cells:LINK_COLUMNS.slice(1).map(column=>figure(link[column.key],column.digits))}));
}
export const STATION_COLUMNS=Object.freeze([{key:'name',label:'지상국'},{key:'count',label:'접속 횟수',unit:'회',digits:0},
  {key:'minutes_per_day',label:'하루 접속',unit:'분',digits:1},{key:'mean_minutes',label:'평균 접속',unit:'분',digits:1},
  {key:'max_gap_minutes',label:'최대 공백',unit:'분',digits:1},{key:'covered_pct',label:'가시 비율',unit:'%',digits:1}]);
export const TARGET_COLUMNS=Object.freeze([{key:'name',label:'관측 대상'},{key:'count',label:'통과 횟수',unit:'회',digits:0},
  {key:'minutes_per_day',label:'하루 통과',unit:'분',digits:1},{key:'max_gap_minutes',label:'최대 재방문 간격',unit:'분',digits:1},
  {key:'daylight_minutes_per_day',label:'주간 통과',unit:'분',digits:1}]);
// One line of a table for each station or target: its name, then one figure a column.
export function accessRows(items,columns){
  return (items??[]).map(item=>({id:item.id,name:item.name??item.id,cells:columns.slice(1).map(column=>figure(item[column.key],column.digits))}));
}

// ---- the places of the design, as they are listed beside the form
const angle=(value,positive,negative)=>known(value)?`${figure(Math.abs(value),2)}°${value<0?negative:positive}`:'—';
export function placeRows(configuration){
  const row=(item,extra)=>({id:item.id,name:item.name??item.id,position:`${angle(item.latitude_deg,'N','S')} ${angle(item.longitude_deg,'E','W')}`,extra});
  return {stations:(configuration?.stations??[]).map(station=>row(station,`앙각 ${known(station.min_elevation_deg)?`${figure(station.min_elevation_deg)}°`:'—'}`)),
    targets:(configuration?.targets??[]).map(target=>row(target,`반경 ${known(target.radius_km)?`${figure(target.radius_km)} km`:'—'}`))};
}

// ---- what the 3D scene is handed
const place=item=>({id:item.id,name:item.name,latitude_deg:item.latitude_deg,longitude_deg:item.longitude_deg});
// Before any analysis: only the ground, lit for the scenario's start.
export function placesFrame(configuration){
  return {utc:configuration?.scenario?.epoch_utc,satellites:[],links:[],rings:[],stations:(configuration?.stations??[]).map(place),
    targets:(configuration?.targets??[]).map(target=>({...place(target),radius_km:target.radius_km}))};
}
// The analysed design at its start time. Every satellite here is a simulated one.
export function sceneFrame(result){
  return {utc:result.epoch_utc,
    satellites:(result.satellites??[]).map(satellite=>({id:satellite.id,position_ecef_m:satellite.position_ecef_m,source:'sim'})),
    links:result.links??[],rings:result.rings??[],stations:(result.stations??[]).map(place),
    targets:(result.targets??[]).map(target=>({...place(target),radius_km:target.radius_km}))};
}

// Where the scene rests. A constellation that keeps to one patch of the sky (a close cluster) is
// looked at from over it at the start, high enough that its spread is a fifth of the view or so and
// never lower than 4,000 km; one round the Earth rests on the whole Earth (null).
export const CLUSTER_SPREAD_DEG=20;
const REST_LOWEST_M=4e6;
export const EARTH_RADIUS_M=6378137;
export function restView(result){
  const points=(result?.satellites??[]).map(satellite=>satellite.position_ecef_m)
    .filter(point=>Array.isArray(point)&&point.length===3&&point.every(known)&&Math.hypot(...point)>0);
  if(!points.length)return null;
  const unit=point=>{const length=Math.hypot(...point);return point.map(value=>value/length);};
  const sum=points.map(unit).reduce((total,point)=>total.map((value,index)=>value+point[index]),[0,0,0]);
  const length=Math.hypot(...sum);
  if(length<1e-9)return null;
  const centre=sum.map(value=>value/length);
  const spread=Math.max(...points.map(point=>Math.acos(Math.min(1,unit(point).reduce((total,value,index)=>total+value*centre[index],0)))));
  if(spread*180/Math.PI>CLUSTER_SPREAD_DEG)return null;
  const radius=points.reduce((total,point)=>total+Math.hypot(...point),0)/points.length;
  const across=2*radius*Math.sin(spread);
  return {longitude:Math.atan2(centre[1],centre[0])*180/Math.PI,latitude:Math.asin(centre[2])*180/Math.PI,
    height:Math.max(REST_LOWEST_M,radius-EARTH_RADIUS_M+5*across)};
}

// ---- the timeline: one row a station and a target, its contacts drawn over the period
const TICK_STEPS_H=[1,2,3,4,6,12];
// The plot is never much narrower than this many pixels.
const BRIEF_SHARE=400;
const clock=seconds=>`${String(Math.floor(seconds/3600)).padStart(2,'0')}:${String(Math.floor(seconds/60)%60).padStart(2,'0')}`;
export function timeline(result){
  if(!result||!known(result.hours)||result.hours<=0)return null;
  const span=result.hours*3600,step=TICK_STEPS_H.find(hours=>result.hours/hours<=12)??12,ticks=[];
  for(let hour=0;hour<=result.hours+1e-9;hour+=step)ticks.push({hour,at_s:hour*3600,share:hour*3600/span,label:String(hour)});
  const row=(item,kind,what)=>{
    // A contact shorter than this is narrower than about a pixel however wide the page: it is marked to be drawn with an outline.
    const bars=(item.intervals??[]).filter(pair=>Array.isArray(pair)&&pair[1]>pair[0]).map(([start,end])=>({start:Math.max(0,start),end:Math.min(span,end),
      brief:end-start<span/BRIEF_SHARE,title:`${item.name??item.id} ${what} ${clock(start)}–${clock(end)}, ${figure((end-start)/60,1)}분`}));
    return {id:item.id,name:item.name??item.id,kind,bars,title:`${item.name??item.id} ${what} ${figure(item.count)}회`,
      // The server sends at most the first 200 contacts of a row.
      truncated:known(item.count)&&item.count>bars.length};
  };
  const rows=[...(result.stations??[]).map(station=>row(station,'station','접속')),...(result.targets??[]).map(target=>row(target,'target','통과'))];
  const epoch=String(result.epoch_utc??'');
  return {span_s:span,ticks,rows,truncated:rows.some(line=>line.truncated),
    period:`${epoch.length>=16?`${epoch.slice(0,10)} ${epoch.slice(11,16)} UTC부터 `:''}${figure(result.hours,Number.isInteger(result.hours)?0:1)}시간`};
}
