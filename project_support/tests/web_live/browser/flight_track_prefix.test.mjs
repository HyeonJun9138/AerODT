// The flown track is fetched whole every few seconds; the points already
// converted under the same surface references are kept, and only the new tail
// is converted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightTrackLayer} from '../../../../digital_twin/visualization/web/flight_track_layer.js';

function fixture({maximumPoints=900,surfaceRevision=()=>0,surfaceOffset=null,load=async()=>null}={}){
 const converted=[];
 const offsets=[];
 const C={
  PolylineCollection:class{constructor(){this.items=[];}add(p){this.items.push(p);return p;}remove(){return true;}},
  Cartesian3:{fromDegrees:(lon,lat,alt)=>{const p={lon,lat,alt};converted.push(p);return p;},
    equals:(a,b)=>a?.lon===b?.lon&&a?.lat===b?.lat&&a?.alt===b?.alt},
  Cartographic:{fromDegrees:(lon,lat,alt)=>({longitude:lon,latitude:lat,height:alt})},
  Color:{fromCssColorString:()=>({withAlpha(){return {};}}),BLACK:{withAlpha(){return {};}}},
  Material:{fromType:()=>({})},
 };
 const viewer={scene:{primitives:{add:p=>p,remove:()=>true},requestRender(){}}};
 const layer=new FlightTrackLayer(C,viewer,{load,maximumPoints,surfaceRevision,
  surfaceOffset:surfaceOffset??((reference,cartographic)=>{offsets.push(reference.vertiport_id);return reference.altitude_m*.001;})});
 return {layer,converted,offsets};
}
const rows=(n,start=0)=>Array.from({length:n},(_,i)=>[127+(start+i)*1e-4,37.5+(start+i)*1e-4,300+(start+i),start+i]);

test('a longer answer with the same beginning converts only what was added',()=>{
 const f=fixture();
 const references={origin:{vertiport_id:'VP1',altitude_m:12}};
 const first=f.layer.positions(rows(500),references);
 assert.equal(first.length,500);
 assert.equal(f.converted.length,500);
 const second=f.layer.positions(rows(520),references);
 assert.equal(second.length,520);
 assert.equal(f.converted.length,520,'twenty new points were converted, not 520');
 for(let i=0;i<500;i++)assert.equal(second[i],first[i],'the same Cartesian objects as before');
 assert.equal(f.offsets.length,520,'one surface correction per point per reference, as before');
 assert.notEqual(second,first,'a new array each time');
});

test('an unchanged fetched trail does not rewrite Cesium positions, but a new tail does',async()=>{
  let points=rows(500);
  const f=fixture({load:async()=>({points})});
  const selected={entity_id:'scenario:UAM1',kind:'uam'};
  await f.layer.show(selected,{force:true});
  const line=f.layer.line,first=line.positions;
  let writes=0,current=first;
  Object.defineProperty(line,'positions',{
    get:()=>current,
    set:value=>{writes++;current=value;},
  });
  points=rows(500);
  await f.layer.show(selected,{force:true});
  assert.equal(writes,0,'an identical server answer must not dirty Cesium Polyline buffers');
  assert.equal(line.positions,first,'the already drawn history stays in place');
  points=rows(501);
  await f.layer.show(selected,{force:true});
  assert.equal(writes,1,'an actual new point still extends the history');
  assert.equal(line.positions.length,501);
  f.layer.destroy();
});

test('an unchanged thinned trail also retains its Cesium polyline',async()=>{
  const points=rows(600);
  const f=fixture({maximumPoints:50,load:async()=>({points})});
  const selected={entity_id:'scenario:UAM1',kind:'uam'};
  await f.layer.show(selected,{force:true});
  const line=f.layer.line,first=line.positions;
  let writes=0;
  Object.defineProperty(line,'positions',{
    get:()=>first,
    set:()=>{writes++;},
  });
  await f.layer.show(selected,{force:true});
  assert.equal(writes,0,'the separately converted true endpoint is not a visual change');
  f.layer.destroy();
});

test('a full 900-point moving trail reuses the overlapping coordinates after its oldest point expires',()=>{
 const f=fixture();
 const first=f.layer.positions(rows(900),null);
 assert.equal(f.converted.length,900);
 const next=f.layer.positions(rows(900,1),null);
 assert.equal(next.length,900);
 assert.equal(f.converted.length,901,'only the new tail point needs a world-coordinate conversion');
 for(let i=0;i<899;i++)assert.equal(next[i],first[i+1],`overlapping point ${i} keeps its world coordinate`);
 assert.equal(next.at(-1).lon,rows(900,1).at(-1)[0]);
});

test('a changed point or surface reference converts the affected prefix afresh',()=>{
 const f=fixture();
 const references={origin:{vertiport_id:'VP1',altitude_m:12}};
 f.layer.positions(rows(100),references);
 const edited=rows(100);edited[40][2]+=1;
 const again=f.layer.positions(edited,references);
 assert.equal(f.converted.length,160,'the forty points before the edit were kept; the rest were made again');
 assert.ok(Math.abs(again[39].alt-(339+.012))<1e-9,'the kept point carries its surface correction: '+again[39].alt);
 assert.ok(Math.abs(again[40].alt-(341+.012))<1e-9,'the edited point was converted afresh: '+again[40].alt);
 f.layer.positions(rows(100),{origin:{vertiport_id:'VP1',altitude_m:13}});
 assert.equal(f.converted.length,260,'another reference is another conversion of every point');
});

test('a resolved deck height change redraws the selected track without a new server answer',async()=>{
 let revision=0,lift=0;
 const f=fixture({surfaceRevision:()=>revision,surfaceOffset:()=>lift,
  load:async()=>({points:rows(4),surface_references:{origin:{vertiport_id:'VP1',altitude_m:12}}})});
 await f.layer.show({entity_id:'scenario:UAM1',kind:'uam'});
 const line=f.layer.line,first=line.positions;
 assert.equal(first[0].alt,300);
 lift=32;revision++;
 assert.equal(f.layer.update(),true,'the terrain placement, not a fetch, invalidates the drawn height');
 assert.equal(f.layer.line,line,'the existing line is updated rather than replaced');
 assert.notEqual(line.positions,first);
 assert.equal(line.positions[0].alt,332);
 assert.equal(f.converted.length,8,'all cached coordinates that used the old deck are corrected');
 assert.equal(f.layer.update(),false,'an unchanged deck does not dirty the line every frame');
 assert.equal(f.converted.length,8);
});

test('a different vertiport settling does not invalidate the selected track',async()=>{
 let own=0,other=0;
 const f=fixture({surfaceRevision:references=>references.map(reference=>
  reference.vertiport_id==='VP1'?own:other).join('|'),
  load:async()=>({points:rows(4),surface_references:{origin:{vertiport_id:'VP1',altitude_m:12}}})});
 await f.layer.show({entity_id:'scenario:UAM1',kind:'uam'});
 const old=f.layer.line.positions;
 other++;
 assert.equal(f.layer.update(),false,'unrelated terrain loading must not dirty this line');
 assert.equal(f.layer.line.positions,old);
 assert.equal(f.converted.length,4);
 own++;
 assert.equal(f.layer.update(),true);
 assert.equal(f.converted.length,8);
});

test('a thinned track keeps sampled prefix until its stride changes',()=>{
 const thin=fixture({maximumPoints:50});
 const first=thin.layer.positions(rows(120),null);
 assert.equal(first.length,41,'forty every-third samples plus the true endpoint');
 assert.equal(thin.converted.length,41);
 const longer=thin.layer.positions(rows(125),null);
 assert.equal(longer.length,43,'two more samples and the new endpoint');
 assert.equal(thin.converted.length,44,'only two new sampled points and the endpoint were converted');
 assert.equal(longer[0],first[0]);
 assert.equal(longer[39],first[39]);
 assert.equal(longer.at(-1).lon,rows(125).at(-1)[0]);
 thin.layer.positions(rows(151),null);
 assert.equal(thin.converted.length,83,'a new sampling stride rebuilds all 38 samples and the endpoint');
});

test('a changed sampled point invalidates the thinned suffix even when rows are reused',()=>{
 const f=fixture({maximumPoints:50});
 const track=rows(120);
 const first=f.layer.positions(track,null);
 track[6][2]+=7;
 const changed=f.layer.positions(track,null);
 assert.equal(changed[0],first[0]);
 assert.equal(changed[1],first[1]);
 assert.notEqual(changed[2],first[2]);
 assert.equal(changed[2].alt,first[2].alt+7);
 assert.equal(f.converted.length,80,'38 affected samples and the live endpoint were rebuilt');
});

test('a long replay answer converts only new sampled points, not the old 900-point shape',()=>{
 const f=fixture();
 f.layer.positions(rows(3000),null);
 assert.equal(f.converted.length,751);
 const next=f.layer.positions(rows(3020),null);
 assert.equal(f.converted.length,757,'five new sampled points and the current endpoint');
 assert.equal(next.at(-1).lon,rows(3020).at(-1)[0]);
});

test('deselecting a long track releases its converted coordinate cache',()=>{
 const f=fixture();
 f.layer.positions(rows(3000),null);
 assert.equal(f.layer.converted.world.length,750);
 f.layer.clear();
 assert.equal(f.layer.converted,null);
});

test('switching selection does not retain the previous aircraft cache while loading',async()=>{
 const f=fixture();
 f.layer.positions(rows(3000),null);
 await f.layer.show({entity_id:'scenario:UAM2',kind:'uam'});
 assert.equal(f.layer.converted,null);
});

test('an invalid row still fails the whole answer, whatever was kept',()=>{
 const f=fixture();
 f.layer.positions(rows(10),null);
 const broken=rows(12);broken[11]=[127,'x',3,11];
 assert.equal(f.layer.positions(broken,null),null);
 const nan=rows(12);nan[11][1]=NaN;
 assert.equal(f.layer.positions(nan,null),null);
 assert.equal(f.layer.positions(rows(12),null).length,12);
});
