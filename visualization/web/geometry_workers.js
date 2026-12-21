// Cesium 1.143 Primitive splits even the small walls and centre lines
// across hardwareConcurrency - 1 processors. On a 32-thread host a map
// entry started 31 copies of the same 24-module geometry worker.
//
// Reuse four of Cesium's OWN unthrottled processors. The original task
// boundaries, typed transfers and promises remain unchanged. In particular
// Primitive still receives its results in the order of Promise.all. Never
// share the combine, terrain, model decoder or application workers.
const WIDTH=4;
// `width`: how many are shared. Each worker is a JS heap of its own in the page's process, so a handheld page
// (memory_class.js) is given two.
export function shareGeometryWorkers(C,scene,enabled=()=>true,width=WIDTH){
  width=Number.isInteger(width)&&width>0?Math.min(width,WIDTH):WIDTH;
  const proto=C?.TaskProcessor?.prototype;
  const schedule=proto?.scheduleTask,render=scene?.render;
  if(!/^1\.143(?:\.0)?$/.test(C?.VERSION)||typeof schedule!=='function'||
     !Object.getOwnPropertyDescriptor(proto,'scheduleTask')?.writable||
     typeof render!=='function'||!Object.isExtensible(scene))return ()=>{};
  const own=Object.hasOwn(scene,'render');
  const workers=[];
  let cursor=0,closed=false;
  function submit(parameters,transfers){
    const jobs=parameters?.subTasks;
    if(this._workerPath!=='createGeometry'||this._maximumActiveTasks!==Infinity||
       !Array.isArray(jobs)||!jobs.length||jobs.some(j=>!j?.moduleName||j.modulePath))
      return schedule.call(this,parameters,transfers);
    if(workers.length<width&&!workers.includes(this))workers.push(this);
    const worker=workers[cursor++%workers.length];
    return schedule.call(worker,parameters,transfers);
  }
  // Limit the adaptation to the synchronous draw of this scene. Even a
  // failed shader or an exception must leave the stock engine installed.
  function draw(...args){
    if(closed||proto.scheduleTask!==schedule||!enabled())return render.apply(this,args);
    proto.scheduleTask=submit;
    try{return render.apply(this,args);}
    finally{proto.scheduleTask=schedule;}
  }
  try{scene.render=draw;}catch{return ()=>{};}
  return ()=>{
    if(closed)return;
    closed=true;
    if(scene.render===draw){
      if(own)scene.render=render;
      else delete scene.render;
    }
    workers.length=0;
  };
}
