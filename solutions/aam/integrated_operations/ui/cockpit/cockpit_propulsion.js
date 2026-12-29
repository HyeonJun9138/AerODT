// The system display: electric propulsion, battery and rotor tilt, drawn for the aircraft that is flown. It reads the same
// snapshot as the primary instruments. Nothing here makes up a motor speed from the turning of the drawn rotors, and a
// reading that was not received is a dash.
import {buildElement,buildSvg,updateReadout as text,updateAttribute as attr,updateField} from '../../../../../platform/web/dom_builder.js';
import {batteryLevel,unitSet} from '../../../../../platform/web/flight_instruments.js';
import {AIRFRAMES,airframeFor} from './cockpit_airframes.js';

const finite=Number.isFinite;
const metric=x=>finite(x)?x:null;
const validPct=x=>finite(x)&&x>=0&&x<=100?x:null;
const degrees=x=>finite(x)?metric(x*180/Math.PI):null;
const rpm=x=>finite(x)&&x>=0?metric(x*30/Math.PI):null;
const size=x=>x===null?null:Math.abs(x);
const show=(n,d=0)=>finite(n)?n.toFixed(d):'—';
const clamp=(n,max=1)=>Math.min(max,Math.max(0,n));
const mean=list=>list.length?list.reduce((a,b)=>a+b,0)/list.length:null;
const kilo=x=>finite(x)?x/1000:null;
const pages={epu:'ELECTRIC PROPULSION',batt:'BATTERY',tilt:'NACELLE TILT'};
const WIDTH=608,HEIGHT=404;

function readingOf(rotor,label,tilts,rotors,hinges){
  const r=rotors.get(rotor),h=hinges.get(rotor);
  const angle=degrees(h?.actual_rad)??degrees(r?.tilt_actual_rad),target=degrees(h?.target_rad),rate=degrees(h?.rate_radps);
  // A tail hinge hung the other way round is reported below zero for the same turn towards the nose.
  const turned=(Math.abs(angle??0)>=Math.abs(target??0)?angle:target)<0?-1:1;
  return {id:rotor,position:label,rpm:rpm(r?.speed_radps),thrust:metric(r?.thrust_n),angle:size(angle),target:size(target),
    rate:rate===null?null:rate*turned,command:finite(h?.command)&&h.command>=0&&h.command<=1?h.command*100:null,
    failed:r?.failed===true,tilts};
}

const rotorSent=(packet,id)=>Array.isArray(packet.rotors)?packet.rotors.some(rotor=>rotor?.id===id):Object.hasOwn(packet.rotors,id);

// The rotors of the aircraft in its own order, whatever order they were sent in; without a known aircraft, those that were sent.
function unitsFrom(packet,craft){
  const known=craft??null,sent=packet?.schema_version===1&&(!known||[null,known].includes(airframeFor(null,packet)))?packet:null;
  const rotors=new Map((Array.isArray(sent?.rotors)?sent.rotors:Object.entries(sent?.rotors??{}).map(([id,r])=>({id,...r}))).map((r,i)=>[r?.id??'R'+(i+1),r]));
  const hinges=new Map(Object.values(sent?.tilts??{}).filter(h=>h?.rotor_id).map(h=>[h.rotor_id,h]));
  if(known)return known.rotors.map(rotor=>readingOf(rotor.id,rotor.label,rotor.tilts,rotors,hinges));
  return [...rotors.keys()].slice(0,18).map(id=>readingOf(id,String(id).replace(/^Prop_|_actuator$/g,''),
    hinges.has(id)||finite(rotors.get(id)?.tilt_actual_rad),rotors,hinges));
}

export function propulsionReadings(state={},craft=AIRFRAMES.kp2a){
  const stale=Boolean(state.stale||state.entity?.stale||state.entity?.quality==='stale');
  const t=stale?{}:state.telemetry??{},en=t.energy;
  const shafts=unitsFrom(stale?null:state.entity?.actuator_observation,craft);
  const soc=validPct(t.battery_soc_pct)??validPct(en?.soc_pct);
  // Multi-aircraft detail is checked against the entity in cockpit_state.
  // A single recorded flight has a nominal capacity in its resolved plan.
  const capacity=stale?null:metric(en?.capacity_kwh)??metric(state.epoch?.aircraft?.battery_capacity_kwh);
  const remaining=metric(en?.remaining_kwh)??(soc!==null&&capacity>0?soc*capacity/100:null);
  const start=validPct(state.epoch?.request?.battery_start_pct)??validPct(state.epoch?.totals?.battery_start_pct);
  const netUsed=capacity>0&&soc!==null&&start!==null?(start-soc)*capacity/100:null;
  const power=metric(en?.power_kw)??kilo(en?.power_w);
  const thrusts=shafts.map(x=>x.thrust),targets=shafts.map(x=>x.target).filter(finite);
  return {stale,shafts,rpm:metric(t.rotor_rpm)??rpm(t.rotor_radps),tilt:metric(t.tilt_deg),tiltTarget:mean(targets),
    thrust:thrusts.length&&thrusts.every(finite)?thrusts.reduce((a,b)=>a+b,0):null,
    speed:stale?null:metric(state.entity?.airspeed_mps)??metric(state.entity?.recorded_speed_mps)??metric(state.entity?.ground_speed_mps),
    airspeed:finite(state.entity?.airspeed_mps),
    energy:{soc,capacity:capacity>0?capacity:null,remaining,power,voltage:metric(en?.voltage_v),current:metric(en?.current_a),
      temperature:metric(en?.cell_temperature_c),used:metric(en?.flight_used_kwh)??kilo(en?.energy_wh),netUsed,charge:en?.charge_state??null,
      // How long what is left lasts at the power drawn now.
      endurance:remaining!==null&&power>1?remaining/power*60:null}};
}

const point=(cx,cy,r,deg)=>{
  const t=deg*Math.PI/180;
  return [(cx+r*Math.sin(t)).toFixed(2),(cy-r*Math.cos(t)).toFixed(2)].join(' ');
};
const arc=(x,y,r,a,b)=>'M'+point(x,y,r,a)+' A'+r.toFixed(2)+' '+r.toFixed(2)+' 0 '+(b-a>180?1:0)+' 1 '+point(x,y,r,b);
const spoke=(x,y,r0,r1,a)=>'M'+point(x,y,r0,a)+' L'+point(x,y,r1,a);
const dash=(node,fraction)=>attr(node,'stroke-dasharray',(100*clamp(fraction)).toFixed(1)+' 101');

// One rotor, drawn at its own place on the aircraft: how fast it turns as an arc to its full speed and as a number, what it
// pulls, and how far it is tilted as the disc is seen from above.
function rotorDial(s,root,rotor,{x,y,r,full}){
  const large=r>44,from=-140,sweep=280,track=arc(x,y,r-4,from,from+sweep);
  const at=large?{tag:-24,number:4,load:23,tilt:41,size:26}:{tag:-15,number:7,load:23,size:21};
  const disc=s('ellipse',{cx:x,cy:y,rx:r-8,ry:r-8,class:'sys-disc'}),fill=s('path',{d:track,pathLength:100,class:'sys-fill'});
  const speed=s('text',{x,y:y+at.number,class:'sys-number','font-size':at.size,'data-shaft':rotor.label});
  const load=s('text',{x,y:y+at.load,class:'sys-load'});
  const tilt=rotor.tilts&&large?s('text',{x,y:y+at.tilt,class:'sys-load sys-angle'}):null;
  const core=s('g',{'data-rotor':rotor.label},s('circle',{cx:x,cy:y,r,class:'sys-face'}),disc,s('path',{d:track,class:'sys-track'}),fill,
    s('text',{x,y:y+at.tag,class:'sys-tag',text:rotor.label}),speed,load);
  if(tilt)core.append(tilt);
  root.append(core);
  return read=>{
    text(speed,read.failed?'FAIL':show(read.rpm));
    // To the nearest ten newtons above a thousand: the last figure of a thrust is never at rest.
    text(load,read.thrust===null?'':show(read.thrust>=1000?Math.round(read.thrust/10)*10:read.thrust)+' N');
    if(tilt)text(tilt,show(read.angle)+'°');
    dash(fill,(read.rpm??0)/full);
    attr(core,'data-valid',read.rpm!==null);attr(core,'data-failed',read.failed);attr(core,'data-running',read.rpm>0);
    attr(disc,'ry',Math.max(3,(r-8)*Math.abs(Math.cos((read.angle??0)*Math.PI/180))).toFixed(1));
  };
}

// A row of labelled readings along the foot of a page.
function footer(s,root,labels,y=371){
  root.append(s('path',{d:`M8 ${y-9}H${WIDTH-8}`,class:'sys-rule'}));
  const step=(WIDTH-16)/labels.length;
  return labels.map((label,i)=>{
    const value=s('text',{x:8+step*(i+.5),y:y+29,class:'sys-reading'});
    root.append(s('text',{x:8+step*(i+.5),y:y+8,class:'sys-note',text:label}),value);
    return value;
  });
}

function epuPage(s,root,craft){
  // To scale: the aircraft from above, as large as the page lets it be.
  const pad=craft.diameter/2+.06,numbers=[...craft.outline.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m=>[+m[1],+m[2]]);
  const xs=[...numbers.map(n=>n[0]),...craft.rotors.flatMap(q=>[q.x-pad,q.x+pad])],ys=[...numbers.map(n=>n[1]),...craft.rotors.flatMap(q=>[q.y-pad,q.y+pad])];
  const [x0,x1,y0,y1]=[Math.min(...xs),Math.max(...xs),Math.min(...ys),Math.max(...ys)];
  const area={x:4,y:2,width:WIDTH-8,height:354},scale=Math.min(area.width/(x1-x0),area.height/(y1-y0));
  const at=(x,y)=>[area.x+area.width/2+(x-(x0+x1)/2)*scale,area.y+area.height/2+(y-(y0+y1)/2)*scale];
  const [ox,oy]=at(0,0);
  root.append(s('path',{class:'sys-shape','fill-rule':'evenodd',transform:`translate(${ox.toFixed(2)} ${oy.toFixed(2)}) scale(${scale.toFixed(3)})`,d:craft.outline}));
  const dials=craft.rotors.map(rotor=>{const [x,y]=at(rotor.x,rotor.y);return rotorDial(s,root,rotor,{x,y,r:craft.diameter/2*scale,full:craft.maxRpm});});
  const tilting=craft.tilting.length>0;
  const [total,average,last,charge]=footer(s,root,['THRUST',`AVG RPM`,tilting?'TILT':'POWER','BATT']);
  return data=>{
    data.shafts.forEach((unit,i)=>dials[i](unit));
    text(total,data.thrust===null?'—':(data.thrust/1000).toFixed(2)+' kN');text(average,show(data.rpm));
    text(last,tilting?show(data.tilt,1)+'°':show(data.energy.power)+' kW');text(charge,show(data.energy.soc)+'%');
    attr(charge,'data-level',batteryLevel(data.energy.soc));
  };
}

// One rotor from the side: upright at the top of the scale, forward at its right-hand end.
function tiltDial(s,root,rotor,{x,y,width,height}){
  const narrow=width<200,r=Math.min(height-34,width*.5-8,narrow?width-88:138),px=x+(narrow?10:16),py=y+(height+r)/2,large=r>90,tx=px+r+(narrow?12:18);
  const arm=s('g',{class:'sys-arm'},s('path',{d:`M-7 8L-9 ${-r*.52}Q-6 ${-r*.72} 0 ${-r*.74}Q6 ${-r*.72} 9 ${-r*.52}L7 8Z`,class:'sys-body'}),
    s('path',{d:`M${-r*.26} ${-r*.62}H${r*.26}`,class:'sys-rotor'}),s('circle',{r:large?8:5,class:'sys-hub'}));
  const mark=s('path',{class:'sys-target',d:`M0 ${-r+1}l-6 -11h12z`});
  const actual=s('text',{x:tx,y:py-(large?62:43),class:'sys-number sys-left','font-size':large?38:26});
  const target=s('text',{x:tx,y:py-(large?30:22),class:'sys-load sys-left sys-planned'}),rate=s('text',{x:tx,y:py-(large?4:3),class:'sys-load sys-left'});
  root.append(s('path',{d:arc(px,py,r,0,90),class:'sys-track'}),
    s('path',{d:Array.from({length:10},(_,j)=>spoke(px,py,r-(j%3?7:13),r-3,j*10)).join(' '),class:'sys-ticks'}),
    s('text',{x:tx,y:py-(large?104:75),class:'sys-tag sys-left',text:rotor.label}),mark,arm,actual,target,rate);
  return read=>{
    for(const [node,n] of [[arm,read.angle],[mark,read.target]]){
      attr(node,'visibility',n===null?'hidden':'inherit');
      if(n!==null)attr(node,'transform',`translate(${px} ${py}) rotate(${clamp(n,90).toFixed(1)})`);
    }
    text(actual,show(read.angle,1)+'°');
    text(target,read.target===null&&read.command!==null?'CMD '+show(read.command)+'%':'TGT '+show(read.target)+'°');
    text(rate,show(read.rate,1)+'°/s');
  };
}

function tiltPage(s,root,craft,panel){
  const list=craft.tilting,index=list.map(rotor=>craft.rotors.indexOf(rotor));
  if(!list.length)return ()=>{};
  // Rows keep pairs together: six rotors are four and two, not three and three.
  const cols=list.length>2?2*Math.ceil(list.length/4):list.length,rows=list.length>2?2:1,top=236,w=WIDTH/cols,h=top/rows;
  // Left and right as on the aircraft, the front row above.
  const order=list.map((rotor,i)=>i).sort((a,b)=>rows===1?list[a].x-list[b].x:0);
  if(rows===2){
    const front=[...list.keys()].sort((a,b)=>list[a].y-list[b].y);
    order.splice(0,order.length,...[front.slice(0,cols),front.slice(cols)].flatMap(row=>row.sort((a,b)=>list[a].x-list[b].x)));
  }
  const dials=[];
  order.forEach((i,k)=>{
    const row=Math.floor(k/cols),inset=(cols-Math.min(cols,list.length-row*cols))*w/2;
    dials[i]=tiltDial(s,root,list[i],{x:inset+(k%cols)*w,y:row*h,width:w,height:h});
  });
  // Tilt against speed: the line the controller tilts along, where the aircraft is on it, and where it has been.
  const box={x:52,y:252,width:WIDTH-66,height:112},span=82.4,X=v=>box.x+clamp(v/span)*box.width,Y=a=>box.y+box.height*(1-clamp(a/90));
  root.append(s('path',{class:'sys-frame',d:`M${box.x} ${box.y}V${box.y+box.height}H${box.x+box.width}`}),
    ...[0,45,90].map(a=>s('text',{x:box.x-8,y:Y(a)+5,class:'sys-note sys-end',text:a+'°'})));
  const scale=[1,2,3,4].map(step=>{
    const line=s('path',{class:'sys-grid',d:`M0 ${box.y}V${box.y+box.height}`}),label=s('text',{y:box.y+box.height+19,class:'sys-note'});
    root.append(line,label);return {line,label,step};
  });
  if(craft.schedule)root.append(s('path',{class:'sys-schedule',d:`M${X(0)} ${Y(0)}H${X(craft.schedule.start)}L${X(craft.schedule.full)} ${Y(90)}H${X(span)}`}),
    s('text',{x:X(craft.schedule.full)+10,y:Y(90)+18,class:'sys-note sys-left sys-planned',text:'SCHEDULE, AIRSPEED'}));
  const trail=s('path',{class:'sys-trail'}),dot=s('circle',{class:'sys-dot',r:6,cy:0});
  const basis=s('text',{x:box.x+6,y:box.y+box.height+36,class:'sys-note sys-left'});
  root.append(trail,dot,basis);
  let been=[],last=-Infinity,who=null,shown=null;
  return data=>{
    dials.forEach((paint,i)=>paint(data.shafts[index[i]]));
    const units=unitSet(panel.units).speed;
    if(shown!==units){
      shown=units;
      // Round numbers of the units in use.
      const every=units.per_mps>1?40:20;
      for(const {line,label,step} of scale){const x=X(step*every/units.per_mps).toFixed(1);attr(line,'transform',`translate(${x} 0)`);attr(label,'x',x);text(label,step*every);}
    }
    text(basis,(data.airspeed?'TAS ':'SPEED ')+(data.speed===null?'—':(data.speed*units.per_mps).toFixed(0))+' '+units.label);
    const here=data.speed!==null&&data.tilt!==null;
    attr(dot,'visibility',here?'inherit':'hidden');
    if(who!==data.who||data.at<last){been=[];last=-Infinity;who=data.who;}
    if(!here){attr(trail,'d','');return;}
    attr(dot,'cx',X(data.speed).toFixed(1));attr(dot,'cy',Y(data.tilt).toFixed(1));
    if(data.at-last>=1){last=data.at;been.push(X(data.speed).toFixed(1)+' '+Y(data.tilt).toFixed(1));if(been.length>60)been.shift();attr(trail,'d','M'+been.join('L'));}
  };
}

function batteryPage(s,root){
  const energy=(key,x,y,cls,size)=>s('text',{x,y,class:cls,'font-size':size,'data-energy':key});
  const soc=energy('soc',232,92,'sys-charge sys-end'),state=energy('phase',WIDTH-26,58,'sys-reading sys-end'),level=energy('level',WIDTH-26,90,'sys-reading sys-end');
  const cells=Array.from({length:40},(_,i)=>s('rect',{x:31+13.7*i,y:120,width:11.2,height:52,rx:1}));
  root.append(s('text',{x:26,y:58,class:'sys-tag sys-left',text:'STATE OF'}),s('text',{x:26,y:80,class:'sys-tag sys-left',text:'CHARGE'}),soc,
    s('text',{x:239,y:92,class:'sys-reading sys-left',text:'%'}),state,level,
    s('rect',{x:25,y:113,width:558,height:66,rx:4,class:'sys-frame'}),s('g',{class:'sys-cells'},...cells),
    // The two levels at which the display calls for attention.
    ...[[20,'sys-warn'],[35,'sys-caution']].map(([pct,cls])=>s('path',{class:cls,d:`M${29.8+5.48*pct} 109V183`})),
    ...[[0,31],[20,139.4],[35,221.6],[50,303.8],[100,577]].map(([n,x])=>s('text',{x,y:203,class:'sys-note',text:n})));
  const fields=[['remaining','REMAINING','kWh',1],['capacity','CAPACITY','kWh',1],['power','DRAW','kW',1],['endurance','ENDURANCE','min',0],
    ['voltage','VOLTAGE','V',0],['current','CURRENT','A',0],['temperature','CELL TEMP','°C',0],['used','USED','kWh',1]].map(([key,label,unit,digits],i)=>{
    const x=82+148*(i%4),y=240+84*Math.floor(i/4),name=s('text',{x,y,class:'sys-tag',text:label}),value=energy(key,x,y+34,'sys-number',29);
    root.append(name,value,s('text',{x,y:y+54,class:'sys-note',text:unit}));
    return {key,name,value,digits};
  });
  root.append(s('path',{class:'sys-rule',d:'M25 304H583'}));
  return ({energy:e})=>{
    const now=batteryLevel(e.soc);
    attr(root,'data-level',now);
    text(soc,show(e.soc));
    const filled=Math.round((e.soc??0)*.4);
    if(root._filled!==filled){root._filled=filled;cells.forEach((node,i)=>attr(node,'data-filled',i<filled));}
    text(state,e.power<0||e.charge==='charging'?'CHARGING':e.power>0?'DISCHARGE':e.power===0?'IDLE':'');
    text(level,now==='critical'?'CRITICAL':now==='low'?'LOW':'');
    const net=e.used===null&&e.netUsed!==null;
    for(const {key,name,value,digits} of fields){
      if(key==='used')text(name,net?'NET USED':'USED');
      text(value,show(key==='used'&&net?e.netUsed:e[key],digits));
    }
  };
}

// An aircraft whose rotors are not known to the display: each one it reported, by its own name.
function listPage(s,root){
  let rows=[];
  const cell=(x,y,cls)=>{const node=s('text',{x,y,class:cls});root.append(node);return node;};
  return data=>{
    const units=data.shafts.length?data.shafts:[{position:'AVG',rpm:data.rpm,thrust:null,angle:data.tilt}];
    if(rows.length!==units.length){
      root.replaceChildren();
      const cols=units.length>9?2:1,w=WIDTH/cols,step=Math.min(54,340/Math.ceil(units.length/cols));
      rows=units.map((_,i)=>{const x=(i%cols)*w,y=44+Math.floor(i/cols)*step;
        return {name:cell(x+16,y,'sys-tag sys-left'),rpm:cell(x+w*.52,y,'sys-reading sys-end'),thrust:cell(x+w*.78,y,'sys-reading sys-end'),angle:cell(x+w-14,y,'sys-reading sys-end')};});
    }
    units.forEach((unit,i)=>{text(rows[i].name,unit.position);text(rows[i].rpm,show(unit.rpm)+' RPM');
      text(rows[i].thrust,unit.thrust===null?'':show(unit.thrust)+' N');text(rows[i].angle,unit.angle===null?'':show(unit.angle,1)+'°');});
  };
}

// Mounted once per panel. No extra canvas, camera, timer or subscription.
export class CockpitPropulsion{
  constructor(panel){
    this.panel=panel;this.page='epu';
    this.buttons={};this.views={};this.enabled=false;this.craft=undefined;
    const d=(tag,props,...children)=>buildElement(panel.document,tag,props,...children);
    this.svg=buildSvg(panel.document,'svg',{viewBox:`0 0 ${WIDTH} ${HEIGHT}`,role:'img'});
    this.tabs=d('div',{class:'kp2-system-select'});
    for(const id of Object.keys(pages)){
      const button=panel.button(id.toUpperCase(),'systems-'+id,()=>this.select(id));
      button.setAttribute('aria-label',pages[id]);this.buttons[id]=button;
      this.tabs.append(button);
    }
    const cam=panel.button('CAM','systems-cam',()=>panel.setCameraEnabled(true));
    cam.setAttribute('aria-label','카메라 켜기');this.tabs.append(cam);
    this.root=d('div',{class:'kp2-systems'},this.svg,this.tabs);
    panel.cameraViewport.append(this.root);
    const head=panel.screens.system.querySelector('header');
    this.title=head.querySelector('span');this.detail=head.querySelector('small');
    this.root.hidden=true;
  }

  mount(profile,assetId){
    const module=profile?.cockpit_module,own=module?.version?.startsWith('kp2a_')===true;
    this.enabled=own||Boolean(module?.transplant)||assetId==='volocity';
    // This panel in another aircraft does not mean the KP-2A's rotors: those are told by the aircraft or by what it reports.
    this.known=airframeFor(assetId);
    this.page='epu';this.draw(this.enabled?this.known??(own&&!module.transplant?AIRFRAMES.kp2a:null):null);
    this.data=propulsionReadings({},this.craft);
    this.sync();
  }

  // The pages of one aircraft. Drawn again only when another aircraft takes the display.
  draw(craft){
    if(this.craft===craft)return;
    this.craft=craft;this.views={};
    const s=(tag,props,...children)=>buildSvg(this.panel.document,tag,props,...children);
    this.svg.replaceChildren();
    for(const [id,create] of Object.entries({epu:craft?epuPage:listPage,batt:batteryPage,tilt:craft?tiltPage:listPage})){
      const g=s('g',{'data-system-page':id,display:'none'});
      this.views[id]={g,paint:create(s,g,craft,this.panel)};
      this.svg.append(g);
    }
    updateField(this.buttons.tilt,'hidden',!this.tilts);
    this.tabs.style.setProperty('--tabs',this.tilts?4:3);
    if(!this.tilts&&this.page==='tilt')this.page='epu';
  }

  // Whether there is a rotor that tilts. An aircraft that has not said is not taken to have none.
  get tilts(){return !this.craft||this.craft.tilting.length>0;}

  select(page){
    if(!Object.hasOwn(pages,page)||!this.enabled||!this.panel.active||(page==='tilt'&&!this.tilts))return;
    this.page=page;
    if(this.panel.cameraEnabled)this.panel.setCameraEnabled(false);
    else {this.sync();this.panel.hardware?.refresh();}
  }

  sync(){
    const p=this.panel,visible=this.enabled&&!p.cameraEnabled;
    this.root.hidden=!visible;p.cameraCover.hidden=visible||p.cameraEnabled;
    p.cameraCanvas.hidden=visible;
    attr(p.screens.system,'data-page',visible?'systems':'camera');
    p.screens.system.setAttribute('aria-label',visible?'기체 상태 계기':'외부 카메라 모니터');
    text(this.title,visible?'SYSTEMS':'EXTERNAL VISION');
    text(this.detail,visible?this.page.toUpperCase():'AIRFRAME CAMERA');
    for(const [id,btn] of Object.entries(p.cameraButtons))attr(btn,'aria-pressed',!visible&&p.cameraMode===id);
    if(!visible){
      if(!p.cameraEnabled){
        text(p.cameraAge,'STANDBY');
        text(p.cameraLabel,'CAM 01 / FORWARD');
      }
      return;
    }
    attr(this.svg,'aria-label',pages[this.page]);
    for(const [id,{g}] of Object.entries(this.views)){
      attr(g,'display',id===this.page?'inline':'none');
      attr(this.buttons[id],'aria-pressed',id===this.page);
    }
    text(p.cameraLabel,pages[this.page]);
    this.paint();
  }

  update(state){
    if(!this.enabled)return;
    const packet=state.entity?.actuator_observation;
    if(!this.known&&packet?.rotors){
      const craft=airframeFor(null,packet)??(this.craft?.rotors.some(rotor=>rotorSent(packet,rotor.id))?this.craft:null);
      if(craft!==this.craft){this.draw(craft);this.sync();this.panel.hardware?.refresh();}
    }
    this.data={...propulsionReadings(state,this.craft),who:state.entity?.entity_id,at:finite(state.stateTime)?state.stateTime:0};
    if(!this.root.hidden)this.paint();
  }

  paint(){
    const a=this.data,tilt=this.page==='tilt',units=tilt?a.shafts.filter(unit=>unit.tilts):a.shafts;
    const count=units.filter(unit=>(tilt?unit.angle:unit.rpm)!==null).length,age=this.panel.cameraAge;
    const average=tilt?a.tilt!==null:a.rpm!==null||a.tilt!==null;
    const status=a.stale?'STALE':this.page==='batt'?(a.energy.soc===null?'NO DATA':'SIM EST'):
      count&&count===units.length?'ACTUATOR':count?'PARTIAL':average?'AVG ONLY':'NO DATA';
    text(age,status);
    attr(age,'data-missing',status==='STALE'||status==='NO DATA'||status==='PARTIAL');
    this.views[this.page].paint(a);
  }
}
