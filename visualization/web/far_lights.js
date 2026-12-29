// The lights of the land as they are seen from high above, in the room of the night atlas (night_roads.js) that only a
// camera near the ground needs. Each part comes in once all of it is laid, and leaves when the camera goes down to where the
// streets want the room back. Presentation only: estimated from mapped roads, no picture of the real night.
import {FAR_PATCH} from './far_lights_raster.js';
import {OVERVIEW_HEIGHTS} from './overview_share.js';

const ARRIVE_MS=900;
// From this height on nobody asks for the lanes of a district (night_roads.js wanted), and the land before the city can have
// its threads as fine as the city has them. It goes over from the coarser ones on the way up.
export const DISTRICT_CEILING_M=11000;
const FRONT_FROM_M=[DISTRICT_CEILING_M+300,DISTRICT_CEILING_M+2300];
const ease=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};

class Part{
  constructor(scene,name,createWorker){Object.assign(this,{scene,name,createWorker});this.level=0;}
  update(now,region,atlas){
    if(this.region!==region){this.clear();this.region=region;this.start();}
    if(this.next){
      const {patch,pixels}=this.next;
      this.next=null;
      atlas().copyFrom({source:{width:FAR_PATCH,height:FAR_PATCH,arrayBufferView:pixels},xOffset:patch.x,yOffset:patch.y});
      this.worker?.postMessage({});
      this.scene.requestRender?.();
    }
    if(this.laidAt===undefined)return;
    this.laidAt??=now;
    // Under the cover of a map that opens they are simply there.
    this.level=this.scene.aerodtCovered?1:ease((now-this.laidAt)/ARRIVE_MS);
    if(this.level<1)this.scene.requestRender?.();
  }
  // Asked for and not to be seen yet.
  get pending(){return Boolean(this.worker||this.next||this.laidAt!==undefined&&!this.level);}
  start(){
    let worker;
    try{worker=this.worker=this.createWorker();}catch{return;}      // the land then has the lamps of the city alone
    worker.onerror=event=>{event.preventDefault?.();this.stop(worker);};
    worker.onmessage=({data})=>{
      if(this.worker!==worker)return;
      if(data.error)return this.stop(worker);
      if(data.done){this.stop(worker);this.laidAt=null;}else this.next=data;
      this.scene.requestRender?.();
    };
    worker.postMessage({region:this.region,part:this.name});
  }
  stop(worker){worker.terminate();if(this.worker===worker)this.worker=null;}
  clear(){
    if(this.worker)this.stop(this.worker);
    this.region=this.next=null;this.laidAt=undefined;this.level=0;
  }
}
export class FarLights{
  constructor(scene,{createWorker=()=>new Worker(new URL('./far_lights_worker.js',import.meta.url),{type:'module'})}={}){
    this.land=new Part(scene,'land',createWorker);this.front=new Part(scene,'front',createWorker);
    this.level=this.near=0;
  }
  // Once a frame while it is dark: `region` whose lamps are in the atlas, `height` of the eye, and `atlas()` for the texture.
  update(now,region,height,atlas){
    if(!region||height<OVERVIEW_HEIGHTS[0]-40)return this.clear();
    if(height>OVERVIEW_HEIGHTS[0]+60||this.land.region)this.land.update(now,region,atlas);
    if(height<DISTRICT_CEILING_M)this.front.clear();
    else if(this.land.level>0)this.front.update(now,region,atlas);
    this.level=this.land.level;
    this.near=this.front.level*ease((height-FRONT_FROM_M[0])/(FRONT_FROM_M[1]-FRONT_FROM_M[0]));
  }
  // What a dark map waits for before it is uncovered (night_roads.js arriving).
  get pending(){return this.land.pending||this.front.pending;}
  // The room is wanted for something else, or the atlas is gone.
  clear(){this.land.clear();this.front.clear();this.level=this.near=0;}
}
