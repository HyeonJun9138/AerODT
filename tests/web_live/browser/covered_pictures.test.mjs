// The loading screens move evenly: what stands behind them leaves the graphics thread free (docs/adr/20270103_entry_scenes.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {COVERED_EVERY,spareCovered} from '../../../visualization/web/covered_pictures.js';
import {waitForInitialView} from '../../../visualization/web/initial_view.js';

const file=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
const signal=()=>{const all=new Set();return {addEventListener:fn=>{all.add(fn);return ()=>all.delete(fn);},raise:()=>[...all].forEach(fn=>fn()),get size(){return all.size;}};};
const scene=()=>({preRender:signal(),postRender:signal(),renderError:signal(),requestRender(){}});

test('behind a cover one picture of six is drawn in full, every one once the view is whole or the cover is gone',()=>{
  const own=scene();let covered=true;
  const undo=spareCovered(own,()=>covered),drawn=count=>Array.from({length:count},()=>{own.preRender.raise();return own.debugCommandFilter?own.debugCommandFilter({}):true;});
  assert.equal(COVERED_EVERY,6);
  assert.deepEqual(drawn(8),[false,false,false,false,false,true,false,false]);
  own.aerodtWhole=true;assert.deepEqual(drawn(3),[true,true,true]);assert.equal(own.aerodtSpare,false);assert.equal(own.aerodtSparing,false);
  own.aerodtWhole=false;assert.deepEqual(drawn(1),[false]);
  covered=false;assert.deepEqual(drawn(3),[true,true,true]);assert.equal(own.debugCommandFilter,undefined);
  const mine=()=>true;own.debugCommandFilter=mine;drawn(2);assert.equal(own.debugCommandFilter,mine,'a filter of somebody else stays');
  own.debugCommandFilter=undefined;covered=true;drawn(1);undo();
  assert.equal(own.debugCommandFilter,undefined);assert.equal(own.preRender.size,0);assert.equal(own.aerodtSpare,false);
});

test('a second caller and a scene without events change nothing',()=>{
  const own=scene();spareCovered(own,()=>true);const again=spareCovered(own,()=>true);
  assert.equal(own.preRender.size,1);again();assert.equal(own.preRender.size,1);
  assert.doesNotThrow(()=>spareCovered(undefined,()=>true)());
});

test('the view counts as settled only after pictures that were drawn in full',async()=>{
  const own=scene();let clock=0,ready=false,settled=false;
  const waiting=waitForInitialView({scene:own,stableMs:100,now:()=>clock,isVisible:()=>true,onVisibilityChange:()=>()=>{},setTimer:()=>1,clearTimer(){},
    read:()=>({imagery:'ready',terrain:'ready',tilesLoaded:ready})}).then(()=>{settled=true;});
  const picture=async spare=>{own.aerodtSpare=spare;clock+=40;own.postRender.raise();await null;};
  await picture(true);assert.equal(own.aerodtWhole,false);
  ready=true;await picture(true);assert.equal(own.aerodtWhole,true,'from now on every picture is drawn in full');
  await picture(true);await picture(true);await picture(true);assert.equal(settled,false);
  await picture(false);await picture(false);assert.equal(settled,false);
  await picture(false);await waiting;assert.equal(settled,true);assert.equal(own.aerodtWhole,false);
});

test('the map and the flight room draw less behind their covers, and neither needs an extra stage for flat values',()=>{
  const map=file('visualization/web/globe.js'),room=file('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(map,/spareCovered\(v\.scene,\(\)=>this\.covers>0/);
  assert.match(room,/spareCovered\(viewer\.scene, \(\) => this\.preparing && /);
  for(const source of [map,room])assert.match(source,/spareCovered\([^\n]+status ?!== ?'sampling'/,'the display is measured by whole pictures');
  assert.match(map,/displayResolution\.observe\([\s\S]{0,420}aerodtSparing/,'and not by those that are left out');
  for(const source of [map,room])assert.match(source,/firstCornerSpeaks\(/);
});

test('no corner is handed over as whole numbers: ANGLE would translate its program again in the first draw',()=>{
  const groves=file('visualization/web/groves.js'),infill=file('visualization/web/city_infill.js'),bus=file('visualization/web/river_bus.js');
  assert.match(groves,/corners=new Float32Array\(PIECE\*16\)/);
  assert.doesNotMatch(groves,/cornerBuffer,componentsPerAttribute:4,componentDatatype:C\.ComponentDatatype\.BYTE/);
  assert.match(infill,/part\(0,4,C\.ComponentDatatype\.SHORT,0,true\)/);assert.match(infill,/floor\(place\*32767\.\+\.5\)/);
  assert.match(bus,/componentDatatype:SHORT,normalize:true/);assert.match(file('visualization/web/river_bus_shader.js'),/floor\(corner\*32767\.\+\.5\)/);
  // The shares give the whole numbers back exactly, as the graphics card reads them in single precision.
  for(let whole=-32767;whole<=32767;whole+=7)assert.equal(Math.floor(Math.fround(Math.fround(whole/32767)*32767)+.5),whole);
});

test('the line of every loading is pushed along by the browser, never made longer by the page',()=>{
  const css=file('platform/web/loading.css');
  assert.doesNotMatch(css,/transition:width/);assert.doesNotMatch(css,/width:var\(--(?:loading|arrival|models)/);
  const line=css.match(/:is\(#loading-progress,\.domain-arrival__progress,\.operations-loading-bar,\.stage-loading \.adt-loader__bar\)::after\{([^}]+)\}/)[1];
  assert.match(line,/width:100%/);assert.match(line,/translate:calc\(var\(--loading-progress,var\(--arrival-progress,0%\)\) - 100%\)/);
  assert.match(css,/@keyframes loading-sweep\{from\{transform:/);assert.match(css,/transition:translate 1\.4s/);
});
