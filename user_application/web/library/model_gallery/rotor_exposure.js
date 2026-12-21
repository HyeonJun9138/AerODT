// Angular velocity is in rad/s. For models with no rated rpm the dial is a percentage
// and the preview uses a size class, never a claimed measurement.
export function rotationRate(rpm,group,share){
  const speed=rpm>0?rpm:group==='drone'?5400:group==='aircraft'?2200:1500;
  return Math.max(0,Math.min(1,share))*speed*Math.PI/30;
}

// Keep each shaft's pivot, handedness and tilt. Only the blade material fades into
// a swept disc, leaving the KP2 and VoloCity hubs fully opaque.
export function rotorExposure(THREE,root,part){
  const blades=part.blur&&root.getObjectByName(part.blur.replace(/_motion_blur$/,'_blades'))||part.node;
  const meshes=[];
  blades.traverse(mesh=>{if(mesh.isMesh&&mesh.visible)meshes.push(mesh);});
  if(!meshes.length)return null;
  const axis=part.axis;
  const radiusAxes=['x','y','z'].filter(name=>name!==axis);
  const box=new THREE.Box3(),relative=new THREE.Matrix4();
  part.node.updateWorldMatrix(true,true);
  const inverse=part.node.matrixWorld.clone().invert();
  for(const mesh of meshes){
    if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
    relative.multiplyMatrices(inverse,mesh.matrixWorld);
    box.union(mesh.geometry.boundingBox.clone().applyMatrix4(relative));
  }
  const radius=Math.max(...radiusAxes.flatMap(name=>[Math.abs(box.min[name]),Math.abs(box.max[name])]));
  if(!(radius>0))return null;
  const sides=meshes.map(mesh=>{
    const original=mesh.material;
    const faded=[].concat(original).map(source=>{
      const copy=source.clone();
      copy.transparent=true;copy.depthWrite=false;
      return copy;
    });
    return {mesh,original,faded,material:Array.isArray(original)?faded:faded[0]};
  });
  const disc=new THREE.Mesh(new THREE.CircleGeometry(radius,80),new THREE.ShaderMaterial({
    side:THREE.DoubleSide,transparent:true,depthWrite:false,uniforms:{blur:{value:0}},
    vertexShader:'varying vec2 p;void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:`varying vec2 p;uniform float blur;
    void main(){
      float radius=length(p),a=atan(p.y,p.x);
      float tip=smoothstep(.94,.96,radius);
      float swept=.5+.5*cos(a*5.+radius*1.3);
      float alpha=(.10+.15*(1.-radius)+.055*swept+tip*.13)*smoothstep(.06,.23,radius);
      gl_FragColor=vec4(mix(vec3(.04,.055,.065),vec3(.78,.73,.60),tip),alpha*blur);
    }`
  }));
  if(axis==='x')disc.rotation.y=Math.PI/2;
  if(axis==='y')disc.rotation.x=-Math.PI/2;
  disc.position[axis]=(box.min[axis]+box.max[axis])/2;
  disc.visible=false;
  part.node.add(disc);
  let last=0;
  return {
    update(speed){
      const blur=Math.min(1,Math.max(0,(speed-7)/55));
      if(blur===last)return;
      last=blur;disc.visible=blur>0;disc.material.uniforms.blur.value=blur;
      for(const {mesh,original,faded,material} of sides){
        mesh.material=blur>0?material:original;
        mesh.castShadow=blur<.5;
        for(const m of faded)m.opacity=1-.87*blur;
      }
    },
    dispose(){
      for(const {mesh,original,faded} of sides){
        mesh.material=original;
        for(const material of faded)material.dispose();
      }
    },
  };
}
