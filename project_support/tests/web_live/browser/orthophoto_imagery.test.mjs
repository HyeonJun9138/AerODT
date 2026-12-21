// Downloaded orthophoto sheets on the map: the provider the server's description makes, and
// the local layer placed above the V-World satellite layer (ADR 20261119_orthophoto_imagery).
import test from 'node:test';
import assert from 'node:assert/strict';
import {ORTHOPHOTO_URL,createOrthophotoProvider,loadOrthophotoProvider,orthophotoTileUrl} from '../../../../digital_twin/visualization/web/orthophoto_imagery.js';
import {VWorldImagery,VWORLD_SOURCES,LOCAL_OVERLAYS} from '../../../../digital_twin/visualization/web/vworld_imagery.js';
import {NEAR_LAYER_ROLES} from '../../../../digital_twin/visualization/web/space_scene.js';

const meta={schema_version:1,enabled:true,format:'webp',tiling:'web_mercator_xyz',minimum_level:12,maximum_level:19,
  bounds:{west:126.9494,south:37.5495,east:127.0006,north:37.5755},credit:'국토지리정보원 정사영상 (2025)',version:'f9d7',sheets:2};

function harness(){
  const C={
    UrlTemplateImageryProvider:class{constructor(options){this.options=options;}},
    ImageryLayer:class{constructor(provider){this.provider=provider;}},
    Rectangle:{fromDegrees:(west,south,east,north)=>({west,south,east,north})},
    WebMercatorTilingScheme:class{},
    Credit:class{constructor(text){this.text=text;}},
  };
  const layers={items:[],get length(){return this.items.length;},get(index){return this.items[index];},
    add(layer,index){this.items.splice(index??this.items.length,0,layer);},
    remove(layer){this.items=this.items.filter(item=>item!==layer);}};
  const viewer={imageryLayers:layers,scene:{requestRender(){}}};
  return {C,viewer,layers};
}
const names=layers=>layers.items.map(item=>item.name??(item.provider.options.url.startsWith(ORTHOPHOTO_URL)?'ortho':item.provider.options.url.split('/')[5]));
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('the provider asks this server for the package it described, inside the sheets only',()=>{
  const {C}=harness();
  const provider=createOrthophotoProvider(C,meta);
  assert.equal(provider.options.url,'/api/visualization/imagery/orthophoto/{z}/{x}/{y}?v=f9d7');
  assert.equal(orthophotoTileUrl('a b'),'/api/visualization/imagery/orthophoto/{z}/{x}/{y}?v=a%20b');
  assert.deepEqual(provider.options.rectangle,meta.bounds);
  assert.equal(provider.options.minimumLevel,12);assert.equal(provider.options.maximumLevel,19);
  assert.ok(provider.options.hasAlphaChannel,'the faded edge lets the satellite layer through');
  assert.ok(provider.options.tilingScheme instanceof C.WebMercatorTilingScheme);
  assert.equal(provider.options.credit.text,meta.credit);
  assert.equal(createOrthophotoProvider(C,{schema_version:1,enabled:false}),null,'no package, nothing drawn');
  assert.equal(createOrthophotoProvider(C,{...meta,bounds:{...meta.bounds,east:126}}),null);
  assert.equal(createOrthophotoProvider(C,{...meta,version:''}),null);
  assert.equal(createOrthophotoProvider(C,{...meta,minimum_level:20}),null);
});

test('loading reads the description fresh and gives up quietly',async()=>{
  const {C}=harness();const asked=[];
  const provider=await loadOrthophotoProvider(C,{fetch:async(url,options)=>{asked.push([url,options.cache]);return {ok:true,json:async()=>meta};}});
  assert.deepEqual(asked,[[ORTHOPHOTO_URL,'no-store']]);assert.ok(provider);
  assert.equal(await loadOrthophotoProvider(C,{fetch:async()=>({ok:false})}),null);
  assert.equal(await loadOrthophotoProvider(C,{fetch:async()=>{throw new Error('offline');}}),null);
});

test('the orthophoto choice is the satellite layer with the local layer right above it',async()=>{
  assert.deepEqual(VWORLD_SOURCES.ngii_ortho,[['Satellite','jpeg']]);
  assert.equal(typeof LOCAL_OVERLAYS.ngii_ortho,'function');
  const {C,viewer,layers}=harness();const styled=[];
  const imagery=new VWorldImagery(C,viewer,{style:layer=>styled.push(layer),overlays:{ngii_ortho:async c=>createOrthophotoProvider(c,meta)}});
  layers.add({name:'base',aerodtRole:'world_imagery'});layers.add({name:'labels',aerodtRole:'place_labels'});
  imagery.apply('ngii_ortho');
  assert.deepEqual(names(layers),['base','Satellite','labels'],'the satellite layer does not wait for the server');
  await settle();
  assert.deepEqual(names(layers),['base','Satellite','ortho','labels']);
  const ortho=layers.items[2];
  assert.ok(NEAR_LAYER_ROLES.has(ortho.aerodtRole),'hidden from orbit with the national layers');
  assert.equal(styled.length,2,'the same look as the base');
  imagery.apply('vworld_satellite');
  assert.deepEqual(names(layers),['base','Satellite','labels'],'leaving the choice takes the local layer away');
});

test('a choice made while the server is still answering wins over the late layer',async()=>{
  const {C,viewer,layers}=harness();let answer;
  const imagery=new VWorldImagery(C,viewer,{overlays:{ngii_ortho:()=>new Promise(resolve=>{answer=resolve;})}});
  layers.add({name:'base',aerodtRole:'world_imagery'});
  imagery.apply('ngii_ortho');
  imagery.apply('vworld_hybrid');
  answer(createOrthophotoProvider(C,meta));await settle();
  assert.deepEqual(names(layers),['base','Satellite','Hybrid']);
  imagery.apply('ngii_ortho');imagery.destroy();
  answer(createOrthophotoProvider(C,meta));await settle();
  assert.deepEqual(names(layers),['base'],'nothing lands after the map is gone');
  const none=new VWorldImagery(C,viewer,{overlays:{ngii_ortho:async()=>null}});
  none.apply('ngii_ortho');await settle();
  assert.deepEqual(names(layers),['base','Satellite'],'no package: the satellite layer alone');
});
