// Physical switches on the shared instrument panel. The 3D mounts match cockpit_layout.py.
// All commands go through the existing console, including its live permission checks.
import {buildElement,buildSvg,updateReadout,updateAttribute as set} from '../../../../../platform/web/dom_builder.js';
import {BANK_MARKS, batteryLevel, formatAltitude, formatSpeed, panelPoint} from '../../../../../platform/web/flight_instruments.js';
import {navClock} from './cockpit_flight_progress.js';
const {panelKeys,selectorWindows,SELECTOR_WINDOWS,masterLamps,MASTER_LAMPS}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/cockpit_keys.js' : '/visualization/cockpit_keys.js');

const finite=Number.isFinite;
const update=(object,key,value)=>{if(object[key]!==value)object[key]=value;};
const TILT=12*Math.PI/180, UP=[Math.sin(TILT),Math.cos(TILT),0], RIGHT=[0,0,1];
// The panel's NAV display centre and the overhead panel's offset come with the cockpit module; records
// written before 2026-12-14 carry neither and keep the layout these numbers had then.
const CLOCK_DEPTH=.0034;
const levels=[1,.84,.68,.52,.36];
const commandKeys={ap:'autopilotButton',hover:'holdPositionButton',alt:'holdAltitudeButton'};

// Printed on the shared 2026-12-29 face in cockpit_module.py. The atlas
// starts to lose even whole letters at a wide angle. Project the ink with
// the existing switch surface so it keeps the display's native resolution.
// Up and across from NAV in metres, then width of the legend in millimetres.
const PANEL_METRES=1.360197, FACE_DEPTH=.007;
const PLATE_WORDS=[
  ['ALT',.1245,-.0928,21],['V/S',.1245,-.0153,21],['SPD',.1245,.0622,21],['HDG',.1245,.1397,21],
  ['DISPLAY',-.038,-.459,43],['PANEL',-.038,.459,35],['CLOCK',.0656,.459,35],
  ['STANDBY',-.1432,-.433,46],['EMER BATT',-.1428,-.356,50],['ELT',-.1428,-.296,20],['BRK HOLD',-.1428,-.236,48],
  ['LAMP TEST',-.2162,-.356,52],['HORN',-.2168,-.296,32],['PITOT',-.2168,-.236,32],
];

export function annunciation(state={}){
  const e=state.entity??{}, t=state.telemetry??{}, level=batteryLevel(t.battery_soc_pct);
  const stale=Boolean(state.stale||e.quality==='stale');
  return {
    warning:t.master_warning===true||e.master_warning===true||level==='critical',
    caution:t.master_caution===true||e.master_caution===true||level==='low'||stale,
    stale
  };
}

function surface(id,node,geometry,pixelWidth,pixelHeight){
  Object.assign(node.style,{width:pixelWidth+'px',height:pixelHeight+'px'});
  node.hidden=true;
  return {...geometry,id,node,pixelWidth,pixelHeight};
}

// The pitch rungs of the standby horizon, in degrees.
const RUNGS=[-30,-25,-20,-15,-10,-5,5,10,15,20,25,30];
export class CockpitFascia {
  constructor(panel,controls,onLight){
    this.panel=panel;this.controls=controls;this.onLight=onLight;
    this.surfaces=[];this.keys={};this.active=false;
    this.levels={panel:0,dim:0};this.lamps=annunciation();
  }
  build(){
    const p=this.panel, el=(tag,props,...children)=>buildElement(p.document,tag,props,...children);
    this.root=el('div',{class:'kp2-face','aria-label':'계기판 조작부'});
    this.clock=el('span',{text:'--:--:--'});
    this.mode=el('small',{text:'SIM'});
    this.clockGlass=el('div',{class:'kp2-clock'},this.mode,this.clock);
    this.rungs=RUNGS.map(deg=>el('i',{style:'top:'+(50-deg*.69)+'%',class:deg%10?'kp2-half':'',text:deg%10?'':String(Math.abs(deg))}));
    this.horizon=el('div',{class:'kp2-horizon'},...this.rungs);
    // The bank scale stands still and its pointer turns with the horizon, as on the primary display.
    const s=(tag,props,...children)=>buildSvg(p.document,tag,props,...children),R=93;
    const mark=(angle,r)=>[124+r*Math.sin(angle*Math.PI/180),112-r*Math.cos(angle*Math.PI/180)].map(n=>n.toFixed(1)).join(' ');
    // The pointer has a drawing of its own, turned as a whole: a turn inside one is laid out again every frame.
    this.bank=s('svg',{class:'kp2-bank-turn',viewBox:'0 0 248 232',visibility:'hidden'},s('path',{class:'kp2-bank-pointer',d:'M124 '+(113-R)+'l-7 12h14z'}));
    const scale=s('svg',{class:'kp2-bank',viewBox:'0 0 248 232'},s('path',{class:'kp2-bank-scale',
      d:'M'+mark(-60,R)+'A'+R+' '+R+' 0 0 1 '+mark(60,R)+BANK_MARKS.map(a=>'M'+mark(a,R)+'L'+mark(a,R+(a%30?6:11))).join('')}),
      s('path',{class:'kp2-bank-index',d:'M124 '+(111-R)+'l-6 -11h12z'}));
    this.standbySpeed=el('b',{class:'kp2-standby-box kp2-standby-speed',text:'—'});
    this.standbyAltitude=el('b',{class:'kp2-standby-box kp2-standby-altitude',text:'—'});
    this.standbyBasis=[el('span',{class:'kp2-standby-speed',text:'GS'}),el('span',{class:'kp2-standby-altitude',text:'ALT'})];
    this.invalid=el('b',{class:'kp2-att-invalid',text:'ATT'});
    this.standby=el('div',{class:'kp2-attitude','aria-label':'예비 자세계'},
      this.horizon,scale,this.bank,el('div',{class:'kp2-reticle'}),this.standbySpeed,this.standbyAltitude,...this.standbyBasis,el('small',{text:'STBY'}),this.invalid);
    this.lights=el('div',{class:'kp2-face kp2-lamps','aria-label':'외부 조명'});
    this.demister=el('div',{class:'kp2-face kp2-lamps'});
    p.root.append(this.root,this.standby,this.clockGlass,this.lights,this.demister);
    this.overheadKeys=[];
    this.dials=[];
    // Two small patches so looking across the roof cannot put the far
    // corners behind the eye and make every switch inaccessible.
    const lever=(id,label,control,centre,width=.028)=>{
      const fog=control==='defog',auto=control==='auto';
      const item=el('button',{type:'button',title:label,'aria-label':label,'aria-pressed':'false',
        'data-knob':id,class:'kp2-hit '+(auto?'kp2-auto':'kp2-lever'),
        onclick:event=>{
          event.stopPropagation?.();event.preventDefault?.();
          if(!this.active||item.disabled||this.panel.focusScreen||this.controls.focused)return;
          if(this.overheadSource?.()?.toggle(control)){
            this.refresh();this.requestLightFrame?.();
          }
        }},auto?el('span',{text:'AUTO'}):el('i'));
      Object.assign(item.style,{left:((centre+(fog?-.068:.202)-width/2)*5000)+'px',width:width*5000+'px'});
      (fog?this.demister:this.lights).append(item);
      this.keys[id]=item;
      this.overheadKeys.push({item,control});
    };
    lever('runningLights','항법등','nav',-.175);
    lever('beacon','충돌 방지등','strobe',-.145);
    lever('landing','착륙등','ldg',-.115);
    lever('taxi','지상 활주등','taxi',-.085);
    lever('autoLights','외부 조명 자동 복귀','auto',-.033,.035);
    lever('defog','앞유리 김서림 제거','defog',.145,.031);
    const dial=(id,label,centre,min,max,suffix)=>{
      const value=el('span');
      const change=(event,step)=>{
        if(!this.active||item.disabled||this.panel.focusScreen||this.controls.focused)return;
        event.stopPropagation?.();event.preventDefault?.();
        if(this.overheadSource?.()?.adjust(id,step)){
          this.refresh();this.requestLightFrame?.();
        }
      };
      const item=el('div',{class:'kp2-hit kp2-selector',role:'slider',title:label,'aria-label':label,
        'data-knob':id,'aria-valuemin':min,'aria-valuemax':max,
        onclick:e=>change(e,e.shiftKey?-1:undefined),
        onwheel:e=>{if(e.deltaY)change(e,e.deltaY<0?1:-1);},
        onkeydown:e=>{
          if(e.key==='ArrowLeft'||e.key==='ArrowDown')change(e,-1);
          if(e.key==='ArrowRight'||e.key==='ArrowUp')change(e,1);
          if(e.key==='Enter'||e.key===' ')change(e);
        }},value);
      item.style.left=((centre-.068-.014)*5000)+'px';
      item.style.width='140px';
      this.keys[id]=item;this.dials.push({id,item,value,suffix});
      this.demister.append(item);
    };
    dial('fan','송풍 세기',.085,0,4,'');
    dial('temperature','객실 설정 온도',.115,16,28,'°C');

    const place=this.place=(item,{a,b,width,height})=>Object.assign(item.style,{left:((b+.37-width/2)*4000)+'px',
      top:((.113-a-height/2)*4000)+'px',width:width*4000+'px',height:height*4000+'px'});
    this.print=el('div',{class:'kp2-print','aria-hidden':'true'});
    this.legends=PLATE_WORDS.map(([text,a,b,mm])=>{
      const word=el('span',{class:'kp2-legend',text});
      this.print.append(word);
      return {word,a:a/PANEL_METRES,b:b/PANEL_METRES,width:mm/(1000*PANEL_METRES),height:.008};
    });
    this.root.append(this.print);
    this.capWords=[];
    const key=(id,label,a,b,width,height,action,kind='key')=>{
      const item=el('button',{type:'button',class:'kp2-hit kp2-'+kind,'aria-label':label,
        title:label,'data-knob':id,onclick:event=>{
          event.preventDefault?.();event.stopPropagation?.();
          if(this.active&&!item.disabled)action();
        }});
      if(kind==='key'){
        const word=el('span',{class:'kp2-key-print','aria-hidden':'true',text:id.toUpperCase()});
        item.append(word);this.capWords.push(word);
      }
      place(item,{a,b,width,height});
      this.keys[id]=item;
      this.root.append(item);
      return item;
    };
    // Place and name come from the list every cockpit of this panel shares; what a
    // switch does on the displays is the panel's own panelAction. None of them
    // enlarges a display or opens another window (2026-12-17).
    const places=Object.fromEntries(panelKeys(this.profile?.cockpit_module?.version).map(item=>[item.id,item]));
    const shared=(id,action,kind='key')=>{
      const {ko,a,b,width,height}=places[id];
      return key(id,ko,a,b,width,height,action,kind);
    };
    for(const id of Object.keys(commandKeys)){
      const key=shared(id,()=>{
        const source=this.controls[commandKeys[id]];
        if(this.enabled(source))source.click();
      });
      key.classList.add('kp2-command');
    }
    for(const id of ['hdg','units','cam','epu','batt','tilt'])shared(id,()=>p.panelAction(id));
    for(const name of ['dim','panel']){
      const dial=shared(name,()=>this.adjust(name,1,true),'dial');
      dial.onwheel=e=>{
        e.stopPropagation?.();e.preventDefault?.();
        if(this.active&&e.deltaY)this.adjust(name,Math.sign(e.deltaY));
      };
      dial.onkeydown=e=>{
        const d=({ArrowUp:-1,ArrowDown:1,ArrowLeft:1,ArrowRight:-1})[e.key];
        if(!d||!this.active)return;
        e.stopPropagation?.();e.preventDefault?.();this.adjust(name,d);
      };
      dial.append(el('i'));
      this.drawDial(name);
    }
    const test=shared('test',()=>{},'test');
    test.onpointerdown=e=>{
      if(!this.active||e.button!==0)return;
      e.preventDefault?.();e.stopPropagation?.();
      test.setPointerCapture?.(e.pointerId);
      this.lampTest(true);
    };
    test.onkeydown=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();this.lampTest(true);}};
    // The selector windows: dashes until a hold or the autopilot has a value of its own to fly to.
    this.windows=Object.fromEntries(SELECTOR_WINDOWS.map(item=>{
      const node=el('span',{class:'kp2-window',text:'---'});
      place(node,item);this.root.append(node);
      return [item.id,node];
    }));
    // The two unlit lenses are just print. Only a live indication or
    // the lamp test can cover them with an illuminated lens.
    this.masters=Object.fromEntries(MASTER_LAMPS.map(item=>{
      const lens=className=>el('span',{class:className,'data-lamp':item.id},
        el('b',{text:'MASTER'}),el('b',{text:item.id.toUpperCase()}));
      const unlit=lens('kp2-unlit'),node=lens('kp2-master');
      node.hidden=true;
      place(unlit,item);this.print.append(unlit);
      place(node,item);this.root.append(node);
      return [item.id,node];
    }));
    test.onpointerup=test.onpointercancel=test.onlostpointercapture=test.onkeyup=test.onblur=()=>this.lampTest(false);
  }
  // Project the recessed plate (3 mm) onto the raised switch plane along
  // the design eye's ray. This removes the double lettering at the bottom
  // and sides without a second per-frame projection or moving a hit target.
  placeLegends(eye,origin,scale){
    const [x,y,z]=origin.map((v,i)=>(eye[i]-v)/scale[i]);
    const up=x*UP[0]+y*UP[1],depth=y*UP[0]-x*UP[1];
    const plate=.003/PANEL_METRES;
    const k=depth>.1?(FACE_DEPTH-plate)/(depth-plate):0;
    for(const {word,a,b,width,height} of this.legends)
      this.place(word,{a:a+k*(up-a),b:b+k*(z-b),width,height});
  }
  // Build the physical controls without mounting a panel, lighting it or binding a seat.
  prepare(){
    if(this.panels)return this.panels;
    this.build();
    this.panels=[this.root,this.standby,this.clockGlass,this.lights,this.demister];
    for(const node of this.panels)node.hidden=true;
    return this.panels;
  }
  mount(profile){
    if(this.active&&this.profile===profile)return;
    this.hide();
    this.profile=profile;
    const standby=profile?.cockpit_module?.standby_display;
    if(!standby||!profile.cockpit_module.version?.startsWith('kp2a_'))return;
    this.prepare();
    const version=profile.cockpit_module.version;
    for(const item of panelKeys(version))this.place(this.keys[item.id],item);
    const windows=selectorWindows(version).length>0;
    this.print.hidden=!windows;
    for(const word of this.capWords)word.hidden=!windows;
    for(const node of Object.values(this.windows))update(node,'hidden',!windows);
    this.active=true;this.lamps=annunciation();this.stale=true;
    this.invalid.hidden=false;this.clock.textContent='--:--:--';
    const module=profile.cockpit_module, scale=module.transplant?.scale??[1,1,1];
    const origin=module.panel_origin??[2.3,.897,0];
    if(windows)this.placeLegends(profile.eye??origin,origin,scale);
    const face=(a,b,d)=>panelPoint(origin,scale,a,b,d);
    const [ox,oy]=module.overhead_shift??[0,0,0];
    this.surfaces=[
      surface('fascia',this.root,{center:face(-.049,0,FACE_DEPTH),right:RIGHT,up:UP,width:.74*scale[2],height:.324*scale[1]},2960,1296),
      surface('standby',this.standby,standby,248,232),
      // The transplant builds explicitly remove the overhead mesh.
      ...module.transplant ? [] : [
        surface('lights',this.lights,{center:[1.842+ox,1.342+oy,-.105],right:RIGHT,up:[-1,0,0],width:.194,height:.046},970,230),
        surface('demist',this.demister,{center:[1.842+ox,1.342+oy,.115],right:RIGHT,up:[-1,0,0],width:.094,height:.046},470,230)],
      // The clock's glass (cockpit_layout.CLOCK), as deep in its bezel as the model has it; the panel before
      // 2026-12-29 carried it on the face.
      surface('clock',this.clockGlass,{center:face(.024,.3375,windows?CLOCK_DEPTH:.0012),right:RIGHT,up:UP,width:.0266*scale[2],height:.028*scale[1]},140,145)
    ];
    this.panel.root.style.setProperty('--cockpit-brightness',String(levels[this.levels.dim]));
    this.refresh();this.light();
  }
  hide(){
    for(const {node} of this.surfaces)node.hidden=true;
    this.surfaces=[];this.test=false;
    if(this.active){
      this.panel.root.style.setProperty('--cockpit-brightness','1');
      this.onLight?.({inside:false});
    }
    this.active=false;
  }
  enabled(source){
    return Boolean(this.active&&source&&!source.hidden&&!source.disabled&&!this.stale&&
      !this.panel.focusScreen&&!this.controls.focused);
  }
  refresh(){
    if(!this.active)return;
    if(this.test&&(this.panel.focusScreen||this.controls.focused))this.lampTest(false);
    const bank=this.overheadSource?.(),status=bank?.status();
    for(const {item,control} of this.overheadKeys){
      const disabled=!bank||(!bank.reflector&&(control==='ldg'||control==='taxi'));
      update(item,'disabled',disabled);
      set(item,'aria-pressed',!disabled&&Boolean(status[control]));
    }
    const targets=this.stale?null:this.controls.targets,units=this.panel.units;
    updateReadout(this.windows.altitude,finite(targets?.altitude)?formatAltitude(targets.altitude,units):'-----');
    updateReadout(this.windows.speed,finite(targets?.speed)?formatSpeed(targets.speed,units):'---');
    const climate=bank?.climate?.();
    for(const {id,item,value,suffix} of this.dials){
      const disabled=!climate||!bank.adjust;
      update(item,'disabled',disabled);
      set(item,'aria-disabled',disabled);
      set(item,'tabindex',disabled?-1:0);
      if(!disabled){
        const label=climate[id]+suffix;
        set(item,'aria-valuenow',climate[id]);set(item,'aria-valuetext',label);
        updateReadout(value,label);
      }
    }
    for(const [id,source] of Object.entries(commandKeys)){
      const target=this.controls[source],key=this.keys[id];
      update(key,'disabled',!this.enabled(target));
      set(key,'aria-pressed',Boolean(!this.stale&&target&&!target.hidden&&target.getAttribute?.('aria-pressed')==='true'));
      set(key,'aria-busy',target?.getAttribute?.('aria-busy')==='true');
      const help=this.stale?'비행 정보 수신 지연':
        this.panel.focusScreen||this.controls.focused?'표시창 확대를 닫은 뒤 사용하세요':
        !target||target.hidden?'직접 조종 비행에서 사용할 수 있습니다':target.getAttribute?.('aria-description')||target.title;
      if(help&&key.getAttribute('aria-description')!==help){
        set(key,'aria-description',help);update(key,'title',help);
      }
    }
    set(this.keys.hdg,'aria-pressed',Boolean(this.panel.headingUp));
    set(this.keys.cam,'aria-pressed',Boolean(this.panel.cameraEnabled));
    for(const id of ['epu','batt','tilt']){
      const sys=this.panel.propulsion;
      // A page key with no page behind it does not answer, so it wears no ring.
      update(this.keys[id],'disabled',!sys?.enabled);
      if(id==='tilt')update(this.keys[id],'hidden',sys?.tilts===false);
      set(this.keys[id],'aria-pressed',Boolean(sys?.enabled&&!this.panel.cameraEnabled&&sys.page===id));
    }
  }
  light(){
    if(!this.active)return;
    const lit={warning:Boolean(this.lamps.warning||this.test),caution:Boolean(this.lamps.caution||this.test)};
    const lenses=masterLamps(this.profile?.cockpit_module?.version).length>0;
    for(const [id,node] of Object.entries(this.masters))update(node,'hidden',!lenses||!lit[id]);
    this.onLight?.({inside:true,brightness:levels[this.levels.panel],...lit});
  }
  lampTest(held){
    if(!this.active||this.test===held)return;
    this.test=held;this.light();
  }
  drawDial(id){
    const node=this.keys[id],fraction=levels[this.levels[id]];
    set(node,'title',(id==='panel'?'계기 조명 ':'화면 밝기 ')+Math.round(100*fraction)+'%');
    if(id==='panel')this.root.style.setProperty('--kp2-ink-level',Math.round(100*fraction)+'%');
    node.style.setProperty('--knob-angle',(-132+264*(fraction-.36)/.64)+'deg');
  }
  adjust(id,amount,cycle=false){
    const n=levels.length,current=this.levels[id];
    this.levels[id]=cycle?(current+amount+n)%n:Math.max(0,Math.min(n-1,current+amount));
    this.drawDial(id);
    if(id==='dim')this.panel.root.style.setProperty('--cockpit-brightness',String(levels[this.levels.dim]));
    this.light();
  }
  // The two knobs of light as one choice (시점, 조종석): 'full', 'middle' or 'low'.
  get brightness(){return ['full','full','middle','low','low'][Math.max(this.levels.dim,this.levels.panel)];}
  set brightness(id){
    const level={full:0,middle:2,low:4}[id];
    if(level===undefined)return;
    for(const knob of ['dim','panel'])this.adjust(knob,level-this.levels[knob]);
  }
  paint(state){
    if(!this.active)return;
    this.lamps=annunciation(state);this.stale=this.lamps.stale;
    const timing=state.mission?.timing;
    // The same numbers as the primary display's, on glass of their own.
    const shown=this.panel.readouts;
    updateReadout(this.standbySpeed,shown?.speed?.textContent??'—');updateReadout(this.standbyAltitude,shown?.altitude?.textContent??'—');
    updateReadout(this.standbyBasis[0],(this.panel.speedLabel?.textContent??'').replace('SPD ','')||'SPD');
    set(this.standby,'data-stale',this.stale);
    const stamp=navClock(timing?.now_s,timing?.elapsed_clock);
    updateReadout(this.mode,timing?.elapsed_clock?'ET':'KST');
    updateReadout(this.clock,stamp==='—'?'--:--:--':stamp.slice(-8));
    set(this.clockGlass,'data-stale',this.stale);
    this.light();this.refresh();
  }
  attitude(pitch,roll,between=false){
    if(!this.active)return;
    const valid=finite(pitch)&&finite(roll)&&!this.stale;
    update(this.invalid,'hidden',valid);update(this.horizon,'hidden',!valid);set(this.bank,'visibility',valid?'visible':'hidden');
    if(valid)update(this.bank.style,'transform','rotate('+(-roll)+'deg)');
    // Rungs that would run into the bank scale above or the names below are left off, and a number the boxes would cut.
    if(valid&&!between)this.rungs.forEach((rung,i)=>{
      const off=Math.abs(RUNGS[i]-pitch);set(rung,'data-rung',off>12?'out':off<4.5?'near':'in');});
    if(valid)update(this.horizon.style,'transform',
      'rotate('+(-roll)+'deg) translateY('+Math.max(-300,Math.min(300,pitch*5.52))+'px)');
  }
}
