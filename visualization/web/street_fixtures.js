// Visual street furniture in the integrated night scene. Use the existing
// terrain survey, not a new set of DEM requests or a depth pick per light.
// These are estimates for rendering only. No entities, tracks or pick IDs.
import {residentHeight} from './resident_terrain.js';
export function lampFoot(grid,x,y,z,code){
  const {frame:f,west,south,cells:n,cellM,heights:h,pixels}=grid;
  x-=f[12];y-=f[13];z-=f[14];
  const u=(f[0]*x+f[1]*y+f[2]*z-west)/cellM-.5;
  const v=(f[4]*x+f[5]*y+f[6]*z-south)/cellM-.5;
  if(!(u>=0&&v>=0&&u<n-1&&v<n-1))return null;
  const i=Math.floor(u),j=Math.floor(v),k=j*n+i,dx=u-i,dy=v-j;
  const foot=(h[k]*(1-dx)+h[k+1]*dx)*(1-dy)+(h[k+n]*(1-dx)+h[k+n+1]*dx)*dy;
  if(!Number.isFinite(foot))return null;
  if((code&4)&&pixels){
    // A bare-earth height at a bridge is the riverbed or water. Use the
    // nearby water surface only for marked bridges, tapering to the bank.
    // The relative rise is an approximation from the Seoul scene.
    const a=((n-1-Math.round(v))*n+Math.round(u))*4;
    if(pixels[a+1]){
      const water=grid.base+grid.span*pixels[a]/255;
      return Math.max(foot,water+22);
    }
  }
  return foot;
}

// One triangle pair for the post, one for the optical core and halo.
// No object per source is retained. Local XY are tangential metres, so
// project back to the ellipsoid before applying a geodetic height.
export function lampMesh(C,city,grid,points,terrain){
  return buildLamps(C,city,grid,points,terrain).next().value;
}

// A provider without a resident height grid may still have to intersect
// terrain triangles. Finish the block over several paints in that case.
function* buildLamps(C,city,grid,points,terrain,clock){
  const {origin:p,east:e,north:n}=city;
  const limit=Math.min(2400,Math.floor(points.length/3));
  const pos=new Float64Array(limit*24),vertex=new Float32Array(limit*32),indices=new Uint16Array(limit*12);
  const base=new C.Cartesian3(),top=new C.Cartesian3();
  let count=0,started=clock?.();
  for(let i=0;i<limit;i++){
    if(i&&clock&&clock()-started>=2){
      yield;
      started=clock();
    }
    const east=points[i*3],north=points[i*3+1],code=points[i*3+2];
    base.x=p.x+east*e.x+north*n.x;
    base.y=p.y+east*e.y+north*n.y;
    base.z=p.z+east*e.z+north*n.z;
    const surveyed=lampFoot(grid,base.x,base.y,base.z,code);
    if(surveyed===null)continue;
    const ll=C.Cartographic.fromCartesian(base);
    if(!ll)continue;
    const rank=code&3,bridge=code&4;
    // Sample the resident ground mesh once when placing a block. The 125 m
    // survey can straddle both banks. A bridge must keep its deck height.
    const meshHeight=bridge?undefined:residentHeight(C,terrain,ll);
    const ground=Number.isFinite(meshHeight)?meshHeight:surveyed;
    const height=bridge?9.3:6+1.05*rank;
    C.Cartesian3.fromRadians(ll.longitude,ll.latitude,ground,undefined,base);
    C.Cartesian3.fromRadians(ll.longitude,ll.latitude,ground+height,undefined,top);
    const seed=((Math.imul(east,19349663)^Math.imul(north,73856093))&1023)/1023;
    const tint=Math.min(1,.03+((code>>3)&7)*.115+.11*seed+(bridge?.12:0));
    const power=(bridge?1.29:.91+.098*rank)*(.89+.35*seed);
    const span=bridge||rank===3?4:0;
    const start=count*8;
    for(let j=0;j<8;j++){
      const k=start+j,w=j<2?base:top;
      pos[k*3]=w.x;pos[k*3+1]=w.y;pos[k*3+2]=w.z;
      vertex[k*4]=(j&1)?1:-1;
      vertex[k*4+1]=(j&2)?1:-1;
      vertex[k*4+2]=tint;
      vertex[k*4+3]=j<4?-1:power+span;
    }
    for(let j=0;j<2;j++){
      const a=start+j*4;
      indices.set([a,a+1,a+2,a+2,a+1,a+3],count*12+6*j);
    }
    count++;
  }
  return {count,positions:pos.subarray(0,count*24),vertices:vertex.subarray(0,count*32),indices:indices.subarray(0,count*12)};
}

const HEAD_VERTEX=`
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 lampVertex;
in float batchId;
out vec4 v_bulb;
void main(){
    vec4 position=czm_computePosition();
    vec4 clip=czm_modelViewProjectionRelativeToEye*position;
    float d=max(1.,length(position.xyz));
    bool major=lampVertex.w>4.;
    float span=major?1.-smoothstep(1900.,4350.,d):1.-smoothstep(725.,994.,d);
    vec2 offset;
    if(lampVertex.w<0.){
        // Offset in screen pixels across the projected local vertical.
        vec3 up=normalize(position3DHigh*vec3(1.,1.,1.0067395));
        vec4 axis=czm_projection*vec4(czm_viewRotation*up,0.);
        vec2 dy=(clip.w*axis.xy-axis.w*clip.xy)*czm_viewport.zw;
        vec2 across=vec2(-dy.y,dy.x)/max(length(dy),1.e-5);
        float thickness=clamp(.11*czm_viewport.w*czm_projection[1][1]/(2.*d),.0,5.);
        offset=across*lampVertex.x*max(1.,thickness);
        v_bulb=vec4(lampVertex.xyz,-clamp(thickness,0.,1.)*(1.-smoothstep(230.,480.,d)));
    }else{
        float pixels=clamp(5.4+4700./(d+92.),5.,38.);
        offset=lampVertex.xy*pixels;
        v_bulb=vec4(lampVertex.xyz,span*(major?lampVertex.w-4.:lampVertex.w));
    }
    clip.xy+=offset*clip.w/czm_viewport.zw;
    gl_Position=clip;
}`;
const HEAD_UNIFORM=`
czm_material czm_getMaterial(czm_materialInput inputMaterial){
    czm_material m=czm_getDefaultMaterial(inputMaterial);
    m.alpha=lampIntensity;m.shininess=lampAir;
    return m;
}`;
const HEAD_FRAGMENT=`
in vec4 v_bulb;
void main(){
    czm_materialInput mi;
    mi.s=0.;mi.st=vec2(0.);mi.str=vec3(0.);mi.normalEC=vec3(0.,0.,1.);
    mi.tangentToEyeMatrix=mat3(1.);mi.positionToEyeEC=vec3(0.);
    czm_material lamp=czm_getMaterial(mi);
    // A lamp is seen through rain and fog farther than the street under it, but not for ever.
    float light=lamp.alpha*exp(-.55*lamp.shininess/gl_FragCoord.w);
    if(v_bulb.w<0.){
        float strength=-v_bulb.w*light;
        vec3 metal=mix(vec3(.038,.046,.064),vec3(.31,.29,.26),pow(max(0.,v_bulb.y),4.));
        out_FragColor=vec4(metal,.84*strength);
    }else{
        vec2 q=v_bulb.xy;
        float r=dot(q,q);
        float core=1.-smoothstep(.005,.049,r);
        float bloom=.58*exp(-12.*r)+.16*exp(-3.8*r);
        float a=min(.998,light*v_bulb.w*(core*1.65+bloom));
        vec3 tint=mix(vec3(1.,.58,.23),vec3(1.,.95,.88),v_bulb.z);
        out_FragColor=vec4(mix(tint,vec3(1.,.99,.91),core*.87),a);
    }
    if(out_FragColor.a<.007)discard;
}`;

function place(C,scene,mesh){
  if(!mesh.count)return null;
  const attribute=(values,componentsPerAttribute,componentDatatype)=>
    new C.GeometryAttribute({componentDatatype,componentsPerAttribute,values});
  const geometry=new C.Geometry({
    attributes:{position:attribute(mesh.positions,3,C.ComponentDatatype.DOUBLE),
      lampVertex:attribute(mesh.vertices,4,C.ComponentDatatype.FLOAT)},
    indices:mesh.indices,primitiveType:C.PrimitiveType.TRIANGLES,
    boundingSphere:C.BoundingSphere.fromVertices(mesh.positions)});
  const material=new C.Material({translucent:true,fabric:{type:'StreetLuminaire',uniforms:{lampIntensity:0,lampAir:0},source:HEAD_UNIFORM}});
  try{
    const appearance=new C.Appearance({translucent:true,closed:false,material,
      vertexShaderSource:HEAD_VERTEX,fragmentShaderSource:HEAD_FRAGMENT,
      renderState:C.Appearance.getDefaultRenderState(true,false,{depthMask:false,depthTest:{enabled:true}})});
    const primitive=scene.primitives.add(new C.Primitive({
      geometryInstances:new C.GeometryInstance({geometry}),appearance,
      compressVertices:false,allowPicking:false,asynchronous:false}));
    return {
      count:mesh.count,
      setLevel(n,air=0){material.uniforms.lampIntensity=n;material.uniforms.lampAir=air;primitive.show=n>.001;},
      destroy(){
        scene.primitives.remove(primitive);
        if(!material.isDestroyed())material.destroy();
      }
    };
  }catch(e){
    if(!material.isDestroyed())material.destroy();
    throw e;
  }
}

// Up to nine cells each at 1 km (streets) and 5 km (motorways, bridges).
// Make only one new mesh per frame and release every departed
// block, even on a provider or region change.
export class StreetFixtures{
  constructor(C,scene,create){
    this.cells=new Map();
    this.C=C;this.scene=scene;this.create=create;
    this.clock=()=>performance.now();
  }
  set(id,data){
    if(data?.length&&!this.cells.has(id))this.cells.set(id,{data});
  }
  keep(wanted){
    for(const [id,cell] of this.cells)if(!wanted.has(id)){
      cell.mesh?.destroy();
      this.cells.delete(id);
    }
  }
  update(now,grid,strength,city){
    let built=false;
    for(const cell of this.cells.values()){
      if(!grid||cell.work&&cell.work.grid!==grid)cell.work=null;
      if(!grid||cell.grid&&cell.grid.frame!==grid.frame){
        cell.mesh?.destroy();cell.mesh=cell.grid=null;
        if(!grid)continue;
      }
      // Recentring the 32 km survey moves the sampling window, not the
      // surveyed street. keep() already drops blocks outside the light atlas.
      // Keep complete meshes in this terrain frame and let the old arrays go.
      if(cell.grid!==grid&&cell.mesh?.count>0&&cell.mesh.count===Math.min(2400,Math.floor(cell.data.length/3))){
        cell.grid=grid;
      }
      if(!built&&cell.grid!==grid){
        built=true;
        let mesh;
        if(this.create)mesh=this.create(cell.data,grid,city);
        else{
          cell.work??={grid,steps:buildLamps(this.C,city,grid,cell.data,this.scene.globe,this.clock)};
          const step=cell.work.steps.next();
          if(!step.done)continue;
          cell.work=null;
          mesh=place(this.C,this.scene,step.value);
        }
        // Filling survey holes must not black out the existing lamps.
        if(!cell.mesh?.count)cell.start=now;
        cell.mesh?.destroy();cell.mesh=mesh;
        cell.grid=grid;
      }
      if(cell.mesh){
        const fade=Math.min(1,Math.max(0,(now-cell.start)/290));
        cell.mesh.setLevel(strength*fade,this.air??0);
        if(fade<1)this.scene.requestRender?.();
      }
    }
    if(built)this.scene.requestRender?.();
  }
  clear(){
    for(const c of this.cells.values())c.mesh?.destroy();
    this.cells.clear();
  }
}
