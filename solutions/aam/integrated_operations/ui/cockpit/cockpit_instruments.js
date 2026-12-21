import {buildElement as el,buildSvg as svg,updateAttribute as attr,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {GROUND_RANGES_KM} from './cockpit_surface.js';
import {paintCockpitMarks} from './cockpit_marks.js';
import {unitSet,tapeMarks,vsiFraction,courseDeviation,angleDelta,BANK_MARKS,compassLabel,OWN_AIRCRAFT,HORIZON_COLORS} from '../../../../../platform/web/flight_instruments.js';
export const SCREEN_WIDTH=628,SCREEN_HEIGHT=520;
const finite=Number.isFinite;
const rad=Math.PI/180;
const s=(p,tag,attrs,...children)=>svg(p.document,tag,attrs,...children);
const d=(p,tag,attrs,...children)=>el(p.document,tag,attrs,...children);

// The primary flight display is drawn in one space, the screen inside its bezel less the soft-key
// row. The horizon fills the upper part; the tapes sit over it as they do on a glass cockpit, and
// the lower band holds the heading display with the aircraft's own systems either side of it.
export const PFD={width:618,height:484,cx:309,cy:164,top:24,split:304,k:6.4,
  speed:{x:6,width:70},altitude:{x:506,width:68},vsi:{x:576,width:38},tape:{top:36,bottom:292},
  hsi:{x:309,y:410,r:72},rollRadius:118,fullScaleM:250};
const POOL=44;
const point=(angle,r,cx=PFD.cx,cy=PFD.cy)=>[cx+r*Math.sin(angle*rad),cy-r*Math.cos(angle*rad)];
const fix=n=>Math.round(n*100)/100;

function gradient(p,id,y1,y2,stops){
  return s(p,'linearGradient',{id,gradientUnits:'userSpaceOnUse',x1:0,y1,x2:0,y2},...stops.map(([offset,color])=>s(p,'stop',{offset,'stop-color':color})));
}

// A moving tape: a pool of tick and label nodes that are moved, never rebuilt.
function tapeRows(p,group,edge){
  group._tickRows=Array.from({length:POOL},()=>{
    const line=s(p,'line',{class:'pfd-tick',visibility:'hidden'}),text=s(p,'text',{class:'pfd-tape-number','text-anchor':edge==='right'?'end':'start',visibility:'hidden'});
    group.append(line,text);return {line,text};
  });
}

function pitchLadder(p){
  const g=s(p,'g',{class:'cockpit-ladder','clip-path':'url(#cockpit-ladder-clip)'});
  const {cx,cy,k}=PFD;
  for(let a=-30;a<=30;a+=2.5){
    if(!a)continue;
    const y=cy-a*k,ten=a%10===0,five=a%5===0,inner=16,length=ten?44:five?24:11,end=a>0?6:-6;
    let path=`M${cx-inner-length} ${fix(y)}H${cx-inner}M${cx+inner} ${fix(y)}H${cx+inner+length}`;
    if(ten)path+=`M${cx-inner-length} ${fix(y)}v${end}M${cx+inner+length} ${fix(y)}v${end}`;
    g.append(s(p,'path',{class:'pfd-rung',d:path}));
    if(ten)g.append(s(p,'text',{class:'pfd-rung-number',x:cx-inner-length-8,y:fix(y+5),'text-anchor':'end',text:Math.abs(a)}),
      s(p,'text',{class:'pfd-rung-number',x:cx+inner+length+8,y:fix(y+5),text:Math.abs(a)}));
  }
  return g;
}

function rollScale(p){
  const {cx,cy,rollRadius:R}=PFD;
  const g=s(p,'g',{class:'cockpit-bank-scale'});
  const [ax,ay]=point(-60,R),[bx,by]=point(60,R);
  g.append(s(p,'path',{class:'pfd-arc',d:`M${fix(ax)} ${fix(ay)}A${R} ${R} 0 0 1 ${fix(bx)} ${fix(by)}`}));
  for(const a of BANK_MARKS){
    const long=Math.abs(a)%30===0&&Math.abs(a)!==45,[x1,y1]=point(a,R),[x2,y2]=point(a,R+(long?15:9));
    g.append(s(p,'line',{class:'pfd-arc-tick',x1:fix(x1),y1:fix(y1),x2:fix(x2),y2:fix(y2)}));
  }
  // The fixed index above the scale, and the sky pointer that moves with the horizon.
  g.append(s(p,'path',{class:'pfd-index',d:`M${cx} ${cy-R-1}l-7 -12h14z`}));
  return g;
}

function aircraftSymbol(p){
  const {cx,cy}=PFD;
  const wings=`M${cx-104} ${cy}h56v13M${cx+104} ${cy}h-56v13`;
  return s(p,'g',{class:'cockpit-symbol'},s(p,'path',{class:'pfd-symbol-edge',d:wings}),s(p,'path',{class:'pfd-symbol',d:wings}),
    s(p,'rect',{class:'pfd-symbol-edge',x:cx-4,y:cy-4,width:8,height:8}),s(p,'rect',{class:'pfd-symbol-dot',x:cx-2.5,y:cy-2.5,width:5,height:5}));
}

// Flight path marker: where the aircraft is going, against where it is pointed.
function flightPathMarker(p){
  return s(p,'g',{class:'cockpit-fpm',visibility:'hidden'},
    s(p,'circle',{class:'pfd-fpm',cx:0,cy:0,r:7}),s(p,'path',{class:'pfd-fpm',d:'M-7 0h-12M7 0h12M0 -7v-9'}));
}

function tape(p,{x,width,edge,title}){
  const {top,bottom}=PFD.tape;
  const group=s(p,'g',{class:'pfd-tape','data-tape':title});
  const clip=`cockpit-clip-${title}`;
  group.append(s(p,'defs',{},s(p,'clipPath',{id:clip},s(p,'rect',{x,y:top,width,height:bottom-top}))),
    s(p,'rect',{class:'pfd-tape-bg',x,y:top,width,height:bottom-top}));
  const ticks=s(p,'g',{'clip-path':`url(#${clip})`});tapeRows(p,ticks,edge);
  group.append(ticks);
  return {group,ticks};
}

export function buildFlightDisplay(p){
  const {width,height,cx,cy,top,split}=PFD;
  p.units??='aviation';
  p.fma=d(p,'div',{class:'cockpit-fma'},d(p,'span',{text:'OBSERVED'}),d(p,'b',{text:'ATTITUDE'}),d(p,'span',{text:'FLIGHT DATA'}));
  p.attitude=s(p,'g',{class:'cockpit-attitude'},
    s(p,'rect',{x:-500,y:cy-1700,width:width+1000,height:1700,fill:'url(#cockpit-sky)'}),
    s(p,'rect',{x:-500,y:cy,width:width+1000,height:1700,fill:'url(#cockpit-ground)'}),
    s(p,'line',{class:'pfd-horizon',x1:-500,y1:cy,x2:width+500,y2:cy}),pitchLadder(p));
  p.fpm=flightPathMarker(p);
  p.fpmLayer=s(p,'g',{class:'cockpit-fpm-layer'},p.fpm);
  p.bankPointer=s(p,'path',{class:'pfd-pointer',d:`M${cx} ${cy-PFD.rollRadius+1}l-7 13h14z`});
  p.horizonMissing=s(p,'g',{class:'cockpit-attitude-missing',visibility:'hidden'},
    s(p,'path',{class:'pfd-flag-x',d:`M96 ${top+8}L522 ${split-8}M522 ${top+8}L96 ${split-8}`}),
    s(p,'rect',{class:'pfd-flag-box',x:cx-52,y:cy-17,width:104,height:34}),
    s(p,'text',{class:'pfd-flag-text',x:cx,y:cy+7,'text-anchor':'middle',text:'ATT DATA'}));
  // Tapes.
  const speed=tape(p,{...PFD.speed,edge:'right',title:'GS'}),altitude=tape(p,{...PFD.altitude,edge:'left',title:'ALT'});
  p.speedTicks=speed.ticks;p.altTicks=altitude.ticks;
  const heads=(x,width,title)=>[s(p,'text',{class:'pfd-tape-title',x:x+4,y:PFD.tape.top-4,text:title})];
  p.speedUnit=s(p,'text',{class:'pfd-tape-unit',x:PFD.speed.x+PFD.speed.width-2,y:PFD.tape.top-4,'text-anchor':'end',text:'KT'});
  p.altUnit=s(p,'text',{class:'pfd-tape-unit',x:PFD.altitude.x+PFD.altitude.width-2,y:PFD.tape.top-4,'text-anchor':'end',text:'FT'});
  p.tapeTitles=[...heads(PFD.speed.x,PFD.speed.width,'GS'),...heads(PFD.altitude.x,PFD.altitude.width,'ALT')];
  const sx=PFD.speed.x,sw=PFD.speed.width,ax=PFD.altitude.x,aw=PFD.altitude.width;
  p.readouts.speed=s(p,'text',{class:'pfd-box-number','data-readout':'speed',x:sx+sw-14,y:cy+9,'text-anchor':'end',text:'—'});
  p.readouts.altitude=s(p,'text',{class:'pfd-box-number','data-readout':'altitude',x:ax+aw-6,y:cy+9,'text-anchor':'end',text:'—'});
  const speedBox=s(p,'path',{class:'pfd-box',d:`M${sx} ${cy-18}H${sx+sw-12}L${sx+sw} ${cy}L${sx+sw-12} ${cy+18}H${sx}z`});
  const altBox=s(p,'path',{class:'pfd-box',d:`M${ax+aw} ${cy-18}H${ax+12}L${ax} ${cy}L${ax+12} ${cy+18}H${ax+aw}z`});
  p.speedLabel=s(p,'text',{class:'pfd-basis',x:sx+sw/2,y:PFD.tape.bottom+11,'text-anchor':'middle',text:'SPD GS'});
  p.altLabel=s(p,'text',{class:'pfd-basis',x:ax+aw/2,y:PFD.tape.bottom+11,'text-anchor':'middle',text:'ALT REF ?'});
  // Vertical speed: a scale beside the altitude tape, with the signed value above it.
  const vx=PFD.vsi.x,vw=PFD.vsi.width,{top:tt,bottom:tb}=PFD.tape;
  p.vsiTicks=s(p,'g',{class:'pfd-vsi-ticks'});
  p.vsiUnit=s(p,'text',{class:'pfd-tape-unit',x:vx+vw-2,y:tt-4,'text-anchor':'end',text:'FPM'});
  p.vsiPointer=s(p,'path',{class:'pfd-vsi-pointer',d:`M${vx+2} ${cy-6}l13 6l-13 6z`,visibility:'hidden'});
  p.readouts.vertical=s(p,'text',{class:'pfd-vsi-number','data-readout':'vertical',x:vx+vw/2,y:tb-6,'text-anchor':'middle',text:'—'});
  // Heading display.
  const {x:hx,y:hy,r}=PFD.hsi;
  p.compassTicks=s(p,'g',{class:'cockpit-rose'});
  for(let a=0;a<360;a+=5){
    const major=a%30===0,tenth=a%10===0,[x1,y1]=point(a,r-1,0,0),[x2,y2]=point(a,r-(major?10:tenth?7:4),0,0);
    p.compassTicks.append(s(p,'line',{class:major?'pfd-rose-major':'pfd-rose-tick',x1:fix(x1),y1:fix(y1),x2:fix(x2),y2:fix(y2)}));
    if(major){const [tx,ty]=point(a,r-21,0,0);
      p.compassTicks.append(s(p,'text',{class:'pfd-rose-number',x:fix(tx),y:fix(ty+5),'text-anchor':'middle',transform:`rotate(${a} ${fix(tx)} ${fix(ty)})`,text:compassLabel(a)}));}
  }
  p.courseBug=s(p,'path',{class:'pfd-bearing',d:`M0 ${-r-1}l-6 -10h12z`,visibility:'hidden'});
  p.trackMark=s(p,'path',{class:'pfd-track',d:`M0 ${-r+1}l5 7l-5 7l-5 -7z`,visibility:'hidden'});
  p.cdiNeedle=s(p,'path',{class:'pfd-cdi',d:`M0 ${-r+4}l-6 11h12zM0 ${-r+15}V-25M0 25V${r-12}`});
  p.cdiBar=s(p,'path',{class:'pfd-cdi-bar',d:'M0 -24V24'});
  p.cdi=s(p,'g',{class:'cockpit-cdi',visibility:'hidden'},p.cdiNeedle,
    ...[-40,-20,20,40].map(x=>s(p,'circle',{class:'pfd-cdi-dot',cx:x,cy:0,r:2.5})),p.cdiBar);
  p.readouts.heading=s(p,'text',{class:'pfd-heading-number','data-readout':'heading',x:hx+14,y:hy-r-14,'text-anchor':'middle',text:'—'});
  p.headingTitle=s(p,'text',{class:'pfd-heading-title',x:hx-30,y:hy-r-14,'text-anchor':'middle',text:'HDG'});
  p.headingLabel=p.headingTitle;
  p.hsi=s(p,'g',{class:'cockpit-hsi'},
    s(p,'circle',{class:'pfd-hsi-face',cx:hx,cy:hy,r}),
    s(p,'g',{transform:`translate(${hx} ${hy})`},p.compassTicks,
      s(p,'g',{class:'cockpit-hsi-marks'},p.courseBug,p.trackMark)),
    s(p,'g',{transform:`translate(${hx} ${hy})`},p.cdi),
    s(p,'path',{class:'pfd-hsi-own',d:`M${hx} ${hy-14}l5 16h-3l-2 2l-2 -2h-3z`,transform:`rotate(0 ${hx} ${hy})`}),
    s(p,'path',{class:'pfd-lubber',d:`M${hx} ${hy-r-1}l-6 -10h12z`}),
    s(p,'rect',{class:'pfd-box',x:hx-52,y:hy-r-32,width:104,height:21}),p.headingTitle,p.readouts.heading);
  p.horizon=s(p,'svg',{class:'cockpit-horizon',viewBox:`0 0 ${width} ${height}`,width,height,'aria-label':'자세, 속도, 고도, 방위 비행 계기'},
    s(p,'defs',{},
      gradient(p,'cockpit-sky',cy-340,cy,HORIZON_COLORS.sky.map((color,i)=>[i,color])),gradient(p,'cockpit-ground',cy,cy+340,HORIZON_COLORS.earth.map((color,i)=>[i,color])),
      s(p,'clipPath',{id:'cockpit-att-clip'},s(p,'rect',{x:0,y:top,width,height:split-top})),
      s(p,'clipPath',{id:'cockpit-ladder-clip'},s(p,'rect',{x:100,y:top+30,width:418,height:split-top-58}))),
    s(p,'rect',{class:'pfd-backdrop',x:0,y:top,width,height:split-top}),
    s(p,'g',{'clip-path':'url(#cockpit-att-clip)'},p.attitude),
    s(p,'rect',{class:'pfd-lower',x:0,y:split,width,height:height-split}),
    rollScale(p),p.bankPointer,aircraftSymbol(p),s(p,'g',{'clip-path':'url(#cockpit-att-clip)'},p.fpmLayer),p.horizonMissing,
    speed.group,altitude.group,...p.tapeTitles,p.speedUnit,p.altUnit,speedBox,altBox,p.readouts.speed,p.readouts.altitude,p.speedLabel,p.altLabel,
    s(p,'rect',{class:'pfd-tape-bg',x:vx,y:tt,width:vw,height:tb-tt}),p.vsiTicks,p.vsiUnit,p.vsiPointer,p.readouts.vertical,
    p.hsi);
  // Lower band: aircraft systems left, plan guidance and the command monitor right.
  const row=(key,label,unit)=>{const bar=d(p,'i',{class:'cockpit-sys-bar'},d(p,'b',{}));p.systemBars[key]=bar;return d(p,'div',{class:'cockpit-sys-row'},p.metric(key,label,unit),bar);};
  p.systemBars={};
  p.pfdGuidance=d(p,'div',{class:'cockpit-pfd-guidance',text:'NO FLIGHT PLAN'});
  p.inputSource=d(p,'b',{class:'cockpit-input-source',text:'NO INPUT'});
  p.inputBars={};
  const inputs=d(p,'div',{class:'cockpit-input-grid'});
  for(const [key,label] of [['throttle','THR'],['roll','ROLL'],['pitch','PITCH'],['yaw','YAW']]){
    const fill=d(p,'i',{}),track=d(p,'div',{class:`cockpit-input-track${key==='throttle'?'':' bipolar'}`},fill);
    p.inputBars[key]=fill;
    inputs.append(d(p,'div',{class:'cockpit-input-cell'},p.metric(`input_${key}`,label,'%'),track));
  }
  p.screens.pfd.append(p.fma,d(p,'div',{class:'cockpit-pfd-stage'},p.horizon,
    d(p,'div',{class:'cockpit-pfd-systems'},d(p,'div',{class:'cockpit-system-grid','aria-label':'기체 계통'},row('battery','BATT','%'),row('rpm','ROTOR','RPM'),row('tilt','NACELLE','°')),
      d(p,'div',{class:'cockpit-attitude-numbers'},p.metric('pitch','PITCH','°'),p.metric('roll','BANK','°'))),
    d(p,'div',{class:'cockpit-pfd-status'},p.pfdGuidance,
      d(p,'div',{class:'cockpit-mode-line'},p.metric('mode','MODE'),p.metric('phase','PHASE')),
      d(p,'div',{class:'cockpit-inputs','aria-label':'조종입력 모니터',title:'Normalized command %, not attitude or actuator output. AP THR shows applied autopilot throttle; unavailable axes show dashes.'},
        d(p,'div',{class:'cockpit-input-title'},d(p,'span',{text:'COMMAND'}),p.inputSource),inputs))));
  paintScales(p);
}

// The tape titles and the vertical-speed scale follow the unit set; called when it changes.
export function paintScales(p){
  const set=unitSet(p.units);
  p.speedUnit.textContent=set.speed.label;p.altUnit.textContent=set.altitude.label;p.vsiUnit.textContent=set.vertical.label;
  const {x,width}=PFD.vsi,cy=PFD.cy,full=set.vertical.full,per=96/full,marks=[];
  for(let v=-full;v<=full+1e-9;v+=set.vertical.tickStep){
    const label=Math.abs(v/set.vertical.labelStep-Math.round(v/set.vertical.labelStep))<1e-6,y=cy-v*per;
    marks.push(['line',{class:'pfd-tick',x1:x+width-(label?14:8),y1:y,x2:x+width-2,y2:y}]);
    if(label&&v!==0)marks.push(['text',{class:'pfd-tape-number',x:x+width-17,y:y+4,'text-anchor':'end',text:Math.abs(v/set.vertical.labelStep)}]);
  }
  marks.push(['line',{class:'pfd-vsi-zero',x1:x,y1:cy,x2:x+width,y2:cy}]);
  paintCockpitMarks(p.document,p.vsiTicks,marks);
}

export function buildNavigationDisplay(p){
  p.navRose=s(p,'g',{});
  for(let a=0;a<360;a+=5){
    const r=a*rad,major=a%30===0,tenth=a%10===0,x=100+Math.sin(r)*92,y=100-Math.cos(r)*92,inner=major?85:tenth?87.5:89.5;
    p.navRose.append(s(p,'line',{class:major?'nav-rose-major':'nav-rose-tick',x1:fix(x),y1:fix(y),x2:fix(100+Math.sin(r)*inner),y2:fix(100-Math.cos(r)*inner)}));
    if(major)p.navRose.append(s(p,'text',{class:'nav-rose-number',x:fix(100+Math.sin(r)*78),y:fix(103-Math.cos(r)*78),'text-anchor':'middle',text:compassLabel(a)}));
  }
  p.route=s(p,'polyline',{class:'cockpit-route',fill:'none',stroke:'#ff5cf0','stroke-width':1.4,points:''});p.contacts=s(p,'g',{});
  p.routeActive=s(p,'polyline',{fill:'none',stroke:'#ff8cf6','stroke-width':2.4});p.routeMarks=s(p,'g',{});
  p.ownship=s(p,'path',{class:'cockpit-ownship',d:OWN_AIRCRAFT,fill:'#fff',stroke:'#000','stroke-width':.5});
  p.surface=s(p,'g',{'clip-path':'url(#cockpit-route-clip)'});
  p.ringLabels=s(p,'g',{class:'nav-ring-labels'},s(p,'text',{x:102,y:54,class:'nav-ring-label',text:''}));
  p.nav=s(p,'svg',{class:'cockpit-nav-map',viewBox:'0 0 200 200','aria-label':'방위, 항로, 주변 교통'},
    s(p,'defs',{},s(p,'clipPath',{id:'cockpit-route-clip'},s(p,'circle',{cx:100,cy:100,r:92}))),
    s(p,'circle',{class:'nav-face',cx:100,cy:100,r:93}),
    ...[45,92].map(r=>s(p,'circle',{class:'nav-ring',cx:100,cy:100,r})),
    s(p,'path',{class:'nav-cross',d:'M100 12 V188 M12 100 H188'}),p.navRose,p.ringLabels,
    s(p,'g',{'clip-path':'url(#cockpit-route-clip)'},p.route,p.routeActive,p.routeMarks),p.surface,p.contacts,p.ownship,
    s(p,'path',{class:'nav-lubber',d:'M100 .5 l-4 7 h8 Z'}));
  // A range the pilot chose is theirs: the automatic fit stands aside until
  // the aircraft reaches a different deck.
  p.rangeButton=p.button('1 km','range',()=>{const ranges=p.groundMode?GROUND_RANGES_KM:[1,2,5,10,.5];p.applyRangeKm(ranges[(ranges.indexOf(p.rangeKm)+1)%ranges.length]);p.rangeUserSet=true;p.lastPaint=-Infinity;});
  p.groundButton=p.button('AIR / 지상 보기','surface-mode',()=>{p.groundMode=!p.groundMode;p.groundFitKey=null;p.rangeUserSet=false;p.applyRangeKm(p.groundMode?.2:1);p.groundButton.textContent=p.groundMode?'GND / 공중 보기':'AIR / 지상 보기';p.groundButton.setAttribute('aria-pressed',String(p.groundMode));p.lastPaint=-Infinity;});
  p.orientationButton=p.button('HDG UP','orientation',()=>{p.headingUp=!p.headingUp;p.orientationButton.textContent=p.headingUp?'HDG UP':'NORTH UP';p.lastPaint=-Infinity;});
  p.routeInfo=d(p,'small',{class:'cockpit-route-info',text:'항로 미수신'});
  p.finalDestination=d(p,'strong',{text:'—'});p.finalDestinationId=d(p,'small',{text:''});
  p.originName=d(p,'strong',{text:'—'});p.originId=d(p,'small',{text:''});
  p.originBox=d(p,'div',{class:'cockpit-route-endpoint'},d(p,'span',{text:'출발 FROM'}),p.originName,p.originId);
  p.finalDestinationBox=d(p,'div',{class:'cockpit-route-endpoint'},d(p,'span',{text:'도착 TO'}),p.finalDestination,p.finalDestinationId);
  p.navStatus=d(p,'small',{class:'cockpit-nav-status',text:'항로 / 교통 미수신'});
  p.status=d(p,'div',{class:'cockpit-data-status',text:'데이터 미수신',role:'status'});
  p.systemNote=d(p,'small',{class:'cockpit-system-note',text:'AIRCRAFT SYSTEMS'});
  p.navSurface=d(p,'div',{class:'cockpit-nav-surface',text:'지상 배정 미수신'});
  p.navAutopilot=d(p,'div',{class:'cockpit-nav-autopilot','aria-label':'비행 유도 조작'});
  p.progressNote=d(p,'div',{class:'cockpit-progress-note',text:'현재 지상속도 기준 예상, 착륙/대기 시간 제외'});
  p.planClockLabel=d(p,'b',{text:'SIM'});
  p.guidanceText=d(p,'div',{class:'cockpit-route-guidance',text:'NO FLIGHT PLAN'});
  p.trafficRows=Array.from({length:4},()=>d(p,'div',{class:'cockpit-traffic-row',hidden:'hidden'},d(p,'b',{}),d(p,'span',{}),d(p,'span',{}),d(p,'span',{})));
  p.trafficTitle=d(p,'span',{class:'cockpit-traffic-title',text:'TRAFFIC'});
  p.traffic=d(p,'div',{class:'cockpit-traffic','aria-label':'가까운 관측 교통'},p.trafficTitle,...p.trafficRows);
  // Along the top, as a map display's data bar: the next waypoint and what is left to it and to the end.
  p.screens.nav.append(
    d(p,'div',{class:'cockpit-nav-databar','aria-label':'항로 요약'},p.metric('destination','NEXT'),p.metric('distance','DIS','km'),p.metric('ete','ETE'),p.metric('eta','ETA'),p.metric('remaining','REM','km')),
    d(p,'div',{class:'cockpit-nav-body'},p.nav,
      d(p,'div',{class:'cockpit-nav-controls'},p.groundButton,p.rangeButton,p.orientationButton),
      d(p,'div',{class:'cockpit-nav-waypoint'},d(p,'div',{class:'cockpit-route-endpoints'},p.originBox,d(p,'b',{class:'cockpit-route-arrow',text:'→'}),p.finalDestinationBox),
        p.routeInfo,p.navAutopilot,p.guidanceText,p.navSurface,p.traffic),p.navStatus),
    d(p,'div',{class:'cockpit-plan-grid'},
      p.metric('elapsed','ELAPSED'),p.metric('planned_off','OFF-BLOCK'),p.metric('planned_takeoff','T/O PLAN'),p.metric('actual_takeoff','T/O ACT'),p.metric('planned_landing','LDG PLAN')),
    p.progressNote,d(p,'div',{class:'cockpit-clock-line'},p.status,d(p,'div',{class:'cockpit-plan-clock'},p.planClockLabel,p.metric('time','TIME'))));
}

export function buildCameraDisplay(p){
  const screen=p.screens.system;screen.setAttribute('aria-label','외부 카메라 모니터');
  screen.querySelector('header').querySelector('span').textContent='EXTERNAL VISION';
  screen.querySelector('header').querySelector('small').textContent='AIRFRAME CAMERA';
  p.cameraCanvas=d(p,'canvas',{class:'cockpit-camera-canvas',width:576,height:360,'aria-label':'기체 외부 3D 카메라 영상'});
  p.cameraCover=p.button('카메라 켜기','camera-power',()=>p.setCameraEnabled(!p.cameraEnabled));
  p.cameraCover.className='cockpit-camera-cover';
  p.cameraLabel=d(p,'span',{class:'cockpit-camera-channel',text:'CAM 01 / FORWARD'});
  p.cameraAge=d(p,'span',{class:'cockpit-camera-age',role:'status',text:'STANDBY'});
  p.cameraMode='front';p.cameraEnabled=false;p.cameraButtons={};
  const modes=[['front','정면','FWD'],['left','좌측','LFT'],['right','우측','RGT'],['down','하방','DOWN'],['around','어라운드','SURR']];
  const buttons=d(p,'nav',{class:'cockpit-camera-modes','aria-label':'외부 카메라 전환'});
  for(const [id,title,short] of modes){const b=p.button(title,`camera-${id}`,()=>{p.cameraMode=id;p.setCameraEnabled(true);});b.setAttribute('aria-pressed',String(id==='front'));b.setAttribute('data-label',short);p.cameraButtons[id]=b;buttons.append(b);}
  p.cameraOff=p.button('OFF','camera-off',()=>p.setCameraEnabled(!p.cameraEnabled));
  p.cameraOff.className='cockpit-camera-power';p.cameraOff.setAttribute('aria-label','외부 카메라 전원');p.cameraOff.setAttribute('aria-pressed','false');
  buttons.append(p.cameraOff);
  p.cameraViewport=d(p,'div',{class:'cockpit-camera-viewport'},p.cameraCanvas,p.cameraCover);
  p.screens.system.append(buttons,d(p,'div',{class:'cockpit-camera-top'},p.cameraLabel,p.cameraAge),
    p.cameraViewport);
}

// Moves the tapes. A mark is placed by `value - n`, so the tape slides the way the number changes.
function paintTape(group,value,set,{edge,x,width}){
  const {top,bottom}=PFD.tape,cy=PFD.cy,half=(bottom-top)/2,right=edge==='right';
  const marks=tapeMarks(value,{...set,half});
  group._tickRows.forEach(({line,text},i)=>{
    const mark=marks[i],hidden=!mark||(edge==='right'&&mark.n<0);
    if(hidden){attr(line,'visibility','hidden');attr(text,'visibility','hidden');return;}
    const y=cy+mark.offset,long=mark.label,length=long?12:7;
    const from=right?x+width-length:x,to=right?x+width:x+length;
    const attrs={x1:from,y1:fix(y),x2:to,y2:fix(y),visibility:'visible'};
    for(const [key,v] of Object.entries(attrs))attr(line,key,String(v));
    // A label that would run under the readout box is left off, as is one off the tape.
    const show=long&&Math.abs(mark.offset)>26&&y>top+8&&y<bottom-4;
    attr(text,'visibility',show?'visible':'hidden');
    if(show){attr(text,'x',String(right?x+width-18:x+18));attr(text,'y',String(fix(y+5)));
      updateReadout(text,mark.n);}
  });
}

export function paintInstruments(p,{speed,altitude,heading,pitch,roll,vertical,mission,entity,stateTime,velocity=null,cue=null,guided=false}){
  const set=unitSet(p.units);
  paintTape(p.speedTicks,finite(speed)?speed*set.speed.per_mps:NaN,set.speed,{edge:'right',...PFD.speed});
  paintTape(p.altTicks,finite(altitude)?altitude*set.altitude.per_m:NaN,set.altitude,{edge:'left',...PFD.altitude});
  const fraction=vsiFraction(finite(vertical)?vertical*set.vertical.per_mps:NaN,set.vertical.full);
  attr(p.vsiPointer,'transform',`translate(0 ${fraction===null?0:fix(-fraction*96)})`);
  attr(p.vsiPointer,'visibility',fraction===null?'hidden':'visible');
  paintAttitude(p,{heading,pitch,roll,velocity,cue,guided});
  const end=mission?.route_points?.at(-1);
  const distance=finite(end?.latitude_deg)&&finite(entity.latitude_deg)&&finite(entity.longitude_deg)?Math.hypot((end.latitude_deg-entity.latitude_deg)*111.32,((end.longitude_deg-entity.longitude_deg+540)%360-180)*111.32*Math.cos(entity.latitude_deg*rad)):null;
  if(!p.groundMode&&!cue)updateReadout(p.readouts.distance,finite(distance)?distance.toFixed(1):'—');
  if(!mission?.timing)updateReadout(p.readouts.time,finite(stateTime)?(stateTime>1e9?new Date(stateTime*1000).toISOString().slice(11,19):`${Math.floor(stateTime/3600).toString().padStart(2,'0')}:${Math.floor(stateTime/60)%60<10?'0':''}${Math.floor(stateTime/60)%60}:${Math.floor(stateTime)%60<10?'0':''}${Math.floor(stateTime)%60}`):'—');
  attr(p.readouts.time,'title',finite(stateTime)?`표시 시각 ${stateTime.toFixed(1)}s`:'시각 미수신');
  updateReadout(p.fma.children[1],finite(pitch)&&finite(roll)?'ATTITUDE':'ATT DATA');
  attr(p.fma,'data-valid',String(finite(pitch)&&finite(roll)));
}
// What turns and tilts with the aircraft: the bank pointer, the heading rose and what rides on it,
// and the flight path marker. On its own so the panel can move these with each frame's pose between
// its full repaints (CockpitPanel.paintMotion); the tapes, numbers and words keep the slower pace.
export function paintAttitude(p,{heading,pitch,roll,velocity=null,cue=null,guided=false}){
  // The wings level indicator and bank pointer need attitude; without it they are not drawn.
  attr(p.bankPointer,'transform',`rotate(${finite(roll)?-roll:0} ${PFD.cx} ${PFD.cy})`);
  attr(p.bankPointer,'visibility',finite(roll)?'visible':'hidden');
  // Heading rose turns under the lubber line; the plan course and the track ride on it.
  attr(p.compassTicks,'transform',`rotate(${finite(heading)?fix(-heading):0})`);
  attr(p.compassTicks,'visibility',finite(heading)?'visible':'hidden');
  const deviation=guided?courseDeviation(cue,heading,PFD.fullScaleM):null;
  attr(p.cdi,'visibility',deviation?'visible':'hidden');
  if(deviation){attr(p.cdi,'transform',`rotate(${fix(deviation.course)})`);attr(p.cdiBar,'transform',`translate(${fix(deviation.offset*40)} 0)`);}
  const bearing=guided?angleDelta(cue.bearing,heading):null;
  attr(p.courseBug,'visibility',bearing===null?'hidden':'visible');
  if(bearing!==null)attr(p.courseBug,'transform',`rotate(${fix(bearing)})`);
  const track=finite(heading)&&finite(velocity?.track)?angleDelta(velocity.track,heading):null;
  attr(p.trackMark,'visibility',track===null?'hidden':'visible');
  if(track!==null)attr(p.trackMark,'transform',`rotate(${fix(track)})`);
  // The flight path marker needs attitude and the velocity vector, and is clamped to the window.
  const {cx,cy,k}=PFD;
  const marker=finite(pitch)&&finite(roll)&&finite(heading)&&finite(velocity?.track)&&finite(velocity?.flightPath);
  attr(p.fpmLayer,'transform',marker?`rotate(${-roll} ${cx} ${cy}) translate(0 ${pitch*k})`:'');
  attr(p.fpm,'visibility',marker?'visible':'hidden');
  if(marker){
    const drift=Math.max(-25,Math.min(25,angleDelta(velocity.track,heading))),slope=Math.max(-30,Math.min(30,velocity.flightPath));
    // In the horizon's own frame: drift sideways, flight path angle up.
    attr(p.fpm,'transform',`translate(${fix(cx+drift*k)} ${fix(cy-slope*k)})`);
  }
}
