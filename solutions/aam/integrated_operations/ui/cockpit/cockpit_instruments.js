import {buildElement as el,buildSvg as svg,updateAttribute as attr,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {GROUND_RANGES_KM} from './cockpit_surface.js';
import {paintCockpitMarks} from './cockpit_marks.js';
import {DrumReadout,WHEELS,buildTape,paintTape,fix} from './cockpit_tape.js';
import {buildHeightMarks,paintHeightMarks} from './cockpit_height_marks.js';
import {unitSet,vsiFraction,courseDeviation,angleDelta,BANK_MARKS,compassLabel,OWN_AIRCRAFT,HORIZON_COLORS} from '../../../../../platform/web/flight_instruments.js';
export const SCREEN_WIDTH=628,SCREEN_HEIGHT=520;
const finite=Number.isFinite;
const rad=Math.PI/180;
const s=(p,tag,attrs,...children)=>svg(p.document,tag,attrs,...children);
const d=(p,tag,attrs,...children)=>el(p.document,tag,attrs,...children);

// The primary flight display is drawn in one space, the screen inside its bezel less the soft-key
// row. The horizon fills the upper part; the tapes sit over it as they do on a glass cockpit, and
// the lower band holds the heading display with the aircraft's own systems either side of it.
// One pixel is about 1.7 minutes of arc from the pilot's eye: a word is drawn at 14 px or more, a
// second reading at 18 or more and a first one at 26 or more.
export const PFD={width:618,height:484,cx:309,cy:160,top:28,split:292,k:6.4,
  speed:{x:4,width:84},altitude:{x:470,width:96},vsi:{x:570,width:46},tape:{top:49,bottom:271},
  hsi:{x:309,y:404,r:77},rollRadius:114,fullScaleM:250,slip:{px:3,limit:30}};
const point=(angle,r,cx=PFD.cx,cy=PFD.cy)=>[cx+r*Math.sin(angle*rad),cy-r*Math.cos(angle*rad)];

// The twelve labels of a rose as one text along its circle, `r` being the radius of the feet of the letters. Twelve texts, each
// with a turn of its own, were as many layers for the browser to sort on every frame. The circle starts between two labels.
function roseLabels(p,kind,cx,cy,r){
  const id=`cockpit-${kind}-circle`,at=a=>point(a,r,cx,cy).map(fix).join(' '),arc=`A${r} ${r} 0 0 1 `;
  return [s(p,'path',{id,fill:'none',d:`M${at(195)}${arc}${at(375)}${arc}${at(555)}`}),
    s(p,'text',{class:`${kind}-number`,'text-anchor':'middle'},...Array.from({length:12},(_,i)=>
      s(p,'textPath',{href:`#${id}`,startOffset:fix(((30*i+165)%360)*rad*r),text:compassLabel(i*30)})))];
}

function gradient(p,id,y1,y2,stops){
  return s(p,'linearGradient',{id,gradientUnits:'userSpaceOnUse',x1:0,y1,x2:0,y2},...stops.map(([offset,color])=>s(p,'stop',{offset,'stop-color':color})));
}

// Every 2.5 degrees near the horizon and every 5 beyond 20, to 60 either way. The rungs below the horizon are
// broken, and the ends of the numbered ones point to it.
function pitchLadder(p){
  const g=s(p,'g',{class:'cockpit-ladder'}),{cx,cy,k}=PFD;
  let above='',below='';
  g._numbers=[];
  for(let a=-60;a<=60;a+=Math.abs(a+.1)<20?2.5:5){
    if(!a)continue;
    const y=fix(cy-a*k),ten=a%10===0,five=a%5===0,inner=15,length=ten?42:five?24:11,end=a>0?7:-7,out=inner+length;
    const line=`M${cx-out} ${y}H${cx-inner}M${cx+inner} ${y}H${cx+out}`+(ten?`M${cx-out} ${y}v${end}M${cx+out} ${y}v${end}`:'');
    if(a>0)above+=line;else below+=line;
    if(ten){
      const pair=s(p,'g',{},s(p,'text',{class:'pfd-rung-number',x:cx-out-6,y:fix(y+6),'text-anchor':'end',text:Math.abs(a)}),
        s(p,'text',{class:'pfd-rung-number',x:cx+out+6,y:fix(y+6),text:Math.abs(a)}));
      g._numbers.push([a,pair]);g.append(pair);
    }
  }
  g.append(s(p,'path',{class:'pfd-rung',d:above}),s(p,'path',{class:'pfd-rung pfd-rung-below',d:below}));
  return g;
}

function rollScale(p){
  const {cx,cy,rollRadius:R}=PFD;
  const g=s(p,'g',{class:'cockpit-bank-scale'});
  const [ax,ay]=point(-60,R),[bx,by]=point(60,R);
  let ticks=`M${fix(ax)} ${fix(ay)}A${R} ${R} 0 0 1 ${fix(bx)} ${fix(by)}`;
  for(const a of BANK_MARKS){
    const long=Math.abs(a)%30===0,[x1,y1]=point(a,R),[x2,y2]=point(a,R+(long?14:8));
    ticks+=`M${fix(x1)} ${fix(y1)}L${fix(x2)} ${fix(y2)}`;
  }
  // The fixed index above the scale, and the sky pointer that moves with the horizon.
  g.append(s(p,'path',{class:'pfd-arc',d:ticks}),s(p,'path',{class:'pfd-index',d:`M${cx} ${cy-R-1}l-8 -13h16z`}));
  return g;
}

function aircraftSymbol(p){
  const {cx,cy}=PFD;
  const wings=`M${cx-106} ${cy}h54v14M${cx+106} ${cy}h-54v14`;
  return s(p,'g',{class:'cockpit-symbol'},s(p,'path',{class:'pfd-symbol-edge',d:wings}),s(p,'path',{class:'pfd-symbol',d:wings}),
    s(p,'rect',{class:'pfd-symbol-centre',x:cx-4,y:cy-4,width:8,height:8}));
}

// Flight path marker: where the aircraft is going, against where it is pointed.
function flightPathMarker(p){
  return s(p,'g',{class:'cockpit-fpm',visibility:'hidden'},
    s(p,'circle',{class:'pfd-fpm',cx:0,cy:0,r:7}),s(p,'path',{class:'pfd-fpm',d:'M-7 0h-12M7 0h12M0 -7v-9'}));
}

export function buildFlightDisplay(p){
  const {width,height,cx,cy,top,split}=PFD,{top:tt,bottom:tb}=PFD.tape;
  p.units??='aviation';
  // Along the top, as a flight mode annunciator: whether the data are live, the flight mode, the phase, and what needs attention.
  p.alert=d(p,'b',{class:'cockpit-alert',role:'status',hidden:''});
  p.fma=d(p,'div',{class:'cockpit-fma'},d(p,'span',{text:'OBSERVED'}),p.modeCell=p.metric('mode','MODE'),p.metric('phase','PHASE'),p.alert);
  // The horizon and the ladder move as one; the ladder has a window of its own that stays where it is.
  p.ladder=pitchLadder(p);
  p.attitude=s(p,'g',{class:'cockpit-attitude'},
    s(p,'rect',{x:-500,y:cy-1700,width:width+1000,height:1700,fill:'url(#cockpit-sky)'}),
    s(p,'rect',{x:-500,y:cy,width:width+1000,height:1700,fill:'url(#cockpit-ground)'}),
    s(p,'line',{class:'pfd-horizon',x1:-500,y1:cy,x2:width+500,y2:cy}));
  p.fpm=flightPathMarker(p);
  p.fpmLayer=s(p,'g',{class:'cockpit-fpm-layer'},p.fpm);
  // The bar under the sky pointer slides off it by the measured sideslip.
  p.slip=s(p,'path',{class:'pfd-pointer',d:`M${cx-9} ${cy-PFD.rollRadius+17}h18l3 6h-24z`,visibility:'hidden'});
  p.bankPointer=s(p,'g',{class:'cockpit-sky-pointer'},s(p,'path',{class:'pfd-pointer',d:`M${cx} ${cy-PFD.rollRadius+1}l-9 14h18z`}),p.slip);
  p.horizonMissing=s(p,'g',{class:'cockpit-attitude-missing',visibility:'hidden'},
    s(p,'path',{class:'pfd-flag-x',d:`M96 ${top+8}L522 ${split-8}M522 ${top+8}L96 ${split-8}`}),
    s(p,'rect',{class:'pfd-flag-box',x:cx-62,y:cy-20,width:124,height:40}),
    s(p,'text',{class:'pfd-flag-text',x:cx,y:cy+8,'text-anchor':'middle',text:'ATT DATA'}));
  // Tapes.
  const sx=PFD.speed.x,sw=PFD.speed.width,ax=PFD.altitude.x,aw=PFD.altitude.width,vx=PFD.vsi.x,vw=PFD.vsi.width;
  p.speedTape=buildTape(p.document,{...PFD.speed,...PFD.tape,cy,edge:'right',title:'GS'});
  p.altTape=buildTape(p.document,{...PFD.altitude,...PFD.tape,cy,edge:'left',title:'ALT'});
  p.speedTicks=p.speedTape.ticks;p.altTicks=p.altTape.ticks;
  // Between which airspeeds the rotors tilt, along the outer edge of the speed tape.
  p.corridor=s(p,'path',{class:'pfd-corridor',visibility:'hidden'});
  p.speedTicks.append(p.corridor);
  // What the tape shows above it; the unit, and the value that was selected, below.
  p.speedLabel=s(p,'text',{class:'pfd-tape-title',x:sx+sw/2,y:tt-6,'text-anchor':'middle',text:'SPD GS'});
  p.altLabel=s(p,'text',{class:'pfd-tape-title',x:ax+aw/2,y:tt-6,'text-anchor':'middle',text:'ALT REF ?'});
  p.speedUnit=s(p,'text',{class:'pfd-tape-unit',x:sx+4,y:tb+16,text:'KT'});
  p.altUnit=s(p,'text',{class:'pfd-tape-unit',x:ax+4,y:tb+16,text:'FT'});
  p.speedTarget=s(p,'text',{class:'pfd-selected',x:sx+sw-4,y:tb+16,'text-anchor':'end',text:''});
  p.altTarget=s(p,'text',{class:'pfd-selected',x:ax+aw-4,y:tb+16,'text-anchor':'end',text:''});
  p.readouts.speed=s(p,'text',{class:'pfd-box-number','data-readout':'speed',x:sx+sw-20,y:cy+10,'text-anchor':'end',text:'—'});
  p.readouts.altitude=s(p,'text',{class:'pfd-box-number','data-readout':'altitude',x:ax+aw-8,y:cy+10,'text-anchor':'end',text:'—'});
  const speedBox=s(p,'path',{class:'pfd-box',d:`M${sx} ${cy-19}H${sx+53}V${cy-29}H${sx+73}V${cy-7}L${sx+82} ${cy}L${sx+73} ${cy+7}V${cy+29}H${sx+53}V${cy+19}H${sx}z`});
  const altBox=s(p,'path',{class:'pfd-box',d:`M${ax+aw} ${cy-29}H${ax+68}V${cy-19}H${ax+11}V${cy-7}L${ax+2} ${cy}L${ax+11} ${cy+7}V${cy+19}H${ax+68}V${cy+29}H${ax+aw}z`});
  p.speedDrum=new DrumReadout(p.document,'speed',cy,{last:{x:sx+63,width:18,size:29,window:55},
    others:[{x:sx+43,width:18,size:31,window:35},{x:sx+25,width:18,size:31,window:35}]});
  p.altDrum=new DrumReadout(p.document,'altitude',cy,{last:{x:ax+82,width:26,size:21,window:55},
    others:[{x:ax+59,width:17,size:30,window:35},{x:ax+42.5,width:17,size:30,window:35},{x:ax+26,width:17,size:30,window:35}]});
  // Vertical speed: a scale beside the altitude tape, with the signed value under it.
  p.vsiTicks=s(p,'g',{class:'pfd-vsi-ticks'});
  p.vsiUnit=s(p,'text',{class:'pfd-tape-title',x:vx+vw/2,y:tt-6,'text-anchor':'middle',text:'FPM'});
  p.vsiPointer=s(p,'path',{class:'pfd-vsi-pointer',d:`M${vx+1} ${cy-8}l17 8l-17 8z`,visibility:'hidden'});
  const heightMarks=buildHeightMarks(p,PFD);
  p.readouts.vertical=s(p,'text',{class:'pfd-vsi-number','data-readout':'vertical',x:vx+vw/2,y:tb+16,'text-anchor':'middle',text:'—'});
  // Heading display.
  const {x:hx,y:hy,r}=PFD.hsi;
  p.compassTicks=s(p,'g',{class:'cockpit-rose'});
  let majors='',minors='';
  for(let a=0;a<360;a+=5){
    const major=a%30===0,tenth=a%10===0,[x1,y1]=point(a,r-1,0,0),[x2,y2]=point(a,r-(major?11:tenth?8:4),0,0),line=`M${fix(x1)} ${fix(y1)}L${fix(x2)} ${fix(y2)}`;
    if(major)majors+=line;else minors+=line;
  }
  p.compassTicks.append(...roseLabels(p,'pfd-rose',0,0,r-27.5),s(p,'path',{class:'pfd-rose-tick',d:minors}),s(p,'path',{class:'pfd-rose-major',d:majors}));
  p.courseBug=s(p,'path',{class:'pfd-bearing',d:`M0 ${-r-1}l-6 -10h12z`,visibility:'hidden'});
  p.trackMark=s(p,'path',{class:'pfd-track',d:`M0 ${-r+1}l5 7l-5 7l-5 -7z`,visibility:'hidden'});
  p.cdiNeedle=s(p,'path',{class:'pfd-cdi',d:`M0 ${-r+4}l-6 11h12zM0 ${-r+15}V-25M0 25V${r-12}`});
  p.cdiBar=s(p,'path',{class:'pfd-cdi-bar',d:'M0 -24V24'});
  p.cdi=s(p,'g',{class:'cockpit-cdi',visibility:'hidden'},p.cdiNeedle,
    ...[-40,-20,20,40].map(x=>s(p,'circle',{class:'pfd-cdi-dot',cx:x,cy:0,r:2.5})),p.cdiBar);
  p.readouts.heading=s(p,'text',{class:'pfd-heading-number','data-readout':'heading',x:hx+17,y:hy-r-15,'text-anchor':'middle',text:'—'});
  p.headingTitle=s(p,'text',{class:'pfd-heading-title',x:hx-33,y:hy-r-16,'text-anchor':'middle',text:'HDG'});
  p.headingLabel=p.headingTitle;
  p.hsi=s(p,'g',{class:'cockpit-hsi'},
    s(p,'circle',{class:'pfd-hsi-face',cx:hx,cy:hy,r}),
    s(p,'g',{transform:`translate(${hx} ${hy})`},p.compassTicks,
      s(p,'g',{class:'cockpit-hsi-marks'},p.courseBug,p.trackMark)),
    s(p,'g',{transform:`translate(${hx} ${hy})`},p.cdi),
    s(p,'path',{class:'pfd-hsi-own',d:`M${hx} ${hy-15}l3 11l11 7v3l-11 -3l-1 7l4 3v2l-6 -1.5l-6 1.5v-2l4 -3l-1 -7l-11 3v-3l11 -7z`}),
    s(p,'path',{class:'pfd-lubber',d:`M${hx} ${hy-r-1}l-6 -9h12z`}),
    s(p,'rect',{class:'pfd-box',x:hx-57,y:hy-r-35,width:114,height:25}),p.headingTitle,p.readouts.heading);
  p.horizon=s(p,'svg',{class:'cockpit-horizon',viewBox:`0 0 ${width} ${height}`,width,height,'aria-label':'자세, 속도, 고도, 방위 비행 계기'},
    s(p,'defs',{},
      gradient(p,'cockpit-sky',cy-340,cy,HORIZON_COLORS.sky.map((color,i)=>[i,color])),gradient(p,'cockpit-ground',cy,cy+340,HORIZON_COLORS.earth.map((color,i)=>[i,color])),
      s(p,'clipPath',{id:'cockpit-att-clip'},s(p,'rect',{x:0,y:top,width,height:split-top})),
      s(p,'clipPath',{id:'cockpit-ladder-clip'},s(p,'rect',{x:cx-112,y:cy-79,width:224,height:split-cy+69}))),
    s(p,'rect',{class:'pfd-backdrop',x:0,y:top,width,height:split-top}),
    s(p,'g',{'clip-path':'url(#cockpit-att-clip)'},p.attitude),s(p,'g',{'clip-path':'url(#cockpit-ladder-clip)'},p.ladder),
    s(p,'rect',{class:'pfd-lower',x:0,y:split,width,height:height-split}),
    rollScale(p),p.bankPointer,aircraftSymbol(p),s(p,'g',{'clip-path':'url(#cockpit-att-clip)'},p.fpmLayer),heightMarks[0],heightMarks[1],heightMarks[2],heightMarks[4],p.horizonMissing,
    p.speedTape.group,p.altTape.group,p.speedLabel,p.altLabel,p.speedUnit,p.altUnit,p.speedTarget,p.altTarget,
    speedBox,altBox,p.speedDrum.group,p.altDrum.group,p.readouts.speed,p.readouts.altitude,
    s(p,'rect',{class:'pfd-tape-bg',x:vx,y:tt,width:vw,height:tb-tt}),p.vsiTicks,p.vsiUnit,heightMarks[3],p.vsiPointer,p.readouts.vertical,
    p.hsi);
  // Lower band: aircraft systems left, plan guidance and the command monitor right.
  p.systemBars={};p.systemRows={};
  const row=(key,label,unit)=>{const bar=d(p,'i',{class:'cockpit-sys-bar'},d(p,'b',{}));p.systemBars[key]=bar;return p.systemRows[key]=d(p,'div',{class:'cockpit-sys-row'},p.metric(key,label,unit),bar);};
  p.pfdGuidance=d(p,'div',{class:'cockpit-pfd-guidance',text:'NO FLIGHT PLAN'});
  p.pfdHeight=d(p,'div',{class:'cockpit-pfd-guidance cockpit-pfd-height',hidden:''});
  p.inputMode=d(p,'span',{text:'COMMAND',class:'cockpit-input-mode'});
  p.inputSource=d(p,'b',{class:'cockpit-input-source',text:'NO INPUT'});
  p.inputBars={};
  const inputs=d(p,'div',{class:'cockpit-input-grid'});
  for(const [key,label] of [['throttle','THR'],['roll','ROLL'],['pitch','PITCH'],['yaw','YAW']]){
    const fill=d(p,'i',{}),track=d(p,'div',{class:`cockpit-input-track${key==='throttle'?'':' bipolar'}`},fill);
    p.inputBars[key]=fill;
    inputs.append(d(p,'div',{class:'cockpit-input-cell'},p.metric(`input_${key}`,label,'%'),track));
  }
  p.screens.pfd.append(p.fma,d(p,'div',{class:'cockpit-pfd-stage'},p.horizon,
    d(p,'div',{class:'cockpit-pfd-systems'},d(p,'div',{class:'cockpit-system-grid','aria-label':'기체 계통'},row('battery','BATT','%'),row('rpm','ROTOR','RPM'),row('tilt','NACELLE','°'),
      p.systemRows.power=d(p,'div',{class:'cockpit-sys-row',hidden:''},p.metric('power','POWER','kW'))),
      d(p,'div',{class:'cockpit-attitude-numbers'},p.metric('pitch','PITCH','°'),p.metric('roll','BANK','°'))),
    d(p,'div',{class:'cockpit-pfd-status'},p.pfdHeight,p.pfdGuidance,
      d(p,'div',{class:'cockpit-pfd-next'},p.metric('pfd_next','NEXT'),p.metric('pfd_distance','DIST','km')),
      d(p,'div',{class:'cockpit-inputs','aria-label':'조종입력 모니터',title:'Normalized command %, not attitude or actuator output. AP THR shows applied autopilot throttle; unavailable axes show dashes.'},
        d(p,'div',{class:'cockpit-input-title'},p.inputMode,p.inputSource),inputs))));
  p.tiltTarget=d(p,'u',{hidden:''});p.systemBars.tilt.append(p.tiltTarget);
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
    if(label&&v!==0)marks.push(['text',{class:'pfd-tape-number',x:x+width-17,y:y+6,'text-anchor':'end',text:Math.abs(v/set.vertical.labelStep)}]);
  }
  marks.push(['line',{class:'pfd-vsi-zero',x1:x,y1:cy,x2:x+width,y2:cy}]);
  paintCockpitMarks(p.document,p.vsiTicks,marks);
}

export function buildNavigationDisplay(p){
  // Turned with the map: with the heading up, the heading flown stands under the mark.
  p.navRose=s(p,'g',{class:'nav-rose'});
  const ticks={major:'',tick:''};
  for(let a=0;a<360;a+=5){
    const major=a%30===0,inner=major?85:a%10===0?87.5:89.5;
    ticks[major?'major':'tick']+=`M${point(a,92,100,100).map(fix).join(' ')}L${point(a,inner,100,100).map(fix).join(' ')}`;
  }
  p.navRose.append(s(p,'path',{class:'nav-rose-tick',d:ticks.tick}),s(p,'path',{class:'nav-rose-major',d:ticks.major}),...roseLabels(p,'nav-rose',100,100,74.6));
  p.route=s(p,'polyline',{class:'cockpit-route',fill:'none',stroke:'#e6edf2','stroke-width':1.3,points:''});p.contacts=s(p,'g',{});
  p.routeActive=s(p,'polyline',{fill:'none',stroke:'#ff5cf0','stroke-width':2.6});p.routeMarks=s(p,'g',{});
  p.ownship=s(p,'path',{class:'cockpit-ownship',d:OWN_AIRCRAFT,fill:'#fff',stroke:'#000','stroke-width':.5});
  p.surface=s(p,'g',{'clip-path':'url(#cockpit-route-clip)'});
  p.ringLabels=s(p,'g',{class:'nav-ring-labels'},s(p,'text',{x:133.5,y:67,class:'nav-ring-label',text:''}));
  // Where the aircraft is in fact going over the ground, out to the edge of the range.
  p.navTrack=s(p,'path',{class:'nav-track',d:'M100 88V10',visibility:'hidden'});
  // The corners the round map leaves free hold the numbers it is read with.
  p.navCorners={};
  const corners=[['heading','HDG',1,'start',8],['track','TRK',199,'end',8],['speed','GS',1,'start',186],['range','RNG',199,'end',186]].map(([key,label,x,anchor,y])=>
    s(p,'g',{},s(p,'text',{class:'nav-corner-label',x,y,'text-anchor':anchor,text:label}),
      p.navCorners[key]=s(p,'text',{class:'nav-corner',x,y:y+12,'text-anchor':anchor,text:'—'})));
  p.nav=s(p,'svg',{class:'cockpit-nav-map',viewBox:'0 0 200 200','aria-label':'방위, 항로, 주변 교통'},
    s(p,'defs',{},s(p,'clipPath',{id:'cockpit-route-clip'},s(p,'circle',{cx:100,cy:100,r:92}))),
    s(p,'circle',{class:'nav-face',cx:100,cy:100,r:93}),
    ...[45,92].map(r=>s(p,'circle',{class:'nav-ring',cx:100,cy:100,r})),
    s(p,'path',{class:'nav-cross',d:'M100 12 V188 M12 100 H188'}),p.navRose,p.ringLabels,
    s(p,'g',{'clip-path':'url(#cockpit-route-clip)'},p.navTrack,p.route,p.routeActive,p.routeMarks),p.surface,p.contacts,p.ownship,
    s(p,'path',{class:'nav-lubber',d:'M100 9 l-4.5 -8 h9 Z'}),...corners);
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
  p.progressNote=d(p,'div',{class:'cockpit-progress-note',text:'경로와 시간 미수신'});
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
        p.routeInfo,p.navAutopilot,p.guidanceText,p.navSurface,p.traffic,p.navStatus)),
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

export function paintInstruments(p,{speed,altitude,heading,pitch,roll,vertical,mission,entity,stateTime,velocity=null,cue=null,guided=false,
    speedRate=null,selected=null,slip=null,corridor=null,height=null}){
  const set=unitSet(p.units),cy=PFD.cy,units=p.units==='si'?'si':'aviation';
  const inUnits=(value,per)=>finite(value)?value*per:NaN;
  const knots=inUnits(speed,set.speed.per_mps),feet=inUnits(altitude,set.altitude.per_m);
  const wantedSpeed=inUnits(selected?.speed,set.speed.per_mps),wantedAltitude=inUnits(selected?.altitude,set.altitude.per_m);
  paintTape(p.speedTape,knots,set.speed,{edge:'right',...PFD.speed,...PFD.tape,cy,rate:inUnits(speedRate,set.speed.per_mps),selected:wantedSpeed});
  // The climb is measured, so the height in six seconds needs no rate of its own.
  paintTape(p.altTape,feet,set.altitude,{edge:'left',...PFD.altitude,...PFD.tape,cy,rate:inUnits(vertical,set.altitude.per_m),selected:wantedAltitude});
  attr(p.readouts.speed,'data-rolled',p.speedDrum.paint(knots,WHEELS.speed[units]));
  attr(p.readouts.altitude,'data-rolled',p.altDrum.paint(feet,WHEELS.altitude[units]));
  updateReadout(p.speedTarget,finite(wantedSpeed)?Math.round(wantedSpeed):'');
  updateReadout(p.altTarget,finite(wantedAltitude)?Math.round(wantedAltitude):'');
  // Held by the pilot, or the plan's own.
  for(const node of [p.altTarget,p.altTape.bug])attr(node,'data-source',selected?.planned?'plan':'held');
  paintHeightMarks(p,PFD,{...height,altitude});
  // Drawn whole where the tape shows airspeed, broken where it shows ground speed: the rotors are tilted by airspeed.
  const band=corridor&&finite(knots);
  attr(p.corridor,'visibility',band?'visible':'hidden');
  if(band){
    const x=PFD.speed.x+5,at=mps=>fix(-mps*set.speed.per_mps*set.speed.px);
    attr(p.corridor,'d',`M${x+12} ${at(corridor.start)}H${x}V${at(corridor.full)}H${x+12}`);
    attr(p.corridor,'data-basis',corridor.airspeed?'air':'ground');
  }
  attr(p.slip,'visibility',finite(slip)?'inherit':'hidden');
  if(finite(slip))attr(p.slip,'transform',`translate(${fix(Math.max(-PFD.slip.limit,Math.min(PFD.slip.limit,slip*PFD.slip.px)))} 0)`);
  const fraction=vsiFraction(finite(vertical)?vertical*set.vertical.per_mps:NaN,set.vertical.full);
  attr(p.vsiPointer,'transform',`translate(0 ${fraction===null?0:fix(-fraction*96)})`);
  attr(p.vsiPointer,'visibility',fraction===null?'hidden':'visible');
  paintAttitude(p,{heading,pitch,roll,velocity,cue,guided});
  const end=mission?.route_points?.at(-1);
  const distance=finite(end?.latitude_deg)&&finite(entity.latitude_deg)&&finite(entity.longitude_deg)?Math.hypot((end.latitude_deg-entity.latitude_deg)*111.32,((end.longitude_deg-entity.longitude_deg+540)%360-180)*111.32*Math.cos(entity.latitude_deg*rad)):null;
  if(!p.groundMode&&!cue)updateReadout(p.readouts.distance,finite(distance)?distance.toFixed(1):'—');
  if(!mission?.timing)updateReadout(p.readouts.time,finite(stateTime)?(stateTime>1e9?new Date(stateTime*1000).toISOString().slice(11,19):`${Math.floor(stateTime/3600).toString().padStart(2,'0')}:${Math.floor(stateTime/60)%60<10?'0':''}${Math.floor(stateTime/60)%60}:${Math.floor(stateTime)%60<10?'0':''}${Math.floor(stateTime)%60}`):'—');
  attr(p.readouts.time,'title',finite(stateTime)?`표시 시각 ${stateTime.toFixed(1)}s`:'시각 미수신');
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
