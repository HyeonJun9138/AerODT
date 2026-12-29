// The WGS84 frame and road cells used by build_street_lights.py. Reconstruct
// positions relative to the camera so the asphalt stays still on a flyby.
import {RoadMarkings} from './road_markings.js';
import {ROAD_MARKING_GLSL} from './road_marking_shader.js';
import {siteFrame} from './skyline_mesh.js';

const frame=siteFrame(126.85,37.55);
const axis=values=>'vec3('+values.map(v=>v.toFixed(10)).join(',')+')';
export const PAVEMENT_GLSL=`
uniform vec3 u_roadEye;
uniform sampler2D u_roadField;
uniform sampler2D u_roadStone;
${ROAD_MARKING_GLSL}
vec3 roadPavement(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    if(u_roadEye.z<.5||survey.x>.04||d<2.)return color;
    vec3 delta=czm_inverseViewRotation*ec;
    vec2 site=u_roadEye.xy+vec2(dot(delta,${axis(frame.east)}),dot(delta,${axis(frame.north)}));
    vec2 cell=floor(site/1016.);
    vec2 centre=floor(u_roadEye.xy/1016.+.5);
    if(any(greaterThan(abs(cell-centre+.5),vec2(1.51))))return color;
    vec2 slot=mod(cell,4.);
    if(!litCell(u_roadEye.z,slot,4.))return color;
    vec2 uv=(slot*512.+mod(site*.5,508.)+2.)/2048.;
    float inside=textureLod(u_roadField,uv,0.).r*8.-4.;
    if(inside<=-3.9)return color;
    // Keep the exact terrain pixel. The photograph beneath a bridge, a
    // building, a vertiport or an aircraft must never coat the object.
    float raw=czm_unpackDepth(textureLod(u_groundDepth,v_textureCoordinates,0.));
    if(raw<=0.||raw>=.9999999)return color;
    vec4 ground=czm_windowToEyeCoordinates(gl_FragCoord.xy,raw);
    if(abs(length(ground.xyz)/ground.w-d)>max(.065,d*.00004))return color;
    vec3 normal=cross(surfaceAcross,surfaceAlong),up=cross(u_east,u_north);
    // The globe depth copy may also include opaque city tiles.
    float dz=dot(delta,up);
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    float raised=survey.y> -999.?altitude-survey.y:0.;
    if(raised>=5.)return color;
    float level=dot(normal,up)/max(.000001,length(normal));
    float pixel=max(length(surfaceAcross),length(surfaceAlong));
    float aa=clamp(.60*pixel,.08,3.45);
    float weight=smoothstep(-.38-aa,-.38+aa,inside)*smoothstep(.86,.968,level);
    weight*=1.-smoothstep(1.2,5.,raised);
    weight*=(1.-smoothstep(960.,1510.,d))*(1.-smoothstep(2.6,8.,pixel));
    if(weight<.005)return color;
    // Keep the shadow cast onto the road but suppress the photographed
    // vehicles and glare. Aggregate, repairs and weathering stay in metres.
    float light=dot(color,vec3(.23,.67,.10));
    float age=noise(site*.034)-.5;
    float patina=noise(site*.24)-.5;
    float tone=mix(.293,.395,u_sun.z)+.063*age+.033*patina;
    float grain=0.;
    if(pixel<2.8&&textureSize(u_roadStone,0).x>1){
        float lod=log2(max(1.,pixel*256.));
        vec2 turned=mat2(.8,.6,-.6,.8)*site;
        grain=(textureLod(u_roadStone,site/2.15,lod-1.1).r-.5)*.59;
        grain+=(textureLod(u_roadStone,turned/19.8,lod-4.31).r-.5)*.46;
    }
    // The distance is measured to the outer edge of the union. A concrete
    // shoulder and its dark drainage seam therefore stop at intersections.
    float edge=inside+.065*patina;
    float close=1.-smoothstep(.6,2.3,pixel);
    float shoulder=(1.-smoothstep(-aa,aa,edge))*close;
    float seam=1.-smoothstep(.06,.25+aa,abs(edge-.16));
    float wear=(1.-smoothstep(0.,1.7,abs(edge-1.4)))*close;
    tone+=.019*wear-.101*seam*close;
    vec3 asphalt=vec3(.99,1.006,1.036)*(tone+grain);
    asphalt=mix(asphalt,vec3(.454,.452,.435)+grain+age*.055,shoulder);
    if(u_markGrid.z>0.&&inside>-.35&&pixel<3.8){
        vec2 across=vec2(dot(surfaceAcross,${axis(frame.east)}),dot(surfaceAcross,${axis(frame.north)}));
        vec2 along=vec2(dot(surfaceAlong,${axis(frame.east)}),dot(surfaceAlong,${axis(frame.north)}));
        float fade=(1.-smoothstep(1.3,3.8,pixel));
        asphalt=mix(asphalt,roadMarkings(asphalt,site,cell,across,along,d,grain,patina),fade);
    }
    asphalt*=mix(.69,1.,smoothstep(.05,.22,light));
    return mix(color,asphalt,weight*.962);
}
`;

// A rolling 4 x 4 signed-distance atlas, 4 MiB including all gutters.
// The nearest outer edge is 1524 m from the eye. At most one block is
// rasterised away from the display thread and uploaded in each frame.
export const ROAD_SPAN=1016;
export function pavementBlocks(x,y){
  const a=Math.round(x/ROAD_SPAN),b=Math.round(y/ROAD_SPAN),blocks=[];
  for(let j=b-2;j<b+2;j++)for(let i=a-2;i<a+2;i++){
    const slot=(i&3)+4*(j&3);
    blocks.push({id:i+'/'+j,slot,west:i*ROAD_SPAN-4,south:j*ROAD_SPAN-4});
  }
  const distance=p=>(x-p.west-512)**2+(y-p.south-512)**2;
  return blocks.sort((a,b)=>distance(a)-distance(b));
}

export function roadOffset(position,out){
  const {point,east,north}=frame;
  const x=position.x-point[0],y=position.y-point[1],z=position.z-point[2];
  out.x=x*east[0]+y*east[1]+z*east[2];
  out.y=x*north[0]+y*north[1]+z*north[2];
}

async function loadStone(C,scene,signal){
  const url='/visual-assets/environment/street_lights/road_stone.bin';
  const response=await fetch(url,{signal});
  if(!response.ok)return;
  const pixels=new Uint8Array(await response.arrayBuffer());
  if(signal.aborted||pixels.length!==256*256)return;
  const texture=new C.Texture({context:scene.context,pixelFormat:C.PixelFormat.RED,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,
    source:{width:256,height:256,arrayBufferView:pixels},sampler:new C.Sampler({
      wrapS:C.TextureWrap.REPEAT,wrapT:C.TextureWrap.REPEAT,minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR})});
  try{
    texture.generateMipmap();
    return texture;
  }catch{texture.destroy();}
}

export class RoadPavement{
  constructor(C,viewer,credit,{
    createWorker=()=>new Worker(new URL('./road_pavement_worker.js',import.meta.url),{type:'module'}),
    createField=()=>new C.Texture({context:viewer.scene.context,width:2048,height:2048,
      pixelFormat:C.PixelFormat.RED,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false}),
    stone=signal=>loadStone(C,viewer.scene,signal),
  }={}){
    Object.assign(this,{C,viewer,credit,createWorker,createField,stone});
    this.eye=new C.Cartesian3();
    this.marks=new RoadMarkings(C,viewer);
    this.uniforms={
      ...this.marks.uniforms,
      u_roadEye:()=>{
        if(this.eye.z)roadOffset(viewer.camera.positionWC,this.eye);
        return this.eye;
      },
      u_roadField:()=>this.field??viewer.scene.context?.defaultTexture,
      u_roadStone:()=>this.grain??viewer.scene.context?.defaultTexture,
    };
  }
  start(){
    const worker=this.worker=this.createWorker();
    worker.onerror=event=>{
      event.preventDefault?.();
      if(worker===this.worker)this.clear(true);
    };
    worker.onmessage=({data})=>{
      if(worker!==this.worker)return;
      if(data.kind==='paint'){this.marks.receive(data);return;}
      if(data.error){this.clear(true);return;}
      if(this.pending?.id!==data.id)return;
      this.result=data.pixels;
      this.viewer.scene.requestRender();
    };
  }
  clear(failed=false){
    this.marks.clear();
    this.worker?.terminate();this.worker=null;
    this.abort?.abort();this.abort=null;
    this.field?.destroy();this.field=null;
    this.grain?.destroy();this.grain=null;
    this.release?.();this.release=null;
    this.pending=this.result=this.blocks=null;
    this.eye.z=0;this.failed=failed;
  }
  upload(){
    const {slot}=this.pending;
    if(!this.field){
      this.field=this.createField();
      this.release=this.credit();
      const abort=this.abort=new AbortController();
      this.stone(abort.signal).then(texture=>{
        if(this.abort!==abort){texture?.destroy();return;}
        this.grain=texture;this.viewer.scene.requestRender();
      }).catch(()=>{}); // The photographic grain is optional.
    }
    this.field.copyFrom({source:{width:512,height:512,arrayBufferView:this.result},
      xOffset:512*(slot&3),yOffset:512*(slot>>2)});
    this.eye.z|=1<<slot;
  }
  update(enabled){
    const camera=this.viewer.camera,eye=this.eye;
    if(enabled&&camera?.positionWC)roadOffset(camera.positionWC,eye);
    if(!enabled||!camera?.positionWC||!(camera.positionCartographic?.height<1850)||
        Math.abs(eye.x)>42610||Math.abs(eye.y)>22130){
      if(this.worker||this.failed)this.clear();
      return;
    }
    if(this.failed)return;
    try{
      if(!this.worker)this.start();
      const i=Math.round(eye.x/ROAD_SPAN),j=Math.round(eye.y/ROAD_SPAN);
      if(!this.blocks||i!==this.i||j!==this.j){
        const previous=this.blocks;
        this.blocks=pavementBlocks(eye.x,eye.y);
        this.i=i;this.j=j;
        for(const p of this.blocks)if(!previous?.some(block=>block.id===p.id))eye.z&=~(1<<p.slot);
      }
      // Interleave two queues. A paint and a surface upload never share a frame.
      const paintTurn=this.surfaceLast&&this.marks.ready;
      const uploaded=Boolean(this.result&&!paintTurn);
      if(uploaded){
        if(this.blocks.some(block=>block.id===this.pending.id))this.upload();
        this.pending=this.result=null;
      }
      if(!this.pending&&eye.z!==65535){
        this.pending=this.blocks.find(p=>!(eye.z&(1<<p.slot)));
        this.worker.postMessage(this.pending);
      }
      this.surfaceLast=uploaded;
      this.marks.update(this.worker,eye,camera.positionCartographic.height,!uploaded);
      if(this.marks.ready||this.result)this.viewer.scene.requestRender();
    }catch{this.clear(true);}
  }
}
