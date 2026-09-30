import test from 'node:test';
import assert from 'node:assert/strict';
import {BuildingStreamingDiagnostics} from '../../../../digital_twin/visualization/web/building_streaming_diagnostics.js';

const url=i=>`http://localhost/api/visualization/vworld/3d/Seoul/${i}.b3dm?key=never-retain`;
function event(){const listeners=new Set();return {listeners,addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);},emit(...args){for(const fn of listeners)fn(...args);}};}
function fixture(){
  const tiles={loadProgress:event(),tileLoad:event(),tileFailed:event(),tileVisible:event(),
    tilesLoaded:false,show:true,totalMemoryUsageInBytes:2*1048576,maximumScreenSpaceError:8,memoryAdjustedScreenSpaceError:10};
  let observer,time=0;
  class Observer {constructor(fn){this.fn=fn;observer=this;}observe(options){this.options=options;}disconnect(){this.disconnected=true;}}
  const diag=new BuildingStreamingDiagnostics(tiles,{clock:()=>time,Observer});
  return {tiles,diag,observer,advance:()=>{time+=2000;}};
}
test('reports real progress without changing tiles and bounds visible history',()=>{
  const {tiles,diag,advance}=fixture();
  tiles.loadProgress.emit(4,2);tiles.tileLoad.emit();tiles.tileFailed.emit();
  for(let i=0;i<50;i++)tiles.tileVisible.emit({content:{url:url(i)},geometricError:5});
  const s=diag.snapshot();
  assert.deepEqual([s.pending,s.processing,s.loaded,s.failed,s.memoryMiB,s.error,s.memoryError],[4,2,1,1,2,8,10]);
  assert.equal(s.visible.length,32);assert.equal(s.visible[0].path,'Seoul/18.b3dm');
  assert.ok(!JSON.stringify(s).includes('never-retain'));
  advance();assert.equal(diag.snapshot().visible.length,0);
});
test('keeps only recent provider timings and releases every event listener',()=>{
  const {tiles,diag,observer}=fixture();
  observer.fn({getEntries:()=>[{name:'https://example.test/other?secret=abc'},...Array.from({length:40},(_,i)=>({name:url(i),duration:10.4,transferSize:100,responseStatus:200}))]});
  const requests=diag.snapshot().requests;
  assert.equal(requests.length,24);assert.equal(requests[0].path,'Seoul/16.b3dm');
  assert.equal(requests[0].ms,10);
  diag.destroy();assert.ok(observer.disconnected);
  for(const name of ['loadProgress','tileLoad','tileFailed','tileVisible'])assert.equal(tiles[name].listeners.size,0);
  assert.equal(diag.snapshot().requests.length,0);
});

test('visible-tile diagnostics do not reread URLs on every render frame',()=>{
  const {tiles,diag}=fixture();let reads=0;
  const tile={content:{get url(){reads++;return url(0);}},geometricError:0};
  for(let i=0;i<60;i++)tiles.tileVisible.emit(tile);
  assert.equal(reads,1);assert.equal(diag.snapshot().visible.length,1);
});

test('timings of tiles fetched in a worker are recorded like the page\'s own, and released',()=>{
  const tiles={loadProgress:event(),tileLoad:event(),tileFailed:event(),tileVisible:event()};
  const listeners=new Set(),requestTimings={onTiming(fn){listeners.add(fn);return ()=>listeners.delete(fn);}};
  const diag=new BuildingStreamingDiagnostics(tiles,{Observer:null,requestTimings});
  for(const fn of listeners)fn({name:url(7),duration:31.6,transferSize:5000,responseStatus:200});
  for(const fn of listeners)fn({name:'https://example.test/other?secret=abc',duration:1});
  assert.deepEqual(diag.snapshot().requests,[{path:'Seoul/7.b3dm',ms:32,bytes:5000,status:200}]);
  diag.destroy();assert.equal(listeners.size,0);
});
