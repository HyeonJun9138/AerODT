// What a vertiport's day starts from: the taxi measured on its deck, the deck drawn small, the aircraft already parked, and
// who waits for a landing. The pages themselves: design_pages.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {emptyDesign,addItem,addLink} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_model.js';
import {taxiLengths,sketchOf,deckSketch,spell} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/turnaround_flow.js';
import {parkedOn} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js';
import {replayMoment} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/playback.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
// Elements that keep their listeners, so a press on the deck drawing can be made.
const listening={...fakeDocument,
  createElement(tag){return withListeners(new FakeElement(tag));},
  createElementNS(_namespace,tag){return withListeners(new FakeElement(tag));}};
function withListeners(node){
  node.listeners={};node.addEventListener=(type,fn)=>{(node.listeners[type]??=[]).push(fn);};node.removeEventListener=()=>{};
  return node;
}
const all=(root,predicate)=>[...root.walk()].filter(predicate);

// A deck: one landing pad, one departure pad, two stands, all through a junction 30 m away.
function deck(){
  let d=emptyDesign('T');
  d=addItem(d,'fato',0,40).design;d=addItem(d,'fato',40,40).design;
  d=addItem(d,'stand',-30,0).design;d=addItem(d,'stand',30,0).design;d=addItem(d,'node',0,0).design;
  d={...d,fatos:[{...d.fatos[0],role:'landing'},{...d.fatos[1],role:'takeoff'}]};
  for(const [a,b] of [['F1','J1'],['F2','J1'],['J1','G1'],['J1','G2']])d=addLink(d,a,b).design;
  return d;
}

test('the taxi a deck makes is measured over its drawn links, never through another pad',()=>{
  const d=deck(),lengths=taxiLengths(d);
  // F1 to J1 is 40 m, J1 to either stand 30 m: 70 m in; out, each stand to F2 is 30 + 56.6 m.
  assert.equal(Math.round(lengths.in_m),70);
  assert.equal(Math.round(lengths.out_m),Math.round(30+Math.hypot(40,40)));
  const cut={...d,links:d.links.filter(l=>l.to!=='G2'&&l.from!=='G2')};
  assert.equal(Math.round(taxiLengths(cut).in_m),70,'a stand with no way to it is left out of the mean');
  assert.deepEqual(taxiLengths(emptyDesign('none')),{in_m:null,out_m:null});
  assert.deepEqual([spell(45),spell(600),spell(605),spell(NaN)],['45초','10분','10분 5초','—']);
});

test('the parked aircraft of a study saved before stands were named stay on the first stands',()=>{
  const d=deck();
  assert.deepEqual(parkedOn({initial_aircraft:1,initial_ready_s:300,initial_stands:null},d).initial_stands,[{stand:'G1',ready_s:300}]);
  assert.deepEqual(parkedOn({initial_aircraft:0},d).initial_stands,[]);
  const named={initial_stands:[{stand:'G2',ready_s:0}]};
  assert.equal(parkedOn(named,d),named,'named stands are kept as they are');
  // On the small deck drawing a parked stand shows its aircraft, an empty one its name.
  const sketch=sketchOf(d),svg=deckSketch(listening,sketch,{parked:new Set(['G2']),onStand:()=>{}});
  const stands=all(svg,n=>n.className==='tf-deck__stand'||n.attributes.class==='tf-deck__stand');
  assert.deepEqual(stands.map(n=>n.attributes['aria-pressed']),['false','true']);
  assert.ok(all(stands[1],n=>n.attributes.class==='tf-deck__craft').length);
  assert.equal(all(stands[0],n=>n.attributes.class==='tf-deck__id')[0].textContent,'G1');
});

test('an arrival that gives up waiting leaves the landing queue when it goes elsewhere',()=>{
  const d=deck();
  const result={design:d,operations:{landing_s:60,takeoff_s:45,taxi_speed_mps:1.5},timeline:{window_s:3600,flights:[
    {aircraft:'A001',requested_s:0,landing_s:null,diverted_s:300,arrival_fato:null,stand:null}]}};
  assert.equal(replayMoment(result,100).waiting.length,1);
  assert.equal(replayMoment(result,301).waiting.length,0);
});
