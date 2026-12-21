// Physical switches on the KP-2A panel. The 3D mounts match build_kp2a_cockpit.py.
// All commands go through the existing console, including its live permission checks.
import {buildElement,updateReadout,updateAttribute as set} from '../../../../../platform/web/dom_builder.js';
import {batteryLevel, panelPoint} from '../../../../../platform/web/flight_instruments.js';
import {navClock} from './cockpit_flight_progress.js';
const {PANEL_KEYS}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/cockpit_keys.js' : '/visualization/cockpit_keys.js');

const finite=Number.isFinite;
const update=(object,key,value)=>{if(object[key]!==value)object[key]=value;};
const TILT=12*Math.PI/180, UP=[Math.sin(TILT),Math.cos(TILT),0], RIGHT=[0,0,1];
// The panel's NAV display centre and the overhead panel's offset come with the cockpit module; records
// written before 2026-12-14 carry neither and keep the layout these numbers had then.
const levels=[1,.84,.68,.52,.36];
const commandKeys={ap:'autopilotButton',hover:'holdPositionButton',alt:'holdAltitudeButton'};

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
    this.horizon=el('div',{class:'kp2-horizon'},...[-20,-10,10,20].map(deg=>
      el('i',{style:'top:'+(50-deg*.69)+'%',text:String(Math.abs(deg))})));
    this.invalid=el('b',{class:'kp2-att-invalid',text:'ATT'});
    this.standby=el('div',{class:'kp2-attitude','aria-label':'예비 자세계'},
      this.horizon,el('div',{class:'kp2-reticle'}),el('small',{text:'STBY'}),this.invalid);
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

    const key=(id,label,a,b,width,height,action,kind='key')=>{
      const item=el('button',{type:'button',class:'kp2-hit kp2-'+kind,'aria-label':label,
        title:label,'data-knob':id,onclick:event=>{
          event.preventDefault?.();event.stopPropagation?.();
          if(this.active&&!item.disabled)action();
        }});
      Object.assign(item.style,{left:((b+.37-width/2)*4000)+'px',
        top:((.113-a-height/2)*4000)+'px',width:width*4000+'px',height:height*4000+'px'});
      this.keys[id]=item;
      this.root.append(item);
      return item;
    };
    // Place and name come from the list every cockpit of this panel shares; what a
    // switch does on the displays is the panel's own panelAction. None of them
    // enlarges a display or opens another window (2026-12-17).
    const places=Object.fromEntries(PANEL_KEYS.map(item=>[item.id,item]));
    const shared=(id,action,kind='key')=>{
      const {ko,a,b,width,height}=places[id];
      return key(id,ko,a,b,width,height,action,kind);
    };
    for(const id of Object.keys(commandKeys)){
      shared(id,()=>{
        const source=this.controls[commandKeys[id]];
        if(this.enabled(source))source.click();
      });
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
    test.onpointerup=test.onpointercancel=test.onlostpointercapture=test.onkeyup=test.onblur=()=>this.lampTest(false);
  }
  mount(profile){
    if(this.active&&this.profile===profile)return;
    this.hide();
    this.profile=profile;
    const standby=profile?.cockpit_module?.standby_display;
    if(!standby||!profile.cockpit_module.version?.startsWith('kp2a_'))return;
    if(!this.root)this.build();
    this.active=true;this.lamps=annunciation();this.stale=true;
    this.invalid.hidden=false;this.clock.textContent='--:--:--';
    const module=profile.cockpit_module, scale=module.transplant?.scale??[1,1,1];
    const face=(a,b,d)=>panelPoint(module.panel_origin??[2.3,.897,0],scale,a,b,d);
    const [ox,oy]=module.overhead_shift??[0,0,0];
    this.surfaces=[
      surface('fascia',this.root,{center:face(-.049,0,.007),right:RIGHT,up:UP,width:.74*scale[2],height:.324*scale[1]},2960,1296),
      surface('standby',this.standby,standby,248,232),
      // The transplant builds explicitly remove the overhead mesh.
      ...module.transplant ? [] : [
        surface('lights',this.lights,{center:[1.842+ox,1.342+oy,-.105],right:RIGHT,up:[-1,0,0],width:.194,height:.046},970,230),
        surface('demist',this.demister,{center:[1.842+ox,1.342+oy,.115],right:RIGHT,up:[-1,0,0],width:.094,height:.046},470,230)],
      // Same panel coordinates as the printed clock and the GLB rim (CLOCK_A, CLOCK_B).
      // Project at the rim's own depth, just inside the 0.0274 x 0.0294 opening.
      surface('clock',this.clockGlass,{center:face(.024,.3375,.0012),right:RIGHT,up:UP,width:.0266*scale[2],height:.028*scale[1]},140,145)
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
      set(key,'aria-pressed',Boolean(target&&!target.hidden&&target.getAttribute?.('aria-pressed')==='true'));
    }
    set(this.keys.hdg,'aria-pressed',Boolean(this.panel.headingUp));
    set(this.keys.cam,'aria-pressed',Boolean(this.panel.cameraEnabled));
    for(const id of ['epu','batt','tilt']){
      const sys=this.panel.propulsion;
      // A page key with no page behind it does not answer, so it wears no ring.
      update(this.keys[id],'disabled',!sys?.enabled);
      set(this.keys[id],'aria-pressed',Boolean(sys?.enabled&&!this.panel.cameraEnabled&&sys.page===id));
    }
  }
  light(){
    if(this.active)this.onLight?.({inside:true,brightness:levels[this.levels.panel],
      warning:this.lamps.warning||this.test,caution:this.lamps.caution||this.test});
  }
  lampTest(held){
    if(!this.active||this.test===held)return;
    this.test=held;this.light();
  }
  drawDial(id){
    const node=this.keys[id],fraction=levels[this.levels[id]];
    set(node,'title',(id==='panel'?'계기 조명 ':'화면 밝기 ')+Math.round(100*fraction)+'%');
    node.style.setProperty('--knob-angle',(-132+264*(fraction-.36)/.64)+'deg');
  }
  adjust(id,amount,cycle=false){
    const n=levels.length,current=this.levels[id];
    this.levels[id]=cycle?(current+amount+n)%n:Math.max(0,Math.min(n-1,current+amount));
    this.drawDial(id);
    if(id==='dim')this.panel.root.style.setProperty('--cockpit-brightness',String(levels[this.levels.dim]));
    this.light();
  }
  paint(state){
    if(!this.active)return;
    this.lamps=annunciation(state);this.stale=this.lamps.stale;
    const timing=state.mission?.timing;
    const stamp=navClock(timing?.now_s,timing?.elapsed_clock);
    updateReadout(this.mode,timing?.elapsed_clock?'ET':'KST');
    updateReadout(this.clock,stamp==='—'?'--:--:--':stamp.slice(-8));
    set(this.clockGlass,'data-stale',this.stale);
    this.light();this.refresh();
  }
  attitude(pitch,roll){
    if(!this.active)return;
    const valid=finite(pitch)&&finite(roll)&&!this.stale;
    update(this.invalid,'hidden',valid);update(this.horizon,'hidden',!valid);
    if(valid)update(this.horizon.style,'transform',
      'rotate('+(-roll)+'deg) translateY('+Math.max(-300,Math.min(300,pitch*5.52))+'px)');
  }
}
