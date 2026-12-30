import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {skylineMesh,STYLES,siteFrame,validCatalog,LANDMARKS,DISTRICT_LANDMARKS,towerFrame} from '../../../visualization/web/skyline_mesh.js';
import {CitySkyline,skylineReach,handover,TowerWatch,TOWER_WAIT_MS} from '../../../visualization/web/city_skyline.js';
import {sceneLook,lookParameters} from '../../../visualization/web/scene_look.js';
import {PHOTO_SHADE_GLSL} from '../../../visualization/web/building_streaming.js';

const read=key=>JSON.parse(readFileSync(new URL('../../../models/visual_assets/environment/street_lights/'+key+'_skyline.json',import.meta.url)));
const capital=read('capital'),ulsan=read('ulsan');
test('a single finite, indexed mesh per city, no full city when a catalogue is damaged',()=>{
  for(const data of [capital,ulsan]){
    assert.equal(validCatalog(data,data.region),true);
    const mesh=skylineMesh(data,()=>38);
    assert.equal(mesh.count,data.sites.length);
    assert.equal(mesh.indices.length%3,0);
    assert.ok(mesh.indices instanceof Uint16Array);
    assert.ok(mesh.positions instanceof Float64Array);
    const vertices=mesh.positions.length/3;
    assert.ok(vertices<40000);
    assert.equal(vertices*4,mesh.details.length);
    assert.equal(vertices*2,mesh.face.length);
    assert.ok(mesh.indices.every(i=>i<vertices));
    assert.ok([mesh.positions,mesh.details,mesh.face].every(a=>a.every(Number.isFinite)));
    assert.ok(mesh.indices.length/3<17000);
  }
  assert.equal(validCatalog(capital,'ulsan'),false);
  for(const sites of [[],[[1]],Array(2000).fill(capital.sites[0]),[[2,127,37,Infinity,70,70,20,'office',0]],
    [[2,127,37,180,70,70,20,'ghost',0]],[[2,137,37.51,180,70,70,20,'office',0]]]){
    assert.equal(validCatalog({region:'capital',schema:1,sites},'capital'),false);
  }
});

function shape(site){
  const mesh=skylineMesh({sites:[site]},()=>undefined),base=towerFrame(site[7]);
  const rows=[];
  for(let i=0;i<mesh.positions.length;i+=3){
    const d=base.point.map((v,k)=>mesh.positions[i+k]-v);
    const z=d.reduce((sum,v,k)=>sum+v*base.up[k],0);
    rows.push({z,r:Math.sqrt(Math.max(0,d.reduce((s,v)=>s+v*v,0)-z*z)),kind:Math.floor(mesh.details[(i/3)*4+2])});
  }
  return rows;
}
test('Namsan has a shaft, observation deck and thin mast. Lotte narrows and splits at the crown',()=>{
  for(const [name,site]of Object.entries(LANDMARKS)){
    const row=capital.sites.find(r=>r[7]===name);
    assert.ok(Math.abs(site.lon-row[1])<.000012&&Math.abs(site.lat-row[2])<.000012);
    const s=shape(row);
    assert.ok(Math.abs(Math.max(...s.map(q=>q.z))-row[3])<.05);
    assert.ok(s.every(q=>q.kind===STYLES[name]));
    const radius=(a,b)=>Math.max(...s.filter(q=>q.z>=a&&q.z<=b).map(q=>q.r));
    if(name==='namsan'){
      assert.ok(radius(124,145)>10);assert.ok(radius(197,237)<2.5);
      assert.ok(radius(20,70)<6);
    }else{
      assert.ok(radius(-40,12)>43&&radius(500,560)<28);
      assert.ok(s.some(q=>q.z>535&&q.r<12));
    }
  }
});
test('distance is bounded by the explicit map setting, fog still beats a landmark and daytime can reach the river',()=>{
  const reach=(w,range,time='night')=>skylineReach(lookParameters(sceneLook({weather:w,time})),range,300);
  assert.ok(reach('clear','auto')>=30000);
  assert.equal(reach('clear','near'),8000);assert.equal(reach('clear','city'),20000);
  assert.ok(reach('fair','auto','noon')>20000);
  assert.ok(reach('haze','auto')<reach('fair','auto'));
  assert.ok(reach('fog','auto')<3000&&reach('snow','auto')<5000);
  assert.equal(reach('clear','auto'),reach('clear','auto','noon'));
});
test('one source owns each tower at either end. An unready mesh never punches a hole in the photo city',()=>{
  for(const k of ['namsan','lotte']){
    assert.equal(handover(k,1500,8000,false),0);
    assert.equal(handover(k,23500,30000,false),0);
    assert.equal(handover(k,1380,8000,true),0);
    assert.equal(handover(k,6100,10000,true),1);
    assert.equal(handover(k,8200,8000,true),0);
    // Never something in between for as long as the camera stays: a tower is wholly there or wholly the other one.
    assert.ok(Array.from({length:81},(_,i)=>handover(k,1900+50*i,20000,true)).every(v=>v===0||v===1));
  }
  assert.doesNotMatch(PHOTO_SHADE_GLSL,/u_citySwap|cityTower/);
});

test('a tower is drawn by the photo mesh where that is on the map, and by the silhouette where only a stand-in is',()=>{
  const rad=Math.PI/180,{lon,lat}=LANDMARKS.lotte,told=[],watch=new TowerWatch(key=>told.push(key));
  const tile=(far,tall=560)=>({_header:{boundingVolume:{region:[(lon-.004)*rad,(lat-.004)*rad,(lon+.004)*rad,(lat+.004)*rad,30,30+tall]},
    extras:{aerodtFar:far}},_contentResource:{url:'x/a.b3dm'},content:{trianglesLength:900}});
  const photo=tile(false),plain=tile(true),share=(t,d=2400)=>{const v=watch.share('lotte',t,d,20000);watch.tick(t);return v;};
  watch.seen(photo,1000);assert.equal(share(1000),0);
  // A hall at its foot says nothing about the tower.
  watch.seen(tile(true,40),1010);assert.equal(share(1010),0);
  // The mesh goes: the silhouette is there before the stand-in is painted.
  watch.seen(plain,1500);assert.deepEqual(told,['lotte']);assert.equal(share(1500),1);
  // The mesh comes back: only after it has been dissolved in does the silhouette go, softly.
  let last=1,between=0;
  for(let t=1520;t<4000;t+=20){
    watch.seen(photo,t);const v=share(t);
    assert.ok(v<=last&&last-v<.05);if(t<1520+TOWER_WAIT_MS)assert.equal(v,1);
    if(v>0&&v<1)between++;last=v;
  }
  assert.equal(last,0);assert.ok(between>10&&!watch.moving);
  // Out of the picture nothing changes, whatever the distance.
  assert.equal(share(9000,5000),0);
});

function harness(){
  const queue=[],made=[],killed=[],taken=[],phases=[];
  const origin=siteFrame(126.925,37.524,318).point;
  const viewer={camera:{positionCartographic:{longitude:126.925*Math.PI/180,latitude:37.524*Math.PI/180,height:318},
      positionWC:{x:origin[0],y:origin[1],z:origin[2]}},scene:{requestRender:()=>{},globe:{getHeight:()=>42}}};
  const focus={shownRange:12000,solid:true,ground:{origin:viewer.camera.positionWC},distance:'auto',cityNight:0,
      setSkyline(x,y){phases.push([x,y]);}};
  const layer=new CitySkyline({},viewer,{load:(key,signal)=>new Promise(f=>queue.push({key,signal,f})),
    create:(data)=>{made.push(data.region);return {ready:false,draw:(a)=>taken.push({...a}),destroy(){killed.push(data.region);}}}});
  const tick=(t,enabled=true,time='noon',weather='clear')=>layer.update(t,enabled,focus,lookParameters({style:'realistic',time,weather}));
  return {layer,focus,viewer,queue,made,killed,taken,phases,tick};
}
const settle=()=>new Promise(r=>setImmediate(r));
test('loaded once at midday, lights follow the same mesh, toggling buildings releases it and resets the mask',async()=>{
  const {layer,focus,queue,made,killed,phases,tick}=harness();
  tick(0,false);tick(1,true,'night','fog');assert.equal(queue.length,0);
  tick(100);tick(102);assert.equal(queue.length,1);
  queue[0].f(capital);await settle();tick(150);assert.deepEqual(made,['capital']);
  tick(1400);assert.deepEqual(phases.at(-1),[0,0]);
  layer.mesh.ready=true;tick(1500);tick(2300);
  assert.deepEqual(phases.at(-1),[1,1]);
  focus.cityNight=1;tick(2610,true,'night');assert.equal(made.length,1);
  assert.equal(queue.length,1);assert.deepEqual(killed,[]);
  tick(2875,false);assert.deepEqual(phases.at(-1),[0,0]);assert.deepEqual(killed,['capital']);
  layer.destroy();layer.destroy();assert.equal(killed.length,1);
});
test('leaving the region or destroying the viewer cancels in-flight work',async()=>{
  const {layer,viewer,queue,made,tick}=harness();
  tick(0);viewer.camera.positionCartographic.longitude=0;tick(1);assert.ok(queue[0].signal.aborted);
  queue[0].f(capital);await settle();
  viewer.camera.positionCartographic.longitude=126.925*Math.PI/180;tick(130);assert.equal(queue.length,2);
  layer.destroy();queue[1].f(capital);await settle();tick(360);
  assert.ok(queue[1].signal.aborted);assert.deepEqual(made,[]);
});

import {claimMapCredit} from '../../../visualization/web/night_roads.js';

test('day towers and night roads share one credit until the last city overlay disappears',async()=>{
  const C={Credit:class{constructor(html){this.html=html;}}};
  const credits=new Set();
  const scene={frameState:{creditDisplay:{addStaticCredit:k=>credits.add(k),removeStaticCredit:k=>credits.delete(k)}}};
  const day=claimMapCredit(C,scene),street=claimMapCredit(C,scene);
  assert.equal(credits.size,1);assert.match([...credits][0].html,/openstreetmap.org\/copyright/);
  street();street();assert.equal(credits.size,1);day();assert.equal(credits.size,0);
  const {layer,viewer,queue,tick}=harness();
  layer.C=C;viewer.scene.frameState=scene.frameState;
  tick(0);queue[0].f(capital);await settle();tick(35);
  layer.mesh.ready=true;tick(450);tick(1200);
  assert.equal(credits.size,1);
  tick(2400,false);assert.equal(credits.size,0);
  layer.destroy();
});
test('lit corner strips align with the matching OSM tower centre, floor height and plan angle',()=>{
  for(const key of ['parc1','parc2','ifc','gold','trade']){
    const {lon,lat,height,width,depth,yaw}=DISTRICT_LANDMARKS[key];
    const site=capital.sites.find(r=>r[7]===key);
    assert.deepEqual([lon,lat,height,width,depth,yaw],site.slice(1,7));
  }
});

test('camera registration moves only the display mesh, without depending on which DEM tile happens to be cached',()=>{
  const entries=capital.sites.filter(site=>site[7]==='namsan'||site[7]==='lotte');
  const a=skylineMesh({sites:entries},()=>269),b=skylineMesh({sites:entries},()=>37.3);
  assert.deepEqual(a.positions,b.positions);
  for(const row of entries){
    const name=row[7],p=towerFrame(name),origin=siteFrame(row[1],row[2],0);
    const delta=p.point.map((x,i)=>x-origin.point[i]);
    const measure=axis=>delta.reduce((v,x,k)=>v+x*axis[k],0);
    assert.ok(Math.abs(measure(origin.up)+row[3]-(name==='namsan'?495.4:599.3))<.5);
    assert.ok(Math.abs(measure(origin.east)-(name==='namsan'?4.35:-2.9))<.5);
    assert.ok(Math.abs(measure(origin.north))<.9);
  }
});

test('fog suspends an existing skyline instead of loading another copy every time visibility changes',async()=>{
  const {layer,queue,made,killed,phases,tick}=harness();
  tick(0);queue[0].f(capital);await settle();tick(150);
  layer.mesh.ready=true;tick(201);tick(950);assert.deepEqual(phases.at(-1),[1,1]);
  const seen=[];
  layer.mesh.show=value=>seen.push(value);
  for(let i=0;i<5;i++){
    const t=1000+2000*i;
    tick(t,true,'night','fog');tick(t+200,true,'noon','fog');
    assert.equal(seen.at(-1),false);assert.deepEqual(phases.at(-1),[0,0]);
    tick(t+500,true);assert.deepEqual(phases.at(-1),[0,0]);
    tick(t+1300,true,'night');
    assert.equal(seen.at(-1),true);assert.deepEqual(phases.at(-1),[1,1]);
  }
  assert.equal(queue.length,1);assert.equal(made.length,1);assert.equal(killed.length,0);
  layer.destroy();assert.deepEqual(killed,['capital']);
});

test('the compact district set is bounded, and coordinates come from actual building footprints',async()=>{
 const {readDistricts,DISTRICT_BOUNDS}=await import('../../../visualization/web/district_silhouettes.js');
 const meta=JSON.parse(readFileSync(new URL('../../../models/visual_assets/environment/street_lights/skyline_sources.json',import.meta.url))).districts;
 for(const name of ['capital','ulsan']){
  const raw=readFileSync(new URL('../../../models/visual_assets/environment/street_lights/'+name+'_blocks.bin',import.meta.url));
  const view=raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength);
  const table=readDistricts(view,name);
  assert.deepEqual(DISTRICT_BOUNDS[name],meta[name].bounds);
  assert.equal(table.count,meta[name].count);assert.ok(raw.length<=256008);
  assert.throws(()=>readDistricts(view.slice(0,-1),name));
  new Uint8Array(view)[12]=0;assert.throws(()=>readDistricts(view,name));
 }
});
test('district groups keep every footprint exactly once and visit only potentially visible groups',async()=>{
 const {districtGroups,DistrictSilhouettes}=await import('../../../visualization/web/district_silhouettes.js');
 const view=new DataView(new ArrayBuffer(8+5*8));
 for(const [i,[x,y]] of [[65535,0],[0,0],[65535,65535],[1,1],[65534,1]].entries()){
   view.setUint16(8+i*8,x,true);view.setUint16(10+i*8,y,true);
 }
 const {order,groups}=districtGroups(view,5);
 assert.deepEqual([...order],[1,3,0,4,2]);
 assert.deepEqual(groups,[[0,2],[2,2],[4,1]]);
 const commands=[{boundingVolume:{inView:false}},{boundingVolume:{inView:true}}];
 const layer=Object.assign(Object.create(DistrictSilhouettes.prototype),{
   C:{SceneMode:{SCENE3D:3},Intersect:{OUTSIDE:-1}},show:true,look:{z:1},batch:{commands}
 });
 const frame={mode:3,passes:{render:true},commandList:[],cullingVolume:{computeVisibility:b=>b.inView?0:-1}};
 layer.update(frame);assert.deepEqual(frame.commandList,[commands[1]]);
 commands[0].boundingVolume.inView=true;
 frame.commandList=[];layer.update(frame);assert.deepEqual(frame.commandList,commands);
});

test('loaded areas gradually replace silhouettes, held across a tile handoff and restored when tiles leave',async()=>{
 const {DistrictCoverage}=await import('../../../visualization/web/district_silhouettes.js');
 const coverage=new DistrictCoverage('capital',2);
 const rad=Math.PI/180;
 coverage.cells[0]=coverage.cell(127,37.52);
 coverage.cells[1]=coverage.cell(127.12,37.52);
 const tile={_header:{boundingVolume:{region:[126.99*rad,37.51*rad,127.01*rad,37.53*rad,20,55]},extras:{aerodtFar:true}},content:{trianglesLength:100}};
 coverage.advance(100);assert.equal(coverage.levels[0],255);
 for(let t=200;t<=1000;t+=100){
  const previous=coverage.levels[0];coverage.mark(tile,t);coverage.advance(t);
  assert.ok(previous>=coverage.levels[0]&&previous-coverage.levels[0]<64);
 }
 assert.equal(coverage.levels[0],0);assert.equal(coverage.levels[1],255);
 // sync precedes tileVisible. A long frame must not unmask a proxy during that single still-visible frame.
 coverage.advance(1580);assert.equal(coverage.levels[0],0);
 coverage.mark(tile,1580);coverage.advance(1620);assert.equal(coverage.levels[0],0);
 for(let t=1700;t<=2800;t+=100)coverage.advance(t);
 assert.equal(coverage.levels[0],255);
});

test('settled districts wake for arrivals and expiry without changing any frame of the fade',async()=>{
 const {DistrictCoverage}=await import('../../../visualization/web/district_silhouettes.js');
 const mask=new DistrictCoverage('capital',4),full=new DistrictCoverage('capital',4);
 const rad=Math.PI/180;
 const block=(x)=>({_header:{boundingVolume:{region:[x-.001,37.519,x+.001,37.521].map(n=>n*rad)},extras:{aerodtFar:true}},content:{trianglesLength:12}});
 const a=block(127),b=block(127.12),c=block(127.12);
 for(const [i,x] of [127,127.12,127.18,127.04].entries()){
   mask.place(i,mask.cell(x,37.52));
   full.cells[i]=full.cell(x,37.52);
 }
 const record={layout:{frame:{longitude:127.18,latitude:37.52},platform:{corners_m:[[66,42],[-66,-42]]}}};
 const ports={visible:true,records:new Map([['vp',record]])};
 let skipped=0;
 for(let now=10;now<=5300;now+=31){
   ports.visible=now<4100;
   if(now>2700)record.layout.frame.longitude=127.04;
   for(const item of [mask,full]){
     if(now<2200||now>3700)item.mark(a,now);
     if(now>1200&&now<2350)item.mark(b,now);
     if(now>=2350&&now<3100)item.mark(c,now);
   }
   if(mask.checkAt>now)skipped++;
   full.checkAt=-Infinity;
   assert.equal(mask.advance(now,ports),full.advance(now,ports),'upload at '+now);
   assert.equal(mask.covered,full.covered);
   assert.deepEqual(mask.levels,full.levels,'opacity at '+now);
 }
 assert.ok(skipped>12,'a settled mask can rest between tile passes');
 assert.deepEqual([...mask.levels],[0,255,255,255]);
 assert.deepEqual([...mask.active],[0]);
});

test('only covered district blocks wake, including stamps during loading, overlaps and a return mid-fade',async()=>{
 const {DistrictCoverage}=await import('../../../visualization/web/district_silhouettes.js');
 const n=4096,indexed=new DistrictCoverage('capital',n),reference=new DistrictCoverage('capital',n);
 const boxes=[[-1,0,17,17],[14,10,49,48],[20,39,57,65],[499,501,512,512]].map(([x,y,u,v])=>
   [indexed,reference].map(()=>({x:Math.max(0,x),y,u,v,last:-Infinity})));
 const stamp=(b,t)=>{indexed.stamp(boxes[b][0],t);reference.stamp(boxes[b][1],t);};
 stamp(0,1);
 for(let i=0;i<n;i++){
   const cell=i===n-1?512*512-1:(i%64)+Math.floor(i/64)*512;
   indexed.place(i,cell);
   reference.cells[i]=cell;
 }
 assert.equal(indexed.active.size,17*17);
 for(let t=31;t<5000;t+=31){
   if(t<1250||t>1630&&t<2500)stamp(0,t);
   if(t>230&&t<1600)stamp(1,t);
   if(t>1000&&t<2350)stamp(2,t);
   if(t<970)stamp(3,t);
   reference.checkAt=-Infinity;
   assert.equal(indexed.advance(t),reference.advance(t),'upload '+t);
   assert.equal(indexed.covered,reference.covered);
   assert.deepEqual(indexed.levels,reference.levels,'opacity '+t);
 }
 assert.equal(indexed.active.size,0);
 assert.equal(indexed.checkAt,Infinity);
});

test('the skyline starts to fade in only after a district can actually draw',async()=>{
 const {DistrictSilhouettes}=await import('../../../visualization/web/district_silhouettes.js');
 let waiting=true;
 const scene={camera:{frustum:{fovy:1}},drawingBufferHeight:800,frameState:{frameNumber:4},requestRender(){}};
 const C={DrawCommand:class{},SceneMode:{SCENE3D:3},Cartesian4:{fromElements:(x,y,z,w,out)=>Object.assign(out,{x,y,z,w})}};
 C.DrawCommand.prototype.aerodtParallelCompile={heldBack:()=>waiting};
 const layer=Object.assign(Object.create(DistrictSilhouettes.prototype),{C,scene,show:true,mask:{advance:()=>false},batch:{commands:[{}]},
   eye:{},look:{},focus:{},origin:[1,2,3]});
 const v={x:0,y:0,z:0},line={eye:v,center:v,range:9000,level:1,reach:6500,share:1,parameters:{light:{direct:1}}};
 const draw=now=>{
   const commandList=[];
   layer.sync(now,line);
   layer.update({commandList,mode:3,passes:{render:true}});
   assert.equal(commandList.length,1,'allow the first program to be linked');
   return layer.look.z;
 };
 assert.equal(draw(0),0);assert.equal(draw(4300),0);
 waiting=false;
 assert.equal(draw(4500),0);assert.equal(draw(4910),.5);assert.equal(draw(5320),1);
});
test('silhouette layer cancels pending data and detaches the photo listener on region change',async()=>{
 const {DistrictSilhouettes}=await import('../../../visualization/web/district_silhouettes.js');
 const saved=globalThis.fetch;
 let release,resolve,removed=0;
 try{
  globalThis.fetch=(_url,{signal})=>new Promise(f=>{release=signal;resolve=f;});
  const layer=new DistrictSilhouettes({Cartesian4:class{}},{scene:{}},'capital',
    {tileVisible:{addEventListener:()=>()=>removed++}},'');
  layer.destroy();assert.equal(removed,1);assert.equal(release.aborted,true);
  resolve({ok:true,arrayBuffer:async()=>new ArrayBuffer(8)});
  await settle();assert.equal(layer.batch,null);assert.equal(layer.isDestroyed(),true);
 }finally{globalThis.fetch=saved;}
});

test('flight rate transitions keep the proxy until the first detailed frame and fade over multiple draws',async()=>{
 const {DistrictCoverage}=await import('../../../visualization/web/district_silhouettes.js');
 const grid=new DistrictCoverage('capital',1);
 grid.advance(0);
 const values=[];
 for(let i=1;i<=28;i++){
   grid.seen[0]=i*31;grid.advance(i*31);values.push(grid.levels[0]);
 }
 assert.equal(values[0],255);
 assert.ok(new Set(values).size>=16);
 assert.ok(values.every((v,i)=>!i||values[i-1]-v>=0&&values[i-1]-v<20));
 assert.equal(values.at(-1),0);
});

test('the photographed towers stand until the far ones are really drawn, also when a link holds them back later',async()=>{
  const {layer,queue,phases,tick}=harness();
  tick(0);queue[0].f(capital);await settle();tick(50);
  layer.mesh.ready=true;tick(100);tick(900);
  assert.deepEqual(phases.at(-1),[1,1]);
  layer.mesh.ready=false;tick(930);
  assert.deepEqual(phases.at(-1),[0,0],'the photographs again, not a gap');
  layer.mesh.ready=true;tick(960);
  assert.deepEqual(phases.at(-1),[0,0],'and faded over again from the start');
  tick(1230);assert.ok(phases.at(-1)[0]>.3&&phases.at(-1)[0]<.7);
  tick(1700);assert.deepEqual(phases.at(-1),[1,1]);
  layer.destroy();
});
