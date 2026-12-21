import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {vehicleShapes} from './camera_vehicle_fit.js';

// Only fragments supported by this particular observed instance receive the exposure.
// All other fragments keep the GLB material and may be highlighted in the marked view.
const cameraShader=`
uniform sampler2D capturedRGB, instanceMask;
uniform mat3 levelToBody;
uniform vec3 origins[4], axes[4], imageUps[4], imageRights[4];
uniform vec4 instanceTags;
uniform float halfAngle, markEstimated;
varying vec3 vehiclePoint;
vec2 vehicleUV(int i,vec3 point,out float radius){
  vec3 ray=normalize(point-origins[i]);
  radius=acos(clamp(dot(ray,axes[i]),-1.,1.))/halfAngle;
  vec2 projected=vec2(dot(ray,imageRights[i]),dot(ray,imageUps[i]));
  vec2 disk=projected*radius/max(length(projected),.000001);
  return (vec2(float(i-(i/2)*2),float(i/2))+.5+vec2(.5,-.5)*disk)*.5;
}`;
const projectionShader=cameraShader+`
vec4 vehiclePhoto(){
  vec3 point=levelToBody*vehiclePoint;
  vec3 dx=dFdx(point),dy=dFdy(point);
  vec3 normal=normalize(levelToBody*cross(dFdx(vehiclePoint),dFdy(vehiclePoint)));
  if(!gl_FrontFacing)normal=-normal;
  float best=0.;
  int lens=0;
  vec2 selected=vec2(0.);
  for(int i=0;i<4;i++){
    if(instanceTags[i]<.5)continue;
    vec3 delta=point-origins[i];
    float distanceToLens=length(delta);
    vec3 ray=delta/distanceToLens;
    float facing=dot(-ray,normal);
    if(facing<.24)continue;
    float radius;
    vec2 uv=vehicleUV(i,point,radius);
    if(radius>=1.)continue;
    vec3 sampleCode=floor(texture2D(instanceMask,uv).rgb*255.+.5);
    if(abs(sampleCode.r+256.*sampleCode.g-instanceTags[i])>.5)continue;
    float observed=exp2(log2(129.)*sampleCode.b/255.)-1.;
    float residual=abs(observed-distanceToLens);
    float tolerance=max(.65,.17*distanceToLens);
    if(residual>tolerance)continue;
    float score=facing*(1.-.35*radius)*(1.-.45*residual/tolerance);
    if(score>best){best=score;selected=uv;lens=i;}
  }
  if(best==0.)return vec4(0.);
  // Adjacent fragments may choose different atlas quadrants. Filter the native RGB
  // using a footprint within the selected lens, including on the windscreen boundary.
  float radius;
  vec2 gradX=vehicleUV(lens,point+dx,radius)-selected,gradY=vehicleUV(lens,point+dy,radius)-selected;
  return vec4(textureGrad(capturedRGB,selected,gradX,gradY).rgb,1.);
}`;

// A vehicle visible in the surround image would otherwise be painted on the
// ground a second time. Sample neighbouring road in the same exposure behind
// its estimated volume. Draw this background before the accumulated camera map.
function groundPatch(projection,mask,mark){
  const u=projection.uniforms,uniforms={capturedRGB:u.atlas,instanceMask:mask,markEstimated:mark,
    vehicleCenter:{value:new T.Vector3()},axis:{value:new T.Vector2()},halfSize:{value:new T.Vector3()},
    extent:{value:new T.Vector4()}};
  for(const k of ['origins','axes','imageUps','imageRights','levelToBody','halfAngle'])uniforms[k]=u[k];
  const material=new T.ShaderMaterial({uniforms,side:T.DoubleSide,depthWrite:false,
    vertexShader:`varying vec3 vehiclePoint;
      void main(){vehiclePoint=(modelMatrix*vec4(position,1.)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(vehiclePoint,1.);}`,
    fragmentShader:cameraShader+`
      uniform vec3 vehicleCenter,halfSize;
      uniform vec2 axis;
      uniform vec4 extent;
      vec2 localXZ(vec2 v){return vec2(axis.y*v.x-axis.x*v.y,dot(v,axis));}
      vec3 worldXZ(vec2 q){return vehicleCenter+vec3(axis.y*q.x+axis.x*q.y,0.,-axis.x*q.x+axis.y*q.y);}
      vec4 roadSample(vec2 q,vec3 dx,vec3 dy){
        vec3 point=levelToBody*worldXZ(q),color=vec3(0.);float total=0.;
        for(int i=0;i<4;i++){
          float radius;vec2 uv=vehicleUV(i,point,radius);
          if(radius>=.99)continue;
          vec4 code=texture2D(instanceMask,uv);
          if(code.a<.5||code.r+code.g>.001)continue;
          float weight=pow(1.-radius*radius,2.);
          vec2 gradX=vehicleUV(i,point+dx,radius)-uv,gradY=vehicleUV(i,point+dy,radius)-uv;
          color+=weight*textureGrad(capturedRGB,uv,gradX,gradY).rgb;total+=weight;
        }
        return vec4(color/max(.000001,total),float(total>.00001));
      }
      void main(){
        vec2 ground=localXZ(vehiclePoint.xz-vehicleCenter.xz),eye=localXZ(-vehicleCenter.xz);
        float fraction=clamp((vehicleCenter.y+2.*halfSize.y)/vehicleCenter.y,0.,1.);
        vec2 roof=mix(eye,ground,fraction),delta=ground-roof;
        vec3 dx=levelToBody*dFdx(vehiclePoint),dy=levelToBody*dFdy(vehiclePoint);
        vec2 dir=vec2(abs(delta.x)<.00001?.00001:delta.x,abs(delta.y)<.00001?.00001:delta.y);
        vec2 limit=halfSize.xz+vec2(.22);
        vec2 a=(-limit-roof)/dir,b=(limit-roof)/dir;
        vec2 lo=min(a,b),hi=max(a,b);
        if(max(0.,max(lo.x,lo.y))>min(1.,min(hi.x,hi.y)))discard;
        float width=extent.y-extent.x+.64,along=extent.w-extent.z+.64;
        float across=ground.x>(extent.x+extent.y)*.5?width:-width;
        vec4 sampleRoad=roadSample(ground+vec2(across,0.),dx,dy);
        if(sampleRoad.a<.5)sampleRoad=roadSample(ground-vec2(across,0.),dx,dy);
        if(sampleRoad.a<.5)sampleRoad=roadSample(ground+vec2(0.,along),dx,dy);
        if(sampleRoad.a<.5)sampleRoad=roadSample(ground-vec2(0.,along),dx,dy);
        if(sampleRoad.a<.5)discard;
        vec4 original=roadSample(ground,dx,dy);
        vec3 borrowed=sqrt(sampleRoad.rgb),measured=sqrt(original.rgb);
        float difference=length(borrowed-measured);
        float keep=original.a*(1.-smoothstep(.08,.27,difference));
        vec3 colour=mix(sampleRoad.rgb,original.rgb,keep);
        if(markEstimated>.5)colour=mix(colour,vec3(.93,.31,.038),.62*(1.-keep));
        gl_FragColor=vec4(colour,1.);
        #include <colorspace_fragment>
      }`});
  const mesh=new T.Mesh(new T.PlaneGeometry(1,1),material);mesh.rotation.order='YXZ';
  mesh.rotation.x=-Math.PI/2;mesh.renderOrder=-.5;
  return mesh;
}

function placeGround(mesh,shape,center,yaw){
  const [x,y,z]=center,s=Math.sin(yaw),c=Math.cos(yaw),scale=y/(y+shape.height);
  const eyeX=-c*x+s*z,eyeZ=-s*x-c*z;
  const span=(half,eye)=>[Math.min(-half,eye+(-half-eye)*scale)-.65,Math.max(half,eye+(half-eye)*scale)+.65];
  const [left,right]=span(shape.width/2,eyeX),[back,front]=span(shape.length/2,eyeZ);
  const midX=(left+right)/2,midZ=(back+front)/2;
  mesh.position.set(x+c*midX+s*midZ,y+.008,z-s*midX+c*midZ);mesh.rotation.y=yaw;mesh.scale.set(right-left,front-back,1);
  const u=mesh.material.uniforms;
  u.vehicleCenter.value.set(x,y,z);u.axis.value.set(s,c);u.halfSize.value.set(shape.width/2,shape.height/2,shape.length/2);
  u.extent.value.set(left,right,back,front);
}

function instance(prototype,projection,mask){
  const node=prototype.clone(),materials=new Map();
  const tags={value:new T.Vector4()},mark={value:0};
  function material(original){
    if(materials.has(original))return materials.get(original);
    const m=original.clone();
    m.onBeforeCompile=shader=>{
      const u=projection.uniforms;
      for(const name of ['origins','axes','imageUps','imageRights','levelToBody','halfAngle'])shader.uniforms[name]=u[name];
      Object.assign(shader.uniforms,{capturedRGB:u.atlas,instanceMask:mask,instanceTags:tags,markEstimated:mark});
      shader.vertexShader='varying vec3 vehiclePoint;\n'+shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\nvehiclePoint=(modelMatrix*vec4(transformed,1.)).xyz;');
      shader.fragmentShader=projectionShader+'\n'+shader.fragmentShader.replace('#include <opaque_fragment>',`
        vec4 observedPhoto=vehiclePhoto();
        if(markEstimated>.5)outgoingLight=mix(outgoingLight,vec3(.93,.31,.038),.62);
        outgoingLight=mix(outgoingLight,observedPhoto.rgb,observedPhoto.a);
        #include <opaque_fragment>`);
    };
    materials.set(original,m);return m;
  }
  node.traverse(child=>{
    if(child.isMesh)child.material=Array.isArray(child.material)?child.material.map(material):material(child.material);
  });
  return {node,tags,mark,materials,ground:groundPatch(projection,mask,mark)};
}

export class CameraVehicleModels {
  constructor(scene,projection,ready){
    this.scene=scene;this.projection=projection;this.ready=ready;
    this.assets=new Map();this.instances=new Map();this.mask={value:null};
  }
  load(label){
    if(this.assets.has(label))return;
    this.assets.set(label,null);
    new GLTFLoader().load('/visual-assets/environment/urban_photography/'+vehicleShapes.get(label).file+'.glb',({scene})=>{
      if(this.disposed){this.freeAsset(scene);return;}
      const box=new T.Box3().setFromObject(scene),center=box.getCenter(new T.Vector3());
      const root=new T.Group();scene.position.sub(new T.Vector3(center.x,box.min.y,center.z));root.add(scene);
      this.assets.set(label,root);this.ready();
    },undefined,()=>{ /* Keep the directly measured geometry when an optional asset is unavailable. */ });
  }
  setMask(surface){
    if(this.lastMask===surface.mask)return;
    this.lastMask=surface.mask;
    if(this.mask.value?.image.width===surface.maskWidth){
      this.mask.value.image.data=surface.mask;
    }else{
      this.mask.value?.dispose();
      this.mask.value=new T.DataTexture(surface.mask,surface.maskWidth,surface.maskWidth,T.RGBAFormat);
    }
    this.mask.value.needsUpdate=true;
  }
  update(surface,tracks,mode,pose,background){
    const current=new Set(),covered=new Set();
    const available=mode&&mode!=='observed'&&surface?.mask;
    if(available){
      this.setMask(surface);
      const ids=new Map();
      for(const track of tracks)if(track.age===0)for(const id of track.surfaceIds??[])ids.set(id,track);
      for(const patch of surface.groups){
        const track=ids.get(patch.region);
        if(!track||current.has(track.id)||(mode==='tracked'&&!Number.isFinite(track.bodyYaw)))continue;
        const views=surface.regions.filter(r=>r.group===patch.id);
        this.load(patch.label);
        const asset=this.assets.get(patch.label);
        if(!asset)continue;
        let obj=this.instances.get(track.id);
        if(!obj){obj=instance(asset,this.projection,this.mask);this.instances.set(track.id,obj);this.scene.add(obj.node,obj.ground);}
        const {center,yaw}=patch.fit,base=vehicleShapes.get(patch.label),size=patch.fit.dimensions??base;
        const reference=track.bodyYaw??track.yaw;
        const angle=Number.isFinite(reference)&&Math.cos(yaw-reference)<0?yaw+Math.PI:yaw;
        obj.node.scale.set(size.width/base.width,size.height/base.height,size.length/base.length);
        obj.node.position.fromArray(center);obj.node.rotation.y=angle;
        obj.ground.visible=Boolean(background);
        if(background)placeGround(obj.ground,size,center,angle);
        obj.tags.value.set(0,0,0,0);obj.mark.value=Number(mode==='marked');
        for(const view of views){obj.tags.value.setComponent(view.cam,patch.id);covered.add(view.id);}
        current.add(track.id);
      }
    }
    for(const [id,o] of this.instances)if(!current.has(id)){
      this.remove(o);this.instances.delete(id);
    }
    return covered;
  }
  remove(o){
    o.node.removeFromParent();o.materials.forEach(m=>m.dispose());
    o.ground.removeFromParent();o.ground.geometry.dispose();o.ground.material.dispose();
  }
  freeAsset(asset){
    const textures=new Set(),materials=new Set(),geometries=new Set();
    asset.traverse(o=>{if(o.geometry)geometries.add(o.geometry);for(const m of [].concat(o.material??[]))materials.add(m);});
    for(const m of materials){for(const t of Object.values(m))if(t?.isTexture)textures.add(t);m.dispose();}
    textures.forEach(t=>t.dispose());geometries.forEach(g=>g.dispose());
  }
  dispose(){
    this.disposed=true;this.mask.value?.dispose();
    for(const o of this.instances.values())this.remove(o);
    for(const asset of this.assets.values())if(asset)this.freeAsset(asset);
    this.instances.clear();this.assets.clear();
  }
}
