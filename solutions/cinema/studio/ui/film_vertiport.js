// The camera is Three.js Y-up. The geometry and all the placements belong to
// the same saved ENU layout used by the Cesium vertiport designer and pilot.
import {baseOf,chargerBoxes,deckFurniture,deckSurfaces,footprintsOf,insideFootprint,massingOf,overlapsFootprint,shellOf} from '/visualization/vertiport_layer.js';
import {deckKit} from '/visualization/vertiport_deck_kit.js';
import {netBays} from '/visualization/vertiport_massing.js';
import {signAtlas,signMesh} from '/visualization/vertiport_pilot_detail.js';
import {paintApron} from '/visualization/vertiport_paint.js';
import {elevationAtlas,paintElevations} from '/visualization/vertiport_architecture.js';
import {facilityUrl} from '/visualization/vertiport_facility_detail.js';
import {HostBuildings} from '/visualization/deck_host_buildings.js';
import {lampsFor,elevationOf,LIGHT_COLOUR} from '/visualization/deck_lights.js';
import {skyConditions} from '/visualization/scene_look.js';
import {Sleeve,sleeveMesh,SLEEVE_VERTEX} from '/visualization/vertiport_windsock.js';
import {coverMaterial} from './film_cover.js';

const DEG=Math.PI/180;
// From here on a facility is its piece of the deck kit: the same outline in a fortieth of the triangles.
const FAR_FACILITY_M=130;
const hosts=new HostBuildings({overlaps:overlapsFootprint,inside:insideFootprint});

// Cut the same deck margin, measured extension and intersecting host outlines
// as Globe.clipHostBuildings. Keep whole neighbouring buildings outside them.
export async function deckMask(layout,signal){
  const deck=footprintsOf([layout],0),clip=footprintsOf([layout]);
  const answer=await hosts.under(deck,clip,{signal});
  signal.throwIfAborted();
  const extra=answer.reaches[0]||0;
  const rings=[...(extra?footprintsOf([layout],3+extra):clip),...answer.hosts];
  const corners=rings.flat();
  const radius=Math.max(...corners.map(p=>Math.hypot(p.latitude-layout.frame.latitude,
    (p.longitude-layout.frame.longitude)*Math.cos(layout.frame.latitude*DEG))*112000))+5;
  return {rings,radius,extra,failed:answer.failed.length,removed:0};
}

// Test the actual triangles, including walls crossing the deck whose vertices
// all lie outside. Batch IDs span multiple materials, so remove each selected
// building from every primitive in its tile, never an entire district.
export function clearDeck(T,tile,frame,mask){
  const removed=new Set(),parts=[],v=new T.Vector3();
  tile.updateMatrixWorld(true);
  tile.traverse(mesh=>{
    if(!mesh.isMesh)return;
    const g=mesh.geometry,ids=g.getAttribute('buildingId'),pos=g.getAttribute('position');
    const index=g.index?.array??Uint32Array.from({length:pos.count},(_,i)=>i);
    const vertices=[],omit=new Set();
    function coordinate(i){
      if(!vertices[i]){
        v.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
        vertices[i]=[(frame.lon+v.x/frame.eScale)/DEG,(frame.lat-v.z/frame.nScale)/DEG];
      }
      return vertices[i];
    }
    for(let j=0;j<index.length;j+=3){
      const id=ids?.getX(index[j]);
      if(removed.has(id))continue;
      if(overlapsFootprint(mask.rings,[coordinate(index[j]),coordinate(index[j+1]),coordinate(index[j+2])])){
        if(ids)removed.add(id);else omit.add(j);
      }
    }
    parts.push({g,ids,index,omit});
  });
  for(const {g,ids,index,omit} of parts){
    if(removed.size||omit.size){
      const keep=[];
      for(let j=0;j<index.length;j+=3){
        if(!omit.has(j)&&!removed.has(ids?.getX(index[j])))keep.push(index[j],index[j+1],index[j+2]);
      }
      g.setIndex(keep);
    }
    g.deleteAttribute('buildingId');
  }
  mask.removed+=removed.size;
}

function release(group){
  const maps=new Set(),materials=new Set(),geometry=new Set();
  group.removeFromParent();
  group.traverse(node=>{
    if(node.geometry)geometry.add(node.geometry);
    if(node.material)materials.add(node.material);
  });
  for(const m of materials){
    for(const item of Object.values(m))if(item?.isTexture)maps.add(item);
    m.dispose();
  }
  for(const map of maps){map.image?.close?.();map.dispose();}
  for(const g of geometry)g.dispose();
}

function roofWindsock(T,group,mount){
  const sleeve=new Sleeve(T.Vector4,mount),{positions,indices,colors}=sleeveMesh();
  const geometry=new T.BufferGeometry(),linear=[],color=new T.Color();
  for(let i=0;i<colors.length;i+=4){
    color.setRGB(colors[i]/255,colors[i+1]/255,colors[i+2]/255,T.SRGBColorSpace);
    linear.push(color.r,color.g,color.b);
  }
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(linear,3));
  geometry.setIndex(indices);
  geometry.boundingSphere=new T.Sphere(new T.Vector3(),3);
  const material=new T.MeshStandardMaterial({vertexColors:true,side:T.DoubleSide,roughness:.88});
  material.onBeforeCompile=shader=>{
    for(const [key,value] of Object.entries(sleeve.uniforms))shader.uniforms[key]={value};
    shader.vertexShader=SLEEVE_VERTEX+'\n'+shader.vertexShader
      .replace('#include <beginnormal_vertex>','vec3 bent, objectNormal; bendSleeve(position,bent,objectNormal);')
      .replace('#include <begin_vertex>','vec3 transformed=bent;');
  };
  const mesh=new T.Mesh(geometry,material);
  mesh.name='windsock';mesh.receiveShadow=true;
  mesh.rotation.x=-Math.PI/2;
  mesh.position.set(mount[0],mount[2],-mount[1]);
  group.add(mesh);
  sleeve.update(0);
  return sleeve;
}

export async function filmVertiport(T,document,loader,site,signal,handheld){
  const {layout}=site,group=new T.Group(),top=layout.platform.height_m;
  group.name=site.id;
  const canvas=(width,height)=>Object.assign(document.createElement('canvas'),{width,height});
  function add(data,y,{image,color=data.color,gloss=data.gloss,opacity=1}={}){
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(data.positions,3));
    if(data.normals)g.setAttribute('normal',new T.Float32BufferAttribute(data.normals,3));
    g.setIndex(Array.from(data.indices));
    if(!data.normals)g.computeVertexNormals();
    g.rotateX(-Math.PI/2);
    const material=new T.MeshStandardMaterial({color:color??0xffffff,side:T.DoubleSide,
      roughness:gloss?.26:.85,metalness:gloss?.42:0,opacity,transparent:opacity<1});
    if(image){
      g.setAttribute('uv',new T.Float32BufferAttribute(data.st,2));
      material.map=new T.CanvasTexture(image);
      material.map.colorSpace=T.SRGBColorSpace;material.map.anisotropy=16;
    }
    const mesh=new T.Mesh(g,material);mesh.position.y=y;mesh.receiveShadow=true;
    mesh.name=data.name??'';group.add(mesh);
    return mesh;
  }
  try{
    signal.throwIfAborted();
    const {sides,cap,wall,facade,lift}=deckSurfaces(layout);
    const painted=paintApron(layout,site.name,canvas,{maxPixels:handheld?1536:4096,maxPixelsPerMetre:32});
    const {elevations}=paintElevations(layout,facade,wall,canvas);
    const base=baseOf(layout);
    // A net, a guard and a screen are seen through, as on the map.
    // The rest is two meshes, one plain and one that shines: some ninety colours are not ninety draws.
    const whole=new Map();
    for(const data of base?.groups??[]){
      if(data.alpha<1){add(data,0,{opacity:data.alpha}).material.depthWrite=false;continue;}
      const kind=data.gloss?'building_glass':'building';
      if(!whole.has(kind))whole.set(kind,{name:kind,color:'#ffffff',gloss:data.gloss,positions:[],normals:[],indices:[],tones:[]});
      const into=whole.get(kind),first=into.positions.length/3,tone=new T.Color(data.color);
      for(let i=0;i<data.positions.length;i+=3){
        // The length of a normal says how much of the sky reaches the corner (vertiport_kit.js).
        const n=[data.normals[i],data.normals[i+1],data.normals[i+2]],open=Math.min(1,Math.hypot(...n));
        into.positions.push(data.positions[i],data.positions[i+1],data.positions[i+2]);into.normals.push(...n);
        into.tones.push(tone.r*open,tone.g*open,tone.b*open);
      }
      for(const index of data.indices)into.indices.push(first+index);
    }
    for(const data of whole.values()){
      const mesh=add(data,0);
      mesh.geometry.setAttribute('color',new T.Float32BufferAttribute(data.tones,3));mesh.material.vertexColors=true;
    }
    const windsock=base?.massing?.windsock&&roofWindsock(T,group,base.massing.windsock);
    let wind;
    add(sides,top,{image:elevationAtlas(elevations,canvas)});
    add(cap,top,{image:painted.canvas}).name='apron';
    const boxes=chargerBoxes(layout,lift),furniture=deckFurniture(layout);
    // The barrier, the net's arms, the light bodies, the fire equipment and the sign frames: one mesh and its glass.
    const plan=massingOf(layout)?.plan;
    const kit=deckKit(layout,{boxes,furniture,net:plan?netBays(layout,shellOf(layout),plan):[],ids:()=>id=>id});
    function coloured(mesh,name,sheer=false){
      const g=new T.BufferGeometry(),tone=new T.Color(),linear=[];
      for(let i=0;i<mesh.colours.length;i+=4){
        tone.setRGB(mesh.colours[i]/255,mesh.colours[i+1]/255,mesh.colours[i+2]/255,T.SRGBColorSpace);
        linear.push(tone.r,tone.g,tone.b);
      }
      g.setAttribute('position',new T.Float32BufferAttribute(mesh.positions,3));
      g.setAttribute('normal',new T.Float32BufferAttribute(mesh.normals,3));
      g.setAttribute('color',new T.Float32BufferAttribute(linear,3));
      g.setIndex(new T.Uint32BufferAttribute(mesh.indices,1));g.rotateX(-Math.PI/2);
      const piece=new T.Mesh(g,new T.MeshStandardMaterial({vertexColors:true,roughness:sheer?.12:.55,metalness:0,
        side:sheer?T.DoubleSide:T.FrontSide,transparent:sheer,opacity:sheer?.3:1,depthWrite:!sheer}));
      piece.name=name;piece.castShadow=!sheer;piece.receiveShadow=true;
      return piece;
    }
    for(const [mesh,name,sheer] of [[kit.solid,'deck_kit'],[kit.sheer,'deck_glass',true]])if(!mesh.empty){
      const piece=coloured(mesh,name,sheer);piece.position.y=top;group.add(piece);
    }
    if(kit.signs.length)add(signMesh(kit.signs,layout.frame.heading_deg),top+.028,{image:signAtlas(kit.signs,canvas)}).name='stand_signs';
    const distant=new Map(kit.standIns.map(({id,mesh})=>[id,mesh]));
    const placements=[];
    for(const [i,centre] of (boxes?.centres??[]).entries())placements.push({id:layout.chargers[i].id,kind:'charger',centre,
      size:[boxes.side,boxes.side],height:boxes.height,bearing:boxes.headings[i],lift});
    for(const p of furniture?.boarding??[])placements.push({...p,kind:p.kind==='lounge'?(p.party?'party':'lounge'):'boarding',
      bearing:p.kind==='lounge'?p.bearing-90:furniture.heading,lift:.02});
    const kinds=[...new Set(placements.map(p=>p.kind))];
    const loaded=await Promise.allSettled(kinds.map(kind=>loader.loadAsync(facilityUrl(kind))));
    for(const [i,result] of loaded.entries()){
      if(result.status!=='fulfilled')continue;
      const template=result.value.scene;
      for(const p of placements.filter(p=>p.kind===kinds[i])){
        const piece=template.clone();
        piece.name=p.id??p.kind;
        piece.scale.set(p.size[0],p.height,p.size[1]);
        piece.rotation.y=-p.bearing*DEG;
        piece.position.set(p.centre[0],top+p.lift+p.height/2,-p.centre[1]);
        piece.traverse(m=>{if(m.isMesh)m.castShadow=m.receiveShadow=true;});
        const mesh=distant.get(p.id);
        if(!mesh){group.add(piece);continue;}
        // Its own level of detail, about its own place: the kit's piece is in the deck's metres.
        const lod=new T.LOD(),away=coloured(mesh,piece.name);
        lod.position.copy(piece.position);piece.position.set(0,0,0);
        away.position.set(-lod.position.x,top-lod.position.y,-lod.position.z);
        lod.addLevel(piece,0);lod.addLevel(away,FAR_FACILITY_M,.1);
        group.add(lod);
      }
    }
    signal.throwIfAborted();
    if(loaded.some(r=>r.status==='rejected'))throw new Error('버티포트 시설 수신 실패');
    const finishes=new Map(),laid={lie:{value:[0,0,0,0]},lieLight:{value:new T.Color(1,1,1)}};
    group.traverse(node=>{
      if(!node.isMesh)return;
      for(const mat of [node.material].flat())if(mat?.color&&!finishes.has(mat))finishes.set(mat,mat.color.clone());
    });
    for(const mat of finishes.keys())coverMaterial(mat,laid);
    const lamps=new T.Group();lamps.name='deck_lights';group.add(lamps);
    const positions=[],colours=[];
    for(const {point:[e,n],kind} of lampsFor(layout)){
      const color=kind==='edge'?LIGHT_COLOUR.blue:kind==='beacon'?LIGHT_COLOUR.white:LIGHT_COLOUR.green;
      positions.push(e,top+lift+elevationOf(kind),-n);
      colours.push(...new T.Color(color).multiplyScalar(4).toArray());
    }
    if(positions.length){
      const g=new T.BufferGeometry();
      g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
      g.setAttribute('color',new T.Float32BufferAttribute(colours,3));
      const material=new T.PointsMaterial({size:.76,vertexColors:true,depthWrite:false,transparent:true,blending:T.AdditiveBlending});
      material.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
          vec2 p=gl_PointCoord*2.-1.;
          float r=dot(p,p);
          diffuseColor.a*=exp(-12.*r)+.15*exp(-3.*r);
          #include <opaque_fragment>`);
      };
      lamps.add(new T.Points(g,material));
    }
    return {group,lamps,height:top+lift,dispose:()=>release(group),
      setTime:seconds=>windsock?.update(seconds,wind),setWeather(mood){
      wind=skyConditions({weather:mood.weather}).precipitation.wind;
      lamps.visible=mood.lamps;
      const shade=new T.Color(mood.neon?'#566090':mood.night?mood.closed?'#87837d':'#687893':'#ffffff');
      for(const [mat,base] of finishes)mat.color.copy(base).multiply(shade);
      laid.lie.value=mood.lie;
      // Snow by night is pale, not as blue as the light that falls on it.
      if(mood.night)laid.lieLight.value.setRGB(1.24,1.17,1.08);else laid.lieLight.value.copy(shade);
    }};
  }catch(error){release(group);throw error;}
}
