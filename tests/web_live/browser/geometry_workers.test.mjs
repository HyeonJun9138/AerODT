import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {shareGeometryWorkers} from '../../../visualization/web/geometry_workers.js';

function engine(){
  const used=new Set(),calls=[];
  class TaskProcessor {
    constructor(i,name='createGeometry'){
      this._workerPath=name;
      this._maximumActiveTasks=Infinity;
      this.i=i;
    }
    scheduleTask(p,buffers){
      used.add(this);
      calls.push({lane:this.i,p,buffers});
      return Promise.resolve(p);
    }
  }
  const C={TaskProcessor,VERSION:'1.143.0'};
  const queue=Array.from({length:31},(_,i)=>new TaskProcessor(i));
  const work=queue.map((p,i)=>({subTasks:[{moduleName:'createWallGeometry',order:i}]}));
  const transfers=work.map(()=>[new ArrayBuffer(8)]);
  const batch=()=>queue.map((p,i)=>p.scheduleTask(work[i],transfers[i]));
  const scene={render(callback){return callback.call(this)}};
  return {C,scene,queue,work,transfers,used,calls,batch};
}

test('31 small shape batches use four existing workers with result order and transfers unchanged',async()=>{
  const {C,scene,queue,work,transfers,used,calls,batch}=engine();
  const original=scene.render,submit=C.TaskProcessor.prototype.scheduleTask;
  const release=shareGeometryWorkers(C,scene);
  const promises=scene.render(batch);
  assert.equal(C.TaskProcessor.prototype.scheduleTask,submit);
  assert.equal(used.size,4);
  assert.deepEqual(await Promise.all(promises),work);
  assert.equal(calls.length,31);
  calls.forEach(({p,buffers},i)=>{assert.equal(p,work[i]);assert.equal(buffers,transfers[i])});
  const counts=[...used].map(p=>calls.filter(c=>c.lane===p.i).length);
  assert.ok(Math.max(...counts)-Math.min(...counts)<=1);
  scene.render(batch);assert.equal(used.size,4);
  queue[21].scheduleTask(work[1]);assert.equal(calls.at(-1).lane,21,'unrelated scene outside the draw');
  release();release();assert.equal(scene.render,original);
});

test('leave terrain, B3DM, custom workers, throttled tasks and a failed render alone',()=>{
  const {C,scene,queue,work,calls,batch}=engine();
  const submit=C.TaskProcessor.prototype.scheduleTask,release=shareGeometryWorkers(C,scene);
  assert.throws(()=>scene.render(function(){
    assert.equal(this,scene);
    batch();
    queue[8]._maximumActiveTasks=3;
    queue[8].scheduleTask(work[0]);
    new C.TaskProcessor(40,'combineGeometry').scheduleTask(work[0]);
    new C.TaskProcessor(41,'createVerticesFromHeightmap').scheduleTask({});
    new C.TaskProcessor(42,'decodeDraco').scheduleTask({});
    queue[16].scheduleTask({subTasks:[{modulePath:'/local/shape.js'}]});
    queue[17].scheduleTask({other:[]});
    throw Error('test draw');
  }),/test draw/);
  assert.equal(C.TaskProcessor.prototype.scheduleTask,submit);
  assert.deepEqual(calls.slice(-6).map(c=>c.lane),[8,40,41,42,16,17]);
  release();
});

test('the two city flight views reuse geometry processors and release them separately',async()=>{
  const source=readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js',import.meta.url),'utf8');
  const setup=source.slice(source.indexOf('this.lightingLinks ='),source.indexOf('this.lightingLinks.push'));
  assert.match(setup,/shareGeometryWorkers\(C,scene,undefined,HAND\?2:undefined\)/);
  assert.match(setup,/releaseGeometry\(\)/);
  const {C,scene,used,batch,work}=engine(),feed={render:scene.render};
  const release=shareGeometryWorkers(C,scene,undefined,2);
  const releaseFeed=shareGeometryWorkers(C,feed,undefined,2);
  for(const view of [scene,feed]){
    assert.deepEqual(await Promise.all(view.render(batch)),work);
    assert.equal(used.size,2);
  }
  releaseFeed();
  scene.render(batch);assert.equal(used.size,2);
  release();
  scene.render(batch);assert.equal(used.size,31);
});

test('unsupported builds preserve the native scheduler and render property',()=>{
  for(const override of [{VERSION:'1.144'},{TaskProcessor:null},{}]){
    const {C,scene,batch,used}=engine();
    const original=scene.render;
    if(!Object.keys(override).length)Object.freeze(C.TaskProcessor.prototype);
    const release=shareGeometryWorkers({...C,...override},scene);
    scene.render(batch);
    assert.equal(used.size,31);
    assert.equal(scene.render,original);
    release();
  }
});
