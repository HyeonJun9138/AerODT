// Read-only inspection of stored states. A common elapsed-time axis includes
// ground moves and charging. No resampling of the world or the replay player.
import {buildElement,buildSvg} from '../../../../../platform/web/dom_builder.js';
import {clock,deckOf} from '../../../../../platform/web/flight_plan.js';

const fields=[
  ['speed_mps','속도','m/s',1],
  ['altitude_m','고도','m',1],
  ['battery_pct','배터리','%',1],
  ['distance_done_m','이동 거리','km',1000],
];
const width=320,gap=5;
const finite=Number.isFinite;
function heightReference(datum){
  if(datum==='agl')return '지면';
  if(datum==='msl')return '해수면';
  return deckOf(datum)?'이착륙장':'';
}

export function profileSamples(id,series){
  const states=series?.states;
  if(series?.run_id!==id||!Array.isArray(states)||!states.length)throw Error('Missing or mismatched flight states');
  // Keep numeric samples and an index for each reference. Never infer a height
  // from an unknown datum, or join two different deck or terrain references.
  const t=new Float64Array(states.length),columns={},peaks={};
  const heights=new Uint32Array(states.length),references=[''],ids=new Map();
  let lowest=0;
  for(const [field] of fields){
    columns[field]=new Float64Array(states.length);
    peaks[field]=-1;
  }
  for(let i=0;i<states.length;i++){
    const state=states[i];
    if(!finite(state?.t)||state.t<0||(i&&state.t<t[i-1]))throw Error('Invalid flight clock');
    t[i]=state.t;
    if(finite(state.altitude_m)){
      const ref=heightReference(state.datum);
      if(ref){
        if(!ids.has(state.datum))ids.set(state.datum,references.push(ref)-1);
        heights[i]=ids.get(state.datum);
        lowest=Math.min(lowest,state.altitude_m);
      }
    }
    for(const [field] of fields){
      const value=field==='altitude_m'&&!heights[i]?null:state[field];
      columns[field][i]=finite(value)?value:NaN;
      if(finite(value)&&(peaks[field]<0||value>columns[field][peaks[field]]))peaks[field]=i;
    }
  }
  return {t,columns,peaks,heights,references,lowest};
}

// Nearest stored observation. In a break or past the end, display no estimate.
function indexAt(t,time){
  if(!finite(time)||time<t[0]||time>t.at(-1))return null;
  let lo=0,hi=t.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(t[mid]<time)lo=mid+1;else hi=mid;
  }
  if(lo>0&&time!==t[lo]&&t[lo]-t[lo-1]>gap)return null;
  return lo&&time-t[lo-1]<t[lo]-time?lo-1:lo;
}
export function profileValueAt({t,columns},field,time){
  const index=indexAt(t,time);
  return index!==null && finite(columns[field][index])?columns[field][index]:null;
}

// Draw the first, low, high, last observation of each horizontal column in
// time order. A narrow peak survives even in a recording with many thousands
// of samples. Missing measurements and gaps start new strokes.
export function profilePath({t,columns,heights},field,duration,top,base=0){
  const values=columns[field];
  let path='',start=-1,low,high,last,cell,pen='M';
  function flush(){
    if(start<0)return;
    let prev=-1;
    for(const i of [start,Math.min(low,high),Math.max(low,high),last]){
      if(i===prev)continue;
      const x=Number((t[i]/duration*width).toFixed(2)),y=Number(((top-values[i])/(top-base)*100).toFixed(2));
      path+=pen+x+','+y;pen='L';prev=i;
    }
    start=-1;
  }
  for(let i=0;i<t.length;i++){
    const changed=field==='altitude_m'&&i>0&&heights[i]!==heights[i-1];
    if(!finite(values[i])||changed||(i&&t[i]-t[i-1]>gap)){
      flush();pen='M';
      if(!finite(values[i]))continue;
    }
    const at=Math.min(width-1,Math.floor(t[i]/duration*width));
    if(at!==cell)flush();
    if(start<0){cell=at;start=low=high=i;}
    last=i;
    if(values[i]<values[low])low=i;
    if(values[i]>values[high])high=i;
  }
  flush();
  return path;
}

export function flightProfiles(document,series){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  const svg=(tag,props,...children)=>buildSvg(document,tag,props,...children);
  const fieldsInUse=fields.filter(([field])=>series.some(s=>s.peaks[field]>=0));
  if(!fieldsInUse.length)throw Error('No observations');
  const duration=Math.max(1,...series.map(s=>s.t.at(-1)));
  const picker=el('div',{class:'adt-seg record-profile-choices',role:'group','aria-label':'그래프 지표'});
  const time=el('strong'),unit=el('span'),values=el('div',{class:'record-profile-values'});
  const slider=el('input',{type:'range',id:'record-profile-time',min:0,max:duration,step:0.1,
    'aria-label':'전체 경과 시간',oninput:()=>inspect(Number(slider.value))});
  const markers=series.map(()=>el('span'));
  const refs=series.map(()=>el('small'));
  values.append(...markers.map((value,i)=>el('b',{'data-series':i?'B':'A'},value,refs[i])));
  const cursor=svg('line',{class:'record-profile-cursor',y1:0,y2:100});
  const plot=svg('svg',{viewBox:'0 0 320 100',preserveAspectRatio:'none','aria-hidden':'true'});
  const ceiling=el('span'),middle=el('span'),floor=el('span');
  const graph=el('div',{class:'record-profile-graph'},
    el('div',{class:'record-profile-scale'},ceiling,middle,floor),plot,slider,
    el('div',{class:'record-profile-axis'},el('span',{text:'0:00'}),time,el('span',{text:clock(duration)})));
  const hint=el('small',{text:'고도는 구간별 기준면에서 잰 높이입니다. 기준이 바뀌면 선이 끊깁니다.'});
  const root=el('div',{class:'record-profile',tabindex:-1},
    picker,el('div',{class:'record-profile-legend'},values,unit),graph,hint,
    el('small',{text:'총 경과 시간에는 지상 이동과 충전이 포함됩니다.'}));
  let field,scale;
  const first=series.find(s=>s.peaks[fieldsInUse[0][0]]>=0);
  let position=first.t[first.peaks[fieldsInUse[0][0]]];
  function inspect(seconds){
    position=Math.max(0,Math.min(duration,seconds));
    slider.value=String(position);
    const x=position/duration*width;
    cursor.setAttribute('x1',x);cursor.setAttribute('x2',x);
    time.textContent=clock(position);
    series.forEach((s,i)=>{
      const v=profileValueAt(s,field,position);
      markers[i].textContent=(i?'B  ':'A  ')+(v===null?'—':(v/scale).toFixed(scale===1?1:2));
      const ref=v!==null&&field==='altitude_m'?s.references[s.heights[indexAt(s.t,position)]]:'';
      if(refs[i].textContent!==ref)refs[i].textContent=ref;
      refs[i].hidden=!ref;
    });
    slider.setAttribute('aria-valuetext',[time.textContent,...markers.map((m,i)=>m.textContent+' '+refs[i].textContent),unit.textContent].join('  '));
  }
  function point(e){
    const rect=plot.getBoundingClientRect();
    if(rect.width>0)inspect((e.clientX-rect.left)/rect.width*duration);
  }
  plot.onpointermove=e=>{if(e.pointerType==='mouse')point(e);};
  plot.onclick=point;
  function choose(choice){
    const [id,,suffix,divisor]=choice;
    field=id;scale=divisor;unit.textContent=suffix;
    for(const [i,b] of Array.from(picker.children).entries())b.setAttribute('aria-pressed',String(fieldsInUse[i]===choice));
    const peak=Math.max(0,...series.map(s=>s.columns[field][s.peaks[field]]??0));
    const altitude=field==='altitude_m';
    hint.hidden=!altitude;
    const interval=field==='speed_mps'?10:field==='battery_pct'||altitude?100:2000;
    const base=altitude?Math.floor(Math.min(0,...series.map(s=>s.lowest))/interval)*interval:0;
    const top=Math.max(1,Math.ceil(peak/interval))*interval;
    ceiling.textContent=String(top/scale);middle.textContent=String((top+base)/scale/2);
    floor.textContent=String(base/scale);
    plot.replaceChildren(...series.map((s,i)=>svg('path',{d:profilePath(s,field,duration,top,base),
      'data-series':i?'B':'A',fill:'none','vector-effect':'non-scaling-stroke'})),cursor);
    inspect(position);
  }
  for(const choice of fieldsInUse){
    picker.append(el('button',{type:'button',id:'record-profile-'+choice[0],text:choice[1],onclick:()=>choose(choice)}));
  }
  choose(fieldsInUse[0]);
  return root;
}
