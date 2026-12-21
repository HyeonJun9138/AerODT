import * as T from 'three';

const forward=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
const up=[[0,1,0],[0,1,0],[0,0,-1],[0,0,1],[0,1,0],[0,1,0]];

// A colour and depth cubemap of this exposure, unfolded into a WebGL2 target.
// Depth is used only to render each displaced optical pupil. The output is RGB.
export class CameraRigPanorama {
  constructor(size,near,far,uniforms){
    this.size=size;
    this.target=new T.WebGLRenderTarget(3*size,2*size,{generateMipmaps:false,minFilter:T.LinearFilter});
    this.target.depthTexture=new T.DepthTexture(3*size,2*size,T.UnsignedIntType);
    this.face=new T.PerspectiveCamera(90,1,near,far);
    this.rotations=forward.map((v,i)=>{
      this.face.up.fromArray(up[i]);
      this.face.lookAt(...v);return this.face.quaternion.clone();
    });
    this.material=new T.ShaderMaterial({
      uniforms:{axis:uniforms.axis,right:uniforms.right,up:uniforms.up,angle:uniforms.angle,
        pupil:{value:new T.Vector3()},pinholeTangent:{value:0},colour:{value:this.target.texture},depths:{value:this.target.depthTexture},
        clip:{value:new T.Vector2(near,far)},side:{value:size}},
      vertexShader:'varying vec2 disk;void main(){disk=position.xy;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader:`varying vec2 disk;
        uniform sampler2D colour,depths;uniform vec3 pupil,axis,right,up;uniform vec2 clip;uniform float angle,side,pinholeTangent;
        vec2 faceUV(vec3 v){
          vec3 a=abs(v);vec2 tile,uv;
          if(a.x>=a.y&&a.x>=a.z){
            if(v.x>0.){tile=vec2(0.,0.);uv=vec2(v.z,v.y)/a.x;}
            else{tile=vec2(1.,0.);uv=vec2(-v.z,v.y)/a.x;}
          }else if(a.y>=a.z){
            if(v.y>0.){tile=vec2(2.,0.);uv=vec2(-v.x,-v.z)/a.y;}
            else{tile=vec2(0.,1.);uv=vec2(-v.x,v.z)/a.y;}
          }else{
            if(v.z>0.){tile=vec2(1.,1.);uv=vec2(-v.x,v.y)/a.z;}
            else{tile=vec2(2.,1.);uv=vec2(v.x,v.y)/a.z;}
          }
          return (tile+clamp(.5+.5*uv,vec2(.5/side),vec2(1.-.5/side)))/vec2(3.,2.);
        }
        float alongRay(vec3 v,float along,float cross2){
          float z=texture2D(depths,faceUV(v)).r;
          float axial=clip.x*clip.y/(clip.y-z*(clip.y-clip.x));
          float dist=axial/max(max(abs(v.x),abs(v.y)),abs(v.z));
          return max(clip.x,sqrt(max(0.,dist*dist-cross2))-along);
        }
        void main(){
          float r=length(disk);
          if(pinholeTangent==0.&&r>1.){gl_FragColor=vec4(0.,0.,0.,1.);return;}
          vec3 offset=right*disk.x+up*disk.y;
          vec3 d=pinholeTangent>0.?normalize(axis+offset*pinholeTangent):
            normalize(axis*cos(r*angle)+offset*sin(r*angle)/max(r,.000001));
          vec3 v=d;float along=dot(pupil,d),cross2=max(0.,dot(pupil,pupil)-along*along);
          float t=alongRay(v,along,cross2);
          for(int i=0;i<2;i++){v=normalize(pupil+t*d);t=alongRay(v,along,cross2);}
          #ifndef STATIC_DEPTH
          // At an occluding edge the unshifted ray may see distant ground.
          // Search along the short pupil's epipolar line for a nearer depth
          // that also intersects the displaced ray when reprojected.
          float sampleAt=1.;
          for(int i=0;i<5;i++){
            if(sampleAt>=t)break;
            vec3 probe=normalize(pupil+sampleAt*d);
            float candidate=alongRay(probe,along,cross2);
            if(candidate<t-.06){
              float check=alongRay(normalize(pupil+candidate*d),along,cross2);
              if(abs(check-candidate)<.035+.025*candidate)t=check;
            }
            sampleAt*=2.;
          }
          #endif
          v=normalize(pupil+t*d);
          #ifdef STATIC_DEPTH
          float forwardDepth=clamp(t*dot(axis,d),clip.x,clip.y);
          gl_FragDepth=clamp((clip.y-clip.x*clip.y/forwardDepth)/(clip.y-clip.x),0.,1.);
          #endif
          gl_FragColor=texture2D(colour,faceUV(v));
          #include <colorspace_fragment>
        }`
    });
  }
  capture(renderer,world,position){
    const previous=renderer.getRenderTarget(),target=this.target,s=this.size;
    target.scissorTest=true;
    renderer.autoClear=true;
    try{
      for(let i=0;i<6;i++){
        this.face.position.copy(position);this.face.quaternion.copy(this.rotations[i]);this.face.updateMatrixWorld();
        target.viewport.set(i%3*s,Math.floor(i/3)*s,s,s);target.scissor.copy(target.viewport);
        renderer.setRenderTarget(target);
        world.renderCameraFace(renderer,this.face);
      }
    }finally{
      renderer.setRenderTarget(previous);renderer.autoClear=false;
    }
  }
  dispose(){this.target.dispose();this.material.dispose();}
}

// The live rig reprojects only distant, fixed survey geometry. Rendering its
// depth before the current traffic preserves occlusion in each physical lens.
export class DistantSceneryCamera {
  constructor(size,near,far){
    const uniforms={angle:{value:0}};
    for(const name of ['axis','right','up'])uniforms[name]={value:new T.Vector3()};
    this.atlas=new CameraRigPanorama(size,near,far,uniforms);
    this.atlas.material.defines={STATIC_DEPTH:1};this.atlas.material.depthFunc=T.AlwaysDepth;
    this.image=new T.Scene();this.camera=new T.Camera();this.position=new T.Vector3(Infinity,0,0);
    this.quad=new T.Mesh(new T.PlaneGeometry(2,2),this.atlas.material);
    this.quad.frustumCulled=false;this.image.add(this.quad);
  }
  update(renderer,world,position){
    const elapsed=world.shadowTime-(this.time??-Infinity),revision=world.photos.revision;
    if(this.position.distanceToSquared(position)<=16&&elapsed>=0&&(revision===this.revision||elapsed<=.55))return;
    const objects=world.distantScenery(position),hidden=[],shadows=renderer.shadowMap.enabled;
    try{
      for(const object of world.scene.children){
        if(object.visible&&!object.isLight&&!objects.has(object)){hidden.push(object);object.visible=false;}
      }
      renderer.shadowMap.enabled=false;world.distantPass=true;
      this.atlas.capture(renderer,world,position);
    }finally{
      world.distantPass=false;renderer.shadowMap.enabled=shadows;
      for(const object of hidden)object.visible=true;
    }
    this.objects=objects;this.position.copy(position);this.time=world.shadowTime;this.revision=revision;
  }
  draw(renderer,lens){
    const u=this.atlas.material.uniforms;
    lens.getWorldDirection(u.axis.value);u.up.value.copy(lens.up);u.right.value.crossVectors(u.axis.value,u.up.value);
    u.pupil.value.subVectors(lens.position,this.position);u.pinholeTangent.value=Math.tan(lens.fov*Math.PI/360);
    renderer.render(this.image,this.camera);
  }
  dispose(){this.atlas.dispose();this.quad.geometry.dispose();}
}
