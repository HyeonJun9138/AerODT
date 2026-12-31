// The shared orbit scene: which links get a line, how a line looks, and what a click names.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LINK_COLOURS,OrbitScene,SATELLITE_COLOURS,drawnLinks,linkLook,pickedId} from '../../../visualization/web/orbit_scene.js';

test('a covered orbit view still paints the Earth on arrival and releases each wait',async()=>{
  let covered=true;
  const scene=new OrbitScene({},{},{covered:()=>covered});
  const listeners=new Set();
  scene.widget={scene:{globe:{tilesLoaded:true},requestRender(){},postRender:{
    addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);}
  }}};
  assert.equal(scene.resting(),true);
  const first=scene.waitForEarth(),second=scene.waitForEarth();
  assert.equal(scene.resting(),false);
  await Promise.resolve();
  for(const listener of listeners)listener();
  assert.equal(scene.resting(),false);
  for(const listener of listeners)listener();
  assert.deepEqual(await Promise.all([first,second]),[true,true]);
  assert.equal(scene.resting(),true);
  assert.equal(await scene.waitForEarth(1),false);
  assert.equal(listeners.size,0);
  assert.equal(scene.resting(),true);
  covered=false;
  assert.equal(scene.resting(),false);
  assert.equal(new OrbitScene({},{}).resting(),false);
});

test('only links that are up, or cut by a fault, are drawn',()=>{
  const links=[{a:'A',b:'B',available:true},{a:'A',b:'C',available:false},{a:'B',b:'C',available:false,fault:true}];
  assert.deepEqual(drawnLinks(links).map(link=>link.b),['B','C']);
  assert.deepEqual(drawnLinks(),[]);
});

test('a link carrying data stands out, a ground link reads stronger than one between satellites, a fault is marked',()=>{
  assert.deepEqual(linkLook({kind:'isl',available:true}),{colour:LINK_COLOURS.isl,alpha:.32,width:1});
  assert.deepEqual(linkLook({kind:'ground',available:true}),{colour:LINK_COLOURS.ground,alpha:.7,width:1.5});
  assert.equal(linkLook({kind:'isl',available:true,active:true}).colour,LINK_COLOURS.active);
  assert.equal(linkLook({kind:'ground',fault:true,active:true}).colour,LINK_COLOURS.fault,'a fault is said before anything else');
  assert.deepEqual(Object.keys(SATELLITE_COLOURS),['sim','em','sw','dead']);
});

test('a click names the first thing under it that has a name, past any line lying across it',()=>{
  const line={primitive:{}},dot={id:'SAT-07'},station={id:{id:'GS-JEJU'}};
  assert.equal(pickedId([line,dot,station]),'SAT-07');
  assert.equal(pickedId([line,{id:undefined},station]),'GS-JEJU');
  assert.equal(pickedId([line]),null);assert.equal(pickedId(),null);assert.equal(pickedId([{id:''},{id:{}}]),null);
});

test('the visible footprint is selectable even when the pick pass misses its fill; a station wins',()=>{
  const view=new OrbitScene({},{});
  view.setFrame({targets:[{id:'large',latitude_deg:0,longitude_deg:178,radius_km:600},
    {id:'near',latitude_deg:0,longitude_deg:179,radius_km:250}]});
  const scene={drillPick:()=>[],camera:{pickEllipsoid:p=>p},
    globe:{ellipsoid:{maximumRadius:6378137,cartesianToCartographic:p=>p}}};
  view.widget={scene};
  const inside={latitude:0,longitude:-179*Math.PI/180};
  assert.equal(view.pickAt(inside),'near','across the date line, nearest overlapping centre');
  assert.equal(view.pickAt({latitude:0,longitude:0}),null,'outside');
  assert.equal(view.pickAt(undefined),null,'sky');
  scene.drillPick=()=>[{id:{id:'GS'}}];
  assert.equal(view.pickAt(inside),'GS');
});

test('the orbit cover waits for a rendered Earth, drops its listener on exit and cannot hang on missing imagery',async()=>{
  const view=new OrbitScene({},{});
  let frame=null,clear,finished=false;
  view.widget={scene:{requestRender(){},globe:{tilesLoaded:false},postRender:{
    addEventListener(fn){frame=fn;return ()=>{frame=null;};},
  }}};
  view.space={manifestReady:new Promise(resolve=>{clear=resolve;})};
  const ready=view.waitForEarth().then(value=>{finished=true;return value;});
  await Promise.resolve();
  assert.equal(frame,null);
  clear();await Promise.resolve();
  frame();await Promise.resolve();
  assert.equal(finished,false);
  view.widget.scene.globe.tilesLoaded=true;
  frame();frame?.();
  assert.equal(await ready,true);
  assert.equal(frame,null);
  const abandoned=view.waitForEarth();
  await Promise.resolve();
  for(const cleanup of view.cleanups.splice(0))cleanup();
  assert.equal(await abandoned,false);
  assert.equal(frame,null);
  view.space.manifestReady=new Promise(()=>{});
  assert.equal(await view.waitForEarth(1),false,'a stalled imagery catalogue cannot hide the rest of the editor');
});

test('constructing draws nothing, and a frame given before the scene is up is kept for it',()=>{
  const scene=new OrbitScene({},{}, {view:{height:3e7}});
  assert.equal(scene.widget,null);
  assert.deepEqual(scene.rest,{longitude:127,latitude:22,height:3e7},'the resting view can be set, the rest stays');
  scene.setFrame({satellites:[{id:'SAT-01',position_ecef_m:[1,2,3]}]});
  scene.setFrame({links:[]});
  assert.deepEqual(Object.keys(scene.frame),['satellites','links']);
  scene.select('SAT-01');scene.home();scene.close();
  assert.equal(scene.selected,'SAT-01');
});
