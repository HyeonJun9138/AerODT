import {TrafficSource,attachBridgeLanes} from './street_traffic_data.js';
import {eachRoad} from './road_light_paths.js';
import {PavementSource} from './road_pavement_source.js';
import {buildCrossings} from './street_crossings.js';
import {buildStreetPaths} from './street_paths.js';
import {StreetFlow} from './street_flow.js';
import {selectTraffic,trafficKey} from './street_visibility.js';

export async function localStreets(source,walks,eye,radius,bridges){
  // Both extracts cover the same 20 x 10 grid. Outside it there is no
  // reason to load either index, even if the camera keeps moving.
  if(Math.abs(eye.x)>40960+radius+320||Math.abs(eye.y)>20480+radius+320)
    return {lanes:[],paths:new Map(),plan:{crossings:[],groups:[],stops:[]}};
  const patch={west:Math.floor(eye.x)-radius,south:Math.floor(eye.y)-radius};
  const [graph,map]=await Promise.all([source.around(eye.x,eye.y,radius),walks.around(patch,2*radius)]);
  if(bridges?.length)attachBridgeLanes(graph,bridges);
  const rows=[];
  eachRoad(map,patch,radius*2,(x,y,b,c,turn,flags)=>{
    rows.push({x:x+patch.west,y:y+patch.south,ex:b+patch.west,ey:c+patch.south,
      code:Math.round(turn*256),flags:flags&65535});
  });
  return buildStreetPaths(graph,buildCrossings(rows,graph.nodes));
}

export class StreetFrames{
  constructor(small=false,request){
    this.source=new TrafficSource(request);
    this.walks=new PavementSource(request,'/visual-assets/environment/street_lights/capital_crossings.bin');
    this.flow=new StreetFlow(small);
    this.small=small;
    this.existing=new Set();
    this.radius=small?825:1450;
    this.stride=small?195:315;
  }
  async sample({eye,seconds,view,level=view?.level??0,bridges=this.bridges}){
    // Even during the three seconds around a seek the clock must still
    // resolve each 1/8 s step, or repeated additions can stop advancing.
    if(!Number.isFinite(seconds)||(Math.abs(seconds)+3)*8>Number.MAX_SAFE_INTEGER||
       !Number.isFinite(eye.x)||!Number.isFinite(eye.y))
      throw Error('Invalid street frame');
    const flow=this.flow;
    flow.setBudget(level,eye);
    if(!flow.eye||bridges!==this.bridges||Math.hypot(flow.eye.x-eye.x,flow.eye.y-eye.y)>this.stride){
      const paths=await localStreets(this.source,this.walks,eye,this.radius,bridges);
      this.bridges=bridges;
      this.empty=!paths.lanes.length&&!paths.plan.crossings.length&&!paths.plan.stops.length;
      // Start with a few seconds of occupied lanes. Preserve existing queues
      // when the viewer crosses a page boundary.
      const warm=flow.eye?0:flow.warmup;
      flow.install(paths,eye,seconds-warm);
    }
    let actors=this.empty?[]:flow.frame(seconds,eye);
    const existing=this.existing;
    if(view&&actors.length){
      // A seek or teleport must not bias visibility towards the old shot.
      const contiguous=seconds>=this.seconds&&seconds-this.seconds<1.25&&
        Math.hypot(eye.x-this.x,eye.y-this.y)<=this.stride;
      actors=selectTraffic(actors,eye,view.level===level?view:{...view,level},this.small,
        contiguous?existing:undefined);
      existing.clear();
      for(const actor of actors)existing.add(trafficKey(actor));
    }else existing.clear();
    this.seconds=seconds;this.x=eye.x;this.y=eye.y;
    return {actors,seconds,eye,level,empty:this.empty};
  }
}

if(typeof self!=='undefined'&&typeof document==='undefined'){
  let frames;
  self.onmessage=async({data})=>{
    try{
      frames??=new StreetFrames(data.small);
      self.postMessage(await frames.sample(data));
    }catch(e){self.postMessage({error:String(e)});}
  };
}
