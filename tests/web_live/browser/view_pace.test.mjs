// How a page finds out that its pictures come late, and what it gives up then: the same on the operations map and in the
// flight room (visualization/web/view_pace.js, globe.js frame).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ViewPace} from '../../../visualization/web/view_pace.js';
import {DisplayResolution} from '../../../visualization/web/display_resolution.js';
import {detailFor} from '../../../visualization/web/detail_grades.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8').replace(/\r\n/g,'\n');
// The names handed over in the first `call({ … })` of a source, nested parts left out.
const names=(source,call)=>{
  let text=source.slice(source.indexOf(call)+call.length).replace(/\/\/[^\n]*/g,''),depth=1,end=0;
  for(;depth;end++)depth+=/[({[]/.test(text[end])?1:/[)}\]]/.test(text[end])?-1:0;
  text=text.slice(0,end-1);
  for(let last;last!==text;)last=text,text=text.replace(/\([^(){}[\]]*\)|\[[^(){}[\]]*\]|\{[^(){}[\]]*\}/g,'');
  return text.split(',').map(part=>part.trim().replace(/^\.\.\..*/,'the summary').replace(/:[\s\S]*$/,'')).filter(Boolean).sort();
};

test('the map and the flight room hand the same readings to the budget of a turning view and to the display',()=>{
  const map=read('visualization/web/globe.js'),room=read('visualization/web/view_pace.js');
  assert.deepEqual(names(room,'display.observe({'),names(map,'this.displayResolution.observe({'));
  // A room has no glide of its own, no travel to a place and no frame that is carried along.
  const only=['approaching','gliding','relative'],asked=names(map,'this.renderBudget?.update(v.camera,{');
  assert.deepEqual(names(room,'budget.update(camera,{'),asked.filter(name=>!only.includes(name)));
  assert.ok(only.every(name=>asked.includes(name)));
  for(const source of [map,room])assert.match(source,/mark=\{budget:[^{}]*mark,display:[^{}]*mark\}/);
  assert.match(room,/this\.card=handheld\?null:new GraphicsTime\(viewer\.scene\);/);
  assert.match(map,/this\.graphicsTime=this\.handheld\?null:new GraphicsTime\(v\.scene\);/);
  const scene=read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene,/this\.viewPace = new ViewPace\(this\.map, this\.displays\[0\], \{handheld: HAND\}\);/);
  assert.match(scene,/this\.viewPace\?\.configure\(\{minimumScale: row\.picture\.moving\}\);/);
  assert.match(scene,/seat: view === 'pilot' \|\| view === 'fpv',/,'no seat gives up pixels while it turns');
});

const listening=()=>({addEventListener(){},removeEventListener(){}});
function viewer({width=1366,height=768}={}){
  const event={addEventListener(){return ()=>{};}};
  return {canvas:{clientWidth:width,clientHeight:height,style:{}},resolutionScale:1,
    scene:{msaaSamples:2,requestRender(){},preRender:event,postRender:event,context:{_gl:{}}},
    camera:{positionWC:{x:0,y:0,z:0},directionWC:{x:1,y:0,z:0},upWC:{x:0,y:0,z:1},frustum:{fov:1}}};
}
const environment=()=>({innerWidth:1366,innerHeight:768,devicePixelRatio:1,setTimeout:()=>1,clearTimeout(){},
  document:{hidden:false,...listening()},...listening(),matchMedia:()=>({matches:false,...listening()})});

test('a room whose pictures come late is graded down and draws the row of a slow display, one that keeps its pace is not',()=>{
  for(const [gap,lean] of [[1000/30,false],[70,true]]){
    const v=viewer(),display=new DisplayResolution(v,{environment:environment()}),pace=new ViewPace(v,display,{handheld:true});
    display.result={status:'measured',samples:24};pace.configure({minimumScale:.7});
    let now=1000;
    for(let k=0;k<400;k++){now+=gap;pace.frame(now,{cpuMs:gap*.9,pose:[0,0,40,0,0,0,0,0,0]});}
    assert.equal(display.lean,lean,`${gap} ms`);
    assert.equal(detailFor('auto',display,{scenes:2,turns:true}).lean,lean);
  }
});

test('pictures left out on purpose and a page that was away are not late ones',()=>{
  const v=viewer(),display=new DisplayResolution(v,{environment:environment()}),pace=new ViewPace(v,display,{handheld:true});
  display.result={status:'measured',samples:24};
  let now=0;
  for(let k=0;k<200;k++){now+=33;if(k%3)pace.skip(now);else pace.frame(now,{pose:[0,0,40,0,0,0,0,0,0]});}
  assert.ok(pace.timing.summary().p75Ms<40);
  now+=60000;pace.frame(now);assert.equal(pace.timing.lastMs,0);
  assert.equal(display.tier,'balanced');
});

test('what one view has found its display to keep up with is what the next one of the page starts with',async()=>{
  const first=new DisplayResolution(viewer(),{environment:environment(),sample:async()=>({status:'measured',samples:24,p50Ms:16,p75Ms:17})});
  await first.calibrate();
  assert.equal(first.tier,'fast');
  const open=()=>new DisplayResolution(viewer(),{environment:environment(),sample:async()=>{throw Error('not measured again');}});
  const second=open();
  assert.equal(second.recall(),true);assert.equal(second.tier,'fast');assert.equal(second.result.status,'measured');
  second.lowerTo('constrained',5000);
  const third=open();
  assert.equal(third.recall(),true);assert.equal(third.tier,'constrained');
  // Only 자동 goes by it.
  third.setMode('sharp');assert.equal(third.recall(),false);
  // A new measurement takes its place.
  await first.calibrate();third.setMode('auto');third.recall();assert.equal(third.tier,'fast');
});
