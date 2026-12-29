// Where there is open water round the eye, which way it runs and how high it stands: the Han and its
// tributaries, lakes, canals, harbours and the sea of the two regions with a 3D city. A worker lays the
// map (water_field_raster.js) as three nested windows of squares, fine near the eye and coarse far off,
// into the one texture the air pass keeps for water; moving on replaces the squares left behind.
// Presentation only: the native terrain and everything flown keep their own shoreline.
import {siteFrame} from './skyline_mesh.js';
import {claimMapCredit} from './night_roads.js';
import {handheld} from './memory_class.js';
import {DETAIL} from './detail_grades.js';
import {ShipWakes} from './water_wakes.js';
import {WATER_BASE_M,WATER_LEVEL_M} from './water_field_raster.js';

const URL_OF=name=>'/visual-assets/environment/water/water_'+name+'.bin';
// The plane each map is drawn on, the box round it in which the map is of use, and the sea: its height
// above the ellipsoid at the plane's origin and its rise in a metre east and north, fitted to the terrain.
export const WATER_REGIONS=Object.freeze({
  capital:Object.freeze({longitude:126.85,latitude:37.55,box:Object.freeze([126.24,37.23,127.46,37.87]),sea:Object.freeze([22.80,3.66e-5,4e-7])}),
  ulsan:Object.freeze({longitude:129.26,latitude:35.55,box:Object.freeze([128.84,35.23,129.68,35.84]),sea:Object.freeze([29.46,-9.7e-6,-1.2e-6])}),
});
export const WATER_CEILING_M=7200;
// Texels in a side of a square and metres in a texel of each window. A handheld page keeps a quarter
// of the texels over the same ground, 3 MiB where a desktop page keeps 12.
export const WATER_GRID=Object.freeze({
  desktop:Object.freeze({size:256,cells:Object.freeze([4,12,40])}),
  handheld:Object.freeze({size:128,cells:Object.freeze([8,24,80])}),
});
const GUTTER=2,FADE_MS=650;
// Above these heights a pixel covers more than the finer windows tell apart.
const WINDOW_CEILING_M=[2600,8000,Infinity];
export function waterRegion(longitude,latitude){
  for(const [name,{box:[west,south,east,north]}] of Object.entries(WATER_REGIONS))
    if(longitude>=west&&longitude<=east&&latitude>=south&&latitude<=north)return name;
  return null;
}
// The window of four by four squares round a place, and what each slot of the texture holds of it.
export function waterWindow(x,y,span){
  const i0=Math.round(x/span)-2,j0=Math.round(y/span)-2,blocks=[];
  for(let j=j0;j<j0+4;j++)for(let i=i0;i<i0+4;i++)blocks.push({i,j,slot:(i&3)+4*(j&3)});
  const far=b=>Math.max(Math.abs((b.i+.5)*span-x),Math.abs((b.j+.5)*span-y));
  return {i:i0,j:j0,blocks:blocks.sort((a,b)=>far(a)-far(b))};
}

export const WATER_FIELD_GLSL=`
uniform vec4 u_waterEye;       // the eye on the water's plane, east and north; how much of the map shows; texels in a square
uniform vec3 u_waterEast;      // that plane's axes, world
uniform vec3 u_waterNorth;
uniform vec4 u_waterNear;      // a window's first square, and which of its slots are laid and which known to be dry
uniform vec4 u_waterMid;
uniform vec4 u_waterFar;
uniform vec3 u_waterShown;     // how much of each window has come in
uniform vec4 u_waterCells;     // metres in a texel of each window; how much detail the picture bears: 1 all, .5 a lean screen, 0 a phone
uniform vec3 u_waterPhoto;     // what the hour and the weather made of the photograph: brightness, contrast, saturation
uniform vec3 u_waterSea;       // how high the sea stands at the plane's origin, and its rise in a metre east and north
uniform sampler2D u_bankDistances;
// Water at this pixel, for whatever draws on it after: metres from the bank, positive in the water,
// the current in metres a second east and north, and how white it breaks.
vec4 waterHere=vec4(-1000.,0.,0.,0.);
float waterDamp=0.;             // how wet the bank beside it is kept
vec2 waterMetres(vec3 delta){
  return u_waterEye.xy+vec2(dot(delta,u_waterEast),dot(delta,u_waterNorth));
}
bool waterSquare(vec2 site,vec4 window,float cellM,float row,out vec4 told){
  float inner=u_waterEye.w-${2*GUTTER}.;
  vec2 p=site/(cellM*inner),square=floor(p);
  told=vec4(0.,.50196,.50196,0.);
  if(any(lessThan(square,window.xy))||any(greaterThan(square,window.xy+3.5)))return false;
  vec2 slot=mod(square,4.);
  int bit=1<<int(slot.y*4.+slot.x);
  if((int(window.w)&bit)!=0)return true;
  if((int(window.z)&bit)==0)return false;
  vec2 texel=(slot+vec2(0.,4.*row))*u_waterEye.w+${GUTTER}.+(p-square)*inner;
  told=textureLod(u_bankDistances,texel/(u_waterEye.w*vec2(4.,12.)),0.);
  return true;
}
// How much of what the map says holds here (0 where it is not laid), the pixel's water in waterHere
// and the height it stands at. A finer window hands over to the next before its own edge.
float waterMap(vec2 site,out float level){
  level=0.;
  if(u_waterEye.z<=0.)return 0.;
  vec2 off=abs(site-u_waterEye.xy);
  vec3 span=u_waterCells.xyz*(u_waterEye.w-${2*GUTTER}.);
  vec3 share=u_waterShown*(1.-smoothstep(1.04*span,1.46*span,vec3(max(off.x,off.y))));
  float have=0.,high=0.;
  vec4 sum=vec4(0.),told;
  for(int i=0;i<3;i++){
    if(have>.996||share[i]<=0.)continue;
    if(!waterSquare(site,i==0?u_waterNear:i==1?u_waterMid:u_waterFar,u_waterCells[i],float(i),told))continue;
    float k=share[i]*(1.-have);
    float sure=told.a>.002?1.:0.;
    sum+=k*vec4((told.r*255.-128.)*u_waterCells[i]*.125,(told.gb*255.-128.)/127.,sure);
    high+=k*sure*told.a;
    have+=k;
  }
  if(have<=0.)return 0.;
  sum/=have;
  level=sum.w>.2?${WATER_BASE_M}.+${(255*WATER_LEVEL_M).toFixed(1)}*high/(have*sum.w):-1000.;
  float speed=length(sum.yz);
  waterHere=vec4(sum.x,sum.yz*(speed>.001?min(speed,.55)/speed:0.)*2.4,smoothstep(.60,1.,speed));
  return have;
}
`;

const vec=(C,values)=>new C.Cartesian3(...values);
export class WaterField{
  constructor(C,scene,{
    createWorker=()=>new Worker(new URL('./water_field_worker.js',import.meta.url),{type:'module'}),
    createTexture=(width,height)=>new C.Texture({context:scene.context,width,height,flipY:false,preMultiplyAlpha:false,
      pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE}),
    grid=handheld()?WATER_GRID.handheld:WATER_GRID.desktop,
  }={}){
    Object.assign(this,{C,scene,createWorker,createTexture,grid});
    this.eye=new C.Cartesian4(0,0,0,grid.size);
    this.shown=new C.Cartesian3();
    this.photo=new C.Cartesian3(1,1,1);
    this.cells=new C.Cartesian4(...grid.cells,grid===WATER_GRID.handheld?0:1);
    this.windows=grid.cells.map(cell=>({cell,span:cell*(grid.size-2*GUTTER),uniform:new C.Cartesian4(),ids:Array(16).fill(null),blocks:[]}));
    this.wakes=new ShipWakes(C,scene);
    this.place(null);
    this.uniforms={
      // Taken where the picture is drawn: following, gliding and a second eye all move the camera after update().
      u_waterEye:()=>{this.offset(scene.camera?.positionWC,this.eye);return this.eye;},
      u_waterEast:()=>this.east,u_waterNorth:()=>this.north,
      u_waterNear:()=>this.windows[0].uniform,u_waterMid:()=>this.windows[1].uniform,u_waterFar:()=>this.windows[2].uniform,
      u_waterShown:()=>this.shown,u_waterCells:()=>this.cells,u_waterSea:()=>this.sea,u_waterPhoto:()=>this.photo,
      u_wakes:()=>this.wakes.values,
      u_bankDistances:()=>this.texture??scene.context?.defaultTexture,
    };
  }
  // How far out this pass draws all the water there is; the ground's own material leaves it alone there.
  get reach(){return this.shown.z>=1&&!this.withheld?1.04*this.windows[2].span:0;}
  place(region,longitude=127,latitude=37.5){
    const at=WATER_REGIONS[region]??{longitude:Math.round(longitude*2)/2,latitude:Math.round(latitude*2)/2};
    const key=region??at.longitude+'/'+at.latitude;
    if(this.placed===key)return;
    this.placed=key;
    this.sea=vec(this.C,WATER_REGIONS[region]?.sea??[-1000,0,0]);
    const {point,east,north}=siteFrame(at.longitude,at.latitude);
    this.point=point;this.east=vec(this.C,east);this.north=vec(this.C,north);
  }
  offset(position,out){
    if(!position)return;
    const {point,east,north}=this,x=position.x-point[0],y=position.y-point[1],z=position.z-point[2];
    out.x=x*east.x+y*east.y+z*east.z;
    out.y=x*north.x+y*north.y+z*north.z;
  }
  start(region){
    this.region=region;
    const worker=this.worker=this.createWorker();
    worker.onerror=event=>{
      event.preventDefault?.();
      if(worker===this.worker)this.fail();
    };
    worker.onmessage=({data})=>{
      if(worker!==this.worker||this.pending?.id!==data.id)return;
      if(data.error){this.fail();return;}
      this.result=data;
      this.scene.requestRender?.();
    };
  }
  fail(){const {region}=this;this.clear();this.failed=region;}
  clear(){
    this.worker?.terminate();this.worker=null;
    this.texture?.destroy();this.texture=null;
    this.credit?.();this.credit=null;
    this.pending=this.result=this.region=this.failed=this.at=null;
    this.eye.z=0;
    this.shown.x=this.shown.y=this.shown.z=0;
    for(const w of this.windows){w.ids.fill(null);w.blocks=[];w.key=null;w.uniform.z=w.uniform.w=0;}
  }
  upload(){
    const {id,window:n,slot}=this.pending,w=this.windows[n],{pixels}=this.result,{size}=this.grid;
    this.pending=this.result=null;
    const block=w.blocks.find(b=>b.id===id);
    if(!block)return;                      // the eye has left that square behind
    if(pixels){
      if(!this.texture){
        this.texture=this.createTexture(4*size,12*size);
        this.credit=claimMapCredit(this.C,this.scene);
      }
      this.texture.copyFrom({source:{width:size,height:size,arrayBufferView:pixels},
        xOffset:size*(slot&3),yOffset:size*(4*n+(slot>>2))});
      w.uniform.z+=2**slot;
    }else w.uniform.w+=2**slot;
    w.ids[slot]=id;
  }
  // Which squares belong round this eye. A slot whose square has changed says so before it is read again.
  lay(height){
    for(const [n,w] of this.windows.entries()){
      w.wanted=height<WINDOW_CEILING_M[n];
      if(!w.wanted)continue;
      const key=Math.round(this.eye.x/w.span)+'/'+Math.round(this.eye.y/w.span);
      if(key===w.key)continue;
      w.key=key;
      const {i,j,blocks}=waterWindow(this.eye.x,this.eye.y,w.span);
      w.uniform.x=i;w.uniform.y=j;
      w.blocks=blocks.map(b=>({...b,id:n+'/'+b.i+'/'+b.j}));
      let laid=0,dry=0;
      for(const {id,slot} of w.blocks){
        if(w.ids[slot]!==id){w.ids[slot]=null;continue;}
        if(Math.floor(w.uniform.z/2**slot)%2)laid+=2**slot;else dry+=2**slot;
      }
      w.uniform.z=laid;w.uniform.w=dry;
    }
  }
  complete(w){
    // Only squares near enough to be looked up (waterMap fades a window out before its edge).
    return w.wanted&&w.blocks.length>0&&w.blocks.every(({i,j,id,slot})=>w.ids[slot]===id||
      Math.max(Math.abs((i+.5)*w.span-this.eye.x),Math.abs((j+.5)*w.span-this.eye.y))>1.96*w.span);
  }
  update(now,active,look,lean=false){
    if(this.grid!==WATER_GRID.handheld){       // in half a second, or the waves would change at once
      const target=DETAIL[lean?'slow':'auto'].water,step=Math.min(1,Math.max(0,now-(this.eased??now))/500);this.eased=now;
      this.cells.w=target>this.cells.w?Math.min(target,this.cells.w+.5*step):Math.max(target,this.cells.w-.5*step);
    }
    if(look){this.photo.x=look.brightness;this.photo.y=look.contrast;this.photo.z=look.saturation;}
    const {scene,eye,shown}=this,camera=scene.camera,at=camera?.positionCartographic;
    const region=active&&at&&at.height<WATER_CEILING_M?waterRegion(at.longitude*180/Math.PI,at.latitude*180/Math.PI):null;
    if(region!==(this.region??null)&&(this.region||this.failed!==region))this.clear();
    if(active&&at)this.place(region,at.longitude*180/Math.PI,at.latitude*180/Math.PI);
    if(!region||this.failed===region)return;
    try{
      if(!this.worker)this.start(region);
      this.offset(camera.positionWC,eye);
      this.wakes.update(now,(position,out)=>this.offset(position,out),this.east,this.north);
      this.lay(at.height);
      if(this.result)this.upload();
      if(!this.pending){
        // The far window first: with it there is water everywhere, and the finer ones sharpen it.
        for(const n of [2,1,0]){
          const w=this.windows[n],next=w.wanted&&w.blocks.find(b=>w.ids[b.slot]!==b.id);
          if(!next)continue;
          const {i,j,id,slot}=next,{size}=this.grid;
          this.pending={id,window:n,slot};
          this.worker.postMessage({id,url:URL_OF(region),cell:w.cell,size,west:i*w.span-GUTTER*w.cell,south:j*w.span-GUTTER*w.cell});
          break;
        }
      }
      const step=this.at===null||this.at===undefined?0:Math.max(0,Math.min(100,now-this.at))/FADE_MS;
      this.at=now;
      // Higher up the ground's own material draws the water: it lies under this one while that goes.
      let moving=false;
      const share=Math.max(0,Math.min(1,(WATER_CEILING_M-200-at.height)/1500));
      for(const [n,axis] of ['x','y','z'].entries()){
        const goal=this.complete(this.windows[n])?share:0,before=shown[axis];
        // A window that lost a square it needs must not be read beside the hole: the coarser one is.
        shown[axis]=goal>before?Math.min(goal,before+step):Math.max(goal,before-step);
        moving||=shown[axis]!==goal||shown[axis]!==before;
      }
      eye.z=shown.x+shown.y+shown.z>0?1:0;
      if(moving||this.result)scene.requestRender?.();
    }catch{
      // No worker, no texture: the water told by the terrain's own levels stays.
      this.fail();
    }
  }
}

