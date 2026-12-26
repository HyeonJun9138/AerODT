import {gridOptions,volumeNote} from './volume_display.js';
import {pressureTints} from './volume_projection.js';
import {inflowScale,inflowColours} from './disk_inflow.js';
import {wakeGrid} from './section_wake.js';
import {wakePlane} from './wake_sections.js';
import {isDriven} from './powered_wake.js';
import {updatePowered} from './powered_controls.js';
import {num,smart,hint,check,choices,btn,line} from './instruments.js';

// The server already provides the complete one-degree polar. While a
// handle is held, interpolate only the display between adjacent samples.
// The committed position always receives a fresh, authoritative examine.
export function previewTunnel(d,r,{alpha,speed}){
  const {tunnel:p}=r,curve=p.polar;
  let i=1;
  while(i<curve.length-1&&curve[i].alpha<alpha)i++;
  const a=curve[i-1],b=curve[i],f=Math.max(0,Math.min(1,(alpha-a.alpha)/(b.alpha-a.alpha)));
  const cl=a.cl+(b.cl-a.cl)*f,cd=a.cd+(b.cd-a.cd)*f;
  const q=.5*r.rho*speed**2;
  return {...r,tunnel:{...p,alpha,speed,cl,cd,dynamic_pa:q,
    lift_n:q*d.area_m2*cl,drag_n:q*(r.geometry.wing?d.area_m2*cd:r.drag_area_m2)}};
}

export function visualization(v){
  const {t,stats:r}=v;
  if(!v.stage)return '';
  const wind=r.tunnel.speed>.04;
  const volume=v.stage.volume;
  const gpu=v.flow&&volume?.enabled&&!v.inSection;
  const groups=[['overview',t('간결하게','Compact')],['all',t('전체','All')],['body',t('동체','Body')]];
  if(r.geometry.wing)groups.push(['wing',t('주익과 날개 끝','Wing and tips')],['tail',t('꼬리날개','Tail')]);
  groups.push(['boom',t('붐','Arms')],['rotor',t('로터','Rotors')]);
  const thrust=v.spin&&v.drive?.power>0;
  const front=thrust&&r.geometry.motors.some((m,i)=>m.x>0&&!m.pusher&&isDriven(m,i,v.drive.target));
  if(front)groups.push(['front',t('전방 후류','Front wake')]);
  const disk=!wind||v.rake==='rotor';
  const modes=[['line',t('유선','Lines')],['smoke',t('연무','Smoke')]];
  modes.push(['off',t('끄기','Off')]);
  const selector=choices('tracer',modes,v.flow?v.flowStyle:'off','fl-flow-style');
  return selector+(v.spin?'':check(gpu?t('표면 압력','Surface pressure'):t('표면 압력 (Cp)','Surface pressure (Cp)'),v.pressure,'pressure'))+
    (!v.spin&&v.pressure&&gpu?choices('map',[['grid',t('3D 압력','3D pressure')],['cp',t('압력계수 Cp','Pressure Cp')]],volume.pressure?'grid':'cp'):'')+
    (v.flow&&!v.inSection?gridOptions(t,volume):'')+
    (v.flow&&wind&&!['front','rotor'].includes(v.rake)?'<div class="fl-wake-label"></div>':'')+
    (v.flow&&(wind||front)?`<label class="fl-text fl-drive fl-subject">${t('표시 영역','Show')}
      <select data-choice="rake">${(wind?groups:[groups[1],groups.at(-1)]).map(([id,label])=>
        '<option value="'+id+'" '+(id===v.rake?'selected':'')+'>'+label+'</option>').join('')}</select></label>`:'')+
    (gpu?volumeNote(t):'')+
    (v.flow&&disk&&v.rake!=='front'&&!thrust&&!wind?hint(t('송풍과 모터 정지','Blower and motors off')):'');
}

// Integrate along the projected chord, including the short cosine-spaced
// segments near the nose. This is a section mean, not a 3D aircraft force.
export function sectionPressure(profile,q){
  const {x,upper,lower}=profile;
  if(![...upper,...lower].every(v=>Number.isFinite(v)&&v>=-(profile.limit||8)&&(profile.limit||v<=1)))return null;
  let integral=0;
  for(let j=1;j<x.length;j++){
    integral+=.5*(x[j]-x[j-1])*(lower[j-1]-upper[j-1]+lower[j]-upper[j]);
  }
  return q*integral;
}

export function pressureReference(v){
  const analysis=v.stage?.surface;
  if(!analysis?.painted||analysis.busy||!analysis.result?.profiles.length||!v.stats.tunnel.dynamic_pa)return null;
  const {geometry:g,tunnel:r}=v.stats;
  const d=v.d;
  const profiles=analysis.result.profiles.map(p=>({
    ...p,fraction:2*p.z*g.extent_m/d.span_m,offset:p.z*g.extent_m,mean:sectionPressure(p,r.dynamic_pa)
  }));
  return {profiles,alpha:r.alpha,azimuth:analysis.result.inlet?.azimuth??0,elevation:analysis.result.inlet?.elevation??0,speed:r.speed,wing:g.wing,height:d.wing_height,position:d.wing_pct,
    incidence:d.incidence_deg,sweep:d.sweep_deg,dihedral:d.dihedral_deg,tilt:v.options.tilt,spin:v.spin,power:v.spin?v.drive?.power:0,
    gap:v.spin&&analysis.result.propulsion?.setup.ground?v.drive.gap:null,interact:!!(v.spin&&v.drive?.interact),target:v.spin?v.drive?.target:'all'};
}

const stationKey=p=>p.wing?'w'+Math.round(100*p.fraction):'body';

export function chordProfile(t,p,base){
  const limit=curve=>Math.min(...curve.upper,...curve.lower);
  const h=Math.max(1,Math.ceil(Math.min(8,-Math.min(limit(p),base?limit(base):0))));
  const cap=s=>s?.limit?Math.max(...s.upper,...s.lower):1;
  const high=Math.max(1,Math.ceil(Math.max(cap(p),cap(base))));
  const y=value=>8+85*(Math.max(-h,Math.min(high,value))+h)/(h+high);
  const draw=(s,prior)=>['lower','upper'].map((side,index)=>{
    const coords=s[side].map((c,i)=>(2+s.x[i]*291).toFixed(1)+','+y(c).toFixed(1)).join(' ');
    return `<polyline class="fl-trace-${1-index}" fill="none" ${prior?'stroke-dasharray="4 3" opacity=".72"':''}
      stroke-width="${prior?1:1.35}" points="${coords}"/>`;
  }).join('');
  const title=p.wing?t('주익 단면','Wing section'):t('동체 단면','Body section');
  return `<figure class="fl-plot fl-cp-plot">
    <figcaption>${title} Cp <span>${t('중심에서','Offset')} ${smart(Math.abs(p.offset))} m</span></figcaption>
    <div><aside><span>−${h}</span><span>+${high}</span></aside>
      <svg viewBox="0 0 295 100" preserveAspectRatio="none" role="img" aria-label="${title} Cp">
        <path d="M2 8H293 M2 93H293 M75 8V93 M147 8V93 M220 8V93" stroke="currentColor" opacity=".14"/>
        <path d="M2 ${y(0)}H293" stroke="currentColor" opacity=".4" stroke-dasharray="3 4"/>
        ${base?draw(base,true):''}${draw(p,false)}
      </svg>
    </div>
    <div class="fl-ends"><span>${t('앞','Front')}</span>x / c<span>${t('뒤','Rear')}</span></div>
    <footer><span class="fl-trace-0">${t('윗면','Upper')}</span><span class="fl-trace-1">${t('아랫면','Lower')}</span>
      ${base?`<span class="fl-reference">${t('기준','Reference')}</span>`:''}</footer>
  </figure>`;
}

function comparison(t,base,now){
  return [
    ['speed',t('풍속','Wind'),' m/s'],['alpha',t('기체 피치','Rig pitch'),'°'],
    ['azimuth',t('송풍 좌우각','Wind azimuth'),'°'],['elevation',t('송풍 상하각','Wind elevation'),'°'],['position',t('주익 위치','Wing station'),'%'],
    ['height',t('주익 설치 높이','Mount height'),'%',100],['incidence',t('붙임각','Incidence'),'°'],
    ['sweep',t('후퇴각','Sweep'),'°'],['dihedral',t('상반각','Dihedral'),'°'],['tilt',t('틸트','Tilt'),'°'],
    ['spin',t('모터','Motors'),''],['power',t('모터 전력','Power'),'%'],['target',t('구동 대상','Drives'),''],
    ['gap',t('지면 여유','Extra gap'),' m'],['interact',t('로터 간섭','Interference'),'']
  ].map(([key,label,unit,f=1])=>{
    if(base[key]===now[key])return '';
    const value=n=>{
      if(key==='target')return /^\d+$/.test(n)?'M'+(Number(n)+1):n;
      if(typeof n==='boolean'||n==null)return n?'ON':'OFF';
      return smart(n*f)+unit;
    };
    return line(label,value(base[key])+t('에서',' to')+' '+value(now[key]));
  }).join('');
}

// Cold GPU rasterization of the multi-stop gradient can stall the first
// pressure frame. Draw the same scale once into a small CPU-backed strip.
const hex=c=>'#'+c.map(v=>Math.round(255*v).toString(16).padStart(2,'0')).join('');
const scales={
  cp:[[0,'#192eb0'],[1/3,'#0f87fc'],[.5,'#0ddbe3'],[2/3,'#96eba3'],[5/6,'#ffc42e'],[1,'#ef2619']],
  disk:[[0,'#28a4ff'],[.5,'#49efcc'],[1,'#ff972f']],
  signed:[[0,hex(pressureTints.low)],[.5,hex(pressureTints.none)],[1,hex(pressureTints.high)]]
};
function scaleStrip(canvas){
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const stops=scales[canvas.dataset.scale];
  if(!ctx){
    canvas.style.background='linear-gradient(90deg,'+stops.map(([f,c])=>c+' '+f*100+'%').join(',')+')';
    return;
  }
  const gradient=ctx.createLinearGradient(0,0,canvas.width,0);
  for(const [offset,color] of stops)gradient.addColorStop(offset,color);
  ctx.fillStyle=gradient;
  ctx.fillRect(0,0,canvas.width,1);
}

// The scale and action buttons are usually identical across a full pass.
// Keep the same nodes (and keyboard focus) when only the plot has changed.
const markup=new WeakMap();
function refresh(node,html){
  if(markup.get(node)===html)return;
  node.innerHTML=html;
  const strip=node.querySelector('canvas.fl-gradient');
  if(strip)scaleStrip(strip);
  markup.set(node,html);
}

// The signed pressure maps colour by the square root of the value, so
// small pressures stay visible. The strip is even in colour and a
// quarter of the range falls halfway to each end. A range that is not a
// round number marks the round value nearest its quarter, at the place
// that value has on the strip.
export function signedMarks(scale){
  const quarter=scale/4,decade=10**Math.floor(Math.log10(quarter));
  const inner=decade*[1,1.2,1.25,1.5,2,2.5,3,4,5,6,7.5,8,10].reduce((a,b)=>
    Math.abs(b*decade-quarter)<Math.abs(a*decade-quarter)?b:a);
  const mark=x=>smart(x,Number.isInteger(x)?0:1),at=.5*Math.sqrt(inner/scale);
  return [[0,'−'+mark(scale)],[.5-at,'−'+mark(inner)],[.5,'0'],[.5+at,'+'+mark(inner)],[1,'+'+mark(scale)]];
}

function signedLegend(title,scale){
  return `<b>${title} (Pa)</b>
    <canvas class="fl-gradient" data-scale="signed" width="512" height="1" aria-hidden="true"></canvas>
    <div class="fl-ticks fl-marks">${signedMarks(scale).map(([at,label])=>
      `<span style="--at:${+at.toFixed(4)}">${label}</span>`).join('')}</div>`;
}

function cpLegend(t,updating){
  return `<b>${updating?t('다시 계산 중','Updating'):t('압력계수','Pressure coefficient')} (Cp)</b>
    <canvas class="fl-gradient" data-scale="cp" width="512" height="1" aria-hidden="true"></canvas>
    <div class="fl-ticks"><span>−2</span><span>−1</span><span>0</span><span>+1</span></div>`;
}

export function showSurface(v){
  updatePowered(v);
  const bar=v.query('.fl-cp-scale'),section=v.query('.fl-section-output'),tools=v.query('.fl-pressure-actions');
  const {t,stage,stats:r}=v;
  const node=v.query('.fl-wake-label'),slice=v.query('[data-do="view:section"]');
  if(slice&&v.piece)slice.disabled=false;
  if(node&&v.wakeEnabled&&!v.piece){
    const analysis=stage?.surface;
    const cut=wakePlane(analysis?.result,v.rake,r.tunnel.speed);
    if(slice)slice.disabled=!cut;
    const label=cut?.horizontal?t('수평 단면','Horizontal cut'):cut?.wing?t('주익','Wing'):
      cut?.role==='tail'?t('꼬리날개','Tail'):cut?.role==='boom'?t('붐','Boom'):t('동체','Body');
    const description=analysis?.busy?t('단면 계산 중','Computing section'):cut?
      label+t(', 와류 색은 회전 방향',', vortex colour by rotation'):
      t('현재 방향의 단면 없음','No section in this direction');
    refresh(node,(stage?.volume?.enabled&&!v.inSection?'':hint(description))+(cut&&v.inSection?
      line(t('2D 모형 레이놀즈수','2D model Reynolds number'),wakeGrid(cut.loop,cut.speed).re):''));
  }
  if(v.inSection){bar.hidden=true;return;}
  if(v.piece){
    bar.hidden=!v.pressure||!v.piece.speed;
    if(!bar.hidden)refresh(bar,cpLegend(t,false));
    return;
  }
  if(stage&&r&&v.tab==='thrust'&&v.stand?.diskPressure){
    const peak=r.disk_loading*r.thrust_weight;
    bar.hidden=false;
    refresh(bar,`<b>${t('회전면 평균 압력차','Mean disk pressure jump')} (Δp)</b>
      <canvas class="fl-gradient" data-scale="disk" width="512" height="1" aria-hidden="true"></canvas>
      <div class="fl-ticks"><span>0</span><span>${smart(peak/2)}</span><span>${smart(peak)} Pa</span></div>`);
    return;
  }
  if(v.tab==='flight'){
    const scale=stage?.surface.result?.pressureScale;
    bar.hidden=!(stage?.replay&&v.flightPressure&&scale&&stage.surface.painted);
    if(!bar.hidden)refresh(bar,signedLegend(t('대기압 대비 Δp','Gauge pressure Δp'),scale));
    return;
  }
  const active=stage&&v.tab==='tunnel'&&v.pressure;
  const analysis=stage?.surface,data=analysis?.result;
  const stopped=!r?.tunnel?.dynamic_pa,updating=analysis?.busy;
  bar.hidden=!active||!data||data.failed||data.still||stopped&&!data.noWind;
  if(!bar.hidden&&stage.volume?.painted){
    refresh(bar,signedLegend(t('3D 격자 압력','3D grid pressure'),stage.volume.range));
  }else if(!bar.hidden&&analysis.difference){
    const {front,scale}=data.impact;
    const disk=data.impact.rear.some(m=>m.inflow)?
      `<b>${t('뒤 로터 유입 변화','Rear inflow')} (|ΔV|)</b>
       <span class="fl-gradient" style="background:linear-gradient(90deg,${inflowColours.join(',')})"></span>
       <div class="fl-ticks"><span>0</span><span>ΔV</span><span>${inflowScale(data.propulsion)} m/s</span></div>`:'';
    refresh(bar,signedLegend(front?t('앞 모터 영향 Δp','Front effect Δp'):t('모터 영향 Δp','Motor effect Δp'),scale)+disk);
  }else if(!bar.hidden){
    refresh(bar,cpLegend(t,updating));
  }
  if(!section)return;
  if(!active){section.innerHTML='';refresh(tools,'');return;}
  const pending=!!(updating&&!stopped);
  if(section.inert!==pending)section.inert=tools.inert=pending;
  // Preserve the panel height while the plot is below the scroll port.
  // The observer refreshes it before it enters view. The final report,
  // pinned comparisons and the 3D pressure buffer always stay current.
  if((pending||v.sweep&&v.plotHidden&&!v.cpBase)&&section.querySelector('.fl-cp-plot'))return;
  const now=pressureReference(v);
  if(!now){
    refresh(tools,'');
    section.innerHTML=hint(stopped&&v.spin?t('무풍, 표면 압력 변화만 Pa로 표시','Still air, pressure change in Pa only'):stopped?t('무풍, 압력계수 없음','Still air, no Cp'):data?.failed?
        t('외피 단면 계산 불가, 형상 확인 필요','Outer skin not resolved, check the shape'):
        t('단면 계산 중','Solving sections'));
    return;
  }
  const stall=r.geometry.wing&&Math.abs(r.tunnel.alpha+v.d.incidence_deg)>11;
  const {profiles}=now;
  const selected=profiles.find(p=>stationKey(p)===v.cpStation)??profiles[0];
  const base=v.cpBase?.profiles.find(q=>q.wing===selected.wing&&Math.abs(q.fraction-selected.fraction)<.0001);
  const usable=selected.mean!=null,paired=base?.mean!=null&&usable;
  analysis.locate(v.cpBase||v.cpStation?selected.z:null);
  const meanLabel=t('평균 압력차','Mean pressure difference');
  const means=(paired?num(base.mean)+t('에서',' to')+' ':'')+num(selected.mean)+' Pa';
  const button=btn('cp-base',v.cpBase?t('비교 해제','Clear reference'):t('기준 고정','Pin reference'),'','',
    `aria-pressed="${!!v.cpBase}"`);
  refresh(tools,`<div class="fl-row">${button}${btn('cp-plot',t('단면 압력','Section plot'),'chart')}</div>`+
    (paired?line(meanLabel,means):''));
  const stations=profiles.slice().sort((a,b)=>a.fraction-b.fraction).map(p=>
    [stationKey(p),p.wing?(data.inlet?t(p.z<0?'좌 ':'우 ',p.z<0?'L ':'R '):'')+
      num(100*Math.abs(p.fraction),0)+'%':t('동체','Body')]);
  section.innerHTML=(analysis.difference?
    hint(t('빨강 압력 증가, 파랑 감소, 회색 비교 불가','Red rise, blue drop, grey not compared')):
    hint(t('회색 영역 값 없음','Grey, no data')))+
    (data.inlet?hint(t('옆바람과 수직풍 단면 근사, 박리와 역류 제외','Section estimates, without separation and reverse flow')):'')+
    (stall?`<div class="fl-warnings">${t('큰 받음각, 박리와 실속 미반영','High incidence, separation and stall not modelled')}</div>`:'')+
    (stations.length>1?choices('cp-station',stations,stationKey(selected)):'')+
    chordProfile(t,selected,base)+
    (usable?line(t('아랫면 − 윗면 평균','Mean lower − upper'),means):
      hint(t('계산 범위를 벗어난 단면, 평균 없음','Outside the valid range, no mean')))+
    (v.cpBase?(base?comparison(t,v.cpBase,now):hint(t('같은 위치의 기준 단면 없음','No reference at this station'))):'')+
    hint(t(`${data.sections}개 단면, ${num(data.panels,0)}개 패널, 정상 비점성 근사`,
           `${data.sections} sections, ${num(data.panels,0)} panels, steady inviscid approximation`));
}

export function showProbe(v,p){
  const node=v.query('.fl-probe');
  if(!node)return;
  node.hidden=!p||(v.tab==='flight'?!v.flightPressure:(!v.pressure&&p.motor==null)||v.tab!=='tunnel');
  if(node.hidden)return;
  if(p.volumePa!=null)node.innerHTML=`<b>${num(p.volumePa,1)} Pa</b><span>${v.t('3D 격자 압력','3D grid pressure')}</span>`;
  else if(p.limited)node.innerHTML=`<b>${v.tab==='flight'?'Δp':'Cp'}, ${v.t('해석 범위 밖','Outside model range')}</b>
    <span>${v.t('색상만 표시','Colour only')}</span>`;
  else if(v.tab==='flight')node.innerHTML=`<b>Δp ${num(p.cp,1)} Pa</b><span>${v.t('대기압 대비','Gauge pressure')}</span>`;
  else if(p.motor!=null){
    const {propulsion,impact}=v.stage.surface.result;
    const m=propulsion.disks[p.motor],rear=impact.rear.find(a=>a.index===p.motor);
    const t=v.t;
    node.innerHTML=`<b>M${p.motor+1}, ${t('추력','Thrust')} ${smart(m.thrust)} N</b>
      <span>${t('회전면 압력차','Disk Δp')} ${smart(m.pressure)} Pa</span>
      <span>${t('유도속도','Induced speed')} ${smart(m.vi)} m/s</span>`+
      (rear&&propulsion.setup.interact?
        `<span>${t('앞 모터 영향','Front effect')} ${smart(rear.incoming,2)} m/s</span>
        <b>ΔT ${rear.thrust>.0005?'+':''}${smart(rear.thrust)} N</b>`:'');
  }else if(p.difference)node.innerHTML=
    `<b>Δp ${p.cp>0?'+':''}${num(p.cp,1)} Pa</b><span>${v.stage.surface.result.impact.front?
      v.t('앞 모터 정지 대비','vs. front off'):v.t('모터 정지 대비','vs. motors off')}</span>`;
  else node.innerHTML=`<b>Cp ${num(p.cp,3)}</b><span>Δp ${num(p.cp*(v.piece ? .5*v.stats.rho*v.piece.speed**2 : v.stats.tunnel.dynamic_pa),1)} Pa</span>`;
  const box=v.query('.fl-stage');
  node.style.left=Math.max(6,Math.min(box.clientWidth-node.offsetWidth-6,p.x+15))+'px';
  node.style.top=Math.max(10,Math.min(box.clientHeight-node.offsetHeight-8,p.y-node.offsetHeight-9))+'px';
}
