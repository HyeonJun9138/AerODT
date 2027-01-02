// Emission sites come from the upper surface of the actual GLB. The same
// short ballistic arcs run on the GPU in both views. Positions are in the
// aircraft frame (+Y up, nose along the catalogue axis), never in screen pixels.
import {handheld} from './memory_class.js';
import {snowMesh,raisedSnow,studioDrift,rotorInfluence} from './snow_depth.js';
import {snowSources,rotorSites,zForward} from './snow_sources.js';

export function snowSeeds(asset, compact) {
  const sites=snowSources[asset];
  if(!sites)return null;
  const data=new Float32Array(sites.length/3*4*(compact?3:7));
  for(let i=0;i<data.length;i+=4){
    const k=i/4*3%sites.length;
    data[i]=sites[k]*.001;data[i+1]=sites[k+1]*.001;data[i+2]=sites[k+2]*.001;
    data[i+3]=rotorInfluence(data[i],data[i+2],rotorSites[asset]);
  }
  return data;
}

const arc=`
uniform vec4 u_frost; // flight clock since lift, removed snow, wash, local size
uniform vec3 u_slip;  // air relative to the body, Z-forward flag
vec3 scatterSnow(vec4 site, out float opacity, out float width) {
    vec3 rnd=fract((float(gl_VertexID)+.5)*vec3(.618034,.324718,.754878));
    float life=.43+.50*rnd.x;
    float age=fract(u_frost.x/life+rnd.y)*life;
    float t=age/life;
    float fan=u_frost.z*(.35+.85*site.w), span=u_frost.w;
    float lateral=sign(u_slip.z>.5?-site.x:site.z)*(.29+.71*rnd.z);
    float swirl=sin(5.8*t+6.28*rnd.y)*(.23+fan);
    vec2 spray=vec2((rnd.y-.78)*(1.1+fan),lateral*(.35+3.5*fan)+swirl);
    // A flake initially shares the aircraft's velocity, then entrains in the
    // slipstream. Rotor wash fans it out and bends the arc back down.
    vec2 drift=age*(spray*span+u_slip.xy*(1.-exp(-2.7*age)));
    if(u_slip.z>.5)drift=vec2(-drift.y,drift.x);
    float rise=.014+age*((.62+1.6*rnd.x+.68*fan)-age*(2.25+1.7*fan));
    float puff=step(.79,rnd.z);
    width=mix(.014+.032*rnd.x,.065+.23*t,puff)*span;
    opacity=step(age,u_frost.x)*(1.-smoothstep(.18,1.,t))*smoothstep(0.,.045,t)
           *mix(.84,.30,puff)*sqrt(u_frost.y);
    opacity*=mix(1.,.43+.83*site.w,u_frost.z);
    return site.xyz+vec3(drift.x,rise*span,drift.y);
}`;
const flake=`
float flakeAlpha(float alpha) {
    vec2 d=gl_PointCoord*2.-1.;
    float r=dot(d,d);
    return alpha*(1.-smoothstep(.025,1.,r));
}`;
const vertex=`
in vec4 origin;
out float v_grain;
${arc}
void main() {
    float width;
    vec3 at=scatterSnow(origin,v_grain,width);
    vec4 eye=czm_modelView*vec4(at,1.);
    gl_Position=czm_projection*eye;
    gl_PointSize=clamp(width*czm_viewport.w*czm_projection[1][1]*.5/max(.1,-eye.z),1.4,21.);
    czm_vertexLogDepth();
}`;
const fragment=`
in float v_grain;
uniform float u_lightness;
${flake}
void main() {
    out_FragColor=vec4(vec3(.88,.94,1.)*u_lightness,flakeAlpha(v_grain));
    czm_writeLogDepth();
}`;

function values(frost,slip,cover,scale) {
  frost.x=cover.elapsed;frost.y=cover.burst;frost.z=cover.wash;frost.w=scale;
  slip.x=-cover.aftFlow;slip.y=cover.sideFlow;
}

function sizeOf(points){
  let span=0;
  for(let i=0;i<points.length;i+=4)span=Math.max(span,Math.abs(points[i]),Math.abs(points[i+2]));
  return Math.max(.18,Math.min(1.6,span*.35));
}

// Each scene shares a small pool across selected and nearby aircraft.
// The near layer stays depth tested. Reduced motion keeps the cap and omits spray.
const scenes=new WeakMap();
export function shedSnow(C,scene,model,cover,asset){
  if(asset==='kp2a_v04')asset='kp2a';
  if(asset==='kp2_mini'||asset==='kp2c_v21')asset='drone_kp2_mini';
  if(!cover?.visible || !model?.ready || !snowSources[asset] || !scene?.primitives || !C.DrawCommand)return;
  let pool=scenes.get(scene);
  if(!pool){
    pool=new SnowSpray(C,scene);
    scene.primitives.add(pool);
    scenes.set(scene,pool);
  }
  if(pool.active.get(model)?.cover!==cover)pool.active.set(model,{cover,asset});
}

class SnowSpray{
  constructor(C,scene){
    this.C=C;this.scene=scene;this.active=new Map();this.pool=[];
    this.compact=handheld();this.near=[];
    this.motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  }
  update(frame){
    if(!frame.passes.render||(!this.active.size&&!this.near.length))return;
    const {C,scene}=this;
    const near=this.near,limit=this.compact?2:4;
    near.length=0;
    for(const [model,record] of this.active){
      const {cover}=record;
      if(!cover.visible || model.isDestroyed?.() || !model.show || !model.ready){
        this.active.delete(model);continue;
      }
      if(!model.sceneGraph?.computedModelMatrix)continue;
      const bounds=model.boundingSphere;
      const distance=C.Cartesian3.distance(frame.camera.positionWC,bounds.center);
      const ratio=distance/Math.min(170,bounds.radius*28+20);
      if(ratio>=1 || frame.cullingVolume?.computeVisibility(bounds)===C.Intersect.OUTSIDE)continue;
      // Rank by apparent size, favouring a burst and the previous choices.
      record.fade=Math.min(1,(1-ratio)*4);
      record.rank=ratio*(cover.burst ? .6 : 1)*(record.slot?.record===record ? .88 : 1);
      record.model=model;
      let i=near.length;
      while(i>0&&record.rank<near[i-1].rank)i--;
      if(i>=limit)continue;
      near.splice(i,0,record);
      if(near.length>limit)near.pop();
    }
    for(const slot of this.pool)if(!near.includes(slot.record))slot.record=null;
    for(const record of near){
      const {model,asset,cover,fade}=record;
      const bounds=model.boundingSphere,world=model.sceneGraph.computedModelMatrix;
      let slot=record.slot;
      if(!slot||slot.record!==record){
        slot=this.pool.find(candidate=>!candidate.record);
        if(!slot){slot=this.allocate(frame.context);this.pool.push(slot);}
        record.slot=slot;slot.record=record;
      }
      slot.light=.35+.65*(scene.aerodtAtmosphere?.shown?.tones?.daylight??1);
      const mesh=cover.mean>.04?snowMesh(asset):null;
      if(mesh?.indices.length && cover.mean>.07){
        if(slot.drift?.mesh!==mesh){
          slot.drift?.destroy();
          slot.drift=raisedSnow(C,frame.context,mesh);
        }
        const {command,depth}=slot.drift;
        depth.x=cover.sheltered*fade;depth.y=cover.exposed*fade;depth.w=slot.light;
        C.Matrix4.clone(world,command.modelMatrix);
        C.BoundingSphere.clone(bounds,command.boundingVolume);
        frame.commandList.push(command);
      }
      if(!cover.burst||this.motion?.matches)continue;
      if(slot.asset!==asset){
        const data=snowSeeds(asset,this.compact);
        slot.buffer.copyFromArrayView(data);
        slot.command.count=data.length/4;slot.asset=asset;slot.scale=sizeOf(data);
        slot.slip.z=zForward.has(asset)?1:0;
      }
      values(slot.frost,slot.slip,cover,slot.scale);
      slot.frost.y*=fade;
      const command=slot.command;
      C.Matrix4.clone(world,command.modelMatrix);
      C.BoundingSphere.clone(bounds,command.boundingVolume);
      command.boundingVolume.radius+=15;
      frame.commandList.push(command);
    }
  }
  allocate(context){
    const {C}=this;
    const buffer=C.Buffer.createVertexBuffer({context,sizeInBytes:48*7*4*4,usage:C.BufferUsage.DYNAMIC_DRAW});
    const slot={buffer,frost:new C.Cartesian4(),slip:new C.Cartesian3()};
    slot.command=new C.DrawCommand({owner:this,pass:C.Pass.TRANSLUCENT,primitiveType:C.PrimitiveType.POINTS,
      executeInClosestFrustum:true,modelMatrix:new C.Matrix4(),boundingVolume:new C.BoundingSphere(),
      vertexArray:new C.VertexArray({context,attributes:[{index:0,vertexBuffer:buffer,
        componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT}]}),
      shaderProgram:C.ShaderProgram.fromCache({context,attributeLocations:{origin:0},
        vertexShaderSource:new C.ShaderSource({sources:[vertex]}),fragmentShaderSource:new C.ShaderSource({sources:[fragment]})}),
      renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,blending:C.BlendingState.ALPHA_BLEND}),
      uniformMap:{u_frost:()=>slot.frost,u_slip:()=>slot.slip,u_lightness:()=>slot.light}});
    return slot;
  }
  isDestroyed(){return !this.scene;}
  destroy(){
    for(const {command,drift} of this.pool){drift?.destroy();command.vertexArray.destroy();command.shaderProgram.destroy();}
    this.active.clear();this.near.length=this.pool.length=0;scenes.delete(this.scene);this.scene=null;
  }
}

// Cinema uses the same sites under the glTF root, so a moving turntable
// or a scaled asset never leaves the puff behind. No particle pool per frame.
export function cinemaSnow(T,root,asset,compact=false){
  const data=snowSeeds(asset,compact);
  if(!data)return null;
  const scale=sizeOf(data),frost=new T.Vector4(),slip=new T.Vector3(0,0,zForward.has(asset)?1:0);
  const light={value:1},motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let points,drift;
  return {
    update(cover,studio,day=1){
      light.value=.18+.82*day;
      let changed=false;
      if(!studio&&cover?.mean>.04&&!drift){
        const mesh=snowMesh(asset);
        if(mesh?.indices.length){drift=studioDrift(T,root,mesh);changed=true;}
      }
      if(drift){
        const on=!studio&&cover?.mean>.07;
        if(on!==drift.cap.visible)changed=true;
        drift.cap.visible=on;
        if(on){drift.depth.x=cover.sheltered;drift.depth.y=cover.exposed;drift.depth.w=day;}
      }
      if(studio||motion?.matches||!cover?.burst){
        if(points?.visible){points.visible=false;return true;}
        return changed;
      }
      if(!points){
        const geometry=new T.BufferGeometry();
        geometry.setAttribute('origin',new T.BufferAttribute(data,4));
        geometry.setDrawRange(0,data.length/4);
        const material=new T.ShaderMaterial({transparent:true,depthWrite:false,
          uniforms:{u_frost:{value:frost},u_slip:{value:slip},u_powderLight:light},vertexShader:`
            attribute vec4 origin;
            varying float v_grain;
            ${arc}
            void main() {
              float width;
              vec3 at=scatterSnow(origin,v_grain,width);
              vec4 eye=modelViewMatrix*vec4(at,1.);
              gl_Position=projectionMatrix*eye;
              gl_PointSize=clamp(440.*projectionMatrix[1][1]*width/max(.1,-eye.z),1.4,18.);
            }`,
          fragmentShader:`
            varying float v_grain;
            uniform float u_powderLight;
            ${flake}
            void main() {
              gl_FragColor=vec4(vec3(.83,.91,1.)*u_powderLight,flakeAlpha(v_grain));
              #include <colorspace_fragment>
            }`});
        points=new T.Points(geometry,material);
        points.frustumCulled=false;
        points.raycast=()=>{};
        root.add(points);
      }
      values(frost,slip,cover,scale);
      points.visible=true;
      return true;
    },
    dispose(){
      drift?.dispose();drift=null;
      if(!points)return;
      points.removeFromParent();points.geometry.dispose();points.material.dispose();points=null;
    }
  };
}
