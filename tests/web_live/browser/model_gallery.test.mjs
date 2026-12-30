// Library / 3D 모델: what the page lists, how it words it, and which looks it offers. The drawing itself needs a
// graphics card and is checked in the browser; everything here is the page's data and its wiring.
import test from 'node:test';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {ALL,FILM_SIZES,GROUP_LABELS,INDEX_URL,STILL_QUALITY,fileName,findVariant,firstAsset,formatBytes,formatSize,formatStops,
  groupCounts,listGroups,scopeIndex,stillSizes} from '../../../solutions/cinema/studio/ui/gallery_index.js';
import {BACKGROUNDS,DEFAULT_SETTINGS,LOOKS,LOOK_IDS,direction,lookForGroup,lookSettings} from '../../../solutions/cinema/studio/ui/stage_looks.js';
import {SPACE_LOOKS,SpaceSet,spaceViewport,spaceMaps,regionFor} from '../../../solutions/cinema/studio/ui/space_sets.js';

// The page reads the renderer's own weather table by the path the server gives it.
registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
const {ModelGalleryStudio}=await import('../../../solutions/cinema/studio/ui/model_gallery_studio.js');

test('Cinema hands the shell a first view that settles with the first model',async()=>{
  const model=Promise.withResolvers(),events=[];
  const studio=Object.assign(Object.create(ModelGalleryStudio.prototype),{
    style(){},build(){this.root={};},loadIndex(){this.asset={id:'KP2'};},activate(){this.active=true;},loadPorts(){},
    runtime:async()=>({}),makeStage:async()=>({set(){},setTheme(){},start(){events.push('render');}}),
    window:{},document:{},save:{},measure(){},setStatus(){},
    async select(id){events.push(id);await model.promise;events.push('loaded');}
  });
  assert.equal(await studio.start(),studio);
  const shown=studio.firstView.then(()=>events.push('shown'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events,['render','KP2']);
  model.resolve();
  await shown;
  assert.deepEqual(events,['render','KP2','loaded','shown']);
});

test('Cinema overlaps its engine and index and exposes the first model transfer to the visible cover',async()=>{
  const index=Promise.withResolvers(),model=Promise.withResolvers(),progress=[];
  let started=0,download;
  const studio=Object.assign(Object.create(ModelGalleryStudio.prototype),{
    style(){},build(){this.root={};this.frame={loadProgress:n=>progress.push(n)};},
    async loadIndex(){await index.promise;this.asset={id:'demo',group:'aircraft',variants:[{id:'main',uri:'demo.glb'}]};this.index={assets:[this.asset]};},
    activate(){this.active=true;},loadPorts(){},
    runtime:async()=>{started++;return {};},makeStage:async()=>({set(){},setTheme(){},start(){},
      load(asset,variant,tell){download=tell;return model.promise;}}),
    window:{},document:{},save:{},measure(){},setStatus(){},settings:{},sound:{setModel(){}},
    list:{set(){}},panel:{setModel(){}},paint(){},keep(){},credit(){},states(){},previewPort(){},
  });
  const opening=studio.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(started,1,'a slow catalogue must not serialize the renderer');
  index.resolve();await opening;await new Promise(resolve=>setImmediate(resolve));
  download(.25);const quarter=progress.at(-1);
  download(.75);const three=progress.at(-1);
  assert.ok(quarter>0&&three>quarter&&three<1);
  download(1);assert.ok(progress.at(-1)<1,'a download is not a decoded scene');
  model.resolve({clips:[]});await studio.firstView;
  assert.equal(started,1);
});

test('space sets keep stars, the Earth and the Moon on separate texture budgets',()=>{
  assert.deepEqual(Object.keys(SPACE_LOOKS),['earth_day','earth_night','sunrise','aurora','blue_planet','moonrise','galaxy']);
  for(const [id,look] of Object.entries(SPACE_LOOKS)){
    assert.equal(LOOKS[id],look);assert.ok(look.space);assert.ok(!look.floor);
    const maps=spaceMaps(look.skySet.mode);
    assert.equal(maps.includes('moonMap'),id==='moonrise');
    assert.equal(maps.includes('nightMap'),!['earth_day','galaxy'].includes(id));
  }
  assert.deepEqual(spaceMaps(LOOKS.galaxy.skySet.mode),['stars']);
  assert.equal(regionFor({look:'aurora'}),'arctic');
  assert.equal(regionFor({look:'earth_night'}),'korea');
  assert.equal(regionFor({look:'aurora',spaceRegion:'pacific'}),'pacific');
});

test('the sky meets at the same coordinates across padded tiles of an 8K still',()=>{
  const W=7680,H=4320,pad=32,w=W/4,h=H/3;
  for(const [x,y] of [[0,0],[w*2,h],[w*3,h*2]]){
    const [left,bottom,width,height]=spaceViewport(x-pad,y-pad,w+2*pad,h+2*pad,W,H);
    const px=left+width*pad/(w+2*pad),py=bottom+height*(pad+h)/(h+2*pad);
    assert.ok(Math.abs(px-(x-W/2)/H)<1e-10);
    assert.ok(Math.abs(py-(.5-y/H))<1e-10);
  }
});

test('switching space sets cancels pending resources and releases the renderer on exit',async()=>{
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const stage={parts:{THREE:T},renderer:{capabilities:{maxTextureSize:4096}},scene:new T.Scene(),
    settings:{...DEFAULT_SETTINGS},scenery:{handheld:true},stars:{visible:true}};
  const set=new SpaceSet(stage);set.manifest={};
  const closed=[];let resume;
  set.load=async(key,signal)=>{
    if(key==='dayMap')await new Promise(r=>{resume=r;});
    if(!signal.aborted)set.u[key].value={image:{close(){closed.push(key);}},dispose(){}};
  };
  set.select(1);await Promise.resolve();
  const old=set.ready;set.select(7);await set.ready;resume();await old;
  assert.equal(set.mode,7);assert.equal(set.error,false);assert.equal(set.mesh.visible,true);
  assert.equal(set.u.dayMap.value,null);
  stage.settings.background='clear';set.show();assert.equal(set.mesh.visible,false);assert.equal(stage.stars.visible,false);
  set.dispose();assert.deepEqual(closed,['stars']);assert.equal(stage.scene.children.length,0);
});
import {cinemaCatalog,solutionsOf} from '../../../platform/web/shell/home_domain.js';
const {flightPose,flightRoute,flightShots}=await import('../../../solutions/cinema/studio/ui/flight_shots.js');
import {tileHeight} from '../../../solutions/cinema/studio/ui/film_terrain.js';
const {sceneryBudget,sceneryView}=await import('../../../solutions/cinema/studio/ui/still_scenery.js');
const {FlightScenery}=await import('../../../solutions/cinema/studio/ui/flight_scenery.js');
import {rotationRate} from '../../../solutions/cinema/studio/ui/rotor_exposure.js';
import {captureViews} from '../../../solutions/cinema/export/cinema_export.js';
import {loadThree} from '../../../solutions/cinema/studio/ui/three_runtime.js';

const root=path=>fileURLToPath(new URL(`../../../${path}`,import.meta.url));
const index=JSON.parse(readFileSync(root('models/visual_assets/gallery_index.json'),'utf8'));
const onDisk=uri=>root(`models/visual_assets/${uri.replace(/^\/visual-assets\//,'')}`);

test('the index is read from the model files the server already serves',()=>{
  assert.equal(INDEX_URL,'/visual-assets/gallery_index.json');
  assert.equal(index.schema_version,1);
  assert.deepEqual(index.groups,Object.keys(GROUP_LABELS).filter(id=>id!=='lab'),'every published group has a name on the page');
  assert.ok(!index.assets.some(a=>a.group==='lab'),'personal aircraft are never in the public index');
  assert.ok(index.assets.length>=150);
  assert.equal(new Set(index.assets.map(asset=>asset.id)).size,index.assets.length,'one entry a model');
});

test('every listed model has a group, a file that exists and the terms it is used on',()=>{
  for(const asset of index.assets){
    assert.ok(index.groups.includes(asset.group),`${asset.id} group`);
    assert.ok(asset.title&&asset.variants.length>0,`${asset.id} has a name and a file`);
    for(const variant of asset.variants){
      assert.match(variant.uri,/^\/visual-assets\/[\w./-]+\.glb$/,`${asset.id} ${variant.id}`);
      assert.ok(existsSync(onDisk(variant.uri)),`${variant.uri} exists`);
      assert.ok(variant.label&&variant.bytes>0);
    }
    if(asset.thumbnail)assert.ok(existsSync(onDisk(asset.thumbnail)),`${asset.thumbnail} exists`);
    assert.equal(typeof asset.public,'boolean');
    assert.ok(asset.rights&&'label' in asset.rights&&'credit' in asset.rights,`${asset.id} rights`);
  }
});

test('the airframe the dashboard flies is shown first, at the size it is flown at',()=>{
  const kp2a=index.assets.find(asset=>asset.id==='kp2a');
  assert.equal(kp2a.group,'uam');assert.equal(kp2a.variants[0].label,'운용 형상');
  assert.equal(kp2a.extent_m,10);assert.equal(kp2a.forward,'+X');
  assert.equal(kp2a.spin.nodes.length,4,'its four propellers can be turned');
  // What it can do on the stage is read from its own record: tilt hinges, doors, people aboard, where their eyes are.
  assert.deepEqual(kp2a.motion.tilt.map(hinge=>[hinge.axis,hinge.sign,hinge.offset_deg]),[['z',-1,90],['z',-1,90]]);
  const {ground_door:doors}=JSON.parse(readFileSync(root('models/visual_assets/aircraft/civilian/kp2a/asset.json'),'utf8')).cockpit;
  assert.equal(kp2a.motion.doors.nodes.length,2);
  assert.deepEqual(kp2a.motion.doors,{nodes:Object.values(doors.nodes),open_deg:doors.open_deg});
  assert.equal(kp2a.motion.occupants.nodes.length,4);assert.equal(kp2a.motion.occupants.grow,10000);
  assert.equal(kp2a.motion.views[0].id,'pilot');assert.equal(kp2a.motion.views.length,5);assert.equal(kp2a.motion.rpm,1120);
  assert.equal(index.assets.find(asset=>asset.id==='hubble').motion,undefined,'a model with nothing to move says nothing');
  assert.equal(firstAsset(index,null).id,'kp2a','the lab\'s own airframe opens the page');
  assert.equal(firstAsset(index,'hubble').id,'hubble','a remembered model is shown again');
  assert.equal(firstAsset(index,'gone').id,'kp2a');
  assert.equal(findVariant(kp2a,'model').id,'model');assert.equal(findVariant(kp2a,'gone'),kp2a.variants[0]);
});

test('the list keeps the index order, narrows by group and by words, and drops empty groups',()=>{
  const all=listGroups(index);
  assert.deepEqual(all.map(group=>group.id),index.groups);
  assert.equal(all.reduce((sum,group)=>sum+group.assets.length,0),index.assets.length);
  assert.deepEqual(listGroups(index,{group:'drone'}).map(group=>group.id),['drone']);
  const found=listGroups(index,{query:'  HUBBLE '});
  assert.deepEqual(found.map(group=>group.id),['satellite']);assert.equal(found[0].assets[0].id,'hubble');
  assert.deepEqual(listGroups(index,{query:'no such model at all'}),[]);
  assert.deepEqual(listGroups(null),[]);
  const counts=groupCounts(index);
  assert.equal(Object.values(counts).reduce((a,b)=>a+b,0),index.assets.length);
  assert.equal(ALL,'all');
});

test("a domain's Library shows only the groups it names, in the index's order",()=>{
  const aam=scopeIndex(index,['facility','uam']);
  assert.deepEqual(aam.groups,['uam','facility'],'the index decides the order, not the Library');
  assert.ok(aam.assets.length>0&&aam.assets.every(asset=>['uam','facility'].includes(asset.group)));
  assert.equal(aam.assets.length,groupCounts(index).uam+groupCounts(index).facility);
  assert.equal(firstAsset(aam,'hubble').id,'kp2a','a remembered model of another Library is not shown');
  const space=scopeIndex(index,['satellite']);
  assert.equal(firstAsset(space,'kp2a').group,'satellite','and the first of its own stands in');
  assert.equal(scopeIndex(index,null),index,'no groups named: the whole index');assert.equal(scopeIndex(index,[]),index);
  assert.equal(scopeIndex(null,['uam']),null);
  assert.equal(GROUP_LABELS.uam,'AAM 기체');
});

test('sizes, weights and file names are worded one way',()=>{
  assert.equal(formatSize([10,7.609,4.051]),'10.0 × 7.6 × 4.1 m');
  assert.equal(formatSize([1.462,1.389,.394]),'1.46 × 1.39 × 0.39 m');
  assert.equal(formatSize([72.7,70.6,17.4].map(Number)),'72.7 × 70.6 × 17.4 m');
  assert.equal(formatSize(null),'—');
  assert.equal(formatBytes(39781768),'39.8 MB');assert.equal(formatBytes(45040),'45 KB');
  assert.equal(formatStops(0),'0.0 EV');assert.equal(formatStops(.5),'+0.5 EV');assert.equal(formatStops(-1),'−1.0 EV');
  assert.equal(fileName('승객, 남색 재킷',['3840x2160'],'png'),'AerODT_승객_남색_재킷_3840x2160.png');
  assert.equal(fileName('',[],'mp4'),'AerODT_model.mp4');
});

test('a still follows the view or one of the fixed sizes; a film is always an even size',()=>{
  const sizes=stillSizes(1501,843);
  assert.deepEqual([sizes[0].width,sizes[0].height],[1502,844],'the view, made even');
  assert.deepEqual([sizes[1].width,sizes[1].height],[3002,1686]);
  assert.ok(sizes.some(size=>size.width===3840&&size.height===2160)&&sizes.some(size=>size.width===7680));
  for(const size of FILM_SIZES)assert.ok(size.width%2===0&&size.height%2===0&&size.width<=3840);
  assert.ok(STILL_QUALITY.best.samples>STILL_QUALITY.fine.samples&&STILL_QUALITY.fine.samples>STILL_QUALITY.standard.samples);
});

test('every look names its light, and choosing one sets the values it owns',()=>{
  for(const id of ['studio','showroom','hangar','daylight','sunset','night','orbit','hangar_night','tunnel','neon'])assert.ok(LOOK_IDS.includes(id));
  for(const id of LOOK_IDS){
    const look=LOOKS[id];
    assert.ok(look.label&&look.swatch&&look.env,id);
    assert.ok(look.key.intensity>0&&Number.isFinite(look.key.azimuth)&&look.key.elevation>0,id);
    assert.ok(look.space||look.floor,`${id} stands on a floor or hangs in space`);
    assert.deepEqual(Object.keys(lookSettings(id)).sort(),['azimuth','bloom','environment','exposure','key','look','reflection','shadow']);
  }
  assert.equal(lookSettings('nothing').look,'studio');
  assert.equal(lookForGroup('satellite'),'orbit');assert.equal(lookForGroup('uam'),'studio');
  assert.equal(DEFAULT_SETTINGS.look,'studio');assert.equal(DEFAULT_SETTINGS.background,'look');
  assert.deepEqual(Object.keys(BACKGROUNDS),['look','white','black','clear']);
  const up=direction(0,90),ahead=direction(0,0),right=direction(90,0);
  assert.ok(Math.abs(up[1]-1)<1e-9&&Math.abs(ahead[2]-1)<1e-9&&Math.abs(right[0]-1)<1e-9);
});

test('the renderer is asked for once, and a failed fetch is asked for again',async()=>{
  const asked=[];
  const failing=specifier=>{asked.push(specifier);return Promise.reject(new Error('offline'));};
  await assert.rejects(loadThree(failing),/offline/);
  const count=asked.length;assert.ok(asked.includes('three')&&asked.includes('three/addons/loaders/GLTFLoader.js'));
  const names=['GLTFLoader','DRACOLoader','OrbitControls','RoomEnvironment','EffectComposer','RenderPass','GTAOPass','UnrealBloomPass','FullScreenQuad','Sky','Reflector'];
  const working=specifier=>{asked.push(specifier);return Promise.resolve(specifier==='three'?{REVISION:'180'}:Object.fromEntries(names.map(name=>[name,class{}])));};
  const parts=await loadThree(working);
  assert.equal(asked.length,count*2,'the failure was not remembered');
  assert.equal(parts.THREE.REVISION,'180');for(const name of names)assert.equal(typeof parts[name],'function');
  assert.match(parts.dracoPath,/draco\/gltf\/$/);
  assert.equal(await loadThree(()=>{throw new Error('not asked again');}),parts,'kept after it arrives');
});

test("Cinema combines all active model collections and replaces their directory buttons",()=>{
  const read=path=>readFileSync(root(path),'utf8');
  const spec=id=>({...JSON.parse(read('solutions/'+(id==='satellite'?'satellite':id==='cinema'?'cinema':'aam')
    +'/profiles/'+id+'/solution.json')),id,state:'ready'});
  const previous=['uam','drone','satellite'].map(spec);
  const cinema=spec('cinema');
  const catalog=cinemaCatalog({solutions:[...previous,cinema]});
  assert.equal(cinema.stages[0].items[0].opens,'model_gallery');
  assert.deepEqual(solutionsOf(catalog,'cinema'),[cinema]);
  assert.deepEqual(new Set(cinema.stages[0].items[0].groups),new Set(previous.flatMap(s=>s.stages[0].items[0].groups)));
  for(const s of previous)assert.deepEqual(solutionsOf(catalog,s.home_domain),[]);
  assert.deepEqual(cinemaCatalog({solutions:previous}).solutions,previous);
  const app=read('platform/web/app.js');
  assert.match(app,/model_gallery:\(\)=>import\('\.\.\/\.\.\/solutions\/cinema\/studio\/ui\/entry\.js'\)/);
  assert.match(app,/model_gallery:\(host,item\)=>pageModules\.model_gallery\(\)/);
  // The page tells the studio when it runs in a phone or tablet browser: the stage then keeps a handheld budget.
  // (Matched up to there: what else the page hands the studio is that work's own to say.)
  const entry=read('solutions/cinema/studio/ui/entry.js');
  assert.match(app,/openGallery\(\{document,/);
  assert.match(read('platform/web/shell/home_entry.js'),/openGallery\(\{document,/);
  assert.match(entry,/new ModelGalleryStudio\(\{document,window,host,groups:item\?\.groups,handheld:handheld\(\)[,}]/);
  for(const api of ['flight-lab/designs','simulation/vertiports','simulation/plans/options','simulation/plans/preview']){
    assert.ok(entry.includes(api),api);
  }
  assert.doesNotMatch(entry,/simulation\/runs|startWorkspace\(|startFlight\(/);
  const html=read('platform/web/index.html');
  const map=JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  assert.match(map.three,/three@0\.180\.0\/build\/three\.module\.js$/);assert.match(map['three/addons/'],/three@0\.180\.0\/examples\/jsm\/$/);
  assert.ok(html.indexOf('importmap')<html.indexOf('type="module"'),'named before the first module is asked for');
  const studio=read('solutions/cinema/studio/ui/model_gallery_studio.js');
  assert.ok(!/setInterval|localStorage\.|fetch\(\s*['"]\/api/.test(studio),'no timer of its own, no server call');
});

test('KP2 searches accept old spellings and a saved Mini selection opens the wooden KP2C',()=>{
  const matches=query=>listGroups(index,{query}).flatMap(group=>group.assets);
  for(const query of ['KP-2C','kp2c','KP‑2 Mini']){
    assert.deepEqual(matches(query).map(item=>item.title),['KP2C']);
  }
  assert.deepEqual(matches('kp2a-skid').map(item=>item.title),['KP2A-SKID']);
  const [c]=matches('kp2c');
  assert.equal(findVariant(c,'model').id,'vdt_model');
  assert.equal(c.variants.length,1);
});

test('the flight cut follows the selected airframe and reaches the arrival pad',()=>{
  const film=flightShots('uam',{tilt:true});
  assert.deepEqual(film.map(shot=>shot.id),['boarding','taxi_out','takeoff','tilt','cruise','landing','taxi_in','deboarding','outro']);
  assert.deepEqual(flightShots('drone',{}).map(shot=>shot.id),['taxi_out','takeoff','cruise','landing','taxi_in','outro']);
  assert.deepEqual(flightShots('satellite',{}),[]);
  const port={id:'A',latitude:37,longitude:127,layout:{platform:{height_m:30}}};
  const arrival={...port,id:'B',longitude:128,layout:{platform:{height_m:35}}};
  assert.throws(()=>flightRoute(port,port));
  const path=(stage,...path)=>({stage,path});
  const plan={departure:{vertiport:'A',hover_m:30},arrival:{vertiport:'B',hover_m:30},legs:[
    {...path('gate_out',[127,37],[127,37.0002],[127.0002,37.0002]),ground_motion:{headings_deg:[0,45,53]}},
    path('climb',[127.0002,37.0002,30],[127.05,37.02,305]),
    path('cruise',[127.05,37.02,305],[127.95,37.02,305]),
    path('descent',[127.95,37.02,305],[128,37.0001,30]),
    path('gate_in',[128,37.0001],[128,37])]};
  const route=flightRoute(port,arrival,plan),model={route,tilt:true};
  assert.equal(flightPose('tilt',1,model).tilt,90);
  assert.equal(flightPose('landing',1,model).height,0);
  const pose=(id,t)=>flightPose(id,t,model);
  for(const [a,b] of [['boarding','taxi_out'],['taxi_out','takeoff'],['takeoff','tilt'],['landing','taxi_in'],['taxi_in','deboarding']]){
    for(const k of ['east','north','heading','height'])assert.ok(Math.abs(pose(a,1)[k]-pose(b,0)[k])<.001,a+' → '+b+' '+k);
  }
  for(const t of [0,.5,1])assert.ok(Math.abs(pose('takeoff',t).heading-53)<1e-5);
  assert.ok(Math.abs(pose('takeoff',0).north-22.264)<1e-5);
  for(const id of ['taxi_out','takeoff','tilt','cruise','landing','taxi_in']){
    const views=Array.from({length:61},(_,i)=>pose(id,i/60));
    const span=values=>Math.max(...values)-Math.min(...values);
    // In geographic coordinates heading plus camera angle is the camera bearing.
    assert.ok(span(views.map(p=>p.heading+p.angle))<.001,id+' keeps its bearing');
    assert.ok(span(views.map(p=>p.elevation))<=5,id+' holds the horizon');
    assert.ok(span(views.map(p=>p.wide))<.05,id+' avoids a sweeping zoom');
  }
  for(const key of ['angle','distance','elevation'])assert.equal(pose('takeoff',1)[key],pose('tilt',0)[key]);
  assert.equal(pose('cruise',.5).height,305);
  assert.ok(Math.abs(route.mid.latitude-37.02)<1e-6);
  assert.equal(rotationRate(1120,'uam',0),0);
  assert.ok(Math.abs(rotationRate(1120,'uam',.5)*30/Math.PI-560)<1e-8);
});

test('apron staging uses the selected departure or arrival pad and the actual taxi leg',async()=>{
  const {padFor}=await import('../../../solutions/cinema/studio/ui/flight_path.js');
  const site={layout:{frame:{heading_deg:12},fatos:[{id:'A',center_m:[10,30]},{id:'B',center_m:[70,-7]}],
    edges:[{from:'B',to:'J',points_m:[[70,-7],[60,-7]]}]}};
  assert.deepEqual(padFor(site,'B'),{east:70,north:-7,heading:90});
  assert.deepEqual(padFor(site,'A'),{east:10,north:30,heading:12});
  const scene={landscape:'apron',stand:{east:2,north:4,heading:3},elapsed:0,frame(p){this.drawn=p;},
    move:{action:'taxi',metres:40,paused:true,path:{length:80,at:t=>({east:t*60,north:8,heading:15})}}};
  const fly=()=>FlightScenery.prototype.fly.call(scene,1,90,{taxi:4});
  fly();assert.equal(scene.drawn.east,30);
  scene.move.paused=false;fly();assert.equal(scene.drawn.east,33);
  scene.move.metres=79;fly();assert.equal(scene.drawn.east,60);
});

// All a place needs before anything of it is built: the scene's air.
const AIR={FogExp2:class{constructor(color,density){Object.assign(this,{color,density});}}};

test('the air stays in the scene when a place is left, so that no surface program is built anew',()=>{
  const scene={},scenery=new FlightScenery(AIR,null,scene,()=>{});
  assert.equal(scene.fog.density,0);
  scenery.root={visible:true};
  const {fog}=scene;
  scenery.show('studio');
  assert.equal(scene.fog,fog);assert.equal(fog.density,0);assert.equal(scenery.root.visible,false);
});

test('one place on its way serves everyone who waits, and is given up when nobody does',async()=>{
  const scenery=new FlightScenery(AIR,null,{},()=>{}),site={id:'VP001'},asked=[];
  scenery.fetchPlace=(place,signal,progress)=>new Promise((resolve,reject)=>{
    asked.push({signal,progress,resolve:()=>{scenery.photos.set(place,{night:null});resolve();}});
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  });
  const quiet=new AbortController(),seen=new AbortController(),told=[];
  const first=scenery.prepare([site],quiet.signal),second=scenery.prepare([site],seen.signal,share=>told.push(share));
  assert.equal(asked.length,1);
  asked[0].progress(.5);assert.deepEqual(told,[.5]);
  quiet.abort();await assert.rejects(first);
  assert.equal(asked[0].signal.aborted,false);
  asked[0].resolve();await second;
  assert.equal(scenery.jobs.size,0);
  const other={id:'VP002'},alone=new AbortController(),third=scenery.prepare([other],alone.signal);
  alone.abort();await assert.rejects(third);
  assert.equal(asked[1].signal.aborted,true);assert.equal(scenery.jobs.size,0);
});

test('a look without rim lights leaves them dark but in the scene, and the model before waits for the next one',()=>{
  const source=readFileSync(new URL('../../../solutions/cinema/studio/ui/model_stage.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/light\.visible=Boolean\(rim\)/);
  assert.match(source,/if\(!rim\)\{light\.intensity=0;return;\}/);
  assert.match(source,/this\.clear\(\{keep:true\}\)/);
  assert.match(source,/if\(this\.busy\|\|this\.holding\)return;/);
});

test('apron windsocks use the film clock for playback, repeated stills and seeks',()=>{
  const scenery=new FlightScenery(AIR,null,{},()=>{}),times=[];
  scenery.landscape='apron';
  scenery.world={rotation:{},position:{set:()=>({applyAxisAngle(){}})}};
  scenery.sky={rotation:{},material:{uniforms:{clock:{value:0}}}};
  scenery.fallClock={value:0};
  scenery.port={height:30,setTime:t=>times.push(t)};
  for(const time of [0,2.5,2.5,.2]){
    scenery.frame({facing:90,heading:45,east:10,north:0,height:0,time});
    assert.equal(times.at(-1),scenery.sky.material.uniforms.clock.value);
  }
  assert.deepEqual(times,[0,2.5,2.5,.2]);
});

test('the city background stays still at the chosen altitude with no drift in sky or ground',()=>{
  const scenery=new FlightScenery(AIR,null,{},()=>{});
  const samples=[];
  scenery.landscape='city';scenery.frame=sample=>samples.push(sample);
  for(const dt of [0,1,10,20,70])scenery.fly(dt,90,{altitude:400});
  assert.ok(samples.length);
  for(const sample of samples)assert.deepEqual(sample,{east:0,north:0,height:400,heading:90,facing:90,time:0});
  scenery.fly(1,90,{altitude:900});
  assert.equal(samples.at(-1).height,900);
  scenery.fall={visible:true};scenery.fallClock={value:0};
  scenery.fly(.125,90,{altitude:900});
  assert.equal(scenery.fallClock.value,.125);
  assert.equal(samples.at(-1).time,0);
});

test('DEM tiles are north-first and missing coverage does not create a zero elevation',()=>{
  const data=new Float32Array([135,115,55,35,1,1,1,1]);
  assert.equal(tileHeight(data,2,0,0),135);
  assert.equal(tileHeight(data,2,1,1),35);
  assert.equal(tileHeight(data,2,.5,.5),85);
  data[7]=0;
  assert.equal(tileHeight(data,2,1,1),null);
  assert.equal(tileHeight(data.subarray(0,4),2,0,0),null);
});

test('detailed city photos cover the far riverbank with bounded batches and preserve 8K output',()=>{
  const fast=sceneryBudget(3840,2160,4,false),standard=sceneryBudget(3840,2160,32,false);
  const fine=sceneryBudget(3840,2160,128,false),phone=sceneryBudget(3840,2160,32,true);
  assert.ok(fast.radius>=4000&&standard.radius>fast.radius&&fine.radius>standard.radius);
  assert.ok(standard.middle>3000&&standard.near>1000);
  assert.ok(standard.maps.some(([z])=>z>=18));
  assert.ok(standard.width>3840&&standard.height>2160);
  assert.ok(phone.batch<standard.batch&&phone.maxTiles<standard.maxTiles);
  const full=sceneryBudget(7680,4320,512,false);
  assert.deepEqual([full.width,full.height],[7680,4320]);
});

test('the background pass loads the lens footprint in local coordinates, including after yaw',async()=>{
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const camera=new T.PerspectiveCamera(36,16/9,.1,60000),world=new T.Group();
  world.position.y=-400;
  const a=sceneryView(T,camera,world);
  const north={w:-110,e:100,n:2500,s:2100};
  const south={w:-110,e:100,n:-2100,s:-2500};
  assert.equal(a.visible(north),true);assert.equal(a.visible(south),false);
  assert.equal(a.origin.y,400);
  world.rotation.y=Math.PI;
  const b=sceneryView(T,camera,world);
  assert.equal(b.visible(north),false);assert.equal(b.visible(south),true);
});

test('removing the background from a vertiport overview keeps the distant aircraft inside the lens',async()=>{
  const hook=registerHooks({resolve(id,ctx,next){
    return next(id.startsWith('/visualization/')?new URL(`../../../visualization/web/${id.slice('/visualization/'.length)}`,import.meta.url).href:id,ctx);
  }});
  const {ModelStage}=await import('../../../solutions/cinema/studio/ui/model_stage.js').finally(()=>hook.deregister());
  const stage={
    camera:{far:60000},settings:{background:'look'},takeover:draw=>draw({width:1920,height:1080}),
    liveWindow:()=>({x:0,y:0}),set({background}){this.camera.far=background==='clear'?462:60000;},
    document:{createElement:()=>({getContext:()=>({drawImage(){}}),toBlob:save=>save({})})},
    resize(){},sample(){assert.ok(this.camera.far>560);},present(){},nextFrame:async()=>{},
    ground:{settle(){}},
  };
  await ModelStage.prototype.capture.call(stage,{clear:true,width:1920,height:1080,samples:1});
  assert.equal(stage.camera.far,60000);
});

test('a drag snaps per axis, holds through small movements, then lets go and stays put on release',async()=>{
  const {ShotFraming}=await import('../../../solutions/cinema/studio/ui/shot_framing.js');
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const camera=new T.PerspectiveCamera(90,2,.1,100);
  const frame=new ShotFraming();
  const drag=(x,y)=>{camera.position.set(-x/20,y/20,10);return frame.align(camera,new T.Vector3(),400,true);};
  frame.begin({x:160,y:40},800,false);
  assert.deepEqual(drag(84,75),{x:true,y:false});
  assert.deepEqual(drag(90,17),{x:true,y:true});
  assert.deepEqual(drag(100,24),{x:false,y:true});
  assert.deepEqual(drag(84,17),{x:true,y:true});
  frame.end();
  const exportOffset=frame.window(2160);
  camera.setViewOffset(3840,2160,exportOffset.x,exportOffset.y,3840,2160);
  const p=new T.Vector3().project(camera);
  assert.ok(Math.hypot(p.x,p.y)<1e-8);
  frame.reset();
  assert.equal(frame.window(800),null);
  frame.begin({x:0,y:0},800,true);
  assert.deepEqual(drag(10,40),{x:true,y:false});
  assert.deepEqual(frame.align(camera,new T.Vector3(),400,false),{x:false,y:false});
  assert.deepEqual(frame.window(800),{x:0,y:0});
});

test('the reflected camera sees the matching horizontal tile, including asymmetric margins and lens jitter',async()=>{
  const {alignFloorReflection}=await import('../../../solutions/cinema/studio/ui/stage_looks.js');
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const camera=new T.PerspectiveCamera(32,16/9,.1,100);
  const mirror={onBeforeRender(_renderer,_scene,eye){
    assert.equal(this,mirror);
    const lens=eye.projectionMatrix.elements;
    assert.ok(Math.abs(lens[8]+original[8])<1e-10);
    assert.equal(lens[9],original[9]);
    if(fail)throw new Error('interrupted');
  }};
  let original,fail=false;
  alignFloorReflection(mirror);
  for(const x of [-160.25,3680.125,0,1222]){
    camera.setViewOffset(7680,4320,x,2000.3,4160,2480);
    original=camera.projectionMatrix.elements.slice();
    mirror.onBeforeRender(null,null,camera);
    assert.deepEqual(camera.projectionMatrix.elements,original);
  }
  fail=true;
  assert.throws(()=>mirror.onBeforeRender(null,null,camera),/interrupted/);
  assert.deepEqual(camera.projectionMatrix.elements,original);
});

test('mobile PNG strips join partial tiles without losing color or transparency',async()=>{
  const {PngStrips}=await import('../../../solutions/cinema/export/cinema_export.js');
  const {Zlib}=await import('../../../data/workspace/environment/visual_assets/node_modules/three/examples/jsm/libs/fflate.module.js');
  const {inflateSync,crc32}=await import('node:zlib');
  const width=7,height=5;
  const writer=new PngStrips(width,height,3,Zlib);
  const color=(x,y)=>[215-x*31,y*32,x*y*9,(x*99+y*55)%256];
  for(let y=0;y<height;y+=3)for(let x=0;x<width;x+=4){
    const w=Math.min(4,width-x),h=Math.min(3,height-y),pixels=[];
    for(let row=0;row<h;row++)for(let col=0;col<w;col++)pixels.push(...color(x+col,y+row));
    writer.tile(x,w,h,new Uint8ClampedArray(pixels));
  }
  const out=writer.finish();
  assert.equal(out.type,'image/png');
  const bytes=Buffer.from(await out.arrayBuffer()),parts=[];
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20),bytes[24],bytes[25]],[width,height,8,6]);
  for(let pos=8;pos<bytes.length;){
    const end=pos+8+bytes.readUInt32BE(pos);
    assert.equal(bytes.readUInt32BE(end),crc32(bytes.subarray(pos+4,end)));
    if(bytes.toString('ascii',pos+4,pos+8)==='IDAT')parts.push(bytes.subarray(pos+8,end));
    pos=end+4;
  }
  const rows=inflateSync(Buffer.concat(parts));
  assert.equal(rows.length,height*(width*4+1));
  for(let y=0;y<height;y++){
    const offset=y*(1+width*4);
    assert.equal(rows[offset],1);
    const line=rows.subarray(offset+1,offset+1+width*4);
    for(let i=4;i<line.length;i++)line[i]+=line[i-4];
    assert.deepEqual([...line],Array.from({length:width},(_,x)=>color(x,y)).flat());
  }
});

test('a still sends the selected orientation, quality and alpha mode to the renderer',async()=>{
  const signal=new AbortController().signal;
  const args={signal,view:'bottom',clear:true,width:3840,height:2160,samples:128,onProgress(){}};
  const result=await captureViews({capture:async options=>options},args);
  assert.deepEqual({...result,onProgress:args.onProgress},args);
});
