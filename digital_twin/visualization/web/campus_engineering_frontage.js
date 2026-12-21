import * as T from 'three';
import {elevationPhotographs,registerElevationMaterial} from './engineering_elevation_photo.js';

const base='/visual-assets/environment/urban_photography/';
const local=(point,launch,h=0)=>new T.Vector3(point[1]-launch[1],h,launch[0]-point[0]);

export async function loadEngineeringStreet(signal) {
  const response=await fetch(base+'engineering_frontages.json',{signal});
  if(!response.ok)throw Error('Engineering street survey unavailable');
  const [survey,road]=await Promise.all([response.json(),new T.TextureLoader().loadAsync(base+'gyeongwondang_asphalt.webp')]);
  road.colorSpace=T.SRGBColorSpace;road.wrapS=road.wrapT=T.MirroredRepeatWrapping;road.anisotropy=8;
  return {survey,road};
}

// Coordinates are registered against individual walls. A revised or missing survey leaves the original tile visible.
function fitsElevation(corners,wall,launch) {
  return [wall.start,wall.end].every(point=>{
    const foot=local(point,launch);
    return corners.some(v=>Math.abs(v.y)<.22 && Math.hypot(v.x-foot.x,v.z-foot.z)<.35);
  });
}

export async function addEngineeringFrontage(tile,frame,definition,signal) {
  const corners=[],v=new T.Vector3();
  tile.updateMatrixWorld(true);
  tile.traverse(node=>{
    const position=node.geometry?.getAttribute('position');
    if(position)for(let i=0;i<position.count;i++)corners.push(v.fromBufferAttribute(position,i).applyMatrix4(node.matrixWorld).clone());
  });
  const walls=definition.elevations.filter(w=>fitsElevation(corners,w,frame.launch));
  if(!walls.length)return tile;
  const source=await fetch(base+'engineering_windows.glb',{signal});
  if(!source.ok)return tile;
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const [kit,brick]=await Promise.all([new GLTFLoader().parseAsync(await source.arrayBuffer(),''),new T.TextureLoader().loadAsync(base+'engineering_masonry.webp')]);
  brick.colorSpace=T.SRGBColorSpace;brick.wrapS=brick.wrapT=T.RepeatWrapping;brick.anisotropy=8;
  const output=new T.Group(),glass=new T.Color(),parts={wide:[],paired:[]};
  const {charts,texture}=elevationPhotographs(tile,walls,frame.launch);
  const panels={positions:[],uv:[],colors:[],site:[],blend:[]};
  let count=0;
  for(const [index,wall] of walls.entries()){
    const chart=charts[index];
    const start=local(wall.start,frame.launch),end=local(wall.end,frame.launch);
    const tangent=end.clone().sub(start).normalize(),length=start.distanceTo(end);
    const outward=new T.Vector3(tangent.z,0,-tangent.x).multiplyScalar(wall.outward);
    const rotation=new T.Quaternion().setFromAxisAngle(T.Object3D.DEFAULT_UP,Math.atan2(outward.x,outward.z));
    const point=(along,y,relief)=>start.clone().addScaledVector(tangent,along).addScaledVector(outward,relief).setY(y);
    // The sill, cap and vertical returns remain visible from an oblique camera.
    function panel(x0,x1,y0,y1,back,front,tint,photoWeight=0) {
      const color=new T.Color(tint);
      const quad=(a,b,c,d,coords)=>{
        const verts=[a,b,c,a,c,d],uvs=[coords[0],coords[1],coords[2],coords[0],coords[2],coords[3]];
        for(let i=0;i<6;i++){
          const pos=verts[i];
          panels.positions.push(...pos.toArray());panels.uv.push(...uvs[i]);panels.colors.push(color.r,color.g,color.b);
          panels.site.push(...chart.uv((pos.x-start.x)*tangent.x+(pos.z-start.z)*tangent.z,pos.y));
          panels.blend.push(photoWeight);
        }
      };
      const face=(u0,u1,v0,v1)=>[[u0/3,v1/3],[u0/3,v0/3],[u1/3,v0/3],[u1/3,v1/3]];
      const p=(x,y,z)=>point(x,y,z);
      quad(p(x0,y1,front),p(x0,y0,front),p(x1,y0,front),p(x1,y1,front),face(x0,x1,y0,y1));
      quad(p(x0,y1,back),p(x0,y1,front),p(x1,y1,front),p(x1,y1,back),face(x0,x1,back,front));
      quad(p(x0,y0,front),p(x0,y0,back),p(x1,y0,back),p(x1,y0,front),face(x0,x1,back,front));
      for(const x of [x0,x1])quad(p(x,y1,back),p(x,y0,back),p(x,y0,front),p(x,y1,front),face(back,front,y0,y1));
    }
    const workshop=wall.finish!=='cream';
    if(wall.finish==='gable'){
      // The photographed return follows several pitched roofs. Use their measured triangle
      // silhouettes, including the valley between wings, at full height.
      const color=new T.Color(0xd0c3ae);
      for(const tri of chart.triangles)for(const [x,y] of tri){
        panels.positions.push(...point(x,y,.038).toArray());panels.uv.push(x/3,y/3);
        panels.colors.push(color.r,color.g,color.b);panels.site.push(...chart.uv(x,y));panels.blend.push(.62);
      }
    }else if(workshop){
      // Sheeted upper wall, shaded masonry plinth and lighter precast sill. The roof stays on the city mesh.
      panel(.03,length-.03,.04,wall.height-.09,.012,.032,0xd3c6af,.30);
      panel(.04,length-.04,.045,.80,.045,.079,0xa69b8d);
    }else panel(.025,length-.025,.06,7.10,.01,.032,0xc5b5a3,.72);
    for(const [height,thickness] of wall.belts){
      panel(.025,length-.025,height,height+thickness,.035,.12,workshop?0xb9a090:0xe4bd9b);
      panel(.02,length-.02,height+thickness,height+thickness+.065,.039,.158,0xe6dfd2);
    }
    for(const x of wall.piers)panel(x-.105,x+.105,.06,wall.height-.055,.06,.165,workshop?0xb4a296:0xd4c6b6);
    for(const row of wall.rows)for(const [centre,width] of row.windows){
      if(centre-width/2<0 || centre+width/2>length)continue;
      const at=point(centre,row.sill,.31);
      const matrix=new T.Matrix4().compose(at,rotation,new T.Vector3(width,row.height,1));
      const tint=workshop?0x657579:(centre%5<2?0x9dacb1:0x879a9e);
      const [u,v]=chart.uv(centre,row.sill),[endU,endV]=chart.uv(centre+width/2,row.sill+row.height);
      const sign=Math.sign(tangent.x*outward.z-tangent.z*outward.x);
      parts[workshop?'paired':'wide'].push({matrix,tint,site:[u,v,2*(endU-u)*sign,endV-v]});count++;
      panel(centre-width*.51,centre+width*.51,row.sill-.075,row.sill+.02,.085,.365,0xd8d4c8);
    }
  }
  const shape=new T.BufferGeometry();
  shape.setAttribute('position',new T.Float32BufferAttribute(panels.positions,3));
  shape.setAttribute('uv',new T.Float32BufferAttribute(panels.uv,2));
  shape.setAttribute('color',new T.Float32BufferAttribute(panels.colors,3));
  shape.setAttribute('siteUV',new T.Float32BufferAttribute(panels.site,2));
  shape.setAttribute('siteBlend',new T.Float32BufferAttribute(panels.blend,1));
  shape.computeVertexNormals();shape.computeBoundingSphere();
  const masonry=new T.Mesh(shape,new T.MeshStandardMaterial({map:brick,vertexColors:true,side:T.DoubleSide,roughness:.91}));
  registerElevationMaterial(masonry.material,texture,false);
  masonry.name='Photographed masonry and projecting sills';output.add(masonry);
  for(const [variant,rows] of Object.entries(parts)){
    const prototype=kit.scene.getObjectByName(variant);
    prototype.traverse(piece=>{
      if(!piece.isMesh)return;
      if(!rows.length){piece.geometry.dispose();return;}
      const batch=new T.InstancedMesh(piece.geometry,piece.material,rows.length);
      batch.name=variant+' '+piece.material.name;
      piece.geometry.setAttribute('siteChart',new T.InstancedBufferAttribute(new Float32Array(rows.flatMap(row=>row.site)),4));
      if(!piece.material.userData.engineeringPhoto)registerElevationMaterial(piece.material,texture,true);
      rows.forEach(({matrix,tint},i)=>{
        batch.setMatrixAt(i,matrix);
        if(piece.material.name==='glazing')batch.setColorAt(i,glass.setHex(tint));
      });
      batch.computeBoundingSphere();batch.computeBoundingBox();output.add(batch);
    });
  }
  output.userData.engineeringFrontage={id:definition.id,elevations:walls.length,windows:count};
  output.add(tile);
  return output;
}

export function streetRoad(row,frame,road) {
  if(!road||row.z!==19)return null;
  const start=local(road.start,frame.launch),end=local(road.end,frame.launch),r=road.width_m/2+.55;
  if(row.b.e<Math.min(start.x,end.x)-r||row.b.w>Math.max(start.x,end.x)+r||
     row.b.n<Math.min(-start.z,-end.z)-r||row.b.s>Math.max(-start.z,-end.z)+r)return null;
  return {start:new T.Vector2(start.x,start.z),end:new T.Vector2(end.x,end.z),radius:road.width_m/2};
}

export function applyStreetRoad(shader,area,map) {
  Object.assign(shader.uniforms,{streetRoadPhoto:{value:map},roadStart:{value:area.start},roadEnd:{value:area.end},roadRadius:{value:area.radius}});
  shader.fragmentShader='uniform sampler2D streetRoadPhoto; uniform vec2 roadStart,roadEnd; uniform float roadRadius;\n'+
    shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
      vec2 segment=roadEnd-roadStart, roadAxis=normalize(segment);
      float along=clamp(dot(streetPosition.xz-roadStart,segment)/dot(segment,segment),0.,1.);
      float roadWeight=1.-smoothstep(roadRadius-.40,roadRadius+.35,length(streetPosition.xz-roadStart-along*segment));
      vec2 p=streetPosition.xz-roadStart;
      vec2 roadUv=vec2(dot(p,roadAxis),dot(p,vec2(-roadAxis.y,roadAxis.x)))/3.3;
      vec3 pavement=texture2D(streetRoadPhoto,roadUv).rgb;
      float illumination=clamp(dot(photo,vec3(.2126,.7152,.0722))/.27,.40,1.18);
      float paint=smoothstep(.47,.76,min(photo.r,min(photo.g,photo.b)));
      diffuseColor.rgb=mix(diffuseColor.rgb,pavement*illumination,roadWeight*(1.-paint)*
        (1.-smoothstep(22.,58.,distance(cameraPosition,streetPosition))));`);
}

