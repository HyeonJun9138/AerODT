// The ground between the roads round every vertiport: pitches, parking, paths, rails, runways and Ulsan's streets as a
// layer of the ground (places_paint.js), and what stands there as instanced shapes (places_parts.js, places_shader.js).
//
// The drawing is an imagery layer over the photograph, made square by square in a worker from tiles of map data. It
// lies in the ground itself, so nothing floats, sinks or flickers, and weather, seasons and shade treat it as they
// treat the photograph. Terrain tiles where the map says nothing never ask for it.
import {claimMapCredit} from './night_roads.js';
import {PLACES_WIDE,PLACES_ZOOM} from './places_paint.js';
import {GROUPS,PHONE_GROUPS,SHAPE_OF,STRIDE,unitShape} from './places_parts.js';
import {PLACES_FRAGMENT,PLACES_VERTEX} from './places_shader.js';
import {trafficTemplate} from './street_traffic_mesh_shapes.js';

export const PLACES_URL='/visual-assets/environment/places/';
// Beyond this height the photograph alone says everything (metres).
export const PLACES_CEILING=16000;
// Where one sees less far than this the air hides what lies behind a line (metres).
const THICK_M=12000;
const HANDHELD={size:256,maximumLevel:19,busy:3,keep:26,cell:60},DESKTOP={size:512,maximumLevel:19,busy:8,keep:72,cell:40};
const ATTRIBUTES=['corner','finish','place','turn','size','look','more'];
const VOID=Object.freeze({width:1,height:1,arrayBufferView:new Uint8Array(4)});

const column=(longitude,zoom)=>Math.floor((longitude+180)/360*2**zoom);
const row=(latitude,zoom)=>Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*2**zoom);

// Which squares have anything in them, down to a sixteenth of a data tile.
export class PlacesIndex{
  constructor({tiles={},masks={},far}={}){
    this.names=Object.keys(tiles);this.tiles=new Set(this.names);this.masks=masks;this.far=new Set(far??this.names.filter(name=>name[0]==='w'));
  }
  // Whether a stretch of ground (degrees) has something to paint in squares of a level: below 15 only the airports.
  covers(west,south,east,north,level){
    const fine=level>=PLACES_ZOOM,zoom=fine?PLACES_ZOOM+2:PLACES_WIDE,e=1e-9;
    const x0=column(west+e,zoom),x1=column(east-e,zoom),y0=row(north-e,zoom),y1=row(south+e,zoom);
    if((x1-x0+1)*(y1-y0+1)>400)return true;
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      if(!fine){if(this.far.has('w'+x+'_'+y))return true;continue;}
      const name=(x>>2)+'_'+(y>>2);
      if(!this.tiles.has(name))continue;
      const mask=this.masks[name];
      if(mask===undefined||parseInt(mask,16)>>((y&3)*4+(x&3))&1)return true;
    }
    return false;
  }
  // The tiles whose things may be seen from a point: the near ones, and the coarse ones that hold what is tall.
  near(longitude,latitude,handheld=false){
    const x=column(longitude,PLACES_ZOOM),y=row(latitude,PLACES_ZOOM),u=column(longitude,PLACES_WIDE),v=row(latitude,PLACES_WIDE),names=[],r=handheld?1:2;
    for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++)names.push((x+i)+'_'+(y+j));
    for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++)if(!handheld||Math.abs(i)+Math.abs(j)<2)names.push('w'+(u+i)+'_'+(v+j));
    return names.filter(name=>this.tiles.has(name));
  }
}

// The imagery provider the globe asks for squares.
export class PlacesSquares{
  constructor(C,{size,maximumLevel,busy},ask){
    this.tileWidth=this.tileHeight=size;this.maximumLevel=maximumLevel;this.minimumLevel=0;this.hasAlphaChannel=true;
    this.tilingScheme=new C.WebMercatorTilingScheme();
    this.rectangle=C.Rectangle.fromDegrees(126.2,35.2,129.7,37.9);
    this.errorEvent=new C.Event();
    this.busy=busy;this.ask=ask;this.waiting=new Map();this.serial=0;
  }
  getTileCredits(){return undefined;}
  pickFeatures(){return undefined;}
  requestImage(x,y,level){
    if(this.waiting.size>=this.busy)return undefined;
    const id=++this.serial;
    return new Promise(resolve=>{this.waiting.set(id,resolve);this.ask({type:'paint',id,x,y,level,size:this.tileWidth});});
  }
  answer({id,size,levels,packed}){
    const resolve=this.waiting.get(id);
    this.waiting.delete(id);
    resolve?.(levels?{width:size,height:size,arrayBufferView:levels[0],...(packed?{mipLevels:levels.slice(1)}:{}),packed}:VOID);
  }
  close(){for(const resolve of this.waiting.values())resolve(VOID);this.waiting.clear();}
}

class PlacesParts{
  constructor(C,scene,{handheld}){
    this.C=C;this.scene=scene;this.handheld=handheld;this.names=handheld?PHONE_GROUPS:GROUPS;
    this.batches=new Map();this.fresh=[];this.show=false;this.night=0;this.now=0;this.thick=0;
    this.bounds=new C.BoundingSphere(new C.Cartesian3(),7000);this.frame=new C.Cartesian4();
    this.primitive=scene.primitives.add({update:frame=>this.update(frame),isDestroyed:()=>Boolean(this.closed),destroy:()=>this.release()});
  }
  accept(anchor,groups){
    // One group is handed to the card a frame; the others keep what they had, each with the anchor it was made for.
    this.fresh=this.names.map(name=>({name,anchor,group:groups[name]??null}));
  }
  batch(name,context){
    let batch=this.batches.get(name);
    if(batch)return batch;
    const C=this.C,template={car:['car',true,false],midCar:['car',true,true],midVan:['van',true,true],midBus:['bus',true,true]}[name];
    const kind=SHAPE_OF[name]??name,shape=template?{vertices:trafficTemplate(...template)}:unitShape(kind),blended=kind==='net'||kind==='wire';
    const mesh=C.Buffer.createVertexBuffer({context,typedArray:shape.vertices,usage:C.BufferUsage.STATIC_DRAW});
    const indexBuffer=shape.indices&&C.Buffer.createIndexBuffer({context,typedArray:shape.indices,usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
    // A longer list of things makes a new array over the same shape: the array must not take the shape with it.
    mesh.vertexArrayDestroyable=false;if(indexBuffer)indexBuffer.vertexArrayDestroyable=false;
    this.program??=C.ShaderProgram.fromCache({context,attributeLocations:Object.fromEntries(ATTRIBUTES.map((key,i)=>[key,i])),
      vertexShaderSource:new C.ShaderSource({sources:[PLACES_VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[PLACES_FRAGMENT]})});
    batch={mesh,indexBuffer,blended,capacity:0,count:0,instances:null,array:null,anchor:new C.Cartesian3(),origin:new C.Cartesian3()};
    batch.command=new C.DrawCommand({owner:this,shaderProgram:this.program,primitiveType:C.PrimitiveType.TRIANGLES,
      count:shape.indices?shape.indices.length:shape.vertices.length/8,pass:C.Pass.OPAQUE,boundingVolume:this.bounds,cull:false,occlude:false,
      renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:!blended||kind!==name,...(blended?{blending:C.BlendingState.ALPHA_BLEND}:{})}),
      uniformMap:{u_origin:()=>batch.origin,u_frame:()=>this.frame}});
    this.batches.set(name,batch);
    return batch;
  }
  upload(context){
    const {name,anchor,group}=this.fresh.shift(),C=this.C;
    if(!group){const held=this.batches.get(name);if(held)held.count=0;return;}
    const batch=this.batch(name,context),bytes=group.data.byteLength;
    if(bytes>batch.capacity){
      batch.array?.destroy();batch.instances?.destroy();
      batch.capacity=Math.ceil(bytes*1.35/4096)*4096;
      batch.instances=C.Buffer.createVertexBuffer({context,sizeInBytes:batch.capacity,usage:C.BufferUsage.DYNAMIC_DRAW});
      batch.instances.vertexArrayDestroyable=false;
      const {FLOAT,UNSIGNED_BYTE}=C.ComponentDatatype;
      batch.array=new C.VertexArray({context,indexBuffer:batch.indexBuffer,attributes:ATTRIBUTES.map((_,index)=>index<2?
        {index,vertexBuffer:batch.mesh,componentsPerAttribute:4,componentDatatype:FLOAT,offsetInBytes:16*index,strideInBytes:32,instanceDivisor:0}:
        {index,vertexBuffer:batch.instances,componentsPerAttribute:4,componentDatatype:index<5?FLOAT:UNSIGNED_BYTE,normalize:index>=5,
          offsetInBytes:index<5?16*(index-2):48+4*(index-5),strideInBytes:STRIDE*4,instanceDivisor:1})});
      batch.command.vertexArray=batch.array;
    }
    batch.instances.copyFromArrayView(group.data);
    batch.count=batch.command.instanceCount=group.count;
    C.Cartesian3.fromElements(...anchor,batch.anchor);
  }
  update(frame){
    if(this.closed||this.failed||!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D)return;
    try{if(this.fresh.length&&this.show)this.upload(frame.context);}
    catch(error){this.failed=true;console.warn('surroundings',error?.message);return;}
    if(!this.show)return;
    const C=this.C,camera=frame.camera,height=frame.context.drawingBufferHeight;
    C.Cartesian4.fromElements(this.night,this.now,2*Math.tan((camera.frustum.fovy??1)/2)/Math.max(1,height),this.thick,this.frame);
    C.Cartesian3.clone(camera.positionWC,this.bounds.center);
    for(const batch of this.batches.values()){
      if(!batch.count)continue;
      C.Cartesian3.subtract(batch.anchor,camera.positionWC,batch.origin);
      frame.commandList.push(batch.command);
    }
  }
  release(){
    for(const batch of this.batches.values()){
      batch.array?.destroy();
      for(const buffer of [batch.mesh,batch.indexBuffer,batch.instances])if(buffer&&!buffer.isDestroyed())buffer.destroy();
    }
    this.batches.clear();this.program?.destroy();this.program=null;this.closed=true;
  }
  destroy(){if(!this.closed){this.scene.primitives.remove(this.primitive);if(!this.closed)this.release();}}
}

// The squares come from the worker with their southern row first, and packed where the card reads blocks. The engine would
// turn each over once more, pixel by pixel on the page's own time (some 8 ms a square), and knows no smaller levels of packed ones.
const takesThem=C=>['_createTextureWebGL','_finalizeReprojectTexture'].every(name=>typeof C.ImageryLayer?.prototype?.[name]==='function');
function takeAsTheyCome(C,layer){
  if(!takesThem(C))return;
  const make=layer._createTextureWebGL,finish=layer._finalizeReprojectTexture;
  layer._createTextureWebGL=function(context,imagery){
    const {image}=imagery;
    if(!image.arrayBufferView||image===VOID)return make.call(this,context,imagery);
    return new C.Texture({context,width:image.width,height:image.height,flipY:false,source:image,
      pixelFormat:image.packed?C.PixelFormat.RGBA_DXT5:C.PixelFormat.RGBA});
  };
  layer._finalizeReprojectTexture=function(context,texture){
    if(texture.pixelFormat!==C.PixelFormat.RGBA_DXT5)return finish.call(this,context,texture);
    texture.sampler=this.aerodtBlocks??=new C.Sampler({wrapS:C.TextureWrap.CLAMP_TO_EDGE,wrapT:C.TextureWrap.CLAMP_TO_EDGE,
      minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR,
      maximumAnisotropy:C.ContextLimits?.maximumTextureFilterAnisotropy??1});
  };
}

export class Places{
  // `standing`: whether things may stand on the ground now drawn (its heights are the ones the tiles were cut for).
  constructor(C,viewer,{handheld=false,enabled=()=>true,standing=()=>true,season=()=>'summer',still=false,base=PLACES_URL,
    createWorker=()=>new Worker(new URL('./places_worker.js',import.meta.url),{type:'module'}),
    loadIndex=async()=>{const response=await fetch(base+'index.json');if(!response.ok)throw new Error('places '+response.status);return response.json();}}={}){
    Object.assign(this,{C,viewer,handheld,enabled,standing,seasonNow:season,still,base,createWorker,loadIndex});
    this.budget=handheld?HANDHELD:DESKTOP;
    this.parts=new PlacesParts(C,viewer.scene,{handheld});
    this.layer=null;this.season=null;this.lastEye=null;this.pending=false;this.stale=true;this.began=performance.now();
    const layers=viewer.imageryLayers??viewer.scene.imageryLayers;
    this.layers=layers;
    this.moved=()=>{this.unsorted=true;};
    this.watched=['layerAdded','layerMoved','layerRemoved'].map(key=>layers?.[key]?.addEventListener(this.moved)).filter(Boolean);
  }
  start(){
    this.starting=true;
    this.loadIndex().then(index=>{
      if(this.closed)return;
      this.index=new PlacesIndex(index);
      this.worker=this.createWorker();
      this.worker.onmessage=({data})=>this.receive(data);
      this.worker.onerror=()=>{this.failed=true;this.squares?.close();this.hide();};
      this.season=this.seasonNow();
      this.worker.postMessage({type:'begin',base:new URL(this.base,globalThis.location?.href??'http://localhost/').href,names:this.index.names,
        keep:this.budget.keep,season:this.season,handheld:this.handheld,
        turned:takesThem(this.C),packed:!this.handheld&&Boolean(this.viewer.scene.context?.s3tc&&this.viewer.scene.context.webgl2&&this.C.PixelFormat?.RGBA_DXT5)});
      this.squares=new PlacesSquares(this.C,this.budget,message=>this.worker.postMessage(message));
      this.credit=claimMapCredit(this.C,this.viewer.scene);
      this.viewer.scene.requestRender?.();
    }).catch(()=>{this.failed=true;});
  }
  receive(data){
    if(this.closed)return;
    if(data.type==='square')this.squares.answer(data);
    else if(data.type==='arrived')this.stale=true;
    else if(data.type==='parts'){this.pending=false;if(data.anchor)this.parts.accept(data.anchor,data.groups);}
    this.viewer.scene.requestRender?.();
  }
  makeLayer(){
    const C=this.C,index=this.index,layer=new C.ImageryLayer(this.squares,{minimumTerrainLevel:12});
    // A terrain tile wants squares of its own level, or of the next one where they are half as large.
    const lay=layer._createTileImagerySkeletons,degrees=180/Math.PI,finer=this.budget.size<512?1:0;
    if(lay)layer._createTileImagerySkeletons=function(tile,...rest){
      const r=tile.rectangle;
      return tile.level>=12&&index.covers(r.west*degrees,r.south*degrees,r.east*degrees,r.north*degrees,tile.level+finer)?lay.call(this,tile,...rest):false;
    };
    takeAsTheyCome(C,layer);
    layer.aerodtRole='surroundings';layer.aerodtPhoto=true;
    return layer;
  }
  // Just above the photograph, whatever is added or moved beside it later.
  sort(){
    this.unsorted=false;
    let photo=-1;
    for(let i=0;i<this.layers.length;i++){const layer=this.layers.get(i);if(layer.aerodtRole!=='surroundings'&&(layer.aerodtPhoto===true||layer.aerodtRole==='world_imagery'))photo=i;}
    for(const layer of [this.old,this.layer]){
      if(!layer)continue;
      let at=this.layers.indexOf(layer);
      while(at>=0&&at>photo+1+(layer===this.layer&&this.old?1:0)){this.layers.lower(layer);at--;}
      while(at>=0&&at<photo){this.layers.raise(layer);at++;}
    }
    this.unsorted=false;
  }
  hide(){
    if(this.layer)this.layer.show=false;
    if(this.old){this.layers.remove(this.old,true);this.old=null;}
    this.parts.show=false;
  }
  update(now=performance.now(),{height=0,night=0}={}){
    if(this.closed||this.failed)return;
    const wanted=this.enabled()&&height<PLACES_CEILING;
    if(!wanted){if(this.shown){this.shown=false;this.hide();}return;}
    if(!this.index){if(!this.starting)this.start();return;}
    const seconds=(now-this.began)/1000,season=this.seasonNow();
    if(season!==this.season&&season){
      this.season=season;this.worker.postMessage({type:'season',season});
      if(this.layer){if(this.old)this.layers.remove(this.old,true);this.old=this.layer;this.layer=null;this.changed=now;}
    }
    if(!this.layer){this.layer=this.makeLayer();this.layers.add(this.layer);this.unsorted=true;}
    if(this.old&&now-this.changed>2500){this.layers.remove(this.old,true);this.old=null;}
    if(!this.shown){this.shown=true;this.layer.show=true;}
    if(this.unsorted)this.sort();
    const parts=this.parts,standing=this.standing()&&height<PLACES_CEILING/2;
    const air=this.viewer.scene.aerodtAtmosphere,sight=air?.active?air.parameters?.haze?.visibility:0;
    parts.now=seconds;parts.night=night;parts.show=standing;parts.thick=sight>0&&sight<THICK_M?3.9/sight:0;
    if(this.dark!==night>.2){this.dark=night>.2;this.stale=true;}
    if(!standing||this.pending)return;
    const eye=this.viewer.camera.positionWC,place=this.viewer.camera.positionCartographic;
    if(!place||!Number.isFinite(place.longitude))return;
    const far=!this.lastEye||this.C.Cartesian3.distance(eye,this.lastEye)>this.budget.cell*Math.max(1,height/600);
    if(!far&&!this.stale)return;
    this.lastEye=this.C.Cartesian3.clone(eye,this.lastEye??new this.C.Cartesian3());
    this.pending=true;this.stale=false;
    const longitude=place.longitude*180/Math.PI,latitude=place.latitude*180/Math.PI;
    this.worker.postMessage({type:'gather',id:0,now:this.still?-1:seconds,eye:{longitude,latitude,height:place.height},night:this.dark,near:this.index.near(longitude,latitude,this.handheld)});
  }
  destroy(){
    if(this.closed)return;
    this.closed=true;
    for(const stop of this.watched)stop();
    this.squares?.close();this.worker?.terminate();this.credit?.();
    for(const layer of [this.layer,this.old])if(layer&&!this.layers.isDestroyed?.())this.layers.remove(layer,true);
    this.layer=this.old=null;
    this.parts.destroy();
  }
}
