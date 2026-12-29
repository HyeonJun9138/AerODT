import {TrafficSource} from './street_traffic_data.js';
import {eachRoad} from './road_light_paths.js';
import {PavementSource} from './road_pavement_source.js';
import {buildCrossings} from './street_crossings.js';
import {buildStreetPaths} from './street_paths.js';
import {StreetFlow} from './street_flow.js';

export async function localStreets(source,walks,eye,radius){
  const patch={west:Math.floor(eye.x)-radius,south:Math.floor(eye.y)-radius};
  const [graph,map]=await Promise.all([source.around(eye.x,eye.y,radius),walks.around(patch,2*radius)]);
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
    this.radius=small?825:1450;
    this.stride=small?195:315;
  }
  async sample({eye,seconds}){
    const flow=this.flow;
    if(!flow.eye||Math.hypot(flow.eye.x-eye.x,flow.eye.y-eye.y)>this.stride){
      const paths=await localStreets(this.source,this.walks,eye,this.radius);
      // Start with a few seconds of occupied lanes. Preserve existing queues
      // when the viewer crosses a page boundary.
      const warm=flow.eye?0:2.75;
      flow.install(paths,eye,seconds-warm);
    }
    return {actors:flow.frame(seconds,eye),seconds,eye};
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
