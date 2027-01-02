import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument as doc} from './fake_dom.mjs';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {CockpitView} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js';
import {fittedCockpit} from '../../../platform/web/flight_instruments.js';
import {CockpitFascia,annunciation} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_fascia.js';
const profile=JSON.parse(readFileSync(new URL('../../../models/visual_assets/aircraft/civilian/kp2a/asset.json',import.meta.url),'utf8')).cockpit;

test('the first instrument layout is inert and invisible, prepares once and never occupies the seat',()=>{
 const panel=new CockpitPanel({document:doc}),root=panel.root;
 const lights=[],hardware=new CockpitFascia(panel,{},x=>lights.push(x)),consoleRoot=doc.createElement('div');
 consoleRoot.hidden=true;root.isConnected=true;root.inert=false;root.style.visibility='';
 const view=Object.assign(Object.create(CockpitView.prototype),{panel,hardware,console:{root:consoleRoot}});
 let reads=0;
 root.getBoundingClientRect=()=>{
  reads++;assert.ok(root.inert&&!root.hidden);assert.equal(root.style.visibility,'hidden');
  assert.equal(panel.active,false);assert.equal(hardware.active,false);
  assert.ok(!consoleRoot.hidden&&hardware.panels.every(n=>!n.hidden));
  return {width:1280};
 };
 view.prepareInstruments();view.prepareInstruments();
 assert.equal(reads,1);assert.equal(root.hidden,true);assert.equal(root.inert,false);
 assert.equal(root.style.visibility,'');assert.equal(consoleRoot.hidden,true);
 assert.deepEqual(lights,[]);assert.deepEqual(hardware.surfaces,[]);
 const fascia=hardware.root;
 hardware.mount({screens:profile.screens});
 assert.ok(hardware.panels.every(n=>n.hidden),'a cabin without these controls does not inherit them');
 hardware.mount(profile);
 assert.equal(hardware.surfaces.find(x=>x.id==='fascia').node,fascia);
});

test('a disconnected or embedded panel is skipped and a failed layout restores every hidden control',()=>{
 const panel=new CockpitPanel({document:doc}),root=panel.root;
 const hardware=new CockpitFascia(panel,{},()=>{}),consoleRoot=doc.createElement('div');
 const view=Object.assign(Object.create(CockpitView.prototype),{panel,hardware,console:{root:consoleRoot}});
 root.isConnected=false;view.prepareInstruments();
 root.isConnected=true;view.embedded=true;view.prepareInstruments();
 assert.equal(hardware.root,undefined);
 view.embedded=false;root.inert=true;root.style.visibility='collapse';consoleRoot.hidden=true;
 root.getBoundingClientRect=()=>{throw Error('layout unavailable');};
 assert.throws(()=>view.prepareInstruments(),/layout unavailable/);
 assert.ok(root.hidden&&root.inert&&consoleRoot.hidden&&hardware.panels.every(n=>n.hidden));
 assert.equal(root.style.visibility,'collapse');
});

test('transplanted keys follow the offset NAV station without floating roof switches',()=>{
 for(const id of ['joby_s4','projectairsim_airtaxi','amvlab_evtol']){
   const {hardware,panel}=rig();
   const p=fittedCockpit(JSON.parse(readFileSync(new URL('../../../models/visual_assets/aircraft/civilian/'+id+'/asset.json',import.meta.url),'utf8')).cockpit);
   hardware.mount(p);panel.setCabin(p);
   const fascia=hardware.surfaces.find(s=>s.id==='fascia');
   const nav=p.screens.find(s=>s.id==='nav'),scale=p.cockpit_module.transplant.scale;
   assert.equal(fascia.center[2],nav.center[2]);
   assert.equal(fascia.width,.74*scale[2]);
   assert.equal(fascia.height,.324*scale[1]);
   assert.equal(panel.overheadButton,null);
   assert.deepEqual(hardware.surfaces.map(s=>s.id),['fascia','standby','clock']);
   assert.equal(hardware.keys.nav,undefined,'no switch enlarges a display');
   const up=panel.headingUp;panel.screens.nav.onclick({});
   assert.equal(panel.focusScreen,null,'a tap on the glass does not enlarge it');
   assert.equal(panel.headingUp,!up,'it works the map on that glass');
 }
});

function rig(){
 const panel=new CockpitPanel({document:doc});
 const ap=doc.createElement('button'), calls=[],lights=[];
 ap.onclick=()=>calls.push('ap');
 const hardware=new CockpitFascia(panel,{autopilotButton:ap},s=>lights.push({...s}));
 panel.hardware=hardware;
 panel.open();
 hardware.mount(profile);hardware.paint({});
 return {hardware,panel,calls,ap,lights};
}
test('standby and clock use the physical KP-2 mounts, other airframes retain their own panel',()=>{
 const {hardware}=rig(), display=hardware.surfaces.find(s=>s.id==='standby');
 assert.deepEqual(display.center,profile.cockpit_module.standby_display.center);
 const clock=hardware.surfaces.find(s=>s.id==='clock');
 const origin=profile.cockpit_module.panel_origin;
 const tilt=12*Math.PI/180;
 const [x,y,z]=clock.center.map((n,i)=>n-origin[i]);
 assert.ok(Math.abs(z-.3375)<1e-7);
 assert.ok(Math.abs(x*Math.sin(tilt)+y*Math.cos(tilt)-.024)<1e-7);
 assert.ok(Math.abs(-x*Math.cos(tilt)+y*Math.sin(tilt)-.0034)<1e-7);
 assert.ok(clock.width<.031-2*.0018 && clock.height<.033-2*.0018);
 hardware.mount({screens:profile.screens});
 assert.equal(hardware.surfaces.length,0);
 assert.equal(display.node.hidden,true);
});
test('the standby horizon tracks the same sample, never presents stale attitude as level and the clock seeks',()=>{
 const {panel,hardware,lights}=rig();
 const frame={entity:{entity_id:'own',pitch_deg:12,roll_deg:-7,heading_deg:5,orientation_source:'attitude'},
   mission:{timing:{elapsed_clock:true,now_s:89}}, telemetry:{battery_soc_pct:24}};
 panel.update(frame,500);
 assert.equal(hardware.clock.textContent,'00:01:29');
 assert.equal(hardware.invalid.hidden,true);
 assert.match(hardware.horizon.style.transform,/rotate\(7deg\)/);
 assert.equal(lights.at(-1).caution,true);
 panel.paintMotion('own',{pitch_deg:3,roll_deg:21,heading_deg:20});
 assert.match(hardware.horizon.style.transform,/rotate\(-21deg\)/);
 panel.update({...frame,stale:true,mission:{timing:{elapsed_clock:true,now_s:1}}},610);
 assert.equal(hardware.invalid.hidden,false);
 assert.equal(hardware.clock.textContent,'00:00:01');
 hardware.hide();
 assert.equal(lights.at(-1).inside,false);
 assert.equal(hardware.root.hidden,true);
});
test('an observer cannot issue commands, or use an old enabled button after a handoff',()=>{
 const {ap,calls,hardware}=rig();
 ap.disabled=true;
 hardware.refresh();
 hardware.keys.ap.click();
 assert.deepEqual(calls,[]);
 ap.disabled=false;
 hardware.refresh();
 hardware.keys.ap.click();
 assert.deepEqual(calls,['ap']);
 ap.hidden=true;
 hardware.keys.ap.click();
 assert.deepEqual(calls,['ap']);
 ap.hidden=false;hardware.hide();hardware.keys.ap.click();
 assert.deepEqual(calls,['ap']);
});
test('rotary panel and screen dimmers are independent, lamp test releases, thresholds use the PFD scale',()=>{
 const {hardware,lights,panel}=rig();
 hardware.keys.panel.click();
 assert.ok(lights.at(-1).brightness<1);
 hardware.keys.dim.click();
 assert.ok(+panel.root.style.getPropertyValue('--cockpit-brightness')<1);
 hardware.lampTest(true);
 assert.ok(lights.at(-1).warning&&lights.at(-1).caution);
 hardware.lampTest(false);
 assert.ok(!lights.at(-1).warning);
 for(const [battery,warning,caution] of [[14,true,false],[32,false,true],[52,false,false],[null,false,false]]){
   const a=annunciation({telemetry:{battery_soc_pct:battery}});
   assert.equal(a.warning,warning);assert.equal(a.caution,caution);
 }
});

test('a caution lights its master lamp on the glass itself, so an airframe without the KP-2 material shows it too',()=>{
 const {hardware,panel}=rig(),lit=()=>Object.keys(hardware.masters).filter(id=>!hardware.masters[id].hidden);
 hardware.hide();hardware.mount({cockpit_module:{version:'kp2a_shared_20261229',standby_display:{}}});
 const at=(battery,now)=>{panel.update({entity:{entity_id:'own'},telemetry:{battery_soc_pct:battery}},now);return lit();};
 assert.deepEqual(at(64,500),[]);
 assert.deepEqual(at(28,700),['caution']);
 assert.deepEqual(at(14,900),['warning']);
 hardware.lampTest(true);assert.deepEqual(lit(),['warning','caution']);
 hardware.lampTest(false);assert.deepEqual(at(64,1100),[]);
 // An earlier panel has its lamps elsewhere: nothing is laid over it.
 hardware.hide();hardware.mount({cockpit_module:{version:'kp2a_shared_20261216',standby_display:{}}});
 assert.deepEqual(at(28,1300),[]);
});
test('losing the physical panel to a focused MFD releases held lights and showing it restores keys while paused',()=>{
 const {hardware,lights,panel}=rig();
 hardware.lampTest(true);
 panel.setScreenFocus('nav');
 assert.equal(lights.at(-1).warning,false);
 assert.equal(hardware.keys.ap.disabled,true);
 panel.setScreenFocus(null);
 assert.equal(hardware.keys.ap.disabled,false);
 panel.setCameraEnabled(true);
 assert.equal(hardware.keys.cam.getAttribute('aria-pressed'),'true');
 hardware.keys.dim.click();hardware.hide();
 assert.equal(panel.root.style.getPropertyValue('--cockpit-brightness'),'1');
 hardware.mount(profile);
 assert.equal(panel.root.style.getPropertyValue('--cockpit-brightness'),'0.84');
});

test('an uninstrumented KP-2 replay still has a stick and lever, with no readout or control permission',async()=>{
 const {CockpitView}=await import('../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js');
 const seen=[];
 const view={camera:{viewpoint:'pilot'},profile,panel:{},manualControls:()=>null,
  stick3d:{update:o=>seen.push(o)},throttle3d:{update:o=>seen.push(o)}};
 CockpitView.prototype.updateHardware.call(view);
 assert.deepEqual(seen.map(s=>s.visible),[true,true]);
 assert.equal(seen[0].throttle,undefined);
 assert.equal(seen[1].controls.enabled,false);
 assert.equal(seen[1].controls.roll,undefined);
 view.camera.viewpoint='seat_3';
 CockpitView.prototype.updateHardware.call(view);
 assert.deepEqual(seen.slice(2).map(s=>s.visible),[false,false]);
});

test('no bezel switch enlarges a display or opens a console pane, and none sends a flight command',()=>{
 const {hardware,panel,ap,calls}=rig(),c=hardware.controls;
 const focused=[];
 c.weatherAvailable=true;c.setFocused=value=>focused.push(value);
 hardware.refresh();
 for(const id of ['nav','pfd','map','hsi','wx','psu','env','back'])assert.equal(hardware.keys[id],undefined,id);
 const units=panel.units;
 for(const id of ['hdg','units','cam','epu','batt','tilt'])hardware.keys[id].onclick({});
 assert.notEqual(panel.units,units,'the units key works the flight display');
 assert.deepEqual(focused,[]);assert.equal(panel.focusScreen,null);assert.deepEqual(calls,[]);
 assert.equal(ap.disabled,false);
 panel.close();
});

test('switches stand where the panel of the record has them, and only the shared panel has selector windows',()=>{
 const {hardware,panel}=rig();
 const place=id=>['left','top','width','height'].map(k=>parseFloat(hardware.keys[id].style[k]));
 const at=(a,b,w,h)=>[(b+.37-w/2)*4000,(.113-a-h/2)*4000,w*4000,h*4000];
 const same=(x,y)=>x.forEach((v,i)=>assert.ok(Math.abs(v-y[i])<1e-6,x+' '+y));
 const on=version=>({...profile,cockpit_module:{...profile.cockpit_module,version}});
 hardware.mount(on('kp2a_cockpit_20261121'));
 same(place('ap'),at(.0885,-.262,.03,.018));same(place('test'),at(-.186,-.255,.026,.026));
 assert.ok(Object.values(hardware.windows).every(n=>n.hidden===true));
 const shallow=hardware.surfaces.find(s=>s.id==='clock').center;
 hardware.mount(on('kp2a_cockpit_20261229'));
 same(place('ap'),at(.0978,-.172,.03,.018));same(place('units'),at(-.0835,-.2535,.026,.012));
 assert.ok(Object.values(hardware.windows).every(n=>n.hidden===false));
 assert.ok(hardware.surfaces.find(s=>s.id==='clock').center[0]<shallow[0],'the clock lies on glass nearer the pilot');
 // Dashes until something flies to a value of its own; never a value from a stale sample.
 assert.equal(hardware.windows.altitude.textContent,'-----');
 hardware.controls.targets={altitude:300,speed:45};hardware.paint({});
 assert.equal(hardware.windows.altitude.textContent,panel.units==='si'?'300':'984');
 assert.equal(hardware.windows.speed.textContent,panel.units==='si'?'45':'87');
 assert.equal(hardware.windows.vertical.textContent,'---');
 hardware.paint({stale:true});assert.equal(hardware.windows.altitude.textContent,'-----');
});

test('the current face carries legible key, switch and lamp legends without extra controls or projections',()=>{
 const {hardware,calls,panel}=rig(),face=hardware.root;
 const caps=['ap','hover','alt','hdg','units','cam','epu','batt','tilt'];
 for(const id of caps){
   const key=hardware.keys[id],word=key.querySelector('.kp2-key-print');
   assert.equal(word?.textContent,id.toUpperCase());
   assert.equal(word.getAttribute('aria-hidden'),'true');
   assert.notEqual(key.getAttribute('aria-label'),word.textContent);
 }
 const print=face.querySelector('.kp2-print');
 assert.equal(print.getAttribute('aria-hidden'),'true');
 assert.ok(!print.hidden);
 assert.equal(print.querySelectorAll('button').length,0);
 assert.equal(hardware.surfaces.filter(s=>s.node===face).length,1);
 for(const word of ['ALT','V/S','SPD','HDG','PANEL','LAMP TEST','EMER BATT','PITOT','MASTER','WARNING','CAUTION'])
   assert.ok(print.textContent.includes(word),word);
 hardware.keys.ap.click();assert.deepEqual(calls,['ap']);
 hardware.adjust('panel',1);
 assert.equal(face.style.getPropertyValue('--kp2-ink-level'),'84%');
 assert.notEqual(panel.root.style.getPropertyValue('--cockpit-brightness'),'.84');
 const count=face.children.length;
 hardware.mount({...profile,cockpit_module:{...profile.cockpit_module,version:'kp2a_cockpit_20261121'}});
 assert.equal(print.hidden,true);
 assert.ok(caps.every(id=>hardware.keys[id].querySelector('.kp2-key-print').hidden));
 hardware.mount(profile);
 assert.equal(print.hidden,false);
 assert.equal(face.children.length,count);
 assert.ok(caps.every(id=>!hardware.keys[id].querySelector('.kp2-key-print').hidden));
});

test('the overhead surface follows the roof, switches lamps independently and releases on exit',()=>{
 const {hardware,panel,calls}=rig();
 const state={nav:true,strobe:true,taxi:false,ldg:false,defog:true,auto:true};
 const bank={reflector:true,status:()=>state,toggle:k=>{calls.push(k);state[k]=!state[k];return true;}};
 hardware.overheadSource=()=>bank;
 hardware.refresh();
 const lights=hardware.surfaces.find(s=>s.id==='lights');
 assert.deepEqual(lights.up,[-1,0,0]);
 assert.ok(lights.center[1]>1.33);
 assert.equal(hardware.keys.landing.getAttribute('aria-pressed'),'false');
 hardware.keys.landing.click();
 assert.deepEqual(calls,['ldg']);
 assert.equal(hardware.keys.landing.getAttribute('aria-pressed'),'true');
 bank.reflector=false;
 hardware.refresh();
 hardware.keys.landing.click();assert.deepEqual(calls,['ldg']);
 assert.equal(hardware.keys.taxi.disabled,true);
 hardware.keys.defog.click();
 assert.deepEqual(calls,['ldg','defog']);
 panel.focusScreen='pfd';
 hardware.keys.runningLights.click();assert.deepEqual(calls,['ldg','defog']);
 panel.focusScreen=null;hardware.hide();hardware.keys.runningLights.click();
 assert.deepEqual(calls,['ldg','defog']);assert.equal(lights.node.hidden,true);
});
test('only the KP-2 instrument dock offers its overhead view',()=>{
 const picked=[];
 const panel=new CockpitPanel({document:doc,onViewpoint:id=>picked.push(id)});
 panel.setCabin(profile);
 panel.overheadButton.click();assert.deepEqual(picked,['overhead']);
 panel.setCabin({screens:[]});assert.ok(!panel.overheadButton);
});

test('a standalone replay offers an overhead shortcut only while the aircraft dashboard is absent',()=>{
 const picked=[];
 const panel=new CockpitPanel({document:doc,onViewpoint:id=>picked.push(id)});
 panel.open();panel.setCabin(profile);panel.setDockExpanded(true);
 assert.equal(panel.standaloneViews.hidden,false);
 assert.equal(panel.dockHint.hidden,true);
 const view=[...panel.standaloneViews.children].find(b=>b.getAttribute('data-action')==='view-overhead');
 assert.ok(view);
 view.click();
 assert.deepEqual(picked,['overhead']);
 assert.equal(panel.dockExpanded,false);
 panel.viewControls.isConnected=true;
 panel.setDockExpanded(true);
 assert.equal(panel.standaloneViews.hidden,true,'integrated dashboard owns the Camera menu');
 panel.close();
 panel.setDockExpanded(true);assert.equal(panel.standaloneViews.hidden,true);
});

test('the selected overhead look is announced on both copies of the view controls',()=>{
 const panel=new CockpitPanel({document:doc});
 panel.open();panel.setCabin(profile);
 panel.setViewpointLabel('overhead');
 assert.equal(panel.pilotButton.getAttribute('aria-pressed'),'false');
 assert.equal(panel.overheadButton.getAttribute('aria-pressed'),'true');
 assert.ok(panel.viewControls.getAttribute('aria-label').includes('천장 패널'));
 const button=[...panel.standaloneViews.children].find(b=>b.getAttribute('data-action')==='view-overhead');
 assert.equal(button.getAttribute('aria-pressed'),'true');
 panel.setViewpointLabel('pilot');
 assert.equal(button.getAttribute('aria-pressed'),'false');
 assert.equal(panel.pilotButton.getAttribute('aria-pressed'),'true');
});
test('a stationary cockpit does not keep rewriting the playback controls or the translated title',()=>{
 const panel=new CockpitPanel({document:doc});
 panel.open();panel.setCabin(profile);
 panel.setPlayback({enabled:true,time:'05:44',playing:true,canToggle:true});
 const targets=[panel.dockHint,panel.standaloneViews,panel.playbackGroup,panel.playbackRate];
 let writes=0;
 for(const node of targets){
  let hidden=node.hidden;
  Object.defineProperty(node,'hidden',{get:()=>hidden,set:v=>{hidden=v;writes++}});
 }
 panel.dockTitle.textContent='Cockpit';
 for(let i=0;i<4;i++){
  panel.setPlayback({enabled:true,time:'05:44',playing:true,canToggle:true});
  panel.setDockAvailable(true);
 }
 assert.equal(writes,0);
 assert.equal(panel.dockTitle.textContent,'Cockpit');
});

test('selectors follow the two knobs, allow fine steps and release keyboard and wheel control on exit',()=>{
 const {hardware,panel,calls}=rig();
 const source={reflector:true,status:()=>({}),climate:()=>({fan:1,temperature:23}),
   adjust:(id,step)=>{calls.push([id,step]);return true;}};
 hardware.overheadSource=()=>source;hardware.refresh();
 const patch=hardware.surfaces.find(s=>s.id==='demist');
 for(const [id,z] of [['fan',.085],['temperature',.115],['defog',.145]]){
   const button=hardware.keys[id], style=button.style;
   const centre=(parseFloat(style.left)+parseFloat(style.width)/2)/patch.pixelWidth;
   assert.ok(Math.abs(patch.center[2]+(centre-.5)*patch.width-z)<1e-6);
 }
 const {fan,temperature}=hardware.keys;
 assert.equal(fan.getAttribute('aria-valuenow'),'1');
 assert.equal(temperature.getAttribute('aria-valuenow'),'23');
 fan.click();temperature.onwheel({deltaY:-23});fan.onkeydown({key:'ArrowLeft'});
 assert.deepEqual(calls,[['fan',undefined],['temperature',1],['fan',-1]]);
 temperature.onwheel({deltaY:0});fan.onkeydown({key:'Tab'});
 hardware.controls.focused=true;fan.click();
 hardware.controls.focused=false;panel.focusScreen='mfd';fan.onwheel({deltaY:45});
 panel.focusScreen=null;hardware.overheadSource=()=>null;hardware.refresh();
 assert.equal(temperature.disabled,true);
 hardware.hide();fan.onwheel({deltaY:100});temperature.click();
 assert.equal(calls.length,3);
});

test('the three projected keys explain a blocked press and mirror confirmed NAV state',()=>{
 const {hardware,ap,calls}=rig();
 for(const [key,source] of [['ap','autopilotButton'],['alt','holdAltitudeButton'],['hover','holdPositionButton']]){
  const node=hardware.controls[source]=doc.createElement('button');
  node.disabled=true;node.title='이륙 후 사용';node.onclick=()=>calls.push(key);
  hardware.refresh();const cap=hardware.keys[key];
  assert.equal(cap.disabled,true);assert.equal(cap.title,node.title);
  const before=calls.length;cap.click();assert.equal(calls.length,before);
  node.disabled=false;node.title='준비';hardware.refresh();cap.click();
  assert.equal(calls.at(-1),key);assert.equal(cap.getAttribute('aria-pressed'),'false');
  node.setAttribute('aria-pressed','true');node.title='해제';hardware.refresh();
  assert.equal(cap.getAttribute('aria-pressed'),'true');assert.equal(cap.title,node.title);
  hardware.paint({stale:true});assert.equal(cap.disabled,true);
  assert.equal(cap.getAttribute('aria-pressed'),'false');assert.match(cap.title,/지연/);
  hardware.paint({});
 }
});
