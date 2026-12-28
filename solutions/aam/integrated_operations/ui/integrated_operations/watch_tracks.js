// The tracks of one five-minute slice of the monitored day, as columns.
//
// The file holds a small array per aircraft and second, some 35,000 of them for a hundred aircraft. Read on the page
// they were made, and later collected, in single tasks between the frames of the map. The worker (watch_worker.js)
// reads the file and lays the samples of all flights end to end in typed columns, which change hands uncopied.
//
// A sample in the file (tools/build_aam_watch.py): time x10, longitude x1e7, latitude x1e7, altitude x10, heading x10,
// speed x10, charge x10, phase, and the recorded attitude where there is one.
import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';

const SAMPLE=[['time',Int32Array],['lon',Int32Array],['lat',Int32Array],['alt',Int32Array],['hdg',Int16Array],
  ['speed',Int16Array],['charge',Int16Array],['phase',Uint8Array]];
const ANGLES=['pitch_deg','roll_deg','rotor_radps','tilt_deg'];
// The engine said nothing of a skid carrier, or said that none is assigned.
const UNSAID=-2,UNASSIGNED=-1;

export function packTracks(rows){
  const flights=Object.entries(rows),columns={},carriers=[],index=[];
  const count=flights.reduce((sum,[,points])=>sum+points.length,0);
  for(const [name,Column] of SAMPLE)columns[name]=new Column(count);
  if(flights.some(([,points])=>points.some(point=>point[8]))){
    for(const name of ANGLES)columns[name]=new Float64Array(count).fill(NaN);
    columns.carrier=new Int32Array(count).fill(UNSAID);
  }
  let at=0;
  for(const [key,points] of flights){
    index.push([key,at,points.length]);
    for(const point of points){
      for(let k=0;k<SAMPLE.length;k++)columns[SAMPLE[k][0]][at]=point[k];
      const pose=point[8];
      if(pose){
        for(const name of ANGLES)if(Number.isFinite(pose[name]))columns[name][at]=pose[name];
        if(Object.hasOwn(pose,'skid_carrier'))columns.carrier[at]=pose.skid_carrier?carriers.push(pose.skid_carrier)-1:UNASSIGNED;
      }
      at++;
    }
  }
  return {index,columns,carriers};
}
// The slice as the screen asks for it: by flight, each flight its place in the shared columns.
export const readTracks=({index,columns,carriers})=>
  Object.fromEntries(index.map(([key,from,length])=>[key,{columns,carriers,from,length}]));

const laid=new WeakMap();
// A flight's samples as columns. Samples that came as arrays are laid out once, when they are first asked for.
export function trackOf(points){
  if(points.columns)return points;
  let track=laid.get(points);
  if(!track)laid.set(points,track=readTracks(packTracks({0:points}))[0]);
  return track;
}
// The attitude recorded with sample `at` of the columns. Undefined where there is none.
export function poseAt({columns,carriers},at){
  if(!columns.carrier)return;
  let pose;
  for(const name of ANGLES){
    const value=columns[name][at];
    if(!Number.isNaN(value))(pose??={})[name]=value;
  }
  const carrier=columns.carrier[at];
  if(carrier!==UNSAID)(pose??={}).skid_carrier=carrier===UNASSIGNED?null:carriers[carrier];
  return pose;
}

async function readHere(url,signal){
  const response=await fetch(url,{signal});
  if(!response.ok)throw new Error(String(response.status));
  return readTracks(packTracks(await response.json()));
}
const startWorker=()=>new Worker(workspaceUrl(new URL('./watch_worker.js',import.meta.url)),{type:'module'});

// Reads slices through one worker. Without a worker, or once it has failed, they are read on the page.
export class TrackReader{
  constructor({create=startWorker}={}){this.create=create;this.waiting=new Map();this.serial=0;}
  open(){
    if(this.worker||this.failed)return this.worker;
    try{
      const worker=this.worker=this.create();
      worker.onmessage=({data:{id,slice}})=>{
        const read=this.waiting.get(id);
        if(slice)read?.done(readTracks(slice));else read?.fail(new Error('slice'));
      };
      worker.onerror=()=>{
        this.failed=true;worker.terminate();this.worker=null;
        for(const {url,signal,done,fail} of this.waiting.values())readHere(url,signal).then(done,fail);
      };
    }catch{this.failed=true;}
    return this.worker;
  }
  read(url,signal){
    const worker=this.open();
    if(!worker)return readHere(url,signal);
    return new Promise((resolve,reject)=>{
      const id=++this.serial;
      const end=answer=>value=>{this.waiting.delete(id);signal.removeEventListener('abort',stop);answer(value);};
      const done=end(resolve),fail=end(reject);
      const stop=()=>{worker.postMessage({id});fail(signal.reason);};
      if(signal.aborted){reject(signal.reason);return;}
      this.waiting.set(id,{url,signal,done,fail});
      signal.addEventListener('abort',stop,{once:true});
      worker.postMessage({id,url});
    });
  }
  close(){
    this.worker?.terminate();this.worker=null;
    for(const {fail} of [...this.waiting.values()])fail(new Error('closed'));
  }
}
