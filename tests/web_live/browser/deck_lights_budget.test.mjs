import test from 'node:test';
import assert from 'node:assert/strict';
import {lookParameters} from '../../../visualization/web/scene_look.js';
import {DeckLights,LIGHT_FAR_METRES,LIGHT_ALPHA_STEPS} from '../../../visualization/web/deck_lights.js';

class Points {items=[];add(item){this.items.push(item);return item;}remove(item){this.items=this.items.filter(i=>i!==item);}}
const color=(css,alpha=1)=>({css,alpha,withAlpha(a){return color(css,a);}});
const C={PointPrimitiveCollection:Points,Color:{fromCssColorString:css=>color(css)},
 NearFarScalar:class{constructor(...a){this.a=a;}},DistanceDisplayCondition:class{constructor(near,far){Object.assign(this,{near,far});}}};
const layout={lighting:{fato_perimeter:{colour:'green',spacing_m:5,minimum:8},taxiway_centreline:{colour:'green',spacing_m:12},
 taxiway_edge:{colour:'blue',spacing_m:18},beacon:{colour:'white',period_s:2,flash_s:.35,center_m:[0,26]}},
 fatos:[{id:'F1',center_m:[-18,15],radius_m:9}],edges:[{id:'E1',width_m:8.4,points_m:[[-10,-15],[-10,30]]}]};
function lit(cameraAt){
 const scene={primitives:{add:p=>p,remove(){}},camera:{positionWC:cameraAt}};
 const lights=new DeckLights(C,scene);
 // One world position per lamp, all standing near the origin of a deck at x=0.
 lights.set('vp',layout,Array.from({length:64},(_,i)=>({x:i,y:0,z:0})));
 return lights;
}

test('a deck too far away to show a lamp is not recoloured at all',()=>{
 const lights=lit({x:LIGHT_FAR_METRES*3,y:0,z:0});
 const colours=lights.points.items.map(p=>p.color);
 assert.equal(lights.tick(.7),false,'nothing on screen changed');
 assert.deepEqual(lights.points.items.map(p=>p.color),colours,'no lamp was touched');
});

test('a deck the camera can see breathes, in steps, and only the lamps whose step moved are written',()=>{
 const lights=lit({x:0,y:0,z:500});
 assert.equal(lights.tick(.7),true);
 const first=lights.points.items.map(p=>p.color);
 assert.equal(lights.tick(.7+1e-4),false,'a tenth of a millisecond later no step has moved');
 assert.deepEqual(lights.points.items.map(p=>p.color),first,'the same colour objects: nothing allocated for nothing');
 assert.equal(lights.tick(.7+1.2),true);
 const later=lights.points.items.map(p=>p.color.alpha);
 assert.ok(later.some((a,i)=>a!==first[i].alpha),'the field is alive');
 assert.ok(later.every(a=>Math.abs(a*LIGHT_ALPHA_STEPS-Math.round(a*LIGHT_ALPHA_STEPS))<1e-9),'brightness is quantised so the eye sees a breath and the GPU sees a few uploads');
 assert.ok(LIGHT_ALPHA_STEPS>=16,'fine enough that the steps do not read as flicker');
});

test('a camera the scene does not know about is treated as near, so a stub scene still lights up',()=>{
 const lights=new DeckLights(C,{primitives:{add:p=>p,remove(){}}});
 lights.set('vp',layout,[{x:0,y:0,z:0},{x:1,y:0,z:0}]);
 assert.equal(lights.tick(.3),true);
});

const air=(weather='rain',time='noon')=>lookParameters({style:'realistic',time,weather});
function approach(distance) {
 const lamps=lit({x:0,y:0,z:distance});
 lamps.scene.camera.positionCartographic={height:320};
 lamps.scene.camera.frustum={fovy:2*Math.atan(540/1320)};
 lamps.scene.drawingBufferHeight=1080;
 return lamps;
}

test('rain and angular size keep the 2.37 km deck from becoming a solid strip of lamps',()=>{
 const field=approach(2367),light=field.points.items[0];
 field.tick(.7,air('clear'));
 const clear=light.color.alpha,wide=light.pixelSize;
 field.tick(.7,air());
 assert.ok(wide<2&&wide>0,'individual inset lights shrink before they overlap');
 assert.ok(light.color.alpha>0&&light.color.alpha<clear*.5,'rain absorbs light on the way to the camera');
 const rain=light.color.alpha;
 field.tick(.7,air('fog'));
 assert.ok(light.color.alpha<rain,'the same lamps recede further in fog');
 field.tick(.7,air('clear','night'));
 assert.ok(light.color.alpha>clear,'lamps stand out more at night');
 field.scene.camera.frustum.fovy=.26;
 field.tick(.7,air());
 assert.ok(light.pixelSize>wide&&light.pixelSize<5.5,'optical zoom resolves the individual fixtures');
 assert.equal(light.disableDepthTestDistance,0);
});

test('at approach distance the deck, the beacon and the classic display retain their calibration',()=>{
 const field=approach(2367),reference=approach(150);
 const values=lights=>lights.points.items.map(p=>[p.pixelSize,p.color.alpha,p.show]);
 reference.tick(.1);
 field.tick(.1,air());
 assert.notDeepEqual(values(field),values(reference));
 field.scene.camera.positionWC.z=150;
 field.tick(.1,air('rain','night'));
 assert.deepEqual(values(field),values(reference));
 field.scene.camera.positionWC.z=2367;
 field.tick(.1,air('rain'));
 field.tick(.1);
 assert.deepEqual(values(field),values(reference));
 field.setEnabled(false);
 assert.equal(field.tick(.2,air()),false);
 assert.ok(field.points.items.every(p=>!p.show));
});

test('an unresolved field settles while its site beacon still flashes',()=>{
 const field=approach(3300),wx=air('clear','night');
 const beacon=field.points.items.at(-1);
 field.tick(.62,wx);
 const old=field.points.items.map(p=>p.color);
 assert.equal(field.tick(1.29,wx),false);
 assert.ok(field.points.items.every((p,i)=>p.color===old[i]));
 assert.equal(field.tick(2.1,wx),true);
 assert.ok(beacon.color.alpha>old.at(-1).alpha*5);
 assert.ok(field.points.items.slice(0,-1).every((p,i)=>p.color===old[i]));
 field.scene.camera.positionWC.z=500;
 assert.equal(field.tick(2.1,wx),true);
 assert.equal(field.tick(2.8,wx),true);
});

test('a forecast change works without a camera move and updates only the visible light fields',()=>{
 const field=approach(4200);
 field.tick(1,air('clear'));
 const point=field.points.items[0],litValue=point.color.alpha;
 const eye=field.scene.camera.positionWC;
 eye.z=17500;
 assert.equal(field.tick(1,air('fog')),false);
 assert.equal(point.color.alpha,litValue);
 eye.z=4200;
 assert.equal(field.tick(1,air('fog')),true);
 assert.ok(point.color.alpha<litValue);
 assert.equal(field.tick(1,air('clear')),true);
 assert.equal(point.color.alpha,litValue);
});

test('a late deck and a field made visible again have the right lens on their first frame',()=>{
 const field=approach(2367),airborne=air(),origin=field.scene.camera.positionWC;
 field.tick(.7,airborne);
 const fixture=field.points.items[0],dark=fixture.color.alpha,small=fixture.pixelSize;
 field.set('late',layout,[{x:0,y:0,z:0}]);
 const late=field.points.items.at(-1);
 assert.equal(late.pixelSize,small);
 assert.equal(late.color.alpha,dark);
 field.setVisible(false);
 origin.z=70;
 field.tick(.7,airborne);
 field.setVisible(true);
 assert.equal(late.pixelSize,5.5,'no dim first frame after returning to the pad');
 assert.ok(late.color.alpha>dark);
 field.setEnabled(false);
 origin.z=2367;
 field.tick(.7,airborne);
 field.setEnabled(true);
 assert.equal(late.pixelSize,small);
 assert.equal(late.color.alpha,dark);
});

test('night fill covers ordinary and distant UAM models without double grading KP-2 or changing the cockpit',async()=>{
 const {updateAirframeLights}=await import('../../../visualization/web/airframe_lighting.js');
 const model=()=>({show:true,ready:true,imageBasedLighting:{imageBasedLightingFactor:{x:2.6,y:1.2}}});
 const simple=model(),lod=model(),full=model(),pilot=model(),single=model();
 full.customShader={uniforms:{u_kp2Sky:{}}};lod.customShader={uniforms:{u_rotorExposure:{}}};
 const globe={C:{Cartesian2:class{constructor(x,y){Object.assign(this,{x,y});}}},viewer:{camera:{}},is2D:()=>false,
  flightLayer:{model:single},cockpit:{active:true,single:true,model:pilot},sceneAtmosphere:{active:true,parameters:air('clear','night')},
  entityScene:{residentModels:new Set([simple,lod,full,pilot].map(model=>({entity:{kind:'uam'},model})))}};
 const fill=m=>m.imageBasedLighting.imageBasedLightingFactor.x;
 updateAirframeLights(globe,null,0);
 assert.ok(fill(simple)<1&&fill(simple)>.4);assert.equal(fill(single),fill(simple));assert.equal(fill(lod),fill(simple));
 assert.equal(fill(full),2.6);assert.equal(fill(pilot),2.6);
 const original=lod.imageBasedLighting.imageBasedLightingFactor;
 updateAirframeLights(globe,null,2);assert.equal(lod.imageBasedLighting.imageBasedLightingFactor,original);
 globe.sceneAtmosphere.active=false;updateAirframeLights(globe,null,4);
 assert.equal(fill(simple),2.6);assert.equal(fill(lod),2.6);
});
test('apron illumination uses local geometry, darkness and the same switch as inset lamps',async()=>{
 const {ApronLighting}=await import('../../../visualization/web/deck_lights.js');
 const engine={Cartesian4:class{},Cartesian3:class{}},pass=new ApronLighting(engine,{context:{defaultTexture:'unlit'}});
 const field={matrix:[1,0,0,0,0,1,0,0,0,0,1,0,6300000,20,30,1],layout:{},radius:100};
 const lamps={enabled:true,visible:true,byId:new Map([['VP',[]]])};lamps.byId.get('VP').field=field;
 let built=0,removed=0;
 pass.build=()=>{built++;return {destroy(){removed++;}}};
 const pos={x:6300000.125,y:28,z:60};
 pass.update(lamps,pos,1);assert.equal(built,0);
 pass.update(lamps,pos,0);pass.update(lamps,pos,0);
 assert.equal(built,1);assert.equal(pass.eye.x,.125);assert.equal(pass.eye.y,8);assert.equal(pass.eye.z,30);assert.equal(pass.eye.w,1);
 lamps.enabled=false;pass.update(lamps,pos,0);assert.equal(pass.eye.w,0);
 lamps.enabled=true;pos.z=4000;pass.update(lamps,pos,0);assert.equal(pass.eye.w,0);
 pass.clear();assert.equal(removed,1);assert.equal(pass.uniforms.u_apronMap(),'unlit');
});

test('two neighbouring aprons keep their own map and continuously trade brightness at the midpoint',async()=>{
 const {ApronLighting}=await import('../../../visualization/web/deck_lights.js');
 const pass=new ApronLighting({Cartesian4:class{},Cartesian3:class{}},{context:{}});
 const field=x=>({field:{matrix:[1,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1],radius:100}});
 const lamps={enabled:true,visible:true,byId:new Map([['A',field(-1150)],['B',field(1150)]])};
 let uploads=0;
 pass.build=()=>{uploads++;return {copyFrom(){uploads++;},destroy(){}}};
 pass.upload=()=>{uploads++;};
 // One picture a frame: the second deck's light begins with the next one.
 pass.update(lamps,{x:-310,y:0,z:120},0);
 assert.equal(uploads,1);assert.equal(pass.slots.filter(s=>s.eye.w>0).length,1);
 let previous;
 for(let x=-310;x<=310;x+=10){
   pass.update(lamps,{x,y:0,z:120},0);
   const weights=pass.slots.map(s=>s.eye.w);
   assert.ok(weights.every(w=>w>.1&&w<=1));
   if(previous)assert.ok(weights.every((w,i)=>Math.abs(w-previous[i])<.024));
   previous=weights;
 }
 assert.equal(uploads,2);
 lamps.byId.delete('A');pass.update(lamps,{x:0,y:0,z:100},0);
 assert.equal(pass.slots.filter(s=>s.eye.w>0).length,1);
 pass.update(lamps,{x:0,y:0,z:100},1);
 assert.ok(pass.slots.every(s=>s.eye.w===0));
});
test('the picture of a deck is painted before its light is due, a little in a frame, and kept',async()=>{
 const {ApronLighting}=await import('../../../visualization/web/deck_lights.js');
 let painted=0,clock=0;
 const ctx=new Proxy({},{get:(_,name)=>name==='createRadialGradient'?()=>{painted++;clock+=.1;return {addColorStop(){}};}:()=>{},set:()=>true});
 const before={document:globalThis.document,now:performance.now};
 globalThis.document={createElement:()=>({getContext:()=>ctx})};performance.now=()=>clock;
 try{
   const pass=new ApronLighting({Cartesian4:class{},Cartesian3:class{}},{context:{}}),sent=[];
   pass.build=field=>{sent.push(pass.picture(field));return {destroy(){}};};
   pass.upload=field=>{sent.push(pass.picture(field));};
   const long={...layout,edges:[{id:'E1',width_m:8.4,points_m:[[-10,-900],[-10,900]]}]};
   const field=x=>({matrix:[1,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1],radius:100,layout:long,outline:[[-50,-50],[50,-50],[50,50]]});
   const near=field(0),far=field(9000),third=field(18000);
   const lamps={enabled:true,visible:true,byId:new Map([near,far,third].map((f,i)=>[i,{field:f}]))};
   const at=x=>pass.update(lamps,{x,y:0,z:100},0);
   at(4000);assert.equal(painted,0,'nothing is within reach');
   at(3000);
   const share=painted;
   assert.ok(share>0&&share<=32,`a small part of the picture in one frame: ${share} lamps`);
   for(let i=0;i<40;i++)at(3000-i);
   const whole=painted;
   assert.ok(whole>2*share,'the rest in the frames after');
   assert.equal(sent.length,0,'no light yet, nothing for the GPU');
   at(2000);
   assert.equal(painted,whole,'painted already when its light begins');
   assert.equal(sent.length,1);assert.ok(pass.slots.some(s=>s.eye.w>0));
   // A jump to a deck nobody painted ahead: lit in that very frame, as ever.
   at(9100);
   assert.equal(sent.length,2);assert.equal(painted,2*whole);assert.ok(pass.slots.some(s=>s.field===far&&s.eye.w>0));
   at(18100);at(100);
   assert.equal(painted,3*whole,'back at the first deck its picture is still there');
   assert.equal(sent.length,4);assert.equal(sent[3],sent[0]);
   pass.clear();assert.equal(pass.pictures.size,0);
 }finally{globalThis.document=before.document;performance.now=before.now;}
});

test('a deck whose picture cannot be painted ahead is left alone until its light is due',async()=>{
 const {ApronLighting}=await import('../../../visualization/web/deck_lights.js');
 const pass=new ApronLighting({Cartesian4:class{},Cartesian3:class{}},{context:{}});
 const field={matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],radius:100,layout:{}};
 const lamps={enabled:true,visible:true,byId:new Map([['A',{field}]])};
 for(let i=0;i<3;i++)pass.update(lamps,{x:2500,y:0,z:0},0);
 assert.equal(pass.pictures.get(field).steps,null,'tried once, not in every frame');
 assert.equal(pass.pictures.get(field).canvas,null);
});

test('stepping the lamps keeps the buffers of all decks, and their colours have a buffer of their own',()=>{
 const STATIC=35044,STREAM=35040;
 class Lamps extends Points {_buffersUsage=Array(9).fill(STATIC);_vaf={};_pointPrimitivesToUpdateIndex=3;get length(){return this.items.length;}
   computeNewBuffersUsage(){return true;}}
 const engine={...C,VERSION:'1.143.0',PointPrimitiveCollection:Lamps,PointPrimitive:{COLOR_INDEX:2},WebGLConstants:{STREAM_DRAW:STREAM}};
 const scene={primitives:{add:p=>p,remove(){}}},{points}=new DeckLights(engine,scene);
 assert.equal(points.computeNewBuffersUsage(),false,'also for the few lamps of a single deck');
 assert.deepEqual(points._buffersUsage.map(u=>u===STREAM),[false,false,true,false,false,false,false,false,false]);
 assert.equal(new DeckLights({...engine,VERSION:'next'},scene).points.computeNewBuffersUsage(),true,'an engine nobody has read keeps its own way');
});

test('the distant lights of every site overlap the detailed apron and fade with range and visibility',async()=>{
 const {approachGlow}=await import('../../../visualization/web/deck_lights.js');
 const at=(d,w='clear',time='night')=>approachGlow(d,air(w,time),320,60);
 assert.equal(at(200),0);assert.equal(at(7200,'clear','noon'),0);
 assert.ok(at(1200)>.2&&at(3500)>.6&&at(6800)>.4&&at(10700)>.12);
 assert.ok(at(6300,'fog')<.01&&at(6100,'rain')<.08&&at(17000)===0);
 for(let d=250;d<16500;d+=25)assert.ok(Math.abs(at(d)-at(d+25))<.045);
});

// Found live 2026-12-17 (runs/20261217-night-rain-deck): on a wet night the far deck wore a pale mirror of its
// railing and masts, taken from the picture and begun at a fixed distance from the eye, so it travelled over the
// deck with the camera. A lamp now shines on wet paving from where the lamp stands.
test('the pass is told where a deck\'s floodlight heads stand, as many as its list holds',async()=>{
 const {ApronLighting,APRON_MASTS,APRON_LIGHT_GLSL,mastHeads}=await import('../../../visualization/web/deck_lights.js');
 // A deck 200 m by 100 m with a screen along its north edge: a mast every fourteenth post and at the end.
 const outline=[[-100,-50],[100,-50],[100,50],[-100,50]];
 const layout={barrier:{runs_m:[[[-90,50],[90,50]]],post_pitch_m:3},fatos:[]};
 const heads=mastHeads({layout,outline});
 assert.deepEqual(heads.slice(0,2),[[-90,49.55],[-48,49.55]],'the lamp bar hangs just inside the mast');
 assert.equal(heads.length,6);
 assert.deepEqual(mastHeads({layout:{},radius:100}),[],'a deck with no outline has none, and nothing is thrown');
 const pass=new ApronLighting({Cartesian4:class{},Cartesian3:class{}},{context:{}});
 assert.equal(pass.uniforms.u_apronMasts().length,2*APRON_MASTS);
 assert.match(APRON_LIGHT_GLSL,new RegExp(`uniform vec4 u_apronMasts\\[${2*APRON_MASTS}\\];`));
 pass.listMasts(1,{layout,outline});
 const second=pass.masts.slice(APRON_MASTS);
 assert.deepEqual(second.slice(0,6).map(m=>[m.x,m.y,m.z,m.w]).at(1),[-48,49.55,9,1]);
 assert.equal(second.filter(m=>m.w).length,6);assert.equal(pass.masts.slice(0,APRON_MASTS).filter(m=>m.w).length,0,'the other slot is untouched');
 // More masts than the list holds: every second one is kept, spread along the whole screen.
 const long={barrier:{runs_m:[[[-900,50],[900,50]]],post_pitch_m:3},fatos:[]};
 pass.listMasts(0,{layout:long,outline:[[-1000,-50],[1000,-50],[1000,50],[-1000,50]]});
 const first=pass.masts.slice(0,APRON_MASTS).filter(m=>m.w);
 assert.equal(first.length,22);assert.equal(first[1].x-first[0].x,84);assert.ok(first.at(-1).x>800);
 pass.clear();
 assert.equal(pass.masts.filter(m=>m.w).length,0);
});

test('a lamp is mirrored in a wet deck where the lamp stands, drawn out along the look, from no picture',async()=>{
 const {APRON_LIGHT_GLSL}=await import('../../../visualization/web/deck_lights.js');
 const sheen=APRON_LIGHT_GLSL.slice(APRON_LIGHT_GLSL.indexOf('vec3 apronSheen'),APRON_LIGHT_GLSL.indexOf('vec3 apronLighting'));
 assert.doesNotMatch(APRON_LIGHT_GLSL,/colorTexture|depthTexture|czm_viewRotation/,'worked from the lamps, not from what the picture holds');
 assert.match(APRON_LIGHT_GLSL,/if\(wet>0\.&&floorLight>0\.\)lit\+=floorLight\*apronSheen\(p,wet,observer,axis,slot\);/);
 assert.match(sheen,/float edge=pow\(1\.-drop\/sqrt\(span\*span\+drop\*drop\),3\.\);/,'the deck film\'s own law');
 assert.match(sheen,/float width=\.95\*span\/\(along\+span\)\+\.02\*span\+\.03;/);
 assert.match(sheen,/float stretch=log\(max\(drop\*along,\.001\)\/\(span\*max\(lamp\.z-p\.z,\.5\)\)\);/);
 assert.match(sheen,/if\(along<=0\.\)continue;/,'a lamp behind the look leaves nothing');
 assert.match(sheen,/vec2 tail=look\*\(\.7\+3\.3\*edge\);/,'an inset fitting leaves a tail towards the eye');
 // The same sums by hand: an eye 2.2 m up, a 9 m lamp 60 m off. Its image is brightest where a flat mirror
 // would put it, on the line from under the eye to under the lamp, and is longer than it is wide.
 const glare=(s,side=0,eye=2.2,lamp=9,range=60)=>{
   const span=Math.hypot(s,side),look=[s/span,side/span],to=[range-s,-side];
   const along=to[0]*look[0]+to[1]*look[1];
   if(along<=0)return 0;
   const across=to[0]*look[1]-to[1]*look[0],width=.95*span/(along+span)+.02*span+.03;
   const stretch=Math.log(Math.max(eye*along,.001)/(span*lamp));
   const a=across*across/(width*width);
   return (.72*Math.exp(-a)+.28*Math.exp(-a*.11))*Math.exp(-.9*stretch*stretch);
 };
 const mirror=60*2.2/(2.2+9);
 let best=0;for(let s=2;s<58;s+=.05)if(glare(s)>glare(best||2))best=s;
 assert.ok(Math.abs(best-mirror)<.1,`brightest at ${best} m, a mirror puts it at ${mirror} m`);
 assert.ok(glare(mirror)>.99&&glare(mirror/2)>.3&&glare(mirror*2)>.3,'drawn out along the look');
 assert.ok(glare(mirror,1.5)<.2*glare(mirror),'and hardly across it');
 assert.equal(glare(70),0);
 // Higher up the image moves towards the lamp's foot, as a mirror's does.
 const high=60*30/(30+9);let top=0;for(let s=2;s<58;s+=.05)if(glare(s,0,30)>glare(top||2,0,30))top=s;
 assert.ok(Math.abs(top-high)<.1);
});

test('a second eye on the same scene sees the lit decks from its own place, and no deck is chosen or uploaded for it',async()=>{
 // The cockpit's camera view draws the map's scene once more from a lens (shared_view_camera.js). Drawn with the
 // operator's eye still bound, every pool of light lay off its lamp by the distance between the two eyes.
 const {ApronLighting}=await import('../../../visualization/web/deck_lights.js');
 const pass=new ApronLighting({Cartesian4:class{},Cartesian3:class{}},{context:{}});
 const field={matrix:[1,0,0,0,0,1,0,0,0,0,1,0,6300000,20,30,1],layout:{},radius:100};
 const lamps={enabled:true,visible:true,byId:new Map([['VP',Object.assign([],{field})]])};
 let uploads=0;pass.build=()=>{uploads++;return {destroy(){}};};pass.upload=()=>{uploads++;};
 const seat={x:6300000.125,y:28,z:60},lens={x:6300003.125,y:26,z:61};
 const eye=()=>[pass.eye.x,pass.eye.y,pass.eye.z,pass.eye.w];
 pass.bind(lens,0);assert.equal(pass.eye.w,0,'nothing was lit yet');
 pass.update(lamps,seat,0);
 assert.deepEqual(eye(),[.125,8,30,1]);assert.equal(uploads,1);
 pass.bind(lens,0);
 assert.deepEqual(eye(),[3.125,6,31,1]);
 assert.equal(uploads,1,'nothing is uploaded for the second eye');
 pass.bind(seat,0);
 assert.deepEqual(eye(),[.125,8,30,1],'and the first eye is put back');
 pass.bind({x:6300000,y:20,z:30+4000},0);
 assert.equal(pass.eye.w,0,'an eye too far off for the deck\'s light gets none of it');
 pass.bind(lens,1);assert.equal(pass.eye.w,0,'none by day');
 pass.update(lamps,seat,1);pass.bind(lens,0);
 assert.equal(pass.eye.w,0,'and none when the last update lit nothing');
 pass.bind(null,0);
});
