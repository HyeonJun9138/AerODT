import test from 'node:test';
import assert from 'node:assert/strict';
import {DETAIL_SHARE,GEOMETRY_REACH,GroundHeight,NAME_REACH,SHAPE_FROM_METRES,cameraGroundHeight,geometryReachShare,nameReachShare,
  reachAlpha,reachFor} from '../../../visualization/web/overlay_reach.js';
import {InfrastructureLabelFade} from '../../../visualization/web/infrastructure_label_fade.js';
import {POINT_REACH,RouteGeometryFade} from '../../../visualization/web/route_geometry_fade.js';
import {CORRIDOR_FADE_BEGINS,corridorAppearance,corridorFadeBegin,setCorridorReach} from '../../../visualization/web/corridor_appearance.js';
import {FILL_ALPHA,LABEL_FAR_METRES,LINE_ALPHA,LINE_WIDTH,LINK_LABEL_FAR_METRES,RouteLayer,VISIBLE_METRES} from '../../../visualization/web/route_layer.js';

const near=(actual,expected,tolerance=1e-9)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} is not within ${tolerance} of ${expected}`);
// A camera `height` metres over flat ground at sea level, in the 3D scene.
const C={SceneMode:{SCENE3D:3,SCENE2D:2},NearFarScalar:class{constructor(near,nearValue,far,farValue){Object.assign(this,{near,nearValue,far,farValue});}},
  Cartesian3:{distance:(a,b)=>Math.abs(a.x-b.x)},Color:{clone:colour=>({...colour})}};
const viewerAt=(height,{x=0,mode=3,ground=0}={})=>({clock:{currentTime:0},scene:{mode,globe:{tilesLoaded:true,getHeight:()=>ground}},
  camera:{positionWC:{x},positionCartographic:{longitude:2.2,latitude:.65,height}}});

test('a mark keeps all of its designed distance from above and a share of it from low down',()=>{
  near(nameReachShare(0),NAME_REACH.base/NAME_REACH.full);
  assert.equal(nameReachShare(1e6),1);assert.equal(geometryReachShare(1e6),1);
  assert.equal(nameReachShare(Infinity),1,'nothing to shorten on the flat map');
  assert.equal(nameReachShare(NaN),1,'an unknown height shortens nothing');
  assert.equal(nameReachShare(-50),nameReachShare(0),'a camera under the ground is a camera on it');
  let last=0;
  for(const height of [0,100,300,1000,3000,10000,50000]){const share=nameReachShare(height);assert.ok(share>=last);last=share;}
  // The order names leave in is the order they were designed to: link names, waypoint names, the lines.
  for(const height of [0,300,1500,8000,40000]){
    assert.ok(reachFor(LINK_LABEL_FAR_METRES,height)<reachFor(LABEL_FAR_METRES,height));
    assert.ok(reachFor(LABEL_FAR_METRES,height)<reachFor(VISIBLE_METRES,height));
  }
  near(reachFor(LABEL_FAR_METRES,300),NAME_REACH.base+NAME_REACH.perMetre*300,1e-6);
  near(reachFor(VISIBLE_METRES,300),GEOMETRY_REACH.base+GEOMETRY_REACH.perMetre*300,1e-6);
  assert.equal(reachFor(VISIBLE_METRES,20000),VISIBLE_METRES,'the whole network is drawn from where it is looked at whole');
  assert.equal(reachFor(Infinity,300),Infinity);
  assert.ok(VISIBLE_METRES>SHAPE_FROM_METRES&&LABEL_FAR_METRES<SHAPE_FROM_METRES,'lines are shape, names are reading');
});

test('what is out of reach is eased out over the last part of the way, not cut at a line',()=>{
  assert.equal(reachAlpha(0,1000),1);assert.equal(reachAlpha(700,1000),1);assert.equal(reachAlpha(1000,1000),0);assert.equal(reachAlpha(2000,1000),0);
  near(reachAlpha(850,1000),.5);
  assert.ok(reachAlpha(800,1000)>reachAlpha(900,1000));
  assert.equal(reachAlpha(5e7,Infinity),1);
  near(reachAlpha(750,1000,.5),.5);
});

test('the camera height is measured over the ground it stands on, and asked once per place',()=>{
  assert.equal(cameraGroundHeight(C,viewerAt(500,{ground:120})),380);
  assert.equal(cameraGroundHeight(C,viewerAt(50,{ground:120})),0);
  assert.equal(cameraGroundHeight(C,viewerAt(500,{mode:2})),Infinity,'the flat map has no "along the ground"');
  assert.equal(cameraGroundHeight(C,{scene:{mode:3},camera:{}}),Infinity);
  assert.equal(cameraGroundHeight(C,{scene:{mode:3,globe:{getHeight(){throw new Error('tile not ready');}}},camera:{positionCartographic:{height:300}}}),300);
  let asked=0;
  const viewer=viewerAt(500);viewer.scene.globe.getHeight=()=>{asked++;return 100;};
  const ground=new GroundHeight(C);
  assert.equal(ground.read(viewer),400);assert.equal(ground.read(viewer),400);assert.equal(asked,1,'a still camera asks once');
  viewer.camera.positionCartographic.height=900;assert.equal(ground.read(viewer),800);assert.equal(asked,2);
  viewer.scene.globe.tilesLoaded=false;ground.read(viewer);assert.equal(asked,3,'and again when the terrain under it changes');
});

test('names that ask for it are read from nearer as the camera comes down; the rest keep their distance',()=>{
  const fade=new InfrastructureLabelFade(C);
  const routeName={aerodtReach:true,position:{x:0},label:{distanceDisplayCondition:{near:0,far:LABEL_FAR_METRES}}};
  const portName={position:{x:0},label:{distanceDisplayCondition:{near:0,far:LABEL_FAR_METRES}}};
  const strength=entity=>entity.label.translucencyByDistance.nearValue;
  // 300 m up, 12 km away: inside the designed 25 km, far outside what can be read along the ground.
  const low=viewerAt(300,{x:12000});
  fade.update([routeName,portName],low,0);fade.update([routeName,portName],low,2000);
  assert.equal(strength(routeName),0);assert.equal(strength(portName),1,'a vertiport name did not ask to be shortened');
  // The same distance from 4 km up is a readable name again.
  const high=viewerAt(4000,{x:12000});
  fade.update([routeName],high,3000);fade.update([routeName],high,5000);
  assert.equal(strength(routeName),1);
  // Near the camera it is drawn from any height.
  const close=viewerAt(300,{x:1500});
  fade.update([routeName],close,6000);fade.update([routeName],close,8000);
  assert.equal(strength(routeName),1);
  assert.deepEqual(routeName.label.distanceDisplayCondition,{near:0,far:LABEL_FAR_METRES},'the designed limit itself is never rewritten');
});

test('lines and waypoints are drawn from nearer low down; a waypoint goes before its line',()=>{
  const fade=new RouteGeometryFade(C),colour=()=>({red:1,green:1,blue:1,alpha:1});
  const point={color:colour(),outlineColor:colour()},material={color:colour()};
  const layer={visible:true,owned:[{position:{x:0},point},{polyline:{positions:[{x:0},{x:-9000},{x:-30000}],material}}]};
  const reach=reachFor(VISIBLE_METRES,300);
  // Half way out everything is whole.
  const half=viewerAt(300,{x:reach*.4});
  fade.update(layer,half,0);fade.update(layer,half,2000);
  assert.equal(point.color.alpha,1);assert.equal(material.color.alpha,1);
  // Past the waypoint's share of the reach the ring is gone and the line is still there.
  const beyond=viewerAt(300,{x:reach*(POINT_REACH+.1)});
  fade.update(layer,beyond,3000);fade.update(layer,beyond,5000);
  assert.equal(point.color.alpha,0);assert.ok(material.color.alpha>0);
  // A line is as near as its nearest end.
  const far=viewerAt(300,{x:reach*1.2});
  fade.update(layer,far,6000);
  assert.equal(material.color.alpha,0);
  const behind=viewerAt(300,{x:-30000-reach*.3});
  fade.update(layer,behind,7000);fade.update(layer,behind,9000);
  assert.equal(material.color.alpha,1,'the far end of the line is beside the camera');
  // From where the network is looked at whole, the designed distance stands.
  const overview=viewerAt(200000,{x:200000});
  fade.update(layer,overview,10000);fade.update(layer,overview,12000);
  assert.equal(point.color.alpha,0,'a waypoint still leaves before its line');assert.equal(material.color.alpha,1);
});

test('a corridor is not dimmed whole: the layer is told a reach and fades along its own length',()=>{
  const fade=new RouteGeometryFade(C),attributes={color:new Uint8Array([100,200,255,80])},told=[],details=[];
  const layer={visible:true,owned:[],primitive:{ready:true,getGeometryInstanceAttributes:()=>attributes},fadeMeshes:[{id:'link:a',position:{x:0}}],
    setCorridorReach:reach=>told.push(reach),setLabelDetail:(detail,distanceTo)=>details.push([detail,distanceTo({x:1000})])};
  const low=viewerAt(300,{x:40000});
  fade.update(layer,low,0);fade.update(layer,low,2000);
  assert.equal(attributes.color[3],80,'40 km away and still whole: its shader thins it, not this');
  near(told.at(-1),reachFor(VISIBLE_METRES,300),1e-6);
  near(details.at(-1)[0],reachFor(NAME_REACH.full,300)*DETAIL_SHARE,1e-6);
  assert.equal(details.at(-1)[1],39000,'the layer is given the way distance is measured here');
  const flat=viewerAt(8000,{x:0,mode:2});
  fade.update(layer,flat,3000);
  assert.equal(details.at(-1)[1],8000,'on the flat map distance is the camera height');
  assert.equal(told.at(-1),VISIBLE_METRES);
});

test('the corridor fill is the plain one wherever the engine cannot run the fading shader',()=>{
  const plain=class{constructor(options){Object.assign(this,options);this.plain=true;}};
  const bare={PerInstanceColorAppearance:plain};
  assert.equal(corridorAppearance(bare).plain,true);
  assert.deepEqual({flat:corridorAppearance(bare).flat,translucent:corridorAppearance(bare).translucent,closed:corridorAppearance(bare).closed},{flat:true,translucent:true,closed:false});
  const made=[];
  const full={PerInstanceColorAppearance:plain,_shadersPerInstanceFlatColorAppearanceVS:'in vec4 color;',
    Material:class{constructor(options){this.options=options;this.uniforms={...options.fabric.uniforms};made.push(this);}},
    Appearance:Object.assign(class{constructor(options){Object.assign(this,options);}},{getDefaultRenderState:(translucent,closed)=>({translucent,closed})})};
  const appearance=corridorAppearance(full,{reach:14000,begin:.5});
  assert.equal(appearance.plain,undefined);assert.equal(appearance.translucent,true);assert.equal(appearance.closed,false);
  assert.deepEqual(appearance.renderState,{translucent:true,closed:false});
  assert.match(appearance.vertexShaderSource,/in vec4 color;/,'each corridor still takes its colour from its own attribute');
  assert.match(appearance.vertexShaderSource,/in float edge;[\s\S]*v_edge=edge;/,'and says how far across itself each vertex is');
  assert.match(appearance.fragmentShaderSource,/1\.0\/gl_FragCoord\.w/);assert.match(appearance.fragmentShaderSource,/v_color/);
  assert.match(appearance.fragmentShaderSource,/fwidth\(v_edge\)/,'the edge line is measured in pixels, so it is as fine far away as near');
  assert.deepEqual(appearance.material.uniforms,{reach:14000,begin:.5,dress:1});
  assert.equal(made[0].options.translucent,true);
  // A reach is written when it has moved enough to see.
  assert.equal(setCorridorReach(appearance,14050,.5),false);assert.equal(appearance.material.uniforms.reach,14000);
  assert.equal(setCorridorReach(appearance,16000,.52),true);assert.deepEqual(appearance.material.uniforms,{reach:16000,begin:.52,dress:1});
  // Where the network turns into light (route_light.js) the corridors go as far as that has come.
  assert.equal(setCorridorReach(appearance,16000,.52,.4),true);assert.equal(appearance.material.uniforms.dress,.4);
  assert.equal(setCorridorReach(corridorAppearance(bare),16000,.5),false,'a plain fill has nowhere to put one');
  assert.equal(setCorridorReach(appearance,NaN,.5),false);
  full.Material=class{constructor(){throw new Error('shader source refused');}};
  assert.equal(corridorAppearance(full).plain,true);
  assert.deepEqual([corridorFadeBegin(0),corridorFadeBegin(1),corridorFadeBegin(9)],[CORRIDOR_FADE_BEGINS[0],CORRIDOR_FADE_BEGINS[1],CORRIDOR_FADE_BEGINS[1]]);
});

test('the network is drawn as lines to follow and air to see through',()=>{
  assert.equal(LINE_ALPHA,1,'a solid line is in the frame depth, where the haze can find it');
  assert.ok(LINE_WIDTH<3.5&&LINE_WIDTH>=2);
  assert.ok(FILL_ALPHA<.3,'a corridor tints what is behind it; it does not cover it');
});

test('a waypoint says its altitude only from near enough to want it',()=>{
  const layer=new RouteLayer({},{entities:{add:entity=>entity,remove(){}},scene:{}});
  const marker=(text,x)=>({entity:{label:{text}},css:'#fff',position:{x},texts:{full:text,brief:text.split('\n')[0]},detailed:true});
  layer.markers=new Map([['a',marker('진입\n1,000 ft · 305 m AGL',500)],['b',marker('합류\n1,500 ft · 457 m AGL',5000)],
    ['fato',{entity:{label:{text:'F1 이착륙 B/J'}},css:'#fff'}]]);
  const from=eye=>position=>Math.abs(position.x-eye);
  assert.equal(layer.setLabelDetail(2000,from(0)),true);
  assert.equal(layer.markers.get('a').entity.label.text,'진입\n1,000 ft · 305 m AGL');
  assert.equal(layer.markers.get('b').entity.label.text,'합류','too far to want its altitude');
  assert.equal(layer.markers.get('fato').entity.label.text,'F1 이착륙 B/J','what has one line keeps it');
  assert.equal(layer.setLabelDetail(2000,from(0)),false,'nothing is rewritten while nothing crosses the line');
  // A camera hovering at the line does not flicker a name: it has to cross by a margin.
  assert.equal(layer.setLabelDetail(4800,from(0)),false);
  assert.equal(layer.setLabelDetail(5800,from(0)),true);
  assert.equal(layer.markers.get('b').entity.label.text,'합류\n1,500 ft · 457 m AGL');
  assert.equal(layer.setLabelDetail(4800,from(0)),false,'and once written it stays until clearly out again');
  // The one that is selected is always read in full.
  layer.selected='b';
  assert.equal(layer.setLabelDetail(100,from(0)),true);
  assert.equal(layer.markers.get('b').entity.label.text,'합류\n1,500 ft · 457 m AGL');assert.equal(layer.markers.get('a').entity.label.text,'진입');
  assert.equal(layer.setLabelDetail(Infinity,from(0)),true,'on the flat map every altitude is written');
  assert.equal(layer.markers.get('a').entity.label.text,'진입\n1,000 ft · 305 m AGL');
});

test('the layer keeps the corridor reach for the corridors it draws later',()=>{
  const layer=new RouteLayer({},{entities:{add:entity=>entity,remove(){}},scene:{}});
  const uniforms={reach:260000,begin:.85};
  layer.primitive={appearance:{material:{uniforms}}};
  assert.equal(layer.setCorridorReach(14400),true);
  assert.equal(uniforms.reach,14400);assert.ok(uniforms.begin>=CORRIDOR_FADE_BEGINS[0]&&uniforms.begin<.55,'low down a corridor starts thinning half way out');
  assert.deepEqual(layer.corridorReach,{reach:14400,begin:uniforms.begin});
  assert.equal(layer.setCorridorReach(14400),false);
  assert.equal(layer.setCorridorReach(260000),true);assert.equal(uniforms.begin,CORRIDOR_FADE_BEGINS[1],'seen whole it fades like the rest of the network');
  assert.equal(layer.setCorridorReach(NaN),false);assert.equal(layer.setCorridorReach(0),false);
  layer.primitive=null;assert.equal(layer.setCorridorReach(20000),false);assert.equal(layer.corridorReach.reach,20000);
});
