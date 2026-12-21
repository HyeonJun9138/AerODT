import {prepareModel,surfaceSolution} from './surface_job.js';
import {airframeBarrier} from './airframe_clearance.js';
import {integrateTraces,tracePacket,traceFields,joinTraces,packTraces} from './trace_batch.js';

// Only the parent runs the pressure solver. Each child owns a read-only
// triangle index and receives one snapshot of the strengths per solve.
let model,lane,layout;
const pool=[],cache={};
function shutdown(){
  for(const job of pool){
    job.worker.terminate();
    job.fail?.();
  }
  pool.length=0;
}
function startLanes(meshes,solids,compact){
  const limit=navigator.deviceMemory<=4?2:4;
  const count=compact?0:Math.min(limit,Math.floor((navigator.hardwareConcurrency||1)/3));
  if(count<2||navigator.deviceMemory<4||typeof Worker==='undefined')return;
  try{
    const skin=meshes.map(({pos,idx})=>({pos,idx}));
    for(let i=0;i<count;i++){
      const worker=new Worker(import.meta.url,{type:'module'});
      const job={worker};
      pool.push(job);
      worker.onmessageerror=shutdown;
      worker.onerror=e=>{e.preventDefault();shutdown();};
      worker.postMessage({lane:i,count,skin,solids,compact});
    }
  }catch{shutdown();}
}

function run(job,packet){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(shutdown,4000);
    job.fail=()=>{clearTimeout(timer);reject(Error('Trace worker unavailable'));};
    job.worker.onmessage=({data})=>{
      clearTimeout(timer);job.fail=null;
      if(!data)reject(Error('Trace failed'));
      else resolve(data);
    };
    job.worker.postMessage(packet);
  });
}

async function dispatch(planes,sides,state){
  try{
    const packet={...tracePacket(planes,sides,cache),state};
    return joinTraces(await Promise.all(pool.map(job=>run(job,packet))));
  }catch{
    // Restricted worker policies and memory pressure may prevent a nested
    // worker from starting. Rerun the same field locally, including solids.
    shutdown();
    return integrateTraces(planes,sides,state,model.barrier(state),model.compact);
  }
}

self.onmessage=async({data})=>{
  if(data.skin){
    lane={index:data.lane,count:data.count,compact:data.compact,barrier:airframeBarrier(data.skin,data.solids)};
    return;
  }
  const {id,meshes,solids,state,compact,needMesh}=data;
  if(lane){
    try{
      if(data.layout)layout=data.layout;
      const {planes,sides}=traceFields(layout,data.strengths,state);
      const lines=integrateTraces(planes,sides,state,lane.barrier(state),lane.compact,lane.index,lane.count);
      const buffer=packTraces(lines);
      self.postMessage(lines,[buffer]);
    }catch{self.postMessage(null);}
    return;
  }
  try{
    const start=performance.now();
    if(meshes){
      startLanes(meshes,solids,compact);
      model=prepareModel(meshes,state,compact,solids);
    }
    const result=surfaceSolution(model,state,true,pool.length?dispatch:null);
    result.traces=await result.traces;
    const buffers=result.cp.concat(result.delta??[]).map(a=>a.buffer);
    if(result.traces[0]?.samples){
      const packed=new Set(result.traces.map(t=>t.samples.buffer));
      buffers.push(...packed);
    }else if(result.traces.length)buffers.push(packTraces(result.traces));
    self.postMessage({id,...result,patches:needMesh&&!result.still?model.patches:null,ms:performance.now()-start},buffers);
  }catch{
    self.postMessage({id,failed:true});
  }
};
