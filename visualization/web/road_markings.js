// Separate from the pavement distance field: a late or unavailable markings
// extract must never hold up the road. Both layers share one worker.
import {handheld} from './memory_class.js';
import {INK_HEIGHT,INK_WIDTH} from './road_marking_atlas.js';

const SPAN=1016;
const origin=(v,n)=>Math.floor(v/SPAN+.5-n/2);
export function markingBlocks(x,y,size){
  const firstX=origin(x,size),firstY=origin(y,size);
  const jobs=[];
  for(let j=firstY;j<firstY+size;j++)for(let i=firstX;i<firstX+size;i++){
    const slot=((i%size)+size)%size+size*(((j%size)+size)%size);
    jobs.push({id:'paint/'+i+'/'+j,kind:'paint',slot,west:i*SPAN-4,south:j*SPAN-4});
  }
  const distance=p=>(x-p.west-512)**2+(y-p.south-512)**2;
  return jobs.sort((a,b)=>distance(a)-distance(b));
}

export class RoadMarkings{
  constructor(C,viewer,{small=handheld(),texture}={}){
    this.viewer=viewer;this.ticket=0;
    this.size=small?2:3;
    this.grid=C.Cartesian4?new C.Cartesian4():{x:0,y:0,z:0,w:0};
    this.grid.w=this.size;
    this.create=texture??(()=>new C.Texture({context:viewer.scene.context,
      width:this.size*INK_WIDTH,height:this.size*INK_HEIGHT,
      pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false}));
    this.supported=Boolean(texture||C.Texture);
    this.uniforms={
      u_markGrid:()=>this.grid,u_markAtlas:()=>this.atlas??viewer.scene.context?.defaultTexture,
    };
  }
  receive(data){
    if(!this.pending||data.ticket!==this.pending.ticket||data.id!==this.pending.id)return;
    if(data.error||data.pixels?.length!==INK_WIDTH*INK_HEIGHT*4){this.clear(true);return;}
    this.ready=data.pixels;
    this.viewer.scene.requestRender();
  }
  update(worker,eye,height,allowUpload){
    if(!this.supported||this.failed)return;
    if(height>(this.size===2?630:1150)){
      if(this.atlas||this.blocks)this.clear();
      return;
    }
    const g=this.grid,n=this.size;
    const x=origin(eye.x,n),y=origin(eye.y,n);
    if(!this.blocks||x!==g.x||y!==g.y){
      const previous=this.blocks;
      this.blocks=markingBlocks(eye.x,eye.y,n);
      g.x=x;g.y=y;
      for(const next of this.blocks){
        if(!previous?.some(p=>p.id===next.id))g.z&=~(1<<next.slot);
      }
    }
    if(this.ready&&allowUpload){
      if(this.blocks.some(p=>p.id===this.pending.id)){
        try{
          this.atlas??=this.create();
          const {slot}=this.pending;
          this.atlas.copyFrom({source:{width:INK_WIDTH,height:INK_HEIGHT,arrayBufferView:this.ready},
            xOffset:INK_WIDTH*(slot%n),yOffset:INK_HEIGHT*Math.floor(slot/n)});
          g.z|=1<<slot;
        }catch{this.clear(true);return;}
      }
      this.ready=this.pending=null;
    }
    if(!this.pending&&g.z!==(1<<(n*n))-1){
      const next=this.blocks.find(p=>!(g.z&(1<<p.slot)));
      this.pending={...next,ticket:++this.ticket};
      try{worker.postMessage(this.pending);}catch{this.clear(true);}
    }
  }
  clear(failed=false){
    this.failed=failed;this.grid.z=0;
    this.atlas?.destroy();this.atlas=null;
    this.blocks=this.pending=this.ready=null;
  }
}
