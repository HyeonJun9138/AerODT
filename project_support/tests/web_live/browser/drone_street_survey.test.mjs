import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {CampusStreetSurvey, paintFootprint, photoChecksum, sharpenPaint}
  from '../../../../digital_twin/visualization/web/campus_street_survey.js';
import {facadeUv,wallLighting} from '../../../../digital_twin/visualization/web/surveyed_facade.js';

test('a recessed wall takes UVs from its own elevation including the atlas seam', () => {
  const lower={xy:[[1,2],[5,2],[5,6]],uv:[[.1,.2],[.4,.2],[.4,.8]]};
  const upper={xy:[[1,2],[5,6],[1,6]],uv:[[.6,.1],[.9,.5],[.6,.5]]};
  const near=(actual,expected)=>assert.ok(actual.every((value,i)=>Math.abs(value-expected[i])<1e-6));
  near(facadeUv([4,3],[lower,upper]),[.325,.35]);
  near(facadeUv([2,5],[lower,upper]),[.675,.4]);
  near(facadeUv([.9,6.1],[upper]),[.6,.5]);
  assert.equal(facadeUv([0,0],[{...lower,xy:[[0,0],[0,1],[0,2]]}]),null);
});

test('a foliage occluder or blown highlight cannot colour an entire surveyed elevation',()=>{
  const wall=[{xy:[[0,0],[10,0],[10,10]],uv:[[0,0],[1,0],[1,1]]},
    {xy:[[0,0],[10,10],[0,10]],uv:[[0,0],[1,1],[0,1]]}];
  const pixels=new Uint8Array(32*32*4).fill(154);
  const original=wallLighting(wall,pixels,32,32)(4,7);
  for(let i=0;i<32*32;i+=3)pixels.set(i%2?[25,120,26,255]:[255,255,255,255],4*i);
  const filtered=wallLighting(wall,pixels,32,32)(4,7);
  assert.deepEqual(filtered,original);
  assert.equal(wallLighting(wall,new Uint8Array(32*32*4),32,32),null);
});

const rgba = (w, h, level) => new Uint8ClampedArray(w*h*4).fill(level);
const sample = (image, x, y) => image[4*(256*y+x)];

test('the embedded campus facade photograph can use the legacy JPEG technique or the converted WebP material', async () => {
  const hook=registerHooks({resolve(id,context,next) {
    if(id==='three')return {url:'data:text/javascript,export {}',shortCircuit:true};
    return next(id,context);
  }});
  try {
    const {buildingPhoto}=await import('../../../../digital_twin/visualization/web/campus_photo_tiles.js');
    const jpeg={bufferView:4,mimeType:'image/jpeg'},webp={bufferView:8,mimeType:'image/webp'};
    const doc={images:[jpeg,webp],textures:[{source:0},{extensions:{EXT_texture_webp:{source:1}}}]};
    assert.equal(buildingPhoto(doc,{extensions:{KHR_techniques_webgl:{technique:0,values:{u_diffuse:{index:0,texCoord:0}}}}}),jpeg);
    assert.equal(buildingPhoto(doc,{pbrMetallicRoughness:{baseColorTexture:{index:1}}}),webp);
    assert.equal(buildingPhoto(doc,{extensions:{KHR_techniques_webgl:{values:{u_diffuse:[.8,.7,.6,1]}}}}),undefined);
  } finally {hook.deregister();}
});

async function withStreetView(run){
  const root=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const three=new URL('build/three.module.js',root);
  const hook=registerHooks({resolve(id,context,next){
    if(id==='three')return next(three.href,context);
    if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),root).href,context);
    return next(id,context);
  }});
  try{
    const {DroneStreetScene}=await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    await run(await import(three.href),DroneStreetScene);
  }finally{hook.deregister();}
}

test('vehicles in the service scene use shaded windows with the original texture and light colours',async()=>{
  await withStreetView(async(T,Scene)=>{
    const glass=new T.MeshPhysicalMaterial({transmission:1,map:new T.Texture()});
    glass.name='PaletteMaterial002';
    const lamp=new T.MeshPhysicalMaterial({transmission:1,color:0xb42020});
    lamp.name='lens_red';
    const body=new T.Group();
    for(const material of [glass,lamp])body.add(new T.Mesh(new T.BoxGeometry(),material));
    const map=glass.map,red=lamp.color.getHex();
    let painted;
    const loaded=new Promise(resolve=>{painted=resolve;});
    const view=Object.assign(Object.create(Scene.prototype),{
      assets:new Map(),items:new Map(),loader:{loadAsync:async()=>({scene:body,animations:[]})},draw:painted,
    });
    view.loadSymbol(12);await loaded;
    const materials=view.assets.get(12).parts.map(p=>p.source.material);
    const window=materials.find(m=>m.name===glass.name),light=materials.find(m=>m.name===lamp.name);
    assert.equal(window.transmission,0);
    assert.equal(window.map,map);assert.equal(window.transparent,false);
    assert.ok(window.color.r<window.color.b);
    assert.equal(light.color.getHex(),red);assert.equal(light.transmission,0);
  });
});

test('the flight view stays behind travel through north, preserves inspection and returns to north-up plan',async()=>{
  await withStreetView((T,Scene)=>{
    const orbitCamera=new T.PerspectiveCamera(46,16/9,.18,1400),topCamera=new T.OrthographicCamera(-43,43,25,-25,.1,1400);
    const controls={target:new T.Vector3(),update(){this.object.lookAt(this.target);this.object.updateMatrixWorld();}};
    const view=Object.assign(Object.create(Scene.prototype),{mode:'',controls,camera:orbitCamera,orbitCamera,topCamera,
      layer:new T.Group(),pad:new T.Group(),draw(){}});
    view.setMode('orbit');
    const pose=(time,course,north=0)=>{
      const angle=course*Math.PI/180;
      view.pad.position.set(0,.13,-north);
      view.followAircraft({time_s:time,north_m:north,east_m:0,height_m:7,heading_deg:210,
        forecast_motion:{north:4*Math.cos(angle),east:4*Math.sin(angle)}});
    };
    const relative=()=>view.camera.position.clone().sub(controls.target);
    pose(10,359);
    const aircraft=new T.Vector3(0,7,0).project(view.camera),ahead=new T.Vector3(0,0,-26).project(view.camera);
    assert.ok(aircraft.y<-.08&&aircraft.y>-.7,'aircraft visible in the bottom half');
    assert.ok(ahead.y>aircraft.y+.40&&Math.abs(ahead.x)<.4,'road ahead visible');
    const start=relative();pose(10.1,1);
    assert.ok(relative().angleTo(start)<Math.PI/180,'short turn across compass north');
    const bearing=view.flightBearing;pose(10.2,120);
    assert.ok(view.flightBearing> bearing&&view.flightBearing-bearing<=5.4*Math.PI/180+.00001);
    const held=relative();pose(10.2,220);assert.ok(relative().distanceTo(held)<1e-9,'paused');
    view.cameraTouched=true;
    const manual=new T.Vector3(14,18,-16),pan=new T.Vector3(3,0,6);
    controls.target.add(pan);view.camera.position.copy(controls.target).add(manual);
    const manualTarget=controls.target.clone();pose(10.4,130,2);
    assert.ok(relative().distanceTo(manual)<1e-9);
    assert.ok(controls.target.distanceTo(manualTarget.add(new T.Vector3(0,0,-2)))<1e-9);
    view.setMode('top');assert.equal(view.camera,topCamera);
    const center=view.follow.clone().project(view.camera);
    const north=view.follow.clone().add(new T.Vector3(0,0,-3)).project(view.camera);
    assert.ok(north.y>center.y&&Math.abs(north.x-center.x)<1e-8);
    pose(10.6,170,4);view.setMode('orbit');
    assert.ok(relative().distanceTo(manual)<1e-9);
    view.recenter();assert.equal(view.cameraTouched,false);
    assert.ok(controls.target.distanceTo(view.follow.clone().add(view.lead))<1e-8);
    assert.ok(Math.abs(relative().length()-manual.length())<1e-8);
  });
});

test('during a missing exposure the drone can yaw independently of a curved ground track and mapped poles stay planted',async()=>{
  await withStreetView((T,Scene)=>{
    const view=Object.assign(Object.create(Scene.prototype),{items:new Map(),vehiclePresentation:new Map(),
      position(){},objects(){},draw(){}});
    const track={id:'lamp',label:8,world:[2,3,-4],siteNE:[109,204],kinematic:true,velocity:[0,0,0]};
    const node=new T.Group();node.position.set(4,.1,-9);
    view.items.set(track.id,{node,track,materials:[],alpha:1});
    const pose={north_m:0,east_m:0,height_m:7,heading_deg:359,heading_rate_dps:30,
      forecast_motion:{north:3,east:0,up:0,turn:-.4}};
    const frame={time_s:1,pose,anchor:[100,200],tracks:[track],byKey:new Map([[track.id,track]])};
    view.present(frame,frame,0,1.2);
    assert.ok(Math.abs((view.presentedPose.heading_deg+360)%360-5)<1e-8,'independent IMU yaw');
    assert.deepEqual(node.position.toArray(),[4,.1,-9]);
    const recorded={...frame,pose:{...pose,heading_deg:27,heading_rate_dps:undefined}};
    view.present(recorded,recorded,0,1.25);
    assert.equal(view.presentedPose.heading_deg,27,'a legacy recording without measured yaw holds its last heading');
  });
});

test('the real waterfront map has separate road, sidewalk, parking access and photographed crossing paint',async()=>{
  await withStreetView((T,Scene)=>{
    const read=path=>JSON.parse(readFileSync(new URL('../../../../'+path,import.meta.url)));
    const site=read('data/simulation/drone/konkuk_campus.json');
    const photo=read('digital_twin/model_library/visual_assets/environment/urban_photography/campus_street_survey.json');
    const view=Object.assign(Object.create(Scene.prototype),{theme:'light',scene:new T.Scene(),walls:{setMap(){}}});
    view.setMap(site,null,photo);view.map.updateWorldMatrix(true,true);
    const hit=(kind,n,e)=>{
      const m=view.map.children.find(mesh=>mesh.userData.surface===kind);
      return Boolean(m&&new T.Raycaster(new T.Vector3(e,2,-n),new T.Vector3(0,-1,0)).intersectObject(m,false).length);
    };
    assert.ok(hit('road',-38.82,-389.54));
    assert.ok(hit('walk',-35.56,-393.9));assert.equal(hit('road',-35.56,-393.9),false);
    assert.ok(hit('walk',-43.08,-383.86));assert.equal(hit('road',-43.08,-383.86),false);
    assert.ok(hit('parking',84.19,-333.29));
    assert.equal(hit('parking',-46.2,-379.69),false);
    const [ox,oy]=photo.origin_px;
    const lat=site.origin.latitude*Math.PI/180,lon=site.origin.longitude*Math.PI/180,s=photo.tile_size*2**photo.zoom;
    const f=1-.00669437999014*Math.sin(lat)**2;
    for(const id of ['crossing_586_2394','crossing_166_2657','crossing_126_2671','crossing_368_2884','crossing_319_3123']){
      const {bars}=photo.crosswalks.find(c=>c.id===id),[cx,cy]=bars[Math.floor(bars.length/2)];
      const n=(Math.atan(Math.sinh(Math.PI*(1-2*(cy+oy)/s)))-lat)*6378137*(1-.00669437999014)/f**1.5;
      const e=(((cx+ox)/s*2-1)*Math.PI-lon)*6378137*Math.cos(lat)/Math.sqrt(f);
      assert.ok(hit('mark',n,e),id+' surveyed stripe');
      assert.ok(hit('road',n,e)||hit('parking',n,e),id+' paved approach');
    }
    const cover=view.map.userData.landCover;
    assert.equal(cover.image.width,73);assert.equal(cover.image.height,79);
    assert.ok(cover.generateMipmaps);
    const lawn=view.map.children.find(o=>o.userData.surface==='lawn');
    assert.equal(lawn.material.map,cover);
    assert.ok(lawn.geometry.getAttribute('uv'));
    const road=view.map.children.find(o=>o.userData.surface==='road'),walk=view.map.children.find(o=>o.userData.surface==='walk');
    assert.ok(road.material.map?.generateMipmaps);assert.equal(road.material.map,walk.material.map);
    cover.dispose();road.material.map.dispose();
    view.map.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  });
});

test('the three-second path starts at aircraft height and climbs through a turn',async()=>{
  await withStreetView(async T=>{
    const {FlightRibbon}=await import('../../../../digital_twin/visualization/web/drone_flight_ribbon.js');
    const {forecastVelocity,flightDisplacement}=await import('../../../../digital_twin/visualization/web/drone_inertial_navigation.js');
    const path=new FlightRibbon(),origin=new T.Vector3(5,8,-2);
    const motion=forecastVelocity(forecastVelocity(null,0,[5,0,-1]),.2,[5,1,-2]);
    path.show(motion,origin);assert.ok(path.visible&&motion.turn>0);
    const strip=path.strip,last=strip.count-2,[dx,dy,dz]=flightDisplacement(motion,3);
    assert.ok(Math.abs((strip.getX(last)+strip.getX(last+1))/2-dx)<1e-5);
    assert.ok(Math.abs((strip.getZ(last)+strip.getZ(last+1))/2-dz)<1e-5);
    assert.deepEqual(path.position.toArray(),origin.toArray());
    for(let i=0;i<strip.count;i+=2){
      assert.ok(Math.abs(strip.getY(i)-dy*i/last)<1e-5);
      assert.equal(strip.getY(i),strip.getY(i+1));
    }
    // It thins to its end: the body drawn inside the strip (drone_flight_ribbon.js `girth`).
    assert.ok(path.girth.getX(last)<path.girth.getX(0)*.65);assert.ok(path.surface.material.depthTest);
    const surface=path.surface,material=surface.material,day=path.uniforms.stroke.value.getHex();
    path.setTheme('dark');assert.notEqual(day,path.uniforms.stroke.value.getHex());
    assert.equal(path.surface,surface);assert.equal(path.surface.material,material);
    path.show(forecastVelocity(null,1,[0,0,-3]),origin);assert.equal(path.visible,false);
    path.dispose();
  });
});

test('a descending flight ribbon ends above the ground rather than continuing through it',async()=>{
  await withStreetView(async T=>{
    const {FlightRibbon}=await import('../../../../digital_twin/visualization/web/drone_flight_ribbon.js');
    const {forecastVelocity}=await import('../../../../digital_twin/visualization/web/drone_inertial_navigation.js');
    const path=new FlightRibbon(),origin=new T.Vector3(2,3,4);
    path.show(forecastVelocity(null,0,[5,0,2]),origin);
    assert.ok(path.visible);
    const far=path.strip.count-1,altitude=origin.y+path.strip.getY(far);
    assert.ok(altitude>0&&altitude<.25);
    assert.ok(path.strip.getZ(far)>-8,'the part below the surface should not be drawn');
    path.dispose();
  });
});

test('the desktop and compact maps bake the shadow atlas once and recolour their terrain in place',async()=>{
  await withStreetView((T,Scene)=>{
    const site=JSON.parse(readFileSync(new URL('../../../../data/simulation/drone/konkuk_campus.json',import.meta.url)));
    for(const [compact,dimensions] of [[false,[949,1024]],[true,[593,640]]]){
      const ctx={beginPath(){},moveTo(){},lineTo(){},closePath(){},fill(){},drawImage(){}};
      const canvases=[],doc={defaultView:{matchMedia:()=>({matches:compact})},createElement(){
        const c={getContext:()=>ctx};canvases.push(c);return c;
      }};
      const scene=new T.Scene();scene.background=new T.Color();scene.fog=new T.Fog(0,1,2);
      const view=Object.assign(Object.create(Scene.prototype),{theme:'light',canvas:{ownerDocument:doc},scene,
        walls:{setMap(){}},fillLight:{},ground:{material:new T.MeshBasicMaterial()},pad:{material:new T.MeshBasicMaterial()},
        marks:[],plumb:{material:new T.MeshBasicMaterial()},
        contacts:{material:{uniforms:{intensity:{}}}},draw(){}});
      view.setMap(site);const map=view.map,cover=map.userData.landCover,shadow=map.userData.buildingShade;
      assert.equal(canvases.length,2);assert.deepEqual([shadow.map.image.width,shadow.map.image.height],dimensions);
      const light=cover.image.data.slice(),dayOpacity=shadow.opacity;
      view.setTheme('dark');assert.ok(shadow.opacity<dayOpacity);
      assert.equal(map.userData.landCover,cover);assert.ok(cover.image.data.some((v,i)=>Math.abs(v-light[i])>20));
      view.setMap(site);view.setTheme('light');assert.equal(view.map,map);assert.equal(canvases.length,2);
      assert.deepEqual(cover.image.data,light);
      cover.dispose();shadow.map.dispose();map.traverse(o=>{o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose();});
      view.ground.material.dispose();view.pad.material.dispose();view.plumb.material.dispose();
    }
  });
});

test('cast shadows follow the model height and fixed world lighting through yaw and reuse buffers',async()=>{
  await withStreetView(async T=>{
    const {StreetContactShadows}=await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const layer=new T.Group(),shadows=new StreetContactShadows(layer,'light');
    const node=new T.Group(),axis=new T.Group(),ego=new T.Group();
    node.position.set(8,.11,-4);axis.scale.set(2,1.6,4.7);ego.visible=false;
    const item={node,axis,track:{label:2},alpha:.70},items=new Map([[8,item]]);
    shadows.update(items,new Map(),ego);
    const mesh=shadows.mesh,geometry=mesh.geometry,shade=geometry.getAttribute('projectedShade');
    assert.equal(mesh.count,1);assert.equal(layer.children.length,1);
    const center=new T.Vector3().setFromMatrixPosition(new T.Matrix4().fromArray(mesh.instanceMatrix.array));
    assert.ok(center.x<8&&center.z<-4);
    const east=shade.getX(0),south=shade.getY(0);assert.ok(east<0&&south<0);
    assert.equal(shade.getW(0),0);
    const alpha=shade.getZ(0);
    node.rotation.y=Math.PI/2;item.alpha=.35;
    shadows.update(items,new Map(),ego);
    assert.equal(shadows.mesh,mesh);assert.equal(mesh.geometry,geometry);
    assert.ok(Math.abs(shade.getX(0)+south)<1e-6&&Math.abs(shade.getY(0)-east)<1e-6);
    assert.ok(Math.abs(shade.getZ(0)-alpha/2)<1e-6);
    const turned=new T.Vector3().setFromMatrixPosition(new T.Matrix4().fromArray(mesh.instanceMatrix.array));
    assert.ok(turned.distanceTo(center)<1e-6);
    item.node.visible=false;shadows.update(items,new Map(),ego);assert.equal(mesh.visible,false);
    const bird={node:new T.Group(),model:new T.Group(),track:{label:3},alpha:1};
    const assets=new Map([[3,{size:new T.Vector3(.32,.14,.20)}]]);
    items.set(9,bird);bird.node.position.y=.5;shadows.update(items,assets,ego);
    assert.equal(shade.getW(0),2);
    const low=shade.getZ(0),nearBlur=shadows.footprint.getZ(0);
    bird.node.position.y=7;shadows.update(items,assets,ego);
    assert.ok(shade.getZ(0)<low*.2);assert.ok(shadows.footprint.getZ(0)>nearBlur);
    bird.node.position.y=38;shadows.update(items,assets,ego);assert.equal(mesh.count,0);
    bird.node.position.y=.1;bird.track.label=1;assets.set(1,{size:new T.Vector3(.43,1.7,.38)});
    shadows.update(items,assets,ego);assert.equal(shade.getW(0),1);
    shadows.dispose();
  });
});

test('a rotated photograph repair crosses a tile seam without repainting the rest of the tile', () => {
  const survey = new CampusStreetSurvey({zoom:19, crc32:{}, origin_px:[0,0], groups:[{
    id:'bay',kind:'parked',heading_deg:90,footprint_px:[16,7],donor_px:[512,70],centres:[[256,160,'silver']],
  }]});
  const group=survey.groups[0], point=group.points[0];
  const sources=new Map([['1/0',rgba(256,256,92)],['2/0',rgba(256,256,126)]]);
  const left=rgba(256,256,7), right=rgba(256,256,7);
  paintFootprint(left,0,0,point,group,sources);
  paintFootprint(right,1,0,point,group,sources);
  assert.equal(sample(left,255,160),92);
  assert.equal(sample(right,0,160),126);
  assert.equal(sample(right,11,160),7);
  assert.equal(sample(left,253,164),7);
  assert.ok(sample(left,248,160)>7 && sample(left,248,160)<92);
  assert.equal(left[4*(160*256+255)+3],7);
});

test('survey activates only matching source photographs and keeps stable separate parked instances', async () => {
  const path='../../../../digital_twin/model_library/visual_assets/environment/urban_photography/campus_street_survey.json';
  const survey=new CampusStreetSurvey(JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8')));
  const parked=survey.groups.filter(g=>g.kind==='parked').flatMap(g=>g.points);
  assert.equal(parked.length,106);
  assert.equal(new Set(parked.map(p=>p.key)).size,106);
  assert.equal(parked.filter(p=>p.key.startsWith('forecourt_')).length,28);
  for(const {donorTiles,points} of survey.groups){
    for(const key of donorTiles)assert.match(survey.signatures[key],/^[0-9a-f]{8}$/);
    for(const p of points)assert.ok(survey.byTile.has(p.centreTile));
  }
  assert.equal(photoChecksum(new TextEncoder().encode('123456789')),'cbf43926');
  const [x,y]=parked[0].centreTile.split('/').map(Number), bitmap={};
  const result=await survey.repair(new Blob(['new acquisition']),bitmap,{x,y,z:19});
  assert.equal(result.image,bitmap);
  assert.deepEqual(result.parked,[]);
});

test('surveyed paint edges sharpen across adjacent tiles and preserve the bar centre and unmarked road', () => {
  const size=1024, left=rgba(size,size,120), right=rgba(size,size,120);
  const bar={x:256,y:31,halfLength:5,halfWidth:1.5,cos:1,sin:0,contrast:[100,90,80]};
  sharpenPaint(left,size,0,0,bar);sharpenPaint(right,size,1,0,bar);
  const value=(tile,x,y,c=0)=>tile[(y*size+x)*4+c];
  for(let row=102;row<146;row++)assert.equal(value(left,1023,row),value(right,0,row));
  assert.equal(value(right,0,124),120);
  assert.ok(value(right,0,128)>120);
  assert.ok(value(right,0,130)<120);
  assert.equal(value(right,0,136),120);
  assert.equal(value(right,0,128,3),120);
  const definition=JSON.parse(readFileSync(new URL('../../../../digital_twin/model_library/visual_assets/environment/urban_photography/campus_street_survey.json',import.meta.url)));
  const survey=new CampusStreetSurvey(definition);
  assert.equal(definition.crosswalks.flatMap(c=>c.bars).length,145);
  for(const key of survey.paintByTile.keys())assert.match(survey.signatures[key],/^[0-9a-f]{8}$/);
});

test('forecourt stone is tied to the registered photographs and the two planter outlines', async () => {
  const path='../../../../digital_twin/model_library/visual_assets/environment/urban_photography/campus_street_survey.json';
  const definition=JSON.parse(readFileSync(new URL(path,import.meta.url)));
  const survey=new CampusStreetSurvey(definition);
  assert.equal(survey.stone.loops.length,2);
  assert.equal(survey.stone.curbs.length,2);
  for(const key of survey.stone.tiles)assert.match(survey.signatures[key],/^[0-9a-f]{8}$/);
  const [x,y]=[...survey.stone.tiles][0].split('/').map(Number);
  const blob=new Blob(['a different aerial exposure']),bitmap={};
  assert.equal((await survey.repair(blob,bitmap,{x,y,z:19})).stone,undefined);
  const registered=new CampusStreetSurvey({...definition,groups:[],crosswalks:[],
    crc32:{[x+'/'+y]:photoChecksum(new Uint8Array(await blob.arrayBuffer()))}});
  assert.equal((await registered.repair(blob,bitmap,{x,y,z:18})).stone,undefined);
  const repaired=await registered.repair(blob,bitmap,{x,y,z:19});
  assert.equal(repaired.stone,registered.stone);
  assert.equal(repaired.image,bitmap);
});

test('curb top, bevel, wall and photographic UVs meet on the boundary between two tiles', () => {
  const loop=[[240,90],[272,90],[272,130],[240,130]];
  const survey=new CampusStreetSurvey({zoom:19,crc32:{},origin_px:[0,0],groups:[],forecourt_stone:{
    anchor_px:[240,90],axis_east_south:[1,0],sample_pixels_per_m:144,paving_loops_px:[loop],
    curbs:[{loop_px:loop,width_m:.24,height_m:.14}]}});
  const seams=[];
  for(const x of [0,1]){
    const row={x,y:0,b:{n:0,s:-64,w:x*64,e:(x+1)*64}};
    const {positions,uv}=survey.stone.curbGeometry(row,-.03);
    assert.equal(positions.length/3,uv.length/2);
    assert.ok(positions.length>0);
    const boundary=new Set(),zs=[];
    for(let i=0;i<positions.length/3;i++){
      const [east,h,south]=positions.slice(3*i,3*i+3);
      assert.ok(east>=row.b.w && east<=row.b.e);
      if(east===64){
        boundary.add([h,south,...uv.slice(2*i,2*i+2)].map(v=>v.toFixed(5)).join('/'));
        if(south<25)zs.push(south);
      }
    }
    assert.ok(Math.abs(Math.max(...zs)-Math.min(...zs)-.24)<1e-8);
    assert.deepEqual([...new Set(positions.filter((v,i)=>i%3===1).map(v=>v.toFixed(3)))].sort(),['-0.030','0.088','0.110']);
    seams.push([...boundary].sort());
  }
  assert.ok(seams[0].length>=12);
  assert.deepEqual(seams[0],seams[1]);
});

test('observations extend a fixed wall along its length and keep nearby parallel walls separate',async()=>{
  const three=new URL('../../../environment/visual_assets/node_modules/three/build/three.module.js',import.meta.url);
  const hook=registerHooks({resolve(id,context,next){
    if(id==='three')return next(three.href,context);
    return next(id,context);
  }});
  try{
    const T=await import(three.href);
    const {StreetWallSurfaces,wallDisplayThickness}=await import('../../../../digital_twin/visualization/web/street_wall_surfaces.js');
    const layer=new StreetWallSurfaces(new T.Group()),pose={east_m:1,north_m:4,height_m:4,time_s:2};
    layer.setMap(new T.Group(),[{id:'annex',height_m:5,footprint:[[0,18],[0,23],[5,23],[5,18]]}]);
    layer.face({start:[0,0,2],end:[8,0,2],height:6,source:'wall_ground'},pose);
    const wall=layer.surfaces[0],annex=layer.mapped('annex',2);
    const reading={start:[3,0,2.1],end:[12,0,2.1],height:6,source:'monocular_depth'};
    layer.face(reading,pose);
    assert.equal(layer.layer.visible,false);assert.equal(layer.registeredLayer.visible,false);
    assert.equal(layer.visibleCount,0);assert.ok(!wall.mesh&&!annex.mesh);
    assert.ok(layer.occludes(pose,[1,1,8],null));
    assert.ok(layer.occludes({...pose,east_m:20,north_m:-5},[20,1,-7],[0,0]));
    layer.show(true);
    assert.equal(layer.surfaces.length,1);assert.deepEqual(wall.mesh.position.toArray(),[6,3,2]);
    assert.deepEqual(wall.mesh.scale.toArray(),[12,6,wallDisplayThickness]);assert.equal(layer.visibleCount,2);
    layer.face({...reading,start:[1,0,6],end:[8,0,6]},pose);
    assert.equal(layer.surfaces.length,2);assert.ok(!layer.surfaces[1].confirmed);
    assert.deepEqual(wall.end,[12,0,2]);
    layer.face({...reading,end:[15,0,2.1],terrainStereo:true},pose);
    assert.deepEqual(wall.end,[12,0,2]);
    layer.face({start:[0,0,10],end:[8,0,10],height:4,source:'wall_parallax',terrainStereo:true},pose);
    assert.equal(layer.visibleCount,3);layer.clearStereo();assert.equal(layer.visibleCount,2);
    layer.show(false);assert.ok(!wall.mesh&&!annex.mesh);assert.equal(layer.visibleCount,0);
    layer.observe([],{...pose,time_s:10});
    assert.equal(layer.surfaces.length,1);assert.ok(layer.occludes({...pose,time_s:10},[1,1,8],null));
    layer.show(true);assert.equal(layer.visibleCount,2);
    layer.show(false);layer.observe([],{...pose,time_s:49});layer.show(true);
    assert.equal(layer.visibleCount,0);assert.ok(!layer.occludes({...pose,time_s:49},[1,1,8],[0,0]));
    layer.dispose();
  }finally{hook.deregister();}
});

test('flown by hand the map looks where the nose points, and the aircraft is drawn where its reports have it',async()=>{
  await withStreetView((T,Scene)=>{
    const orbitCamera=new T.PerspectiveCamera(46,16/9,.18,1400),topCamera=new T.OrthographicCamera(-43,43,25,-25,.1,1400);
    const controls={target:new T.Vector3(),update(){this.object.lookAt(this.target);this.object.updateMatrixWorld();}};
    const view=Object.assign(Object.create(Scene.prototype),{mode:'',controls,camera:orbitCamera,orbitCamera,topCamera,
      layer:new T.Group(),pad:new T.Group(),draw(){}});
    view.setMode('orbit');
    const rad=Math.PI/180;
    const pose=(time,heading,north,east)=>view.followAircraft({time_s:time,north_m:0,east_m:0,height_m:7,heading_deg:heading,
      forecast_motion:{north,east}});
    // Following a course the view turns to the way the aircraft goes: sliding east with its nose north, it looks east.
    pose(10,0,0,0);
    for(let i=1;i<=40;i++)pose(10+i*.05,0,0,4);
    assert.ok(Math.abs(view.flightBearing-90*rad)<12*rad,'the course is followed');
    // By hand it looks where the nose points, whichever way the aircraft slides,
    view.followHeading=true;
    for(let i=41;i<=60;i++)pose(10+i*.05,0,0,4);
    assert.ok(Math.abs(view.flightBearing)<3*rad,'the nose is followed while sliding sideways');
    // and turns with the nose within a few tenths of a second.
    const before=view.flightBearing;
    for(let i=61;i<=66;i++)pose(10+i*.05,30,0,0);
    assert.ok(view.flightBearing-before>18*rad,'the view turned with the nose');
    // The aircraft is drawn on from the street's moment by what the flight's reports say it has done since.
    view.egoLead={time_s:.4,north_m:2,east_m:-1,up_m:.5,heading_deg:12,motion:{north:5,east:0,up:0,turn:0,course:0}};
    const street={time_s:20,north_m:10,east_m:4,height_m:7,heading_deg:350,forecast_motion:{north:1,east:1}};
    const led=view.ledPose(street);
    for(const [key,value] of Object.entries({time_s:20.4,north_m:12,east_m:3,height_m:7.5,heading_deg:362})){
      assert.ok(Math.abs(led[key]-value)<1e-9,key);
    }
    assert.equal(led.forecast_motion.north,5);
    assert.equal(street.north_m,10,'the street keeps its own moment');
    view.egoLead=null;
    assert.equal(view.ledPose(street),street);
  });
});
