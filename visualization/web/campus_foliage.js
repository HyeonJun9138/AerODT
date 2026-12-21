import * as T from 'three';

// The colour/alpha atlas contains forty orthographic renders of the original textured foliage.
// Select a view separately in each camera, including the down-looking fisheye.
function foliageViews(trees,launch,atlas,metadata) {
  const plane=new T.PlaneGeometry(1,1),geometry=new T.InstancedBufferGeometry().copy(plane);
  plane.dispose();
  const centers=[],scales=[],yaws=[];
  trees.forEach(([n,e,h,base=0],i)=>{
    centers.push(e-launch[1],base+h*.5,launch[0]-n);
    scales.push(h*metadata.span_m/metadata.height_m);
    yaws.push((i*2.39996323)%(2*Math.PI));
  });
  geometry.setAttribute('center',new T.InstancedBufferAttribute(new Float32Array(centers),3));
  geometry.setAttribute('span',new T.InstancedBufferAttribute(new Float32Array(scales),1));
  geometry.setAttribute('yaw',new T.InstancedBufferAttribute(new Float32Array(yaws),1));
  geometry.setAttribute('hasMesh',new T.InstancedBufferAttribute(new Float32Array(trees.length),1).setUsage(T.DynamicDrawUsage));
  geometry.instanceCount=trees.length;
  atlas.colorSpace=T.SRGBColorSpace;atlas.anisotropy=8;
  const material=new T.ShaderMaterial({uniforms:{atlas:{value:atlas}},side:T.DoubleSide,
    vertexShader:`attribute vec3 center;attribute float span;attribute float yaw;attribute float hasMesh;varying vec2 atlasUV;
    void main(){
      if(hasMesh>.5){gl_Position=vec4(0.,0.,2.,1.);return;}
      vec3 v=normalize(cameraPosition-center);
      vec3 right=normalize(vec3(v.z+0.00001,0.0,-v.x));
      vec3 up=normalize(cross(v,right));
      float az=mod(atan(v.x,v.z)-yaw+6.2831853,6.2831853);
      float col=mod(floor(az*1.27323954+0.5),8.0);
      float el=degrees(asin(clamp(v.y,-1.0,1.0)));
      float row=el < -6.0?0.0:el<18.5?1.0:el<44.0?2.0:el<69.5?3.0:4.0;
      atlasUV=(vec2(col,4.0-row)+uv)/vec2(8.0,5.0);
      gl_Position=projectionMatrix*viewMatrix*vec4(center+(right*position.x+up*position.y)*span,1.0);
    }`,fragmentShader:`uniform sampler2D atlas;varying vec2 atlasUV;
    void main(){vec4 sampleColor=texture2D(atlas,atlasUV);
    if(sampleColor.a<0.42)discard;gl_FragColor=vec4(sampleColor.rgb,1.0);
    #include <colorspace_fragment>
    }`});
  const mesh=new T.Mesh(geometry,material);mesh.frustumCulled=false;return mesh;
}

export class CampusFoliage {
  constructor(trees,launch,atlas,metadata,tree) {
    this.group=new T.Group();
    this.views=foliageViews(trees,launch,atlas,metadata);
    this.group.add(this.views);
    this.mask=this.views.geometry.getAttribute('hasMesh');
    this.parts=[];this.limit=6;this.last=new T.Vector3(Infinity,Infinity,Infinity);
    const bounds=new T.Box3().setFromObject(tree),center=bounds.getCenter(new T.Vector3());
    const ground=new T.Matrix4().makeTranslation(-center.x,-bounds.min.y,-center.z);
    const actualHeight=bounds.max.y-bounds.min.y;
    const transform=new T.Object3D();
    this.trees=trees.map(([n,e,h,base=0],i)=>{
      const x=e-launch[1],z=launch[0]-n;
      transform.position.set(x,base,z);transform.scale.setScalar(h/actualHeight);
      transform.rotation.y=(i*2.39996323)%(2*Math.PI);transform.updateMatrix();
      return {x,z,y:base+h/2,matrix:transform.matrix.clone().multiply(ground)};
    });
    tree.updateMatrixWorld(true);
    tree.traverse(part=>{
      if(!part.isMesh)return;
      const mesh=new T.InstancedMesh(part.geometry,part.material,this.limit);
      mesh.count=0;mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      this.group.add(mesh);this.parts.push({mesh,original:part.matrixWorld.clone()});
    });
    this.update(0,0,0);
  }

  update(n,e,h) {
    if(Math.hypot(this.last.x-e,this.last.z+n,this.last.y-h)<3)return;
    this.last.set(e,h,-n);
    const nearest=[];
    this.trees.forEach((tree,index)=>{
      const distance=Math.hypot(tree.x-e,tree.z+n,tree.y-h);
      const previous=this.mask.getX(index)>0;
      if(distance<(previous?48:42))nearest.push({index,rank:distance-(previous?3:0)});
    });
    nearest.sort((a,b)=>a.rank-b.rank);
    const selected=nearest.slice(0,this.limit).map(v=>v.index);
    if(this.selection?.length===selected.length&&selected.every((v,i)=>v===this.selection[i]))return;
    this.selection=selected;
    this.mask.array.fill(0);for(const i of selected)this.mask.setX(i,1);
    this.mask.needsUpdate=true;
    const pose=new T.Matrix4();
    for(const {mesh,original} of this.parts){
      mesh.count=selected.length;
      selected.forEach((index,i)=>mesh.setMatrixAt(i,pose.multiplyMatrices(this.trees[index].matrix,original)));
      mesh.instanceMatrix.needsUpdate=true;
      mesh.computeBoundingSphere();
    }
  }

  dispose() {
    for(const {mesh} of this.parts)mesh.dispose();
    this.views.geometry.dispose();this.views.material.dispose();
  }
}
