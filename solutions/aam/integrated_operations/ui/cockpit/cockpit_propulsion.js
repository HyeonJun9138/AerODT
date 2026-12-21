// KP-2 right-hand glass. Read the same snapshot as the primary instruments.
// Nothing here synthesizes a motor speed from the visual rotation shader.
import {buildElement,buildSvg,updateReadout as text,updateAttribute as attr} from '../../../../../platform/web/dom_builder.js';
import {batteryLevel} from '../../../../../platform/web/flight_instruments.js';

const finite=Number.isFinite;
const metric=x=>finite(x)?x:null;
const validPct=x=>finite(x)&&x>=0&&x<=100?x:null;
const degrees=x=>finite(x)?metric(x*180/Math.PI):null;
const rpm=x=>finite(x)&&x>=0?metric(x*30/Math.PI):null;
const show=(n,d=0)=>finite(n)?n.toFixed(d):'—';
const clamp=(n,max=1)=>Math.min(max,Math.max(0,n));
const positions=['FL','FR','RL','RR'];
const pages={epu:'ELECTRIC PROPULSION',batt:'BATTERY',tilt:'NACELLE TILT'};

function readingsFor(o,position){
  const id='Prop_'+position+'_actuator';
  const r=Array.isArray(o?.rotors)?o.rotors.find(m=>m?.id===id):o?.rotors?.[id];
  const h=Object.values(o?.tilts??{}).find(item=>item?.rotor_id===id);
  return {position,rpm:rpm(r?.speed_radps),thrust:metric(r?.thrust_n),
    angle:degrees(h?.actual_rad)??degrees(r?.tilt_actual_rad),
    target:degrees(h?.target_rad),rate:degrees(h?.rate_radps),
    command:finite(h?.command)&&h.command>=0&&h.command<=1?h.command*100:null};
}

export function propulsionReadings(state={}){
  const stale=Boolean(state.stale||state.entity?.stale||state.entity?.quality==='stale');
  const t=stale?{}:state.telemetry??{},en=t.energy;
  const packet=stale?null:state.entity?.actuator_observation;
  const o=packet?.schema_version===1&&packet.airframe==='vtol-front-tiltrotor'?packet:null;
  const shafts=positions.map(pos=>readingsFor(o,pos));
  const soc=validPct(t.battery_soc_pct)??validPct(en?.soc_pct);
  // Multi-aircraft detail is checked against the entity in cockpit_state.
  // A single recorded flight has a nominal capacity in its resolved plan.
  const capacity=stale?null:metric(en?.capacity_kwh)??metric(state.epoch?.aircraft?.battery_capacity_kwh);
  const remaining=metric(en?.remaining_kwh)??(soc!==null&&capacity>0?soc*capacity/100:null);
  const start=validPct(state.epoch?.request?.battery_start_pct)??validPct(state.epoch?.totals?.battery_start_pct);
  const netUsed=capacity>0&&soc!==null&&start!==null?(start-soc)*capacity/100:null;
  return {stale,shafts,rpm:metric(t.rotor_rpm)??rpm(t.rotor_radps),tilt:metric(t.tilt_deg),
    energy:{soc,capacity:capacity>0?capacity:null,remaining,power:metric(en?.power_kw),
      used:metric(en?.flight_used_kwh),netUsed,charge:en?.charge_state??null}};
}

const point=(cx,cy,r,deg)=>{
  const t=deg*Math.PI/180;
  return [(cx+r*Math.sin(t)).toFixed(2),(cy-r*Math.cos(t)).toFixed(2)].join(' ');
};
const arc=(x,y,r,a,b)=>'M'+point(x,y,r,a)+' A'+r+' '+r+' 0 '+(b-a>180?1:0)+' 1 '+point(x,y,r,b);
const spoke=(x,y,r0,r1,a)=>'M'+point(x,y,r0,a)+' L'+point(x,y,r1,a);
const dash=(node,fraction)=>attr(node,'stroke-dasharray',(100*clamp(fraction)).toFixed(2)+' 101');

function shaftDial(s,root,id,x,y){
  const track=arc(x,y,52,-132,132);
  const speed=s('text',{x,y:y+5,class:'sys-number','data-shaft':id});
  const load=s('text',{x,y:y+63,class:'sys-reading'});
  const fill=s('path',{d:track,pathLength:100,class:'sys-fill'});
  const core=s('g',{'data-rotor':id},
    s('path',{d:track,class:'sys-track'}),fill,
    s('path',{d:Array.from({length:9},(_,i)=>spoke(x,y,57,i%2?61:64,-132+i*33)).join(' '),class:'sys-ticks'}),
    s('text',{x,y:y-25,class:'sys-tag',text:id}),speed,
    s('text',{x,y:y+25,class:'sys-note',text:'RPM'}),load);
  root.append(core);
  return read=>{
    text(speed,show(read.rpm));
    text(load,show(read.thrust)+' N');
    // Same display scale as the PFD, not an overspeed limit.
    dash(fill,(read.rpm??0)/1600);
    attr(core,'data-valid',read.rpm!==null);
  };
}

function epuPage(s,root){
  const diagram=s('g',{transform:'translate(304 128)'});
  const hubs=[];
  for(const sign of [-1,1]){
    diagram.append(s('path',{class:'sys-shape',transform:'scale('+sign+' 1)',
      d:'M0 -27 L145 -15 L149 -7 L142 -4 L0 -5 Z M2 86 L66 96 L70 101 L0 99 Z M65 -82 Q72 -93 79 -82 L78 61 Q72 74 66 61 Z'}));
  }
  diagram.append(s('path',{class:'sys-body',d:'M0 -100 Q-20 -99 -24 -74 L-24 -24 Q-24 10 -11 35 L-4 91 H4 L11 35 Q24 10 24 -24 L24 -74 Q20 -99 0 -100Z'}),
    s('path',{class:'sys-window',d:'M-19 -76 Q0 -101 19 -76 L16 -61 Q0 -68 -16 -61 Z M-19 -51 H-15 V-22 H-19Z M15 -51 H19 V-22 H15Z'}),
    s('path',{d:'M0 15V77 M-18 0H18',class:'sys-ticks'}));
  for(const [x,y] of [[-72,-82],[72,-82],[-72,55],[72,55]]){
    const disc=s('ellipse',{cx:x,cy:y,rx:39,ry:39,class:'sys-disc'});
    diagram.append(disc,s('circle',{cx:x,cy:y,r:6,class:'sys-hub'}));hubs.push(disc);
  }
  const l=s('text',{x:195,y:103,class:'sys-angle'}),r=s('text',{x:413,y:103,class:'sys-angle'});
  const bottom=s('text',{x:304,y:329,class:'sys-summary'});
  root.append(diagram,l,r,s('path',{d:'M18 300H590',class:'sys-rule'}),bottom);
  const dials=positions.map((id,i)=>shaftDial(s,root,id,i%2?508:100,i<2?76:222));
  return data=>{
    data.shafts.forEach((a,i)=>{
      dials[i](a);
      attr(hubs[i],'data-running',a.rpm>0);
      const cosine=a.angle===null?1:Math.cos(a.angle*Math.PI/180);
      attr(hubs[i],'ry',Math.max(6,Math.abs(39*cosine)).toFixed(1));
    });
    for(const [i,node] of [l,r].entries())text(node,show(data.shafts[i].angle)+'°');
    text(bottom,'AVG  '+show(data.rpm)+' RPM       TILT  '+show(data.tilt,1)+'°       SOC  '+show(data.energy.soc)+'%');
  };
}

function tiltPage(s,root){
  const sides=['L','R'].map((id,i)=>{
    const x=i?381:77,y=195;
    const actual=s('text',{x:x+75,y:239,class:'sys-number'});
    const target=s('text',{x:x+75,y:276,class:'sys-reading'});
    const rate=s('text',{x:x+75,y:308,class:'sys-reading'});
    const arm=s('g',{},s('path',{d:'M-13 10 L-16 -69 Q-12 -91 0 -96 Q12 -91 16 -69 L13 10 Z',class:'sys-body'}),
      s('path',{d:'M-32 -77 H32',class:'sys-rotor'}),s('circle',{r:8,class:'sys-hub'}));
    const mark=s('path',{class:'sys-target',d:'M0 -139 l-7 -13 h14 Z'});
    root.append(s('text',{x:x+75,y:26,class:'sys-tag',text:id==='L'?'FRONT L':'FRONT R'}),
      s('path',{d:arc(x,y,126,0,90),class:'sys-track'}),
      s('path',{d:Array.from({length:10},(_,j)=>spoke(x,y,112,j%3?120:125,j*10)).join(' '),class:'sys-ticks'}),
      s('text',{x:x-24,y:y-120,class:'sys-note',text:'0°'}),
      s('text',{x:x+154,y:y+6,class:'sys-note',text:'90°'}),
      mark,arm,actual,target,rate);
    return a=>{
      for(const [el,n] of [[arm,a.angle],[mark,a.target]]){
        attr(el,'visibility',n===null?'hidden':'visible');
        attr(el,'transform','translate('+x+' '+y+') rotate('+clamp(n??0,90).toFixed(2)+')');
      }
      text(actual,show(a.angle,1)+'°');text(target,a.target===null&&a.command!==null?'CMD   '+show(a.command,1)+'%':'TGT   '+show(a.target,1)+'°');
      text(rate,a.rate===null&&a.rpm!==null?show(a.rpm)+' RPM':'RATE   '+show(a.rate,1)+'°/s');
    };
  });
  root.append(s('path',{d:'M304 14V316',class:'sys-rule'}));
  return data=>sides.forEach((paint,i)=>paint(data.shafts[i]));
}

function batteryPage(s,root){
  const energy=(key,x,y,cls='sys-number')=>s('text',{x,y,class:cls,'data-energy':key});
  const soc=energy('soc',260,95,'sys-charge');
  const state=energy('phase',460,82,'sys-reading');
  const cells=Array.from({length:40},(_,i)=>s('rect',{x:34+13.56*i,y:124,width:11,height:42,rx:1}));
  const name=s('text',{x:492,y:229,class:'sys-tag'}), unit=s('text',{x:492,y:293,class:'sys-note'});
  const fields=['remaining','capacity','power'].map((key,i)=>{
    const x=116+i*188,v=energy(key,x,268);
    root.append(i===2?name:s('text',{x,y:229,class:'sys-tag',text:['REMAINING','CAPACITY'][i]}),v,
      i===2?unit:s('text',{x,y:293,class:'sys-note',text:'kWh'}));
    return v;
  });
  const used=energy('used',304,328,'sys-note');
  root.append(s('text',{x:260,y:28,class:'sys-tag',text:'STATE OF CHARGE'}),soc,
    s('text',{x:329,y:91,class:'sys-number',text:'%'}),state,
    s('rect',{x:28,y:118,width:554,height:54,rx:4,class:'sys-frame'}),
    s('g',{class:'sys-cells'},...cells),
    s('text',{x:36,y:195,class:'sys-note',text:'0'}),s('text',{x:305,y:195,class:'sys-note',text:'50'}),
    s('text',{x:569,y:195,class:'sys-note',text:'100'}),used);
  return ({energy:e})=>{
    const level=batteryLevel(e.soc);
    attr(root,'data-level',level);
    text(soc,show(e.soc));
    cells.forEach((node,i)=>attr(node,'data-filled',i<Math.round(e.soc*.4)));
    const charging=e.power<0||e.charge==='charging';
    text(state,charging?'CHARGING':e.power>0?'DISCHARGE':e.power===0?'IDLE':'');
    const net=e.power===null&&e.netUsed!==null;
    text(name,net?'NET USED':'DRAW');text(unit,net?'kWh':'kW');
    [e.remaining,e.capacity,net?e.netUsed:e.power].forEach((v,i)=>text(fields[i],show(v,1)));
    text(used,e.used!==null?'LEG   '+show(e.used,1)+' kWh':'');
  };
}

// Mounted once per panel. No extra canvas, camera, timer or subscription.
// A transplanted dashboard does not imply a KP-2 drivetrain. Keep each
// reported rotor ID and leave an aggregate alone when no shafts were sent.
function observedRotors(packet){
  if(packet?.schema_version!==1)return [];
  const hinges=new Map(Object.values(packet.tilts??{}).filter(h=>h?.rotor_id).map(h=>[h.rotor_id,h]));
  return Object.entries(packet.rotors??{}).slice(0,18).map(([key,r],i)=>{
    const id=r?.id??(Array.isArray(packet.rotors)?null:key);
    return {id:String(id??('R'+(i+1))).replace(/^Prop_|_actuator$/g,''),
      rpm:rpm(r?.speed_radps),tilt:degrees(hinges.get(id)?.actual_rad)??degrees(r?.tilt_actual_rad)};
  });
}

export class CockpitPropulsion{
  constructor(panel){
    this.panel=panel; this.page='epu';
    this.buttons={};this.views={};this.enabled=false;
    const d=(tag,props,...children)=>buildElement(panel.document,tag,props,...children);
    const s=(tag,props,...children)=>buildSvg(panel.document,tag,props,...children);
    const svg=s('svg',{viewBox:'0 0 608 342',role:'img'});
    this.tabs=d('div',{class:'kp2-system-select'});
    for(const [id,create] of Object.entries({epu:epuPage,batt:batteryPage,tilt:tiltPage})){
      const g=s('g',{'data-system-page':id});
      this.views[id]={g,paint:create(s,g)};
      svg.append(g);
      const button=panel.button(id.toUpperCase(),'systems-'+id,()=>this.select(id));
      button.setAttribute('aria-label',pages[id]);this.buttons[id]=button;
      this.tabs.append(button);
    }
    this.list=s('g',{display:'none'});
    svg.append(this.list);
    this.makeRow=(i,n)=>{
      const cols=Math.ceil(n/6),w=600/cols,x=4+(i%cols)*w,y=39+Math.floor(i/cols)*54;
      const name=s('text',{x:x+8,y,class:'sys-note',style:'text-anchor:start'});
      const value=s('text',{x:x+w-10,y,class:'sys-reading',style:'text-anchor:end'});
      this.list.append(name,value);
      return {name,value};
    };
    const cam=panel.button('CAM','systems-cam',()=>panel.setCameraEnabled(true));
    cam.setAttribute('aria-label','카메라 켜기');this.tabs.append(cam);
    this.svg=svg;
    this.root=d('div',{class:'kp2-systems'},svg,this.tabs);
    panel.cameraViewport.append(this.root);
    const head=panel.screens.system.querySelector('header');
    this.title=head.querySelector('span');this.detail=head.querySelector('small');
    this.root.hidden=true;
  }

  mount(profile,rotorList=false){
    this.rotorList=rotorList;this.rotors=[];
    this.enabled=rotorList||profile?.cockpit_module?.version?.startsWith('kp2a_')===true;
    this.page='epu';this.data=propulsionReadings({});
    this.sync();
  }

  select(page){
    if(!Object.hasOwn(pages,page)||!this.enabled||!this.panel.active)return;
    this.page=page;
    if(this.panel.cameraEnabled)this.panel.setCameraEnabled(false);
    else {this.sync();this.panel.hardware?.refresh();}
  }

  sync(){
    const p=this.panel,visible=this.enabled&&!p.cameraEnabled;
    this.root.hidden=!visible;p.cameraCover.hidden=visible||p.cameraEnabled;
    p.cameraCanvas.hidden=visible;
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
    this.data=propulsionReadings(state);
    if(this.rotorList)this.rotors=observedRotors(this.data.stale?null:state.entity?.actuator_observation);
    if(!this.root.hidden)this.paint();
  }

  paint(){
    const a=this.data, shafts=a.shafts;
    const list=this.rotorList&&this.page!=='batt';
    attr(this.list,'display',list?'inline':'none');
    if(list){
      attr(this.views[this.page].g,'display','none');
      const tilt=this.page==='tilt',key=tilt?'tilt':'rpm',unit=tilt?'°':' RPM';
      const rows=this.rotors.length?this.rotors:[{id:'AVG',rpm:a.rpm,tilt:a.tilt}];
      if(this.rows?.length!==rows.length){
        this.list.replaceChildren();
        this.rows=rows.map((_,i)=>this.makeRow(i,rows.length));
      }
      let count=0;
      rows.forEach((row,i)=>{
        if(row[key]!==null)count++;
        text(this.rows[i].name,row.id.slice(rows.length>12?-7:-12));
        text(this.rows[i].value,show(row[key],tilt?1:0)+unit);
      });
      text(this.panel.cameraAge,a.stale?'STALE':!count?'NO DATA':!this.rotors.length?'AVG ONLY':count<rows.length?'PARTIAL':'ACTUATOR');
      attr(this.panel.cameraAge,'data-missing',count<rows.length);
      return;
    }
    const count=this.page==='tilt'?shafts.slice(0,2).filter(x=>x.angle!==null).length:
      shafts.filter(x=>x.rpm!==null).length;
    let status=count?(count===(this.page==='tilt'?2:4)?'ACTUATOR':'PARTIAL'):'NO DATA';
    if(this.page==='batt')status=a.energy.soc===null?'NO DATA':'SIM EST';
    else if(!count&&this.page==='epu'&&(a.rpm!==null||a.tilt!==null))status='AVG ONLY';
    const age=this.panel.cameraAge;
    text(age,a.stale?'STALE':status);
    attr(age,'data-missing',a.stale||status==='NO DATA'||status==='PARTIAL');
    this.views[this.page].paint(a);
  }
}
