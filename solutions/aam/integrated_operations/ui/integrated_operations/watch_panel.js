import {updateReadout} from '../../../../../platform/web/dom_builder.js';
import {iconSvg} from '../../../../../platform/web/shell/icons.js';
import {DAY,clockText,totalsAt} from './watch_day.js';
import {schedulePanel} from './watch_schedule.js';

const phases={
  parked:['주기 중','Parked'],
  connecting:['연결 중','Connecting'],charging:['충전 중','Charging'],complete:['충전 완료','Charged'],
  unavailable:['충전 불가','Unavailable'],
  gate_out:['출발 지상 이동','Taxi out'],takeoff:['이륙','Takeoff'],climb:['상승','Climb'],cruise:['순항','Cruise'],
  hold:['공중 대기','Holding'],descent:['하강','Descent'],landing:['착륙','Landing'],gate_in:['도착 지상 이동','Taxi in'],
};
export function fleetStatus(row,english){
  const key=row.phase==='parked'&&phases[row.chargeState]?row.chargeState:row.phase;
  const label=phases[key]?.[english?1:0]??row.phase;
  return Number.isFinite(row.battery)?label+', '+Math.round(row.battery)+'%':label;
}
const weatherNames={sun:'Clear',partly:'Few clouds',broken:'Broken clouds',cloud:'Overcast',snow:'Snow',rain:'Rain',fog:'Fog',storm:'Storm',unknown:'Unknown'};
const cityNames={'여의도':'Yeouido','잠실':'Jamsil','상암':'Sangam','용산':'Yongsan','목동':'Mokdong','미아':'Mia',
  '봉천':'Bongcheon','사당':'Sadang','성수':'Seongsu','연신내':'Yeonsinnae','천호':'Cheonho','광화문':'Gwanghwamun',
  '강남':'Gangnam','가산':'Gasan','마곡':'Magok','망우':'Mangu','수서':'Suseo','인천':'Incheon',
  '태화강역':'Taehwagang Station','울산역':'Ulsan Station','울산 UAM 클러스터':'Ulsan UAM Cluster',
  '중구 우정혁신도시':'Ujeong Innovation City','효문역, 울산공항':'Hyomun Station, Ulsan Airport',
  '일산 선착장':'Ilsan Pier','덕하역':'Deokha Station','여천, 신정2동':'Yeocheon, Sinjeong 2-dong',
  '신명로':'Sinmyeong-ro','남창역':'Namchang Station'};
export const portName=(name,english)=>english?cityNames[name]??name:name;
const icon=name=>iconSvg(name,{size:16});
const number=n=>n.toLocaleString('en-US');
const set=updateReadout;

// Port coordinates are relative to the map, the camera controls to the viewport.
export function cityLabelPosition({left,right,cy},width,height,box,available,camera){
  const y=Math.min(box.height-height-8,Math.max(58,cy-height/2));
  const top=box.top+y;
  if(camera?.width&&camera.height&&top<camera.bottom&&top+height>camera.top){
    available=Math.min(available,camera.left-box.left);
  }
  const toRight=right+width+24<=available||left<width+24;
  const x=toRight?right+18:left-width-18;
  return {x:Math.max(6,Math.min(x,available-width-6)),y,side:toRight?'right':'left'};
}

export function watchPanel(document,english){
  const t=(ko,en)=>english?en:ko;
  const root=document.createElement('section');root.className='aam-watch';
  const btn=(action,glyph,text,style='')=>'<button type="button" class="adt-btn '+style+'" data-do="'+action+'">'+
    (glyph?icon(glyph):'')+'<span>'+text+'</span></button>';
  const metric=(key,label)=>'<div><span>'+label+'</span><b data-w="'+key+'">—</b></div>';
  const names={all:t('전체','All'),seoul:t('서울','Seoul'),ulsan:t('울산','Ulsan')};
  root.innerHTML=`
    <div class="aw-controls">
      <div class="aw-regions" data-w="regions" role="group" aria-label="${t('운항 지역','Region')}" hidden>
        ${Object.entries(names).map(([id,label])=>`<button class="adt-btn" type="button" data-region="${id}">${label}<b>—</b></button>`).join('')}
      </div>
      ${btn('openSchedule','calendar',t('운항 일정','Schedule'))}
    </div>
    <div class="aw-overview" data-w="overview" hidden>
      <svg aria-hidden="true">${['surface','aloft'].flatMap(state=>['seoul','ulsan'].map(id=>`<path data-dots="${id}-${state}"/>`)).join('')}</svg>
      ${['seoul','ulsan'].map(id=>`<button type="button" class="adt-btn aw-city" data-city="${id}">
        <strong>${names[id]}</strong><span></span><span></span><small data-w="${id}Weather"></small></button>`).join('')}
    </div>
    <aside data-w="drawer" hidden>
      <div class="aw-tabs">
        ${btn('analysis','chart',t('운항 분석','Analytics'))}
        ${btn('fleet','list',t('기체 목록','Aircraft'))}
        ${btn('schedule','calendar',t('일정','Schedule'))}
        <button class="adt-btn adt-icon-btn" data-do="hide" aria-label="${t('패널 닫기','Close panel')}">${icon('close')}</button>
      </div>
      <div class="aw-inside" data-w="analysis">
        <div class="aw-line"><strong data-w="area"></strong><span data-w="plan"></span></div>
        <div class="aw-metrics aw-now">
          ${metric('flying',t('비행 중','Airborne'))}${metric('holding',t('공중 대기','Holding'))}${metric('ground',t('지상 이동','Taxi'))}
        </div>
        <div class="aw-stack" data-w="stack"></div>
        <p data-w="explain"></p>
        <h3>${t('운항일 누적','Service day to date')} <span data-w="since"></span></h3>
        <div class="aw-metrics aw-totals">
          ${metric('departed',t('출발','Departures'))}${metric('arrived',t('착륙','Landings'))}
          ${metric('onTime',t('정시 도착률','On time'))}${metric('delay',t('평균 도착 지연','Avg. delay'))}
        </div>
        <p>${t('예정 시각보다 5분 이내 늦게 착륙하면 정시 도착으로 집계합니다.','Landings up to five minutes late count as on time.')}</p>
        <h3>${t('버티포트별 운항','Busiest vertiports')} <span>${t('출발 + 착륙','Departures + landings')}</span></h3>
        <div class="aw-ports" data-w="ports"></div>
        <p data-w="source"></p>
      </div>
      <div class="aw-fleet" data-w="fleet" hidden>
        <input type="search" class="adt-input" data-w="query" placeholder="${t('기체, 편명, 버티포트 검색','Search aircraft, flight or port')}" aria-label="${t('운항 검색','Search traffic')}">
        <div data-w="rows"></div>
      </div>
    </aside>
    <footer data-w="timeline" hidden>
      <div class="aw-weather" data-w="weather"><b data-w="clock"></b><span data-w="sky"></span><span data-w="wind"></span></div>
      <div class="aw-play">
        <button type="button" class="adt-btn adt-btn--primary adt-icon-btn" data-do="play"></button>
        ${btn('prev',null,t('−5분','−5 min'))}
        ${btn('next',null,t('+5분','+5 min'))}
        <select class="adt-select" data-w="rate" aria-label="${t('시간 배속','Playback speed')}">
          ${[1,5,15,30,60,100].map(n=>'<option value="'+n+'">'+n+'×</option>').join('')}
        </select>
        <span class="aw-graph-key">${t('시간대별 비행 기체 수','Aircraft in flight')}</span>
        ${btn('peak','timeline',t('혼잡 시간','Peak'))}
        ${btn('overtime',null,t('연장 운항','Overtime'))}
        ${btn('reset','undo',t('초기화','Reset'))}
        ${btn('sync','locate',t('실시간 동기화','Sync now'),'adt-btn--primary')}
        <button class="adt-btn adt-icon-btn" data-do="fold" aria-label="${t('시간 탐색 닫기','Close timeline')}">${icon('close')}</button>
      </div>
      <div class="aw-chart">
        <svg viewBox="0 0 1440 60" preserveAspectRatio="none" aria-hidden="true"><path data-w="profile"/></svg>
        <input type="range" data-w="seek" min="0" max="86399" value="0" step="1" aria-label="${t('운항일 탐색 시각','Service day playback time')}">
      </div>
      <div class="aw-scale" data-w="ticks"></div>
    </footer>`;
  const w=Object.fromEntries([...root.querySelectorAll('[data-w]')].map(n=>[n.dataset.w,n]));
  const board=schedulePanel(document,t);
  w.schedule=board.node;w.drawer.append(board.node);
  const actions=Object.fromEntries([...root.querySelectorAll('[data-do]')].map(n=>[n.dataset.do,n]));
  const show=(key,text)=>set(w[key],text);
  const route=(day,f)=>day.ports[f.origin].name+' → '+day.ports[f.destination].name;
  const cities=[...w.overview.querySelectorAll('[data-city]')],lines=[...w.overview.querySelectorAll('[data-dots]')];
  let lastFleet='',lastTotals='',lastTraffic='',lastState='';
  function regions(traffic){
    if(w.regions.hidden)return;
    const active={all:traffic.length,seoul:0,ulsan:0},ground={seoul:0,ulsan:0};
    for(const row of traffic){
      active[row.flight.region]++;
      if(row.ground)ground[row.flight.region]++;
    }
    for(const button of w.regions.children){
      const key=button.dataset.region,count=active[key];
      set(button.firstElementChild,count);
      const title=names[key]+t(' 운항 중 '+count+'대 (지상 이동 포함)',': '+count+' active aircraft including taxi');
      if(button.title!==title){button.title=title;button.setAttribute('aria-label',title);}
    }
    for(const button of cities){
      const id=button.dataset.city;
      set(button.children[1],t('비행 ','Air ')+(active[id]-ground[id]));
      set(button.children[2],t('지상 ','Taxi ')+ground[id]);
    }
  }
  function dissolve(node){
    if(!node.animate)return;
    const copy=node.cloneNode(true);copy.removeAttribute('data-w');copy.setAttribute('aria-hidden','true');node.after(copy);
    copy.animate({opacity:[1,0]},{duration:400,easing:'ease',fill:'forwards'}).onfinish=()=>copy.remove();
  }
  // At country scale the usual aircraft labels are culled. Project both city
  // summaries and lightweight track dots from the same displayed sample.
  function overview(globe,day,traffic){
    // A picture held over a change of region keeps the plates that stood on it; they come and go with it.
    if(globe.heldPicture)return;
    const scene=globe.viewer.scene;
    const range=globe.is2D()?globe.range():globe.viewer.camera.positionCartographic.height;
    const visible=!!day.regions?.ulsan&&range>155000&&range<3000000&&!globe.transitioning;
    if(w.overview.hidden===visible){if(!visible)dissolve(w.overview);w.overview.hidden=!visible;}
    if(!visible)return;
    const {C}=globe,box=root.getBoundingClientRect(),canvas=scene.canvas.getBoundingClientRect();
    const project=({lon,lat,alt=0})=>{
      const p=C.SceneTransforms.worldToWindowCoordinates(scene,C.Cartesian3.fromDegrees(lon,lat,alt));
      if(!p)return null;
      // Tenths of a pixel: whole ones would step against a slowly moving map.
      const x=Math.round((p.x+canvas.left-box.left)*10)/10,y=Math.round((p.y+canvas.top-box.top)*10)/10;
      return x<0||y<0||x>box.width||y>box.height?null:{x,y};
    };
    const dots={};
    for(const row of traffic){
      const p=project(row),line=row.flight.region+(row.ground?'-surface':'-aloft');
      if(p)dots[line]=(dots[line]??'')+'M'+p.x+' '+p.y+'h.1';
    }
    const available=w.drawer.hidden?box.width:w.drawer.getBoundingClientRect().left-box.left;
    const camera=document.getElementById('camera')?.getBoundingClientRect();
    const labels=[];
    for(const button of cities){
      const points=day.regions[button.dataset.city].ports.map(id=>project(day.ports[id])).filter(Boolean);
      if(button.hidden===!!points.length)button.hidden=!points.length;
      if(!points.length)continue;
      const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
      labels.push({button,left:Math.min(...xs),right:Math.max(...xs),cy:(Math.min(...ys)+Math.max(...ys))/2});
    }
    // Read both label sizes before changing the SVG paths or label styles.
    for(const label of labels){
      const {button}=label;
      label.position=cityLabelPosition(label,button.offsetWidth,button.offsetHeight,box,available,camera);
    }
    // A line for each city: the shadow of a line is worked out over all it spans, and one line for both spanned the
    // country between them (4.6 ms of an integrated graphics chip a picture, 2.3 with these).
    for(const path of lines){
      const d=dots[path.dataset.dots]??'';
      if(path.getAttribute('d')!==d)path.setAttribute('d',d);
    }
    for(const {button,position:{x,y,side}} of labels){
      if(button.dataset.side!==side)button.dataset.side=side;
      const transform='translate('+Math.round(x)+'px, '+Math.round(y)+'px)';
      if(button.style.transform!==transform)button.style.transform=transform;
    }
  }
  function prepare(day,region='all'){
    lastFleet=lastTraffic=lastState=lastTotals='';
    w.regions.hidden=!day.regions?.ulsan;
    for(const b of w.regions.children)b.setAttribute('aria-pressed',String(b.dataset.region===region));
    show('area',names[w.regions.hidden?'seoul':region]+t(' 운항 현황',' operations'));
    const max=Math.max(1,...day.airborne);
    const path=day.airborne.map((v,i)=>'L'+i+' '+(58-54*v/max).toFixed(1)).join('');
    const duration=day.playback_seconds??DAY;
    const minutes=duration/60;
    w.seek.max=String(duration-1);
    actions.overtime.hidden=day.last_in_block<day.start+DAY||!day.last_in_block;
    actions.overtime.title=t('다음 운항일 시작 이후까지 지연된 편 보기','View flights delayed past the next service day');
    w.profile.ownerSVGElement.setAttribute('viewBox',`0 0 ${minutes} 60`);
    w.profile.setAttribute('d','M0 60'+path+'L'+minutes+' 60Z');
    show('plan',number(day.flights.length)+t('편 계획',' planned'));
    show('since',clockText(day.start,true)+t('부터',' KST'));
    show('source',t('대표 계획 시뮬레이션, ','Simulated plan, ')+day.aircraft+t('대',' aircraft')+', '+Object.keys(day.ports).length+t('개 버티포트',' ports')+', '+day.plan);
    actions.peak.title=clockText(day.start+60*day.airborne.indexOf(max),true)+' KST';
    w.ticks.replaceChildren();
    for(let i=0;i<=8;i++){
      const label=document.createElement('span');
      label.textContent=clockText(day.start+duration*i/8,true);w.ticks.append(label);
    }
  }
  function timebar(time,clock){
    const text=(time>=clock.start+DAY?t('연장 ','Overtime '):'')+clockText(time);
    show('clock',text);
    w.seek.value=Math.floor(time-clock.start);
    w.seek.setAttribute('aria-valuetext',text+' KST');
    w.seek.style.setProperty('--progress',((time-clock.start)*100/clock.playbackSeconds)+'%');
    const state=clock.live?'live':clock.speed?'playing':'paused';
    if(state===lastState)return;
    root.dataset.state=lastState=state;
    actions.play.innerHTML=icon(clock.speed?'pause':'play');
    actions.play.title=clock.speed?t('일시정지','Pause'):t('계속','Resume');
    actions.play.setAttribute('aria-label',actions.play.title);
  }
  function totals(day,time){
    const stats=totalsAt(day,time),ports=stats.ports.slice(0,5);
    const key=JSON.stringify(stats);
    if(key===lastTotals)return;
    lastTotals=key;
    show('departed',number(stats.departures));show('arrived',number(stats.arrivals));
    show('onTime',stats.onTimePct==null?'—':stats.onTimePct.toFixed(1)+'%');
    show('delay',stats.delayMinutes==null?'—':stats.delayMinutes.toFixed(1)+t('분',' min'));
    w.ports.replaceChildren();
    if(!ports.length)show('ports',t('첫 출발 대기 중','Awaiting first departure'));
    for(const [id,count] of ports){
      const row=document.createElement('div'),bar=document.createElement('i');
      bar.style.setProperty('--share',(100*count/ports[0][1])+'%');
      row.append(day.ports[id].name,bar,number(count));w.ports.append(row);
    }
  }
  function analysis(traffic,closed){
    const ground=traffic.filter(row=>row.ground).length,hold=traffic.filter(row=>row.phase==='hold').length;
    const air=traffic.length-ground,key=air+'/'+hold+'/'+ground+'/'+closed;
    if(lastTraffic===key)return;
    lastTraffic=key;
    show('flying',air);show('holding',hold);show('ground',ground);
    show('explain',closed?t('마지막 기체가 주기장에 도착해 운항이 종료됐습니다.','Service ended with the final arrival at its stand.'):
      air&&air===hold?t('모두 대기 중입니다. 혼잡 시간으로 이동해 비행을 살펴보세요.','All airborne aircraft are holding. Jump to Peak to see traffic.'):
      t('비행 중인 기체 수에 공중 대기가 포함됩니다.','Airborne includes holding aircraft.'));
    w.stack.replaceChildren();
    for(const n of [air-hold,hold,ground]){
      const part=document.createElement('i');part.style.flex=String(n);w.stack.append(part);
    }
  }
  function fleet(day,traffic,selected){
    const q=w.query.value.trim().toLowerCase();
    const list=traffic.filter(({flight:f})=>[f.aircraft,f.id,route(day,f),f.origin,f.destination].join(' ').toLowerCase().includes(q))
      .sort((a,b)=>Number(a.ground)-Number(b.ground)||Number(a.phase==='parked')-Number(b.phase==='parked')||
        a.flight.aircraft.localeCompare(b.flight.aircraft));
    const key=selected?.flight.id+'|'+list.map(r=>r.flight.id+r.phase).join();
    if(lastFleet===key){
      // Keep keyboard focus and the scroll position as the charge changes.
      list.forEach((row,i)=>set(w.rows.children[i].querySelector('span'),fleetStatus(row,english)));
      return;
    }
    lastFleet=key;
    const rows=list.map(row=>{
      const item=document.createElement('button'),tag=document.createElement('span'),name=document.createElement('b'),line=document.createElement('small');
      item.dataset.id=row.flight.id;item.setAttribute('aria-pressed',String(row===selected));
      name.textContent=row.flight.aircraft;tag.textContent=fleetStatus(row,english);
      line.textContent=row.phase==='parked'?day.ports[row.flight.destination].name+', '+row.flight.stand:
        route(day,row.flight)+', '+row.flight.id;
      item.append(name,tag,line);return item;
    });
    w.rows.replaceChildren(...rows);
    if(!rows.length)show('rows',t('해당 운항이 없습니다.','No matching flights.'));
  }
  function weather(point,kind,label,city,active){
    const condition=!point?t('날씨 미수신','Weather unavailable'):point.stale?t('이전 자료','Stale'):
      t(label,weatherNames[kind])+(Number.isFinite(point.temperature_c)?' '+Math.round(point.temperature_c)+'°C':'');
    const speed=point?.wind_speed_ms,from=point?.wind_direction_deg;
    const direction=speed>0&&Number.isFinite(from)?Math.round(from)%360+'° ':'';
    const wind=Number.isFinite(speed)&&speed>=0?direction+speed.toFixed(1)+' m/s':t('바람 미수신','Wind unavailable');
    const observed=Number.isFinite(point?.observed_ms)?clockText(point.observed_ms/1000+32400,true)+' KST':'';
    const sky=names[city]+' '+condition;
    const detail=point?[wind,observed].filter(Boolean).join(', '):'';
    const text=[sky,detail].filter(Boolean).join(', ');
    const badge=w[city+'Weather'];
    set(badge,condition+(point&&!point.stale?', '+wind:''));
    badge.title=text;
    if(active){
      show('sky',sky);show('wind',detail);
      w.weather.title=t('현재 날씨는 시각화에만 적용됩니다.','Current weather affects only the display.');
    }
    return text;
  }
  return {root,w,actions,t,show,prepare,regions,overview,timebar,totals,analysis,fleet,weather,board};
}

