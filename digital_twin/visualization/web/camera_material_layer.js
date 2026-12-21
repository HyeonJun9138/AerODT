import * as T from 'three';
import {chartCorners,chartPixels} from './camera_surface_material.js';
import {frameAt,toLocal} from './drone_observed_map.js';

// One texture upload and draw call for the local photographic map. Alpha carries
// the per-texel source (camera / inferred / unseen), including in a mixed chart.
export class CameraMaterialLayer {
  constructor(limit){
    this.cols=Math.ceil(Math.sqrt(limit));this.side=this.cols*chartPixels;
    this.pixels=new Uint8Array(4*this.side**2);
    this.texture=new T.DataTexture(this.pixels,this.side,this.side);
    this.texture.colorSpace=T.SRGBColorSpace;
    const material=new T.ShaderMaterial({
      side:T.DoubleSide,uniforms:{atlas:{value:this.texture},display:{value:1}},
      vertexShader:`varying vec2 atlasUv;
        void main(){atlasUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader:`uniform sampler2D atlas;uniform int display;varying vec2 atlasUv;
        void main(){
          vec4 sampleColor=texture2D(atlas,atlasUv);
          if(sampleColor.a<.25 || (sampleColor.a<.75 && display==0))discard;
          vec3 rgb=sampleColor.rgb;
          if(sampleColor.a<.75 && display==2)rgb=mix(rgb,vec3(1.,.34,.025),.75);
          gl_FragColor=vec4(rgb,1.);
          #include <colorspace_fragment>
        }`
    });
    this.mesh=new T.Mesh(new T.BufferGeometry(),material);this.mesh.frustumCulled=false;
  }
  update(map,pose,display){
    this.mesh.material.uniforms.display.value={observed:0,combined:1,marked:2}[display]??1;
    if(this.lastMap===map&&this.lastRevision===map.revision)return;
    this.lastMap=map;this.lastRevision=map.revision;
    const positions=[],uv=[],indices=[],frame=frameAt(pose);
    let slot=0;
    for(const tile of map.tiles.values()){
      const x=(slot%this.cols)*chartPixels,y=Math.floor(slot/this.cols)*chartPixels;
      for(let row=0;row<chartPixels;row++){
        const first=4*row*chartPixels;
        this.pixels.set(tile.rgba.subarray(first,first+4*chartPixels),4*((y+row)*this.side+x));
      }
      for(const corner of chartCorners(tile))positions.push(...toLocal(corner,frame));
      const l=x/this.side,r=(x+chartPixels)/this.side,b=y/this.side,t=(y+chartPixels)/this.side;
      uv.push(l,b,r,b,r,t,l,t);
      const k=4*slot;indices.push(k,k+1,k+2,k,k+2,k+3);slot++;
    }
    this.texture.needsUpdate=true;
    const geometry=new T.BufferGeometry();
    geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
    geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geometry.setIndex(indices);
    this.mesh.geometry.dispose();this.mesh.geometry=geometry;
  }
  observedDistance(direction){
    if(!this.mesh.geometry.index?.count)return null;
    this.mesh.updateMatrixWorld(true);
    const ray=new T.Raycaster(new T.Vector3(),direction,.8,75);
    for(const hit of ray.intersectObject(this.mesh,false)){
      const pixel=v=>Math.max(0,Math.min(this.side-1,Math.floor(v*this.side)));
      const at=4*(pixel(hit.uv.y)*this.side+pixel(hit.uv.x));
      if(this.pixels[at+3]===255)return hit.distance;
    }
    return null;
  }
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();this.texture.dispose();}
}
