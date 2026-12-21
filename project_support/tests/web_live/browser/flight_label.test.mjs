import test from 'node:test';
import assert from 'node:assert/strict';
import {flightLabelOffset,flightLabelScale,FlightLayer,LABEL_FAR_METRES,VISIBLE_METRES} from '../../../../digital_twin/visualization/web/flight_layer.js';
class V {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});} static fromDegrees(x,y,z){return new V(x,y,z);}}
const C={Cartesian2:V,Cartesian3:V,SceneTransforms:{worldToWindowCoordinates:(_scene,p,out)=>Object.assign(out,{x:400+p.x*100/p.z,y:300-p.y*100/p.z})}};
const scene={camera:{rightWC:new V(1,0,0),upWC:new V(0,1,0),directionWC:new V(0,0,1)}};
test('flight label: fixed screen size stays readable at every distance',()=>{
 const near=flightLabelScale(C,scene,new V(0,0,10));
 const far=flightLabelScale(C,scene,new V(0,0,20));
 assert.equal(near,1);assert.equal(far,1);
 assert.equal(flightLabelScale(C,scene,new V(0,0,1)),1);
 assert.equal(flightLabelScale(C,scene,new V(0,0,100000)),1);
});
test('orthographic map labels keep the same screen size',()=>{
 const ortho={...C,SceneTransforms:{worldToWindowCoordinates:(_s,p,o)=>Object.assign(o,{x:p.x*10,y:p.y*10})}};
 assert.equal(flightLabelScale(ortho,scene,new V(0,0,10)),1);
 assert.equal(flightLabelScale(ortho,scene,new V(0,0,100)),1);
});
test('flight name follows projected model bounds when zoom changes without moving the flight',()=>{
 const model={ready:true,show:true,boundingSphere:{center:new V(0,0,10),radius:2}};
 const far=flightLabelOffset(C,scene,model,new V(0,0,10));
 model.boundingSphere.center.z=5;
 const close=flightLabelOffset(C,scene,model,new V(0,0,5));
 assert.ok(close.y<far.y && far.y<-16);
 assert.equal(close.x,0);
 model.boundingSphere.center.y=2;
 const shifted=flightLabelOffset(C,scene,model,new V(0,0,5));
 assert.ok(shifted.y<close.y,'bounds centre is not assumed to equal the model origin');
});

test('planned UAM names cover the network view and only obey explicit label toggles',()=>{
 assert.equal(LABEL_FAR_METRES,VISIBLE_METRES);assert.equal(LABEL_FAR_METRES,260000);
 const marker={label:{}},layer={C,scene,vehicle:{marker},visible:true,sample:{position:{longitude:0,latitude:0,altitude_m:120000}},model:null,labelScratch:{},labelOffset:new V()};
 FlightLayer.prototype.updateLabelLayout.call(layer);assert.equal(marker.label.scale,1);assert.equal(marker.label.show,true);
 layer.display={labels:false};FlightLayer.prototype.updateLabelLayout.call(layer);assert.equal(marker.label.show,false);
});

test('single-flight status appears below the name and toggles without advancing replay',()=>{
 const marker={label:{}},layer=Object.assign(Object.create(FlightLayer.prototype),{
  C,scene,owned:[marker],vehicle:{marker},visible:true,plan:{vehicle:{id:'UAM1'}},
  sample:{stage:'takeoff',stage_label:'수직 이륙',time_s:10,position:{longitude:0,latitude:0,altitude_m:100}},
  labelScratch:{},labelOffset:new V()});
 layer.setDisplayOptions({labels:true,status:true});
 assert.equal(marker.label.text,'UAM1\n수직 이륙');
 layer.setDisplayOptions({labels:false});assert.equal(marker.label.text,'수직 이륙');assert.equal(marker.label.show,true);
 layer.setDisplayOptions({status:false});assert.equal(marker.label.show,false);
 layer.setDisplayOptions({labels:true});assert.equal(marker.label.text,'UAM1');
 assert.equal(layer.sample.time_s,10);
});

test('reloading the same plan writes its status into the new marker',()=>{
 const layer=Object.assign(Object.create(FlightLayer.prototype),{owned:[],visible:true,entities:{remove(){}},
  plan:{vehicle:{id:'UAM1'}},sample:{stage:'cruise'},vehicle:{marker:{label:{}}}});
 layer.updateLabelText();assert.equal(layer.vehicle.marker.label.text,'UAM1\n순항');
 layer.clear();layer.sample={stage:'cruise'};layer.vehicle={marker:{label:{}}};
 layer.updateLabelText();assert.equal(layer.vehicle.marker.label.text,'UAM1\n순항');
});
test('point fallback remains compact; top edge leaves room for the box',()=>{
 assert.equal(flightLabelOffset(C,scene,null,new V()).y,-16);
 const model={ready:true,show:true,boundingSphere:{center:new V(0,8,3),radius:2}};
 const offset=flightLabelOffset(C,scene,model,new V(0,0,3));
 assert.equal(300+offset.y,30);
});

test('two-line replay label leaves room for both rows at the top viewport edge',()=>{
 const model={ready:true,show:true,boundingSphere:{center:new V(0,8,3),radius:2}};
 const offset=flightLabelOffset(C,scene,model,new V(0,0,3),new V(),{},null,1,2);
 assert.ok(300+offset.y>=48,'name and status must both fit above the bottom anchor');
});
test('flight label camera listener is removed on layer destruction',()=>{
 let removed=0;
 const layer=new FlightLayer({...C,PrimitiveCollection:class {}},{entities:{},scene:{primitives:{add:x=>x,remove(){}},preRender:{addEventListener(){return ()=>removed++;}}}});
 layer.destroy();assert.equal(removed,1);
});
test('label refresh passes scratch position as the result argument, never as an ellipsoid',()=>{
 const scratch=new V(),marker={label:{}};
 const stub={...C,Cartesian3:class extends V {static fromDegrees(lon,lat,h,ellipsoid,result){assert.equal(ellipsoid,undefined);assert.equal(result,scratch);return Object.assign(result,{x:lon,y:lat,z:h});}}};
 const layer={C:stub,scene,vehicle:{marker},visible:true,sample:{position:{longitude:0,latitude:0,altitude_m:10}},model:null,labelScratch:{anchor:scratch},labelOffset:new V()};
 FlightLayer.prototype.updateLabelLayout.call(layer);
 assert.equal(marker.label.pixelOffset.y,-16);
 assert.equal(marker.label.scale,1);
});
test('KP-2 cruise name follows the tail and wing tips even with a large culling sphere',async()=>{
 const view={...scene,canvas:{clientWidth:1920,clientHeight:1080}};
 const cesium={...C,Matrix4:{multiplyByPoint:(m,v,out)=>m(v,out)},
  SceneTransforms:{worldToWindowCoordinates:(_,p,out)=>Object.assign(out,{x:960+p.x*1663/p.z,y:540-p.y*1663/p.z})}};
 for(const asset_id of ['kp2a','kp2a_skid']){
  const model={ready:true,show:true},layer={model,scene:{}},scratch={};
  const rig={size_m:13.2};
  await FlightLayer.prototype.loadLabelExtent.call(layer,{asset_id,flight_visual:rig,...rig},model);
  for(const depth of [38,30,50]){
   const at=new V(0,-1.4,depth);
   model.modelMatrix=(v,out)=>Object.assign(out,{x:v.y,y:v.z+at.y,z:depth+v.x});
   model.boundingSphere={center:new V(0,1.274,depth+.215),radius:8.841};
   const off=flightLabelOffset(cesium,view,model,at,new V(),scratch,layer.labelExtent,1,2);
   const tail=540-(5.35+at.y)*1663/(depth-4);
   const gap=tail-(540-at.y*1663/depth+off.y);
   assert.equal(scratch.obscured,false);
   assert.ok(gap>=10 && gap<30,`${asset_id} at ${depth} m: gap ${gap} px`);
   // Pan to the top edge and back. Never jump to the far side of the aircraft.
   at.y=depth*470/1663;
   flightLabelOffset(cesium,view,model,at,new V(),scratch,layer.labelExtent,1,2);
   assert.equal(scratch.obscured,true);
  }
 }
});

test('the flight name uses the current marker on the final camera pass, including late samples',()=>{
  const instances=[],removed=[],listeners=[];
  class Labels {
    add(style){const label={...style};instances.push(label);return label;}
    remove(label){removed.push(label);}
  }
  class Primitives{add(x){return x;}remove(){}}
  const engine={...C,PrimitiveCollection:Primitives,LabelCollection:Labels,
    Color:{fromCssColorString:css=>({withAlpha:alpha=>({css,alpha})})},
    LabelStyle:{FILL_AND_OUTLINE:1},VerticalOrigin:{BOTTOM:1},HorizontalOrigin:{CENTER:0},
    DistanceDisplayCondition:class {constructor(near,far){Object.assign(this,{near,far});}}};
  const viewer={entities:{add:x=>x,remove(){}},scene:{...scene,primitives:new Primitives(),
    preRender:{addEventListener:cb=>{listeners.push(cb);return ()=>{};}}}};
  const layer=new FlightLayer(engine,viewer,{deferLabelLayout:true});
  layer.show({vehicle:{id:'UAM1'},legs:[]});
  const marker=layer.vehicle.marker;
  assert.equal(instances.length,1);
  const label=instances[0];
  assert.equal(marker.label,undefined,'do not draw an extra name through the entity clock');
  assert.equal(label.id,marker);
  assert.equal(label.disableDepthTestDistance,0);
  layer.loadModel=()=>{};
  layer.moveTo({stage:'climb',position:{longitude:0,latitude:0,altitude_m:20}});
  assert.equal(label.text,'UAM1\n상승');
  assert.deepEqual(label.position,marker.position);
  listeners.forEach(cb=>cb());
  assert.equal(layer.lastLabelY,undefined,'camera follow has not run yet');
  layer.moveTo({stage:'cruise',position:{longitude:2,latitude:0,altitude_m:10}});
  layer.model={ready:true,show:true,boundingSphere:{center:new V(2,0,10),radius:2}};
  layer.updateLabelLayout();
  assert.deepEqual(label.position,new V(2,0,10));
  assert.equal(label.text,'UAM1\n순항');
  assert.ok(label.pixelOffset.y<-16);
  layer.setCockpitLabelsHidden(true);assert.equal(label.show,false);
  // The exterior label must not rasterize a new alphabet or project
  // the silhouette underneath the pilot's screen.
  let reads=0;
  layer.model=null;
  const old=label.text;
  layer.moveTo({stage:'cruise',stage_label:'새 구간',position:{longitude:4,latitude:0,altitude_m:10}});
  layer.model={ready:true,show:true,get boundingSphere(){reads++;return null;}};
  layer.updateLabelLayout();
  assert.equal(reads,0);
  assert.equal(label.text,old);
  assert.deepEqual(marker.position,new V(4,0,10));
  layer.setCockpitLabelsHidden(false);assert.equal(label.show,true);
  assert.equal(label.text,'UAM1\n새 구간');
  assert.deepEqual(label.position,marker.position);
  layer.setDisplayOptions({labels:false,status:false});assert.equal(label.show,false);
  layer.setDisplayOptions({labels:true,status:true});assert.equal(label.show,true);
  layer.setVisible(false);assert.equal(label.show,false);
  layer.setVisible(true);assert.equal(label.show,true);
  layer.clear();assert.deepEqual(removed,[label]);
  layer.show({vehicle:{id:'UAM2'},legs:[]});layer.destroy();
  assert.deepEqual(removed,instances);
});

test('a tracked KP-2 name resists subpixel reversals but follows pans on the first frame',()=>{
  class World extends V {
    static subtract(a,b,out){return Object.assign(out,{x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});}
    static dot(a,b){return a.x*b.x+a.y*b.y+a.z*b.z;}
  }
  const at=new V(0,0,10),label={},camera={...scene.camera,positionWC:new V(),
    frustum:{getPixelDimensions:(w,h,d,ratio,out)=>Object.assign(out,{x:d/100,y:d/100})}};
  const layer=Object.assign(Object.create(FlightLayer.prototype),{
    C:{...C,Cartesian3:World,SceneMode:{SCENE3D:3},Matrix4:{multiplyByPoint:(_,p,out)=>Object.assign(out,p)}},
    scene:{mode:3,camera,canvas:{clientWidth:800,clientHeight:600}},markerPosition:at,
    sample:{position:{}},visible:true,flightName:{label},labelScratch:{},labelOffset:new V(),
    labelExtent:{centre:at,profile:[at]},model:{ready:true,show:true,modelMatrix:{},boundingSphere:{center:at,radius:1}}});
  function frame(pixels){
    at.x=pixels/10;at.y=-at.x;
    layer.updateLabelLayout();
    const eye=label.eyeOffset??new V();
    return [400+pixels+label.pixelOffset.x+eye.x*10,300+pixels+label.pixelOffset.y-eye.y*10].map(Math.round);
  }
  for(const x of [0.41,0.52,0.46,0.57])assert.deepEqual(frame(x),[400,288]);
  assert.deepEqual(frame(39.15),[439,327]);
  layer.scene.mode=2;frame(0.2);
  assert.equal(label.eyeOffset.x,0);assert.equal(label.eyeOffset.y,0);
});

test('metadata extent is applied only to the model that requested it',async()=>{
 const saved=globalThis.fetch;
 try {
  const model={},extent={length:6,width:8,height:3};
  globalThis.fetch=async()=>({ok:true,json:async()=>({display:{extent_m:extent}})});
  const layer={model,scene:{requestRender(){}}};
  await FlightLayer.prototype.loadLabelExtent.call(layer,{metadata_uri:'/asset.json'},model);
  assert.deepEqual(layer.labelExtent,extent);
  layer.labelExtent=null;layer.model={};
  await FlightLayer.prototype.loadLabelExtent.call(layer,{metadata_uri:'/asset.json'},model);
  assert.equal(layer.labelExtent,null);
 } finally {globalThis.fetch=saved;}
});

test('a label near the top or side avoids the silhouette or yields when no position fits',()=>{
 const screen={...scene,canvas:{clientWidth:800,clientHeight:600}};
 const at=new V(0,25,10),model={ready:true,show:true,boundingSphere:{center:at,radius:2}};
 const scratch={labelWidth:130};
 const off=flightLabelOffset(C,screen,model,at,new V(),scratch,null,1,2);
 assert.ok(50+off.y>150,'a label clamped inside the nose should be moved below it');
 assert.equal(scratch.obscured,false);
 at.x=38;at.y=0;
 const next=flightLabelOffset(C,screen,model,at,new V(),scratch,null,1,2);
 assert.ok(780+next.x+65<=800);
 model.boundingSphere.radius=9;
 flightLabelOffset(C,screen,model,at,new V(),scratch,null,1,2);
 assert.equal(scratch.obscured,true);
 model.show=false;
 flightLabelOffset(C,screen,model,at,new V(),scratch);
 assert.equal(scratch.obscured,false,'no stale suppression when the model leaves');
});
