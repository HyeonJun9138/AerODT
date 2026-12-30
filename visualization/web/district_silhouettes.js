// A display-only continuation of the city. The same measured footprint is
// used from every angle. Instanced prisms, no scene entities or picks.
import {siteFrame} from './skyline_mesh.js';
import {ringKind,RING_KIND} from './far_building_ring.js';
import {handheld} from './memory_class.js';
import {BLOCK_PAINT_GLSL} from './block_faces_shader.js';
import {heldBack} from './parallel_shader_compile.js';

export const DISTRICT_BOUNDS={capital:[126.75,37.395,127.21,37.67],ulsan:[129.15,35.41,129.46,35.674]};
const RAD=Math.PI/180,GRID=512,HOLD_MS=300,ARRIVAL_MS=110;
const BIN=16,STRIDE=GRID/BIN;
export function readDistricts(bytes,key){
  const view=new DataView(bytes),count=view.getUint32(4,true);
  if(!Object.hasOwn(DISTRICT_BOUNDS,key)||view.getUint32(0)!==0x44433031||
      count<1||count>32000||bytes.byteLength!==8+count*8)throw Error('Invalid district data');
  for(let offset=8;offset<bytes.byteLength;offset+=8){
    const h=view.getUint8(offset+4)&127,w=view.getUint8(offset+5),d=view.getUint8(offset+6);
    if(h<18||h>=96||w>135||d<6||w<d||view.getUint8(offset+7)>180)throw Error('Invalid district extent');
  }
  return {view,count};
}

// Keep one set of vertex buffers. Contiguous groups let a phone skip whole
// districts behind the camera without repacking the instances on each turn.
export function districtGroups(view,count){
  const bins=Array.from({length:16},()=>[]);
  for(let i=0,p=8;i<count;i++,p+=8){
    const column=view.getUint16(p,true)>>>14,row=view.getUint16(p+2,true)>>>14;
    bins[row*4+column].push(i);
  }
  const order=new Uint16Array(count),groups=[];
  let first=0;
  for(const bin of bins)if(bin.length){
    order.set(bin,first);groups.push([first,bin.length]);first+=bin.length;
  }
  return {order,groups};
}

// A photo tile's geographic bounding region (radians), never its URL.
// Only cells that were really drawn withdraw their stand-ins. Allow one
// brief gap between two resolutions without flashing the district back.
export class DistrictCoverage{
  constructor(key,count){
    const [west,south,east,north]=DISTRICT_BOUNDS[key];
    this.x=west;this.y=south;this.dx=GRID/(east-west);this.dy=GRID/(north-south);
    this.seen=new Float64Array(GRID*GRID).fill(-Infinity);
    this.cells=new Uint32Array(count);
    this.levels=new Uint8Array(count).fill(255);
    this.entered=new Float64Array(count);
    this.regions=new WeakMap();
    this.aprons=new WeakMap();
    // Build the index alongside terrain preparation, not in a camera frame.
    // A capital-region mask can have 32,000 prisms. A moving photo tile
    // should only wake the prisms inside its rectangle and unfinished fades.
    this.bins=new Array(STRIDE*STRIDE);
    this.checkAt=-Infinity;
  }
  place(i,cell){
    this.cells[i]=cell;
    const bin=Math.floor(cell/(GRID*BIN))*STRIDE+Math.floor((cell%GRID)/BIN);
    (this.bins[bin]??=[]).push(i);
    this.active??=new Set();
    // tileVisible can precede the final preparation slice.
    if(this.seen[cell]!==-Infinity)this.active.add(i);
  }
  wake(r){
    this.checkAt=-Infinity;
    if(!this.active)return;
    const x=Math.floor(r.x/BIN),u=Math.ceil(r.u/BIN),v=Math.ceil(r.v/BIN);
    for(let row=Math.floor(r.y/BIN);row<v;row++)for(let col=x;col<u;col++){
      const bin=this.bins[row*STRIDE+col];
      if(!bin)continue;
      for(const i of bin){
        const cell=this.cells[i],cx=cell%GRID,cy=Math.floor(cell/GRID);
        if(cx>=r.x&&cx<r.u&&cy>=r.y&&cy<r.v)this.active.add(i);
      }
    }
  }
  cell(x,y){
    return Math.min(GRID-1,Math.floor((y-this.y)*this.dy))*GRID+Math.min(GRID-1,Math.floor((x-this.x)*this.dx));
  }
  region(w,s,e,n){
    const x=Math.max(0,Math.floor((w-this.x)*this.dx)),u=Math.min(GRID,Math.ceil((e-this.x)*this.dx));
    const y=Math.max(0,Math.floor((s-this.y)*this.dy)),v=Math.min(GRID,Math.ceil((n-this.y)*this.dy));
    return {x,y,u,v,last:-Infinity};
  }
  stamp(r,now){
    if(r.x>=r.u||r.y>=r.v){r.last=now;return;}
    // Refreshes of an unexpired rectangle cannot change which blocks it
    // covers. The old expiry is still a safe time to check the grid again.
    if(now-r.last>=HOLD_MS)this.wake(r);
    r.last=now;
    for(let j=r.y;j<r.v;j++)this.seen.fill(now,j*GRID+r.x,j*GRID+r.u);
  }
  mark(tile,now){
    let r=this.regions.get(tile);
    if(r===undefined){
      const b=tile._header?.boundingVolume?.region,k=ringKind(tile);
      r=b&&(k===RING_KIND.far||k===RING_KIND.under)?this.region(b[0]/RAD,b[1]/RAD,b[2]/RAD,b[3]/RAD):null;
      this.regions.set(tile,r);
    }
    if(!r||now-r.last<ARRIVAL_MS||!tile.content?.trianglesLength)return;
    this.stamp(r,now);
  }
  advance(now,ports){
    if(now-this.at<24)return false;
    // Never reintroduce a host building in the middle of a raised apron.
    if(ports?.visible)for(const record of ports.records.values()){
      const {frame,platform}=record.layout;
      if(!frame||!platform?.corners_m)continue;
      const {longitude:x,latitude:y}=frame;
      let a=0,b=0;
      for(const [u,v] of platform.corners_m){a=Math.max(a,Math.abs(u));b=Math.max(b,Math.abs(v));}
      let apron=this.aprons.get(record);
      if(!apron||apron.x!==x||apron.y!==y||apron.a!==a||apron.b!==b){
        apron={x,y,a,b,box:this.region(x-a/88000,y-b/111000,x+a/88000,y+b/111000)};
        this.aprons.set(record,apron);
      }
      this.stamp(apron.box,now);
    }
    // This runs before tileVisible. A long frame (or a resumed tab) is not evidence that the buildings left.
    // Give the last traversal one draw to renew its stamps, then let a genuinely uncovered cell return.
    const previous=this.at??now-100;
    const step=Math.max(1,Math.round(Math.min(100,now-previous)*.45));
    this.at=now;
    // Keep the fade step on display time even while the mask is settled.
    // A new rectangle wakes it immediately, a departing one at expiry.
    if(now<this.checkAt)return false;
    let changed=false,covered=0,checkAt=Infinity;
    const {levels,cells,seen}=this;
    for(const i of this.active??levels.keys()){
      const last=seen[cells[i]],loaded=now-last<HOLD_MS||previous-last<ARRIVAL_MS+24;
      // tileVisible precedes the photo material's initial 0..680 ms
      // arrival ramp. Keep the proxy through the first transparent draws.
      if(loaded){
        covered++;
        if(!this.entered[i])this.entered[i]=now;
        checkAt=Math.min(checkAt,last+HOLD_MS);
        if(now-this.entered[i]<ARRIVAL_MS){
          checkAt=Math.min(checkAt,this.entered[i]+ARRIVAL_MS);
          continue;
        }
      }else this.entered[i]=0;
      const before=levels[i];
      if(loaded?before===0:before===255){
        if(!loaded)this.active?.delete(i);
        continue;
      }
      levels[i]=loaded?Math.max(0,before-step):Math.min(255,before+step);changed=true;
    }
    this.covered=covered;
    this.checkAt=changed||(!this.active&&!covered)?-Infinity:checkAt;
    return changed;
  }
}

const VERTEX=`
in vec3 corner;
in vec4 anchor;
in vec4 shape;
in float missing;
uniform vec4 u_eye;    // local origin relative to camera, maximum optical reach
uniform vec4 u_focus;  // centre and radius of the loaded city
uniform vec4 u_look;   // focal length, night, fade, direct light
out vec3 v_delta;
out vec4 v_block;   // how much of it shows, metres above its foot, its height, 1 for an office and -1 for homes
out vec3 v_from;
out vec4 v_local;   // metres from its middle along both sides, and half of each side
void main(){
  vec3 offset=u_eye.xyz+anchor.xyz;
  float distanceM=length(offset);
  float h=abs(anchor.w);
  float extent=length(offset-u_focus.xyz);
  float outside=smoothstep(.945*u_focus.w,.965*u_focus.w,extent);
  float reach=min(u_eye.w,13600.+16300.*smoothstep(18.,92.,h));
  float pixels=h*u_look.x/max(1.,distanceM);
  float share=smoothstep(1350.,2850.,distanceM)*smoothstep(1.15,3.35,pixels)*(1.-smoothstep(.76*reach,reach,distanceM));
  // In such a band every building comes and goes at a place of its own: all of them half there would stand as a sieve.
  float show=u_look.z*max(outside,missing)*clamp((share-fract(dot(floor(anchor.xy),vec2(.7549,.5698)))*.88)/.12,0.,1.);
  if(show<=.02){gl_Position=vec4(2.,2.,2.,1.);return;}
  vec3 up=normalize(czm_viewerPositionWC+offset);
  vec3 east=normalize(cross(vec3(0.,0.,1.),up)),north=cross(up,east);
  vec2 xy=corner.xy*shape.xy*.48;
  float z=mix(-27.,h,corner.z);
  v_delta=offset+east*dot(xy,vec2(shape.z,-shape.w))+north*dot(xy,shape.wz)+up*z;
  v_block=vec4(show,z,h,sign(anchor.w));
  v_local=vec4(xy,.48*shape.xy);
  v_from=anchor.xyz;
  gl_Position=czm_projection*vec4(czm_viewRotation*v_delta,1.);
  czm_vertexLogDepth();
}`;
// The same faces, paints and light as the plain blocks of the photo city in front of them (building_streaming.js), so the
// change from one to the other is not seen.
const FRAGMENT=`
${BLOCK_PAINT_GLSL}
in vec3 v_delta;
in vec3 v_from;
in vec4 v_block;
in vec4 v_local;
void main(){
  vec3 dx=dFdx(v_delta),dy=dFdy(v_delta),up=normalize(czm_viewerPositionWC+v_delta),normal=normalize(cross(dx,dy));
  vec3 wide=max(fwidth(vec3(v_local.xy,v_block.y)),vec3(.01));
  // Opposite threshold from the incoming textured surface. Using the same
  // half of the dither pattern would expose terrain between both layers.
  if(1.-buildingThreshold()>v_block.x)discard;
  float h=v_block.z;
  bool home=v_block.w<0.,roof=dot(normal,up)>.74,end=abs(v_local.x)*v_local.w>abs(v_local.y)*v_local.z;
  // A district of flats is painted alike, more or less. Offices all differ.
  vec3 own=blockNoise(floor(v_from.xy/3.)+floor(v_from.z/3.)),near=blockNoise(floor(v_from.xy/270.)+floor(v_from.z/270.));
  vec3 seed=floor(vec3(own.x,near.y,own.z)*15.99);
  vec2 size=2.*v_local.zw,at=v_local.xy,px=wide.xy;
  float face=8.;
  vec3 paint=roofPaint(own.y);
  if(!roof){
    size=vec2(end?size.y:size.x,h);
    at=vec2((end?v_local.y:v_local.x)+.5*size.x,v_block.y);
    px=vec2(end?wide.y:wide.x,wide.z);
    float pick=home?.6*near.x+.4*own.x:own.x;
    bool glazed=!home&&own.y<.30&&h>24.;
    face=glazed?4.:home?(h>25.&&v_local.z>1.8*v_local.w&&v_local.z>12.?(end?2.:dot(normal,vec3(0.,0.,1.))<0.?0.:1.):3.):h>17.?5.:6.;
    paint=(glazed?glassPaint(own.x):home?homePaint(pick):officePaint(pick))*(.72+.54*own.z);
  }
  vec4 wall=blockSurface(paint,face,seed,at,size,px),panes=vec4(0.);
  if(u_cityNight>0.){panes.xy=blockPanes(face,seed,at,size);panes.zw=fwidth(panes.xy);}
  out_FragColor=vec4(czm_linearToSrgb(citySurfaceShade(wall.rgb,wall.a,panes,czm_viewRotation*v_delta,
      czm_viewerPositionWC+v_delta)),1.);
  czm_writeLogDepth();
}`;

function createBatch(C,context,layer,{glsl,uniforms},groups){
  const buffers=[],arrays=[];
  let program;
  function destroy(){
    for(const array of arrays)array.destroy();
    for(const b of buffers)if(!b.isDestroyed())b.destroy();
    program?.destroy();
  }
  function upload(values,dynamic=false){
    const b=C.Buffer.createVertexBuffer({context,typedArray:values,
      usage:dynamic?C.BufferUsage.DYNAMIC_DRAW:C.BufferUsage.STATIC_DRAW});
    buffers.push(b);return b;
  }
  try{
    const points=upload(new Float32Array([-1,-1,0,1,-1,0,1,1,0,-1,1,0,-1,-1,1,1,-1,1,1,1,1,-1,1,1]));
    const cubes=upload(layer.instances),coverage=upload(layer.mask.levels,true);
    if(typeof coverage.copyFromArrayView!=='function')throw Error('GPU buffer update unavailable');
    const indices=C.Buffer.createIndexBuffer({context,typedArray:new Uint16Array([
      0,1,5,0,5,4,1,2,6,1,6,5,2,3,7,2,7,6,3,0,4,3,4,7,4,5,6,4,6,7]),
      usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
    buffers.push(indices);
    const instance=(index,offsetInBytes)=>({index,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT,
      vertexBuffer:cubes,instanceDivisor:1,offsetInBytes,strideInBytes:32});
    for(const buffer of buffers)buffer.vertexArrayDestroyable=false;
    program=C.ShaderProgram.fromCache({context,attributeLocations:{corner:0,anchor:1,shape:2,missing:3},
      vertexShaderSource:new C.ShaderSource({sources:[VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[glsl+FRAGMENT]})});
    const renderState=C.RenderState.fromCache({cull:{enabled:true,face:C.CullFace.BACK},depthTest:{enabled:true},depthMask:true});
    const center=C.Cartesian3.fromArray(layer.origin);
    const uniformMap={...uniforms,u_eye:()=>layer.eye,u_focus:()=>layer.focus,u_look:()=>layer.look};
    const commands=(groups??[[0,layer.mask.cells.length]]).map(([first,count])=>{
      const array=new C.VertexArray({context,indexBuffer:indices,attributes:[
        {index:0,vertexBuffer:points,componentsPerAttribute:3,componentDatatype:C.ComponentDatatype.FLOAT},
        instance(1,first*32),instance(2,first*32+16),
        {index:3,componentsPerAttribute:1,componentDatatype:C.ComponentDatatype.UNSIGNED_BYTE,
          vertexBuffer:coverage,normalize:true,instanceDivisor:1,offsetInBytes:first}]});
      arrays.push(array);
      const bounds=groups?C.BoundingSphere.fromVertices(layer.instances.subarray(first*8,(first+count)*8),center,8)
        :new C.BoundingSphere(center,27500);
      // The bounds above contain the anchors. Include every rooftop and
      // corner (height <96 m, width and depth <=135 m, half span .48).
      if(groups)bounds.radius+=150;
      return new C.DrawCommand({owner:layer,vertexArray:array,shaderProgram:program,renderState,
        primitiveType:C.PrimitiveType.TRIANGLES,count:30,instanceCount:count,pass:C.Pass.OPAQUE,
        boundingVolume:bounds,uniformMap});
    });
    return {commands,coverage,destroy};
  }catch(e){
    destroy();throw e;
  }
}

// The main skyline owns the region, map attribution and lifecycle. This
// auxiliary layer never requests terrain and samples at most once per cell.
export class DistrictSilhouettes{
  constructor(C,viewer,region,tileset,surface){
    this.C=C;this.scene=viewer.scene;this.region=region;this.surface=surface;
    this.eye=new C.Cartesian4();this.focus=new C.Cartesian4();this.look=new C.Cartesian4();
    this.controller=new AbortController();
    this.listen=tileset.tileVisible.addEventListener(tile=>{
      if(this.show&&this.mask)this.mask.mark(tile,this.now);
    });
    this.load();
  }
  async load(){
    try{
      const res=await fetch('/visual-assets/environment/street_lights/'+this.region+'_blocks.bin',{signal:this.controller.signal});
      if(!res.ok)throw Error('District data unavailable');
      const bytes=await res.arrayBuffer();
      if(this.closed)return;
      const {count,view}=readDistricts(bytes,this.region);
      const [w,s,e,n]=DISTRICT_BOUNDS[this.region];
      this.origin=siteFrame((w+e)/2,(s+n)/2).point;
      this.mask=new DistrictCoverage(this.region,count);
      this.instances=new Float32Array(count*8);
      this.pending={next:0,count,view,sample:new this.C.Cartographic(),point:new this.C.Cartesian3(),heights:new Map()};
      if(handheld())Object.assign(this.pending,districtGroups(view,count));
      this.scene.requestRender();
    }catch(e){if(!this.closed)this.fail(e);}
  }
  fail(error){
    this.failed=true;this.listen?.();this.listen=null;
    this.pending=this.instances=this.mask=null;
    console.warn('Silhouette layer unavailable',error);
  }
  prepare(){
    const {C,pending,instances:a,mask,origin}=this;
    const {count,view,sample,point,heights}=pending;
    const [w,s,e,n]=DISTRICT_BOUNDS[this.region];
    const until=performance.now()+1.45;
    while(pending.next<count){
      const i=pending.next++,k=8*i,p=(pending.order?.[i]??i)*8+8;
      const lon=w+(e-w)*view.getUint16(p,true)/65535,lat=s+(n-s)*view.getUint16(p+2,true)/65535;
      mask.place(i,mask.cell(lon,lat));
      // Share a terrain sample across each pair of rows and columns.
      const cell=mask.cells[i],block=Math.floor((cell%GRID)/2)+GRID/2*Math.floor(cell/(GRID*2));
      let h=heights.get(block);
      if(h===undefined){
        C.Cartographic.fromDegrees(lon,lat,0,sample);
        const z=this.scene.globe.getHeight(sample);
        h=Number.isFinite(z)&&z>15&&z<400?z:this.region==='capital'?43:34;
        heights.set(block,h);
      }
      C.Cartesian3.fromDegrees(lon,lat,h,undefined,point);
      const code=view.getUint8(p+4),theta=(view.getUint8(p+7)-90)*RAD;
      a[k]=point.x-origin[0];a[k+1]=point.y-origin[1];a[k+2]=point.z-origin[2];
      a[k+3]=(code&127)*(code&128?-1:1);
      a[k+4]=view.getUint8(p+5);a[k+5]=view.getUint8(p+6);
      a[k+6]=Math.cos(theta);a[k+7]=Math.sin(theta);
      if((i&31)===31&&performance.now()>=until)break;
    }
    this.scene.requestRender();
    if(pending.next<count)return;
    this.batch=createBatch(C,this.scene.context,this,this.surface,pending.groups);
    this.pending=this.instances=null;
  }
  sync(now,frame,ports){
    this.now=now;
    if(!this.mask||this.failed)return;
    if(this.pending){
      try{this.prepare();}catch(e){this.fail(e);}
      if(!this.batch)return;
    }
    if(this.mask.advance(now,ports)){
      try{this.batch.coverage.copyFromArrayView(this.mask.levels);}
      catch(e){this.batch.destroy();this.batch=null;this.fail(e);return;}
    }
    const {eye,center,range,level,reach,share,parameters}=frame;
    // A cold city program may still be linking long after its geometry
    // arrives. Offer the invisible draw, then start the fade on screen.
    if(this.started===undefined&&this.offered&&!heldBack(this.C,this.scene,this))this.started=now;
    const fade=this.started===undefined?0:Math.min(1,Math.max(0,now-this.started)/820);
    this.warming=fade===0&&share>0;
    if(fade<1&&share>0)this.scene.requestRender();
    const {frustum}=this.scene.camera;
    const focal=.5*this.scene.drawingBufferHeight/Math.tan(.5*frustum.fovy);
    const V=this.C.Cartesian4;
    V.fromElements(this.origin[0]-eye.x,this.origin[1]-eye.y,this.origin[2]-eye.z,reach,this.eye);
    V.fromElements(center.x-eye.x,center.y-eye.y,center.z-eye.z,range,this.focus);
    V.fromElements(Number.isFinite(focal)?focal:1400,level,share*fade*fade*(3-2*fade),parameters.light.direct,this.look);
  }
  update(frame){
    if(!this.batch||!this.show||!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D||(!this.look.z&&!this.warming))return;
    const commands=this.batch.commands;
    this.offered=false;
    for(const command of commands){
      if(commands.length>1 && frame.cullingVolume?.computeVisibility(command.boundingVolume)===this.C.Intersect.OUTSIDE)continue;
      frame.commandList.push(command);
      this.offered=true;
    }
  }
  isDestroyed(){return !!this.closed;}
  destroy(){
    this.closed=true;this.controller.abort();this.listen?.();this.batch?.destroy();
    this.batch=this.pending=this.instances=this.mask=null;
  }
}
