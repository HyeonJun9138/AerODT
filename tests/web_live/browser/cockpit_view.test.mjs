import test from 'node:test';
import assert from 'node:assert/strict';
import {CockpitView} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js';
import {screenCorners,screenTransform} from '../../../visualization/web/cockpit_projection.js';
const noop=()=>{};
import {CockpitConsole} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_console.js';
import {fakeDocument} from './fake_dom.mjs';
import {ManualFlightSession} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_session.js';
function fixture(){
 const profile={eye:[1,1,0],forward:[1,0,0],up:[0,1,0],screens:[]};
 const item={assetId:'a',entity:{entity_id:'u1',kind:'uam',source:'scenario',continuity_id:1},model:{show:true,ready:true,scale:2},lod:'model'};
 const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,100,200,300,1];item.model.modelMatrix=matrix;
 const v=Object.create(CockpitView.prototype),g={selected:'u1',sceneMode:'3d',items:new Map([['u1',item]]),stopTracking:noop,
  entityScene:{assets:new Map([['a',{cockpit:profile,flight_visual:{uri:'flight.glb'}}]]),layers:{uam:{visible:true,showModels:true}},
   refreshPosition:noop,matrix:()=>matrix,scaleOf:()=>1,applyVisibility:noop,
   samples:{epoch:1,renderTime:()=>10,telemetryAt:()=>({}),headingAt:()=>0}}};
 Object.assign(v,{globe:g,profile,continuity:1,readMission:()=>null,document:{body:{classList:{add:noop,remove:noop}}},
  button:{setAttribute:noop},panel:{active:false,screens:{},open(){this.active=true;},close(){this.active=false;},update:noop},
  camera:{active:false,entityId:null,enter({entityId}){this.active=true;this.entityId=entityId;return true;},
   update(frame){this.frame=frame;return true;},exit(){this.active=false;this.entityId=null;}}});
 return {v,g,item,profile,matrix};
}
test('another cockpit preserves the assigned manual settings without granting its MFD controls',()=>{
 const {v}=fixture();let manualMode;const actions=[];
 v.console=new CockpitConsole({document:fakeDocument,onControl:kind=>actions.push(kind)});
 v.panel.setManualMode=value=>{manualMode=value;};
 v.readControls=()=>({entity_id:'scenario:MINE',active:true,enabled:true,source:'keyboard',mode:'multirotor'});
 v.enter();v.update(1000);
 assert.equal(v.manualControls(),null,'the viewed aircraft never borrows the lease');
 assert.equal(manualMode,true,'the application dock belongs to the manual session');
 assert.equal(v.console.controlsRoot.hidden,false);
 assert.equal(v.console.controlOwner.textContent,'배정 기체 MINE');
 assert.match(v.console.controlState.textContent,/다른 기체 관찰 중/);
 assert.equal(v.console.ground.disabled,true);
 v.console.tune.click();v.console.findAircraft.click();assert.deepEqual(actions,['tune','find_aircraft']);
 v.readControls=()=>null;v.update(2000);
 assert.equal(manualMode,false);assert.equal(v.console.controlsRoot.hidden,true);
});
test('missing first manual frame does not erase a connected owners dock',()=>{
 const {v}=fixture();v.console=new CockpitConsole({document:fakeDocument});
 v.readControls=()=>({entity_id:'u1',active:false,enabled:false,source:'keyboard',mode:'multirotor'});
 v.readManual=()=>null;v.enter();v.update(1000);
 assert.equal(v.console.controlsRoot.hidden,false);assert.equal(v.console.tune.disabled,false);
 assert.equal(v.console.pause.textContent,'입력 재개');
});
test('find aircraft delegates existing navigation even while paused, never after lease loss',()=>{
 const actions=[],session=Object.create(ManualFlightSession.prototype);
 session.onAction=kind=>actions.push(kind);session.readControls=()=>({active:false,enabled:false});
 session.control('find_aircraft');assert.deepEqual(actions,['find_aircraft']);
 session.readControls=()=>null;session.control('find_aircraft');assert.equal(actions.length,1);
});
test('manual fleet dock shares existing simulation transport without permitting speed changes',()=>{
 const {v}=fixture();let playing=false,played=0,paused=0,rateClicks=0;
 v.camera.active=true;v.readControls=()=>({entity_id:'scenario:MINE',enabled:true});
 const nodes={'scenario-console':{getAttribute:()=>playing?'playing':'ready'},
  'scenario-play':{disabled:false,click(){playing=true;played++;}},
  'scenario-pause':{disabled:false,click(){playing=false;paused++;}},
  'scenario-mini-speed':{textContent:'×1',click(){rateClicks++;}},'scenario-clock':{textContent:'06:30:00'}};
 v.document.getElementById=id=>nodes[id];
 v.panel.setPlayback=state=>{v.playback=state;};
 v.syncPlayback(100);assert.equal(v.playback.manualFleet,true);assert.equal(v.playback.canRate,false);
 v.playbackAction('toggle');assert.equal(played,1);
 v.syncPlayback(300);assert.equal(v.playback.playing,true);
 v.playbackAction('toggle');assert.equal(paused,1);v.playbackAction('rate');assert.equal(rateClicks,0);
 nodes['scenario-play'].disabled=true;v.playbackAction('toggle');assert.equal(played,1);
});
test('coordinator uses selected displayed model scale and frame and exits on continuity or selection change',()=>{
 const {v,g,item,matrix}=fixture();assert.equal(v.enter(),true);assert.equal(v.camera.frame.matrix,matrix);assert.equal(v.camera.frame.scale,2);
 item.entity.continuity_id=2;v.update(200);assert.equal(v.active,false);
 item.entity.continuity_id=1;v.enter();g.selected='u2';v.update(300);assert.equal(v.active,false);
});
test('GPU-unready visible placeholder cannot enter cockpit',()=>{
 const {v,item}=fixture();item.model.ready=false;assert.equal(v.enter(),false);assert.equal(v.panel.active,false);
});
test('cold cockpit intent prepares the selected detailed rig and waits for its textures without moving the exterior',()=>{
 const {v,g,item}=fixture();const prepared=[];g.prepareModel=id=>prepared.push(id);
 item.modelVariant='distant';assert.equal(v.requestEntry(10),true);v.update(20);
 assert.ok(prepared.includes('u1'));assert.equal(v.active,false);
 item.modelVariant='full';item.modelTexturesReady=false;v.update(90);assert.equal(v.active,false);
 item.modelTexturesReady=true;v.update(120);assert.equal(v.active,true);
});
test('a cancelled, failed, expired or reselected cockpit intent cannot enter later',()=>{
 for(const change of [(v,g)=>g.selected='else',(v,g,i)=>i.failed=true,(v,g,i)=>i.entity.continuity_id++,v=>v.exit(),v=>v.requestEntry(12),v=>v.update(61000)]){
  const {v,g,item}=fixture();item.modelVariant='distant';v.requestEntry(10);
  change(v,g,item);item.modelVariant='full';v.update(100);assert.equal(v.active,false);assert.ok(!v.pendingEntry);
 }
});
test('seat handoff preloads the final direction, replaces rapid clicks and reveals only after its real render',()=>{
 const {v,g}=fixture();v.enter();v.seatCurtain={style:{}};const previews=[],applied=[];
 g.prepareCabinView=pose=>previews.push(pose);g.finishCabinPreload=()=>previews.push(null);
 v.camera.viewpoint='pilot';v.camera.poseForViewpoint=id=>id==='missing'?null:{id};
 v.camera.setViewpoint=id=>{applied.push(id);v.camera.viewpoint=id;return true;};v.panel.setViewpointLabel=noop;
 v.setCabinView('cabin',100);v.setCabinView('seat_01',130);v.setCabinView('missing',140);
 assert.deepEqual(previews,[{id:'cabin'},{id:'seat_01'}]);assert.deepEqual(applied,[]);
 v.update(170);assert.deepEqual(applied,[]);v.update(290);assert.deepEqual(applied,['seat_01']);
 assert.equal(v.seatCurtain.style.opacity,'1');v.presentSeat();assert.equal(v.seatCurtain.style.opacity,'0');
 assert.equal(previews.at(-1),null);v.setCabinView('cabin',400);v.exit();v.update(800);assert.deepEqual(applied,['seat_01']);
});
test('requesting another aircraft supersedes a cold entry without a second click',()=>{
 const {v,g,item}=fixture();item.modelVariant='distant';v.requestEntry(10);
 const other={...item,modelVariant:'full',entity:{...item.entity,entity_id:'u2'}};g.items.set('u2',other);g.selected='u2';
 v.requestEntry(20);assert.equal(v.entityId,'u2');assert.equal(v.active,true);
});
test('preparing a pointed-at seat never selects it and relinquishes the preload on leaving the control',()=>{
 const {v,g}=fixture();v.enter();const seen=[];g.prepareCabinView=p=>seen.push(p);g.finishCabinPreload=()=>seen.push('release');
 v.camera.poseForViewpoint=id=>id;v.camera.viewpoint='pilot';v.previewSeat('cabin',0);v.previewSeat(null,40);
 assert.deepEqual(seen,['cabin','release']);assert.equal(v.camera.viewpoint,'pilot');assert.ok(!v.seatHandoff);
});
test('the exterior button keeps the seat until covered and reveals the first actual follow frame',()=>{
 const {v,g}=fixture();v.enter();v.seatCurtain={style:{}};const seen=[];g.focus=()=>seen.push('follow');
 v.requestExterior(100);assert.equal(v.active,true);v.update(180);assert.deepEqual(seen,[]);
 v.update(280);assert.equal(v.active,false);assert.deepEqual(seen,['follow']);assert.equal(v.seatCurtain.style.opacity,'1');
 v.presentSeat();assert.equal(v.seatCurtain.style.opacity,'0');
});
test('reduced-motion seating still prepares the target and skips the visual wait',()=>{
 const {v,g}=fixture();v.enter();v.document.defaultView={matchMedia:()=>({matches:true})};v.seatCurtain={style:{opacity:'0'}};
 const poses=[];g.prepareCabinView=p=>poses.push(p);v.camera.poseForViewpoint=id=>id;
 v.camera.setViewpoint=id=>{v.camera.viewpoint=id;return true;};v.panel.setViewpointLabel=noop;
 v.setCabinView('seat_01',20);assert.deepEqual(poses,['seat_01']);assert.equal(v.camera.viewpoint,'seat_01');
 assert.equal(v.seatCurtain.style.opacity,'0');v.presentSeat();assert.ok(!v.seatHandoff);
});
test('model failure removal or invisibility exits instead of drawing floating instruments',()=>{
 for(const change of [i=>i.model=null,i=>i.model.show=false,i=>i.failed=true,i=>i.model.ready=false]){
  const {v,item}=fixture();v.enter();change(item);v.update(200);assert.equal(v.active,false);
 }
});
test('model asset replacement cannot retain previous cockpit profile',()=>{
 const {v,g,item}=fixture();v.enter();item.assetId='b';g.entityScene.assets.set('b',{cockpit:{eye:[99,99,99]}});
 v.update(200);assert.equal(v.active,false);
});
test('base model cannot use metadata explicitly authored for a separate flight variant',()=>{
 const {v,item}=fixture();item.entity.source='adsb';assert.equal(v.enter(),false);
});
test('postRender projection follows canvas CSS offset and hides behind/near/backface screens',()=>{
 class V {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  static subtract(a,b){return new V(a.x-b.x,a.y-b.y,a.z-b.z);}
  static dot(a,b){return a.x*b.x+a.y*b.y+a.z*b.z;}
  static cross(a,b){return new V(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);}}
 const {v,g}=fixture();v.enter();v.scale=1;v.screenCorners=screenCorners;v.screenTransform=screenTransform;
 const screen={id:'pfd',center:[2,0,0],width:1,height:1};v.profile.screens=[screen];
 const node={style:{}};v.panel.screens={pfd:node};
 g.C={Cartesian3:V,Matrix4:{multiplyByPoint:(_m,p)=>p},SceneTransforms:{worldToWindowCoordinates:(_s,p)=>({x:200-p.y*100/p.x,y:100-p.z*100/p.x})}};
 g.viewer={scene:{},camera:{positionWC:new V(),directionWC:new V(1,0,0),frustum:{near:.02}},canvas:{getBoundingClientRect:()=>({left:17,top:29})}};
 v.project();assert.equal(node.hidden,false);assert.match(node.style.transform,/matrix3d/);
 const values=node.style.transform.slice(9,-1).split(',').map(Number);assert.equal(values[12],192);assert.equal(values[13],104);
 for(const x of [-2,.021]){screen.center=[x,0,0];v.project();assert.equal(node.hidden,true);}
 screen.center=[2,0,0];screen.right=[0,0,-1];v.project();assert.equal(node.hidden,true);
});

test('cockpit hides UAM label collection across label recreation and restores its prior visibility',()=>{
 for(const shown of [true,false]){const {v,g,item}=fixture();const labels={show:shown};g.entityScene.layers.uam.labels=labels;
 assert.equal(v.enter(),true);assert.equal(labels.show,false);item.label={show:true};v.update(300);assert.equal(labels.show,false);
 v.exit();assert.equal(labels.show,shown);assert.equal(g.entityScene.layers.uam.showModels,true);}
});

test('dock playback delegates only enabled buttons and does not create a second playback clock',()=>{
 const {v}=fixture();let clicks=0;const play={disabled:false,click(){clicks++;}},rate={disabled:true,click(){clicks++;}};
 v.camera.active=true;v.single=true;v.document.getElementById=id=>({'plan-play':{...play,getAttribute:()=> 'false'},'plan-rate':rate,'plan-clock':{textContent:'01:24 / 20:00'}}[id]);
 v.playbackAction('toggle');assert.equal(clicks,1);v.playbackAction('rate');assert.equal(clicks,1);
 v.camera.active=false;v.playbackAction('toggle');assert.equal(clicks,1);
});

test('monitored cockpit starts its fade over the cut and lays out MFDs from the next live camera',()=>{
 const {v,g}=fixture(),pfd={style:{}},nav={style:{}};
 v.panel.screens={pfd,nav};
 v.enter();v.scale=1;
 g.watchActive=true;
 v.seatHandoff={id:'pilot',committed:true};
 let requests=0,reads=0;
 class Point{constructor(x,y,z){Object.assign(this,{x,y,z});}static subtract(p){return p;}static dot(){return 10;}static cross(p){return p;}}
 g.C={Cartesian3:Point,Matrix4:{multiplyByPoint:(_m,p)=>p},
  SceneTransforms:{worldToWindowCoordinates:(_s,p)=>({x:p.x,y:p.y})}};
 g.viewer={scene:{requestRender(){requests++;}},camera:{positionWC:{},directionWC:{},frustum:{near:.02}},
  canvas:{getBoundingClientRect(){reads++;return {left:12,top:0};}}};
 v.profile.screens=[{id:'pfd'},{id:'nav',center:[1,0,0],width:1,height:1}];
 v.screenCorners=()=>Array(4).fill([5,0,0]);
 v.screenTransform=points=>[points[0][0]];
 v.project(1000);v.presentSeat();
 assert.equal(reads,0);assert.ok(requests);
 assert.ok(pfd.hidden&&nav.hidden);assert.equal(v.revealStart,1000);
 v.screenCorners=()=>Array(4).fill([9,0,0]);
 v.project(1033);
 assert.equal(pfd.style.transform,'matrix3d(21)');
 assert.equal(pfd.inert,true);
 v.project(1300);
 assert.equal(pfd.style.opacity,'0.5');assert.equal(nav.style.opacity,'0.5');
 v.project(1600);assert.equal(pfd.inert,false);
 v.exit();assert.ok(pfd.hidden&&nav.hidden);
});

function projectedDisplay(){
 class V {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  static subtract(a,b){return new V(a.x-b.x,a.y-b.y,a.z-b.z);}
  static dot(a,b){return a.x*b.x+a.y*b.y+a.z*b.z;}
  static cross(a,b){return new V(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);}}
 const {v,g}=fixture();
 // A screen straight out of the builder: no place yet, and nothing hiding it.
 const node={style:{}};
 v.panel.screens={pfd:node};
 v.enter();
 assert.equal(node.hidden,true,'opening the panel does not paint the screens at their own layout size');
 v.scale=1;v.screenCorners=screenCorners;v.screenTransform=screenTransform;
 v.profile.screens=[{id:'pfd',center:[2,0,0],width:1,height:1}];
 g.C={Cartesian3:V,Matrix4:{multiplyByPoint:(_m,p)=>p},SceneTransforms:{worldToWindowCoordinates:(_s,p)=>({x:200-p.y*100/p.x,y:100-p.z*100/p.x})}};
 g.viewer={scene:{},camera:{positionWC:new V(),directionWC:new V(1,0,0),frustum:{near:.02}},canvas:{getBoundingClientRect:()=>({left:0,top:0})}};
 return {v,g,node};
}

test('a pilot request behind a held map never projects displays on that still, including a quick cancellation',()=>{
 for(const cancel of [true,false]){
  const {v,g,node:pfd}=projectedDisplay();
  g.watchActive=true;g.heldPicture={watch:'watch-aircraft'};
  v.seatHandoff={id:'pilot',committed:true};
  let reads=0;
  g.viewer.canvas.getBoundingClientRect=()=>{reads++;return {left:0,top:0};};
  v.project(1000);v.presentSeat();v.project(1033);v.project(1066);
  assert.equal(reads,0);assert.equal(v.revealStart,null);
  assert.equal(pfd.hidden,true);
  if(cancel)v.exit();
  g.heldPicture=null;v.project(1100);
  assert.equal(reads,cancel?0:1);
  assert.equal(pfd.hidden,cancel);
  if(!cancel){v.project(1700);assert.equal(pfd.style.opacity,'1');}
 }
});

test('entering hides the instrument screens until the first projection places them on the glass',()=>{
 const {v,node}=projectedDisplay();
 v.project(1000);
 assert.equal(node.hidden,false,'the projection is what shows them');
 assert.equal(node.style.opacity,'0','no opaque first frame at the projected position');
 assert.equal(node.style.pointerEvents,'none');
 v.project(1300);assert.equal(node.style.opacity,'0.5');
 v.project(1600);assert.equal(node.style.opacity,'1');assert.equal(node.style.pointerEvents,'auto');
 assert.match(node.style.transform,/matrix3d/);
 // And a second entry hides them again rather than trusting the old matrix.
 v.exit();v.enter();
 assert.equal(node.hidden,true);
 v.project(9000);assert.equal(node.style.opacity,'0','re-entry restarts even after a long external view');
 v.document.defaultView={matchMedia:()=>({matches:true})};v.exit();v.enter();
 v.project(10000);assert.equal(node.style.opacity,'1','reduced motion shows positioned screens immediately');
});


test('hardware receives current cabin pose before draw even when instrument text is throttled',()=>{
 const {v,g,item,matrix}=fixture(),seen=[];v.readControls=()=>({throttle:.9,roll:-1});
 g.entityScene.samples.telemetryAt=()=>({rotor_radps:360,roll_deg:12,pitch_deg:-6});
 v.throttle3d={hide(){},remove(){},update:o=>seen.push(['throttle',o])};
 v.stick3d={hide(){},remove(){},update:o=>seen.push(['stick',o])};
 v.enter();seen.length=0;
 v.lastState=200;matrix[12]+=20;v.update(210);
 assert.equal(seen.length,2);assert.equal(seen[0][1].matrix,v.camera.frame.matrix);
 assert.equal(seen[1][1].matrix[12],120);assert.equal(seen[1][1].controls.roll,.4);assert.equal(seen[0][1].visible,true);assert.equal(seen[0][1].throttle,.6);assert.equal(seen[1][1].controls.enabled,false);
});
// 2026-12-09 sound plan, tables 8.5 and 10.8. What the view asks to be heard arrives at its document as events.
test('the seat is heard once going in and once coming out, never for a wait given up or a seat changed inside',()=>{
 const heard=[];class Heard{constructor(type,init){this.detail=init?.detail;}}
 const {v,g,item}=fixture();g.focus=noop;v.seatCurtain={style:{}};
 v.document.defaultView={CustomEvent:Heard,matchMedia:()=>({matches:false})};v.document.dispatchEvent=event=>{heard.push(event.detail);return true;};
 v.camera.poseForViewpoint=id=>({id});v.camera.setViewpoint=id=>{v.camera.viewpoint=id;return true;};v.panel.setViewpointLabel=noop;
 item.modelVariant='distant';v.requestEntry(10);v.update(20);assert.deepEqual(heard,[],'waiting for the model is silent');
 v.requestEntry(30);assert.ok(!v.pendingEntry);v.update(40);assert.deepEqual(heard,[],'a wait given up was never heard');
 item.modelVariant='full';v.requestEntry(100);assert.deepEqual(heard,[{kind:'trn.seat'}],'as the curtain starts to cover');
 item.model.ready=false;v.update(120);assert.equal(v.seatCurtain.style.opacity,'0');
 item.model.ready=true;v.update(140);assert.equal(v.seatCurtain.style.opacity,'1');v.update(400);
 assert.equal(v.active,true);assert.equal(heard.length,1,'a model that wavers under the curtain is still one entry');
 v.presentSeat();v.setCabinView('seat_01',500);v.update(700);v.presentSeat();
 assert.equal(v.camera.viewpoint,'seat_01');assert.equal(heard.length,1,'between seats inside, nothing');
 v.requestExterior(800);v.requestExterior(820);assert.deepEqual(heard,[{kind:'trn.seat'},{variant:'out',kind:'trn.seat'}]);
 v.update(1000);assert.equal(v.active,false);v.presentSeat();v.requestExterior(1100);assert.equal(heard.length,2,'already outside');
});

test('one flight on the map only needs the main replay controls until the pilot takes a seat',()=>{
 const {v,g}=fixture();g.selected=null;
 v.singleUsable=()=>true;v.singleEligible=()=>true;v.prepareCabinModels=noop;
 let shown;v.panel.setDockAvailable=value=>{shown=value;};
 v.update(0);assert.equal(shown,false);
 v.readControls=()=>({entity_id:'u1'});v.update(20);assert.equal(shown,true);
});

test('the visible roof gets the correct preload and reset while preserving the pilot role',()=>{
 const {v,g,profile}=fixture();profile.cockpit_module={version:'kp2a_studio'};
 v.enter();const views=[],labels=[];
 g.prepareCabinView=pose=>views.push(pose);
 v.camera.poseForViewpoint=key=>({key});
 v.camera.setViewpoint=key=>{v.camera.viewpoint='pilot';v.camera.preset=key;return true;};
 v.camera.resetLook=()=>{v.camera.preset='pilot';};
 v.panel.setViewpointLabel=name=>labels.push(name);
 v.panel.setScreenFocus=noop;v.console={root:{},setFocused:noop};
 v.setCabinView('overhead',240);v.presentSeat();
 assert.deepEqual(views,[{key:'overhead'}]);
 assert.deepEqual(labels,['overhead']);
 v.previewSeat('pilot',400);
 assert.equal(views.at(-1).key,'pilot');
 v.resetLook();assert.equal(labels.at(-1),'pilot');
});
