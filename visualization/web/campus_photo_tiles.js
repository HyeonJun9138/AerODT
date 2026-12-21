import * as T from 'three';
import {aerialPhotoUrl} from './photo_ground_frame.js';
import {SiteFrame,distance,load,imageTexture,disposeMeshes,buildingIndex,decodeBuilding} from './photo_buildings.js';
export {buildingPhoto} from './photo_buildings.js';
import {applySurveyedElevations,recessedPaneMask,reflectSkyInPanes} from './surveyed_facade.js';
import {sanghuhRoof} from './sanghuh_envelope.js';
import {artsRoof,artsBearing,artsCoordinates,coversArtsRecess} from './konkuk_arts.js';
import {addEngineeringFrontage,applyStreetRoad,streetRoad} from './campus_engineering_frontage.js';
import {applyElevationMaterial} from './engineering_elevation_photo.js';
import {applyLibraryPhotographs,libraryPhotoProjection,registerBronzePhotographs,registerLibraryPhotographs} from './library_photo_projection.js';

const text=new TextDecoder();
const libraryId = 'g52890045901000332183847500';

export async function loadPhotographedMonument(signal) {
  try {
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    const response=await load('/visual-assets/environment/urban_photography/sanghuh_monument.glb',signal);
    const gltf=await new GLTFLoader().parseAsync(await response.arrayBuffer(),'');
    await registerBronzePhotographs(gltf);
    const model=gltf.scene;
    if(signal?.aborted){disposeMeshes(model);signal.throwIfAborted();}
    model.traverse(part=>{
      if(part.userData.campusLabel===undefined)return;
      const label=part.userData.campusLabel;
      part.traverse(mesh=>{
        if(!mesh.isMesh)return;
        mesh.userData.campusLabel=label;
        mesh.receiveShadow=true;mesh.castShadow=label!==6;
        if(mesh.material.map)mesh.material.map.anisotropy=8;
      });
    });
    return model;
  }catch(error){
    if(signal?.aborted)throw error;
    console.warn('Sanghuh monument photograph unavailable',error);
    return null;
  }
}

// The roof corners come from this provider feature in the campus north/east frame.
// Keep its surveyed roof and equipment. A replacement is valid only on the matching envelope.
async function libraryEnvelope(tile, frame, signal) {
  const {west,east}=sanghuhRoof;
  const centre = west.map((v, i) => (v + east[i]) / 2);
  const length = Math.hypot(east[0] - west[0], east[1] - west[1]);
  const north = (east[0] - west[0]) / length, right = (east[1] - west[1]) / length;
  const p = new T.Vector3(), edits = [];
  const elevations = {east:[], north:[], west:[]};
  let walls = 0;
  tile.traverse(mesh => {
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.getIndex();
    const vertices = Array.from({length: position.count}, (_, i) => {
      p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const dn = frame.launch[0] - p.z - centre[0], de = p.x + frame.launch[1] - centre[1];
      return [dn*north + de*right, p.y, -dn*right + de*north];
    });
    const keep = [];
    for (let i = 0, count = index?.count ?? position.count; i < count; i += 3) {
      const ids = index ? [index.getX(i),index.getX(i+1),index.getX(i+2)] : [i,i+1,i+2];
      const face = ids.map(id => vertices[id]), heights = face.map(v => v[1]);
      const low = Math.min(...heights), high = Math.max(...heights);
      const perimeter = [[0,-34.2,'west'],[0,34.2,'east'],[2,0,'front'],[2,-68.95,'north']].find(([axis,edge]) =>
        face.every(v => Math.abs(v[axis] - edge) < 1.65));
      if (perimeter && low < .5 && high > 31 && high < 35) {
        walls++;
        const [axis,,side]=perimeter, uv=geometry.getAttribute('uv');
        if (elevations[side] && uv && mesh.material.map) elevations[side].push({
          xy:face.map(row=>[row[2-axis],row[1]]),
          uv:ids.map(id=>[uv.getX(id),uv.getY(id)]),map:mesh.material.map
        });
      }
      else if (!(perimeter && low > 29 && low < 30.4 && high-low > 2.4)) {
        // The light roof photograph belongs to the upward side of the retained roof deck.
        const [a,b,c]=face;
        const up=(b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]);
        if(high-low<.2 && up<0) keep.push(ids[0],ids[2],ids[1]);
        else keep.push(...ids);
      }
    }
    edits.push({geometry,keep,material:mesh.material});
  });
  if (walls !== 8) return tile;
  let model;
  try {
    const {GLTFLoader} = await import('three/addons/loaders/GLTFLoader.js');
    const source = await load('/visual-assets/environment/urban_photography/sanghuh_library.glb',signal);
    model = (await new GLTFLoader().parseAsync(await source.arrayBuffer(), '')).scene;
  } catch (error) {
    if (!signal?.aborted) console.warn('Sanghuh library photograph unavailable',error);
    return tile;
  }
  for (const {geometry,keep,material} of edits) {
    geometry.setIndex(keep);
    material.side=T.FrontSide;
  }
  const surveyedWalls = applySurveyedElevations(model, elevations, T.BufferAttribute);
  try{await registerLibraryPhotographs(model,signal);}
  catch(error){if(!signal?.aborted)console.warn('Library source photographs unavailable',error);}
  model.traverse(root => {
    if (root.userData.campusLabel === undefined) return;
    const label=root.userData.campusLabel;
    root.traverse(node=>{if (node.isMesh) node.userData.campusLabel=label;});
  });
  model.position.set(centre[1] - frame.launch[1], 0, frame.launch[0] - centre[0]);
  model.rotation.y = Math.atan2(north, right);
  const result = new T.Group();
  result.add(tile,model);
  result.userData.photographedLandmark = libraryId;
  result.userData.surveyedWalls = surveyedWalls;
  return result;
}

async function artSchoolEnvelope(tile,frame,signal){
  const edits=[],point=new T.Vector3();
  tile.traverse(mesh=>{
    if(!mesh.isMesh)return;
    const g=mesh.geometry,pos=g.getAttribute('position'),index=g.index,keep=[];
    const local=Array.from({length:pos.count},(_,i)=>{
      point.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
      return artsCoordinates(frame.launch[0]-point.z,point.y,point.x+frame.launch[1]);
    });
    for(let i=0,end=index?.count??pos.count;i<end;i+=3){
      const ids=index?[index.getX(i),index.getX(i+1),index.getX(i+2)]:[i,i+1,i+2];
      if(!coversArtsRecess(ids.map(id=>local[id])))keep.push(...ids);
    }
    if(keep.length<(index?.count??pos.count))edits.push({g,keep});
  });
  if(!edits.length)return tile;
  try{
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    const response=await load('/visual-assets/environment/urban_photography/konkuk_arts.glb',signal);
    const model=(await new GLTFLoader().parseAsync(await response.arrayBuffer(),'')).scene;
    if(signal?.aborted){disposeMeshes(model);signal.throwIfAborted();}
    model.traverse(mesh=>{
      if(!mesh.isMesh)return;
      mesh.userData.campusLabel=mesh.userData.campusLabel??mesh.parent?.userData.campusLabel??5;
      if(mesh.material.map)mesh.material.map.anisotropy=8;
    });
    for(const {g,keep} of edits)g.setIndex(keep);
    model.position.set(artsRoof.west[1]-frame.launch[1],0,frame.launch[0]-artsRoof.west[0]);
    model.rotation.y=artsBearing;
    const result=new T.Group();result.add(tile,model);
    result.userData.photographedLandmark=artsRoof.id;
    return result;
  }catch(error){
    if(signal?.aborted)throw error;
    console.warn('Art and Design Building photograph unavailable',error);
    return tile;
  }
}

async function photoBuilding(buffer,frame,levelGround,signal,street,capture){
  const group=await decodeBuilding(buffer,frame,levelGround,capture);
  const view=new DataView(buffer);
  const batchStart=28+view.getUint32(12,true)+view.getUint32(16,true);
  const batchLength=view.getUint32(20,true);
  if(levelGround&&batchLength){
    const table=text.decode(new Uint8Array(buffer,batchStart,batchLength));
    const frontage=street?.survey.frontages.find(feature=>table.includes(feature.feature_id));
    if(frontage){
      try{return await addEngineeringFrontage(group,frame,frontage,signal);}
      catch(error){if(!signal?.aborted)console.warn('Engineering facade detail unavailable',error);}
    }
    if(table.includes(libraryId)||table.includes(artsRoof.id)){
      const batch=JSON.parse(table.replace(/[\s\u0000]+$/,''));
      if(batch.TD_ID?.length===1&&batch.TD_ID[0]===libraryId)return libraryEnvelope(group,frame,signal);
      if(batch.TD_ID?.length===1&&batch.TD_ID[0]===artsRoof.id)return artSchoolEnvelope(group,frame,signal);
    }
  }
  return group;
}

function tilePosition(x,y,z,frame){
  const n=2**z;
  return frame.ne((x/n*2-1)*Math.PI,Math.atan(Math.sinh(Math.PI*(1-2*y/n))));
}

// Reuse the flight's survey tile and roof in a photograph's building-local frame.
export async function loadSurveyedLibrary(site,signal){
  const {west,east,depth}=sanghuhRoof;
  const frame=new SiteFrame(site,west.map((v,i)=>(v+east[i])/2));
  const dn=east[0]-west[0],de=east[1]-west[1],length=Math.hypot(dn,de);
  const n=.5*depth*de/length,e=-.5*depth*dn/length;
  return landmarkTile(site,frame,n,e,Math.atan2(dn,de),libraryId,signal);
}

export function loadSurveyedArts(site,signal){
  const frame=new SiteFrame(site,artsRoof.west);
  const n=Math.sin(artsBearing),e=Math.cos(artsBearing);
  return landmarkTile(site,frame,27.65*n+20*e,27.65*e-20*n,artsBearing,artsRoof.id,signal);
}

async function landmarkTile(site,frame,n,e,bearing,id,signal){
  const rows=(await buildingIndex(site,frame,signal)).filter(r=>!r.background&&distance(r.b,n,e)<1);
  for(const row of rows){
    const tile=await photoBuilding(await (await load(row.url,signal)).arrayBuffer(),frame,true,signal);
    if(tile.userData.photographedLandmark===id){
      tile.rotation.y=-bearing;
      return tile;
    }
    disposeMeshes(tile);
  }
  throw Error('Surveyed landmark tile unavailable');
}
function satellite(z,n,e,ring,frame){
  const lat=frame.lat+(n+frame.launch[0])/frame.nScale,lon=frame.lon+(e+frame.launch[1])/frame.eScale;
  const count=2**z,xc=Math.floor((lon/Math.PI+1)/2*count),yc=Math.floor((1-Math.asinh(Math.tan(lat))/Math.PI)/2*count);
  const result=[];
  for(let dy=-ring;dy<=ring;dy++)for(let dx=-ring;dx<=ring;dx++){
    const x=xc+dx,y=yc+dy;
    const [north,west]=tilePosition(x,y,z,frame),[south,east]=tilePosition(x+1,y+1,z,frame);
    result.push({url:aerialPhotoUrl(x,y,z),x,y,z,
      b:{w:west,e:east,n:north,s:south},order:Math.hypot(dx,dy)});
  }
  return result;
}
async function ground(row,signal,detail,survey,frame){
  const response=await load(row.url,signal),blob=await response.blob();
  if(blob.type!=='image/jpeg')throw Error('Satellite photograph unavailable');
  const bitmap=await createImageBitmap(blob,{imageOrientation:'none',colorSpaceConversion:'none'});
  // Near detail of the finest photograph (campus_ground_detail.js); without it the tile is drawn as before.
  const near=row.z===19?detail.ground:null;
  const kinds=near?await near.kinds(row,signal).catch(()=>null):null;
  const {image,parked,stone}=await survey.repair(blob,bitmap,row,signal,Boolean(kinds));
  const warp=near?near.warp(image):null;
  const map=imageTexture(image),{w,e,n,s}=row.b;
  const y=(row.z-19)*.035-.03, geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute([w,y,-n,w,y,-s,e,y,-s,e,y,-n],3));
  geometry.setAttribute('uv',new T.Float32BufferAttribute([0,0,0,1,1,1,1,0],2));
  geometry.setIndex([0,1,2,0,2,3]);
  const material=new T.MeshBasicMaterial({map,side:T.DoubleSide});
  const mesh=new T.Mesh(geometry,material);
  mesh.userData.parked=parked;
  if(row.z===19){
    const road=streetRoad(row,frame,detail.street?.survey.road);
    let pavingMask,pavingScale;
    if(stone){
      pavingMask=new T.CanvasTexture(stone.mask(row));
      pavingMask.flipY=false;
      material.addEventListener('dispose',()=>pavingMask.dispose());
      const photo=detail.paving.image;
      pavingScale=new T.Vector2(stone.pixelsPerMetre/photo.width,stone.pixelsPerMetre/photo.height);
      const curb=stone.curbGeometry(row,y);
      if(curb.positions.length){
        const shape=new T.BufferGeometry();
        shape.setAttribute('position',new T.Float32BufferAttribute(curb.positions,3));
        shape.setAttribute('uv',new T.Float32BufferAttribute(curb.uv,2));
        shape.computeVertexNormals();
        const surface=detail.paving.clone();
        surface.repeat.copy(pavingScale);
        const rim=new T.Mesh(shape,new T.MeshStandardMaterial({map:surface,roughness:.94}));
        rim.name='Sanghuh forecourt planter edging';
        rim.castShadow=rim.receiveShadow=true;
        mesh.add(rim);
      }
    }
    if(near)material.addEventListener('dispose',()=>{warp.dispose();kinds?.image.close?.();kinds?.dispose();});
    material.customProgramCacheKey=()=>(stone?'surveyed-forecourt-paving':'street-grain')+(road?'-campus-asphalt':'')+(near?near.key(kinds):'');
    material.onBeforeCompile=shader=>{
      shader.uniforms.roadDetail={value:detail.road};shader.uniforms.soilDetail={value:detail.soil};
      if(near)near.uniforms(shader,warp,kinds);
      if(stone){
        shader.uniforms.pavingMask={value:pavingMask};
        shader.uniforms.pavingPhoto={value:detail.paving};
        shader.uniforms.pavingAnchor={value:new T.Vector2(...stone.world(row,stone.anchor))};
        shader.uniforms.pavingAxis={value:new T.Vector2(...stone.axis)};
        shader.uniforms.pavingScale={value:pavingScale};
        shader.fragmentShader='uniform sampler2D pavingMask,pavingPhoto; uniform vec2 pavingAnchor,pavingAxis,pavingScale;\n'+shader.fragmentShader;
      }
      shader.vertexShader='varying vec3 streetPosition;\n'+shader.vertexShader.replace('#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nstreetPosition=(modelMatrix*vec4(transformed,1.)).xyz;');
      shader.fragmentShader='varying vec3 streetPosition; uniform sampler2D roadDetail; uniform sampler2D soilDetail;\n'+
        (near?near.declarations(kinds):'')+
        shader.fragmentShader.replace('#include <map_fragment>',`${near?near.surface(kinds):`#include <map_fragment>
        vec3 photo=diffuseColor.rgb;float vegetated=smoothstep(.006,.055,photo.g-photo.r);
        float fine=mix(texture2D(roadDetail,streetPosition.xz/2.15).r,texture2D(soilDetail,streetPosition.xz/3.20).r,vegetated);
        diffuseColor.rgb*=1.+(fine-.5)*1.35*(1.-smoothstep(14.,50.,distance(cameraPosition,streetPosition)));`}
        ${stone?`vec2 p=streetPosition.xz-pavingAnchor;
          vec2 uv=vec2(dot(p,pavingAxis),dot(p,vec2(-pavingAxis.y,pavingAxis.x)))*pavingScale;
          // The field camera saw granite here. Keep broad illumination from the aerial survey,
          // whose opaque crowns otherwise appear painted on the ground underneath the trees.
          float lighting=mix(.88,1.06,smoothstep(.04,.55,dot(photo,vec3(.2126,.7152,.0722))));
          // The centre 100 rows of the rectified photograph contain the flat faces of the slabs.
          // Its upper strip is a stair riser and would repeat as a pale stripe across the square.
          float course=uv.y/.42, along=fract(course);
          vec2 graniteUv=vec2(uv.x+.38*mod(floor(course),2.),.22+.42*along);
          vec3 stoneColor=textureGrad(pavingPhoto,graniteUv,dFdx(uv),dFdy(uv)).rgb;
          float joint=(1.-smoothstep(.004,.012+fwidth(course)*.5,min(along,1.-along)))
            *(1.-smoothstep(.12,.8,fwidth(course)));
          diffuseColor.rgb=mix(diffuseColor.rgb,stoneColor*lighting*(1.-.20*joint),texture2D(pavingMask,vMapUv).r);`:''}`);
      if(road)applyStreetRoad(shader,road,detail.street.road);
    };
  }
  return mesh;
}

export class CampusPhotoTiles {
  static async open(scene,site,course,detail,survey) {
    const tiles=new CampusPhotoTiles(scene,site,course,detail,survey);
    try{
      const signal=tiles.abort.signal;
      const [index]=await Promise.all([buildingIndex(site,tiles.frame,signal),loadPhotographedMonument(signal).then(model=>{
        if(model)tiles.placeMonument(model);
      })]);
      tiles.index=index;
      await tiles.focus(0,0,true);
      return tiles;
    }catch(e){tiles.dispose();throw e;}
  }
  constructor(scene,site,course,detail,survey){
    this.scene=scene;this.frame=new SiteFrame(site,course.launch_ne_m);this.abort=new AbortController();
    this.loaded=new Map();this.cameraBounds=new Map();this.pending=new Map();this.retry=new Map();this.queue=[];this.wanted=new Set();
    this.lastN=Infinity;this.lastE=Infinity;
    this.detail=detail;this.focusPoint=new T.Vector2();
    // Retain full imagery inside the optical measurement range and stream
    // lower-resolution registered geometry for the distant city.
    this.detailRadius=detail.livePhotography?132:310;
    this.survey=survey;this.visibleParking=new Set();this.parkingRevision=0;
    this.revision=0;
  }
  placeMonument(model){
    const {west,east}=sanghuhRoof;
    model.position.set((west[1]+east[1])/2-this.frame.launch[1],0,this.frame.launch[0]-(west[0]+east[0])/2);
    model.rotation.y=Math.atan2(east[0]-west[0],east[1]-west[1]);
    this.scene.add(model);model.updateMatrixWorld(true);
    this.monument=model;
    // Ground altitude is relative to the flight's launch. Use the same physical
    // treads for a grounded camera, the aircraft and actors crossing the square.
    model.traverse(node=>{if(node.userData.courses===4 && node.isMesh)this.plazaSteps=node;});
    if(this.plazaSteps){
      this.plazaBounds=new T.Box3().setFromObject(this.plazaSteps);
      this.groundRay=new T.Raycaster(new T.Vector3(),new T.Vector3(0,-1,0));
      this.launchElevation=this.groundHeight(0,0);
    }
  }
  groundHeight(north,east){
    const b=this.plazaBounds,z=-north;
    if(!b||east<b.min.x||east>b.max.x||z<b.min.z||z>b.max.z)return 0;
    this.groundRay.ray.origin.set(east,b.max.y+1,z);
    return this.groundRay.intersectObject(this.plazaSteps,false)[0]?.point.y??0;
  }
  async insert(row){
    if(this.loaded.has(row.url)||this.abort.signal.aborted)return;
    const signal=this.abort.signal;
    try{
      const capture=this.detail.captureBuildingIds&&!row.z?{}:null;
      const object=row.z?await ground(row,signal,this.detail,this.survey,this.frame):await photoBuilding(await (await load(row.url,signal)).arrayBuffer(),
        this.frame,!row.background&&!row.url.includes('bridge'),signal,this.detail.street,capture);
      if(capture?.keys)object.userData.captureBuildingKeys=capture.keys;
      if(!row.z){
        const focus=this.focusPoint;
        object.traverse(node=>{
          if(!node.isMesh)return;
          const geometry=node.geometry;
          const pane=node.material.name==='window bank' && this.detail?.sky &&
            recessedPaneMask(geometry.getAttribute('position'),geometry.getAttribute('normal'));
          if(pane)geometry.setAttribute('photographedPane',new T.BufferAttribute(pane,1));
          const registered=node.material.userData.engineeringPhoto;
          const photography=libraryPhotoProjection(node.material);
          node.material.onBeforeCompile=shader=>{
            shader.uniforms.cityFocus={value:focus};
            shader.vertexShader='varying vec2 cityPoint;\n'+shader.vertexShader.replace('#include <worldpos_vertex>',`#include <worldpos_vertex>
              vec4 cityVertex=vec4(transformed,1.);
              #ifdef USE_INSTANCING
                cityVertex=instanceMatrix*cityVertex;
              #endif
              cityPoint=(modelMatrix*cityVertex).xz;`);
            shader.fragmentShader='varying vec2 cityPoint;uniform vec2 cityFocus;\n'+shader.fragmentShader.replace('#include <clipping_planes_fragment>',
              '#include <clipping_planes_fragment>\nif(distance(cityPoint,cityFocus)'+
              (row.background?' < ':' >= ')+this.detailRadius.toFixed(1)+')discard;');
            if(photography)applyLibraryPhotographs(shader,photography);
            if(pane)reflectSkyInPanes(shader,this.detail.sky);
            if(registered)applyElevationMaterial(shader,registered);
          };
          node.material.customProgramCacheKey=()=>(row.background?'district':pane?'street-glazing':
            registered?(registered.instanced?'engineering-windows':'engineering-wall'):'street')+
            (photography?'-field-photo':'')+'/'+this.detailRadius;
        });
      }
      // In a live flight the tile waits here until its shader programs are built (`prepare`, the reality view's).
      if(this.prepare&&!signal.aborted&&this.wanted.has(row.url))await this.prepare(object);
      if(signal.aborted||!this.wanted.has(row.url)){disposeMeshes(object);return;}
      this.scene.add(object);this.loaded.set(row.url,object);this.revision++;
      // A surveyed tile is fixed in launch coordinates until it is unloaded.
      // Its facade, glazing and roof can be excluded together by each lens face.
      object.updateWorldMatrix(true,true);
      let parts=0;
      object.traverse(part=>{
        if(part.isMesh)parts++;
        part.matrixAutoUpdate=false;part.matrixWorldAutoUpdate=false;
      });
      if(parts>1)this.cameraBounds.set(object,new T.Box3().setFromObject(object));
      if(object.userData.parked?.length){
        for(const key of object.userData.parked)this.visibleParking.add(key);
        this.parkingRevision++;
      }
    }catch(error){
      if(!signal.aborted)this.retry.set(row.url,performance.now()+10000);
      return error;
    }
  }
  pump(){
    while(!this.abort.signal.aborted&&this.pending.size<5&&this.queue.length){
      const row=this.queue.shift();
      if(this.loaded.has(row.url)||this.pending.has(row.url)||(this.retry.get(row.url)??0)>performance.now())continue;
      this.pending.set(row.url,true);
      this.insert(row).finally(()=>{this.pending.delete(row.url);this.pump();});
    }
  }
  async focus(n,e,initial=false){
    this.focusPoint.set(e,-n);
    if(!initial&&Math.hypot(n-this.lastN,e-this.lastE)<28&&performance.now()-this.lastCheck<10000)return;
    this.lastN=n;this.lastE=e;this.lastCheck=performance.now();
    const buildings=this.index.filter(row=>!row.background).map(row=>({...row,order:distance(row.b,n,e)}))
      .filter(row=>row.order<this.detailRadius+30).sort((a,b)=>a.order-b.order).slice(0,92);
    const skyline=this.index.filter(row=>row.background).map(row=>({...row,order:distance(row.b,n,e)}))
      .filter(row=>row.order<1750&&Math.hypot(Math.max(Math.abs(row.b.w-e),Math.abs(row.b.e-e)),
        Math.max(Math.abs(row.b.n-n),Math.abs(row.b.s-n)))>=this.detailRadius-5).sort((a,b)=>a.order-b.order).slice(0,64);
    const groundRows=[...satellite(15,n,e,2,this.frame),...satellite(18,n,e,2,this.frame),...satellite(19,n,e,2,this.frame)]
      .filter(row=>!this.detail.livePhotography||row.z===15||distance(row.b,n,e)<(row.z===19?112:295));
    groundRows.sort((a,b)=>a.order-b.order||a.z-b.z);
    const rows=[...groundRows,...buildings,...skyline];
    this.wanted=new Set(rows.map(r=>r.url));
    for(const [url,object] of this.loaded)if(!this.wanted.has(url)){
      if(object.userData.parked?.length){
        for(const key of object.userData.parked)this.visibleParking.delete(key);
        this.parkingRevision++;
      }
      this.cameraBounds.delete(object);disposeMeshes(object);this.loaded.delete(url);this.revision++;
    }
    if(initial){
      const near=[...groundRows.filter(r=>r.order<=1.45),...buildings.slice(0,12),...skyline.slice(0,8)];
      for(let i=0;i<near.length;i+=5)await Promise.all(near.slice(i,i+5).map(row=>this.insert(row)));
      if(!near.some(row=>row.z===19&&this.loaded.has(row.url))||!buildings.some(row=>this.loaded.has(row.url)))
        throw Error('캠퍼스 항공사진 또는 실사 건물 타일을 읽을 수 없습니다.');
    }
    this.queue=rows.sort((a,b)=>(a.z?a.order*20:a.order)-(b.z?b.order*20:b.order));this.pump();
  }
  counts(){
    let aerial=0,buildings=0;for(const url of this.loaded.keys())url.includes('/3d/')?buildings++:aerial++;
    return {aerial,buildings};
  }
  dispose(){this.abort.abort();this.queue=[];if(this.monument)disposeMeshes(this.monument);for(const o of this.loaded.values())disposeMeshes(o);this.loaded.clear();this.cameraBounds.clear();}
}
