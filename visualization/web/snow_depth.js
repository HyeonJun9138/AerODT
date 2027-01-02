// A thin, raised layer only for nearby, heavily dusted surfaces. The baked
// elevation strips are requested once, on snow, never on a dry page load.
import {rotorSites} from './snow_sources.js';
import {snowSurface} from './aircraft_snow.js';

let profiles,loading;
const meshes=new Map();
export function snowMesh(asset){
  if(!profiles){
    loading??=import('./snow_profiles.js').then(m=>{profiles=m.snowProfiles;})
      .catch(()=>{profiles={};}); // An offline miss still has the material and spray.
    return;
  }
  if(!profiles[asset])return;
  if(!meshes.has(asset))meshes.set(asset,triangulateSnow(profiles[asset],rotorSites[asset]));
  return meshes.get(asset);
}

// Influence of the closest disk in the model's parked configuration.
// Resolve it once per mesh and per set of emission sites, not per frame.
export function rotorInfluence(x,z,disks){
  let nearest=Infinity;
  if(disks)for(const [hx,hz,r] of disks){
    const dx=1000*x-hx,dz=1000*z-hz;
    nearest=Math.min(nearest,(dx*dx+dz*dz)/(r*r));
  }
  return Math.max(0,1-nearest*.32);
}

export function triangulateSnow({n,step,ox,oz,strips},disks){
  const ids=new Uint16Array(n*n);
  let count=0;
  for(const strip of strips)count+=strip.length-1;
  const vertices=new Float32Array(count*4),indices=new Uint16Array(count*6);
  let v=0,t=0;
  for(const strip of strips){
    for(let i=1;i<strip.length;i++){
      const k=strip[0]+i-1;
      vertices[v*4]=ox+(k%n)*step;
      vertices[v*4+1]=strip[i]/10000;
      vertices[v*4+2]=oz+Math.floor(k/n)*step;
      ids[k]=++v;
    }
  }
  // A hole, sharp drop or the edge of a row is a boundary. Taper into
  // the original skin there, rather than stretching a sheet across a gap.
  const close=(a,b)=>b>=0&&Math.abs(vertices[4*a+1]-vertices[4*b+1])<step*.68;
  for(const strip of strips)for(let i=1;i<strip.length;i++){
    const k=strip[0]+i-1,a=ids[k]-1;
    const b=ids[k+1]-1,c=ids[k+n]-1,d=ids[k+n+1]-1;
    if(i===strip.length-1||!close(a,b)||!close(a,c))continue;
    if(i>1&&close(a,ids[k-n]-1))vertices[4*a+3]=1;
    indices[t++]=a;indices[t++]=c;indices[t++]=b;
    if(close(b,d)&&close(c,d)){indices[t++]=b;indices[t++]=c;indices[t++]=d;}
  }
  // Filter the row stair-steps once in the asset frame. A single sharp
  // sawtooth on a white leading edge would shimmer as the eye moved.
  const reach=new Float32Array(count);
  for(let pass=0;pass<3;pass++){
    const base=vertices.slice();
    for(const strip of strips)for(let i=1;i<strip.length;i++){
      const k=strip[0]+i-1,a=ids[k]-1;
      if(!pass)reach[a]=rotorInfluence(vertices[4*a],vertices[4*a+2],disks);
      let sum=base[4*a+3]*4;
      if(i>1)sum+=base[4*(a-1)+3];
      if(i<strip.length-1)sum+=base[4*(a+1)+3];
      if(close(a,ids[k-n]-1))sum+=base[4*(ids[k-n]-1)+3];
      if(close(a,ids[k+n]-1))sum+=base[4*(ids[k+n]-1)+3];
      vertices[4*a+3]=sum/8;
    }
  }
  return {vertices,reach,indices:indices.slice(0,t),height:Math.min(.034,step*.37)};
}

const relief=`
${snowSurface}
uniform vec4 u_depth; // accumulation in pockets and on edges, depth scale, light
vec3 depthOfSnow(vec4 site,float reach,out float thickness) {
    float powder=settledSnow(site.xyz,1.,u_depth);
    float load=mix(u_depth.y,u_depth.x,.42*(1.-reach));
    thickness=powder*site.w*smoothstep(.055,.67,load)*(1.-reach*max(0.,u_depth.x-u_depth.y));
    return site.xyz+vec3(0.,u_depth.z*thickness*(.64+.5*driftNoise(site.xz*4.)),0.);
}`;
const surface=`
vec4 driftLight(vec3 eye,float amount,vec3 light,float day){
    vec3 normal=normalize(cross(dFdx(eye),dFdy(eye)));
    float sun=max(0.,dot(normal,light));
    vec3 tint=mix(vec3(.75,.84,.94),vec3(1.,.99,.97),sun);
    float relief=mix(.87,1.,smoothstep(.20,.82,amount));
    return vec4(tint*relief*(.23+.77*day),smoothstep(.06,.94,amount)*.90);
}`;
const vertex=`
in vec4 site;
in float reach;
out float v_thickness;
out vec3 v_eye;
${relief}
void main(){
    v_eye=(czm_modelView*vec4(depthOfSnow(site,reach,v_thickness),1.)).xyz;
    gl_Position=czm_projection*vec4(v_eye,1.);
    czm_vertexLogDepth();
}`;
const fragment=`
in float v_thickness;
in vec3 v_eye;
uniform vec4 u_depth;
${surface}
void main(){
    out_FragColor=driftLight(v_eye,v_thickness,czm_lightDirectionEC,u_depth.w);
    czm_writeLogDepth();
}`;

export function raisedSnow(C,context,mesh){
  const depth=new C.Cartesian4(0,0,mesh.height,1);
  const array=new C.VertexArray({context,attributes:[{index:0,componentsPerAttribute:4,
    componentDatatype:C.ComponentDatatype.FLOAT,vertexBuffer:C.Buffer.createVertexBuffer({
      context,typedArray:mesh.vertices,usage:C.BufferUsage.STATIC_DRAW})},
    {index:1,componentsPerAttribute:1,componentDatatype:C.ComponentDatatype.FLOAT,
      vertexBuffer:C.Buffer.createVertexBuffer({context,typedArray:mesh.reach,usage:C.BufferUsage.STATIC_DRAW})}],
    indexBuffer:C.Buffer.createIndexBuffer({context,typedArray:mesh.indices,
      indexDatatype:C.IndexDatatype.UNSIGNED_SHORT,usage:C.BufferUsage.STATIC_DRAW})});
  const command=new C.DrawCommand({pass:C.Pass.TRANSLUCENT,primitiveType:C.PrimitiveType.TRIANGLES,
    modelMatrix:new C.Matrix4(),boundingVolume:new C.BoundingSphere(),executeInClosestFrustum:true,vertexArray:array,
    shaderProgram:C.ShaderProgram.fromCache({context,attributeLocations:{site:0,reach:1},
      vertexShaderSource:new C.ShaderSource({sources:[vertex]}),fragmentShaderSource:new C.ShaderSource({sources:[fragment]})}),
    renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,
      cull:{enabled:true},blending:C.BlendingState.ALPHA_BLEND}),uniformMap:{u_depth:()=>depth}});
  return {mesh,depth,command,destroy(){command.vertexArray.destroy();command.shaderProgram.destroy();}};
}

export function studioDrift(T,root,mesh){
  const geometry=new T.BufferGeometry(),depth=new T.Vector4(0,0,mesh.height,1);
  geometry.setAttribute('site',new T.BufferAttribute(mesh.vertices,4));
  geometry.setAttribute('reach',new T.BufferAttribute(mesh.reach,1));
  geometry.setIndex(new T.BufferAttribute(mesh.indices,1));
  const material=new T.ShaderMaterial({transparent:true,depthWrite:false,
    uniforms:{u_depth:{value:depth}},vertexShader:`
      attribute vec4 site;
      attribute float reach;
      varying float v_thickness;
      varying vec3 v_eye;
      ${relief}
      void main(){
          v_eye=(modelViewMatrix*vec4(depthOfSnow(site,reach,v_thickness),1.)).xyz;
          gl_Position=projectionMatrix*vec4(v_eye,1.);
      }`,
    fragmentShader:`
      varying float v_thickness;
      varying vec3 v_eye;
      uniform vec4 u_depth;
      ${surface}
      void main(){
          gl_FragColor=driftLight(v_eye,v_thickness,normalize(mat3(viewMatrix)*vec3(.5,1.,.38)),u_depth.w);
          #include <colorspace_fragment>
      }`});
  const cap=new T.Mesh(geometry,material);
  cap.frustumCulled=false;cap.raycast=()=>{};root.add(cap);
  return {depth,cap,dispose(){cap.removeFromParent();material.dispose();geometry.dispose();}};
}
