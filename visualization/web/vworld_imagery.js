// V-World map tiles over Korea. The world imagery stays as the base layer and
// the chosen V-World layers sit directly above it, so the country is drawn from
// the national tiles and everything outside the service area still shows.
// Tiles come through the dashboard's own relay: the browser never holds the key.
import {loadOrthophotoProvider} from './orthophoto_imagery.js';
import {recoverImageryTiles} from './visual_asset_loader.js';
import {handheld} from './memory_class.js';
import {GroundLead} from './camera_motion.js';

export const KOREA = {west: 124.0, south: 32.8, east: 132.2, north: 39.2};
export const TILE_LEVELS = {minimum: 6, maximum: 19};
export const CREDIT = '국토교통부 브이월드';
export const BASE_SOURCE = 'world_imagery';
// Each display source is one or two V-World WMTS layers, bottom first.
export const VWORLD_SOURCES = {
  vworld_satellite: [['Satellite', 'jpeg']],
  vworld_hybrid: [['Satellite', 'jpeg'], ['Hybrid', 'png']],
  vworld_base: [['Base', 'png']],
  vworld_midnight: [['midnight', 'png']],
  // Downloaded orthophoto sheets over the satellite layer (ADR 20261119_orthophoto_imagery).
  ngii_ortho: [['Satellite', 'jpeg']],
};
// Sources that also draw a layer of this computer's own above their V-World layers.
// Each loader resolves to a provider, or null when there is nothing to draw.
export const LOCAL_OVERLAYS = {ngii_ortho: loadOrthophotoProvider};
// A photo that failed without word from the relay when to ask again (a broken line, a silent one, a picture that
// cannot be read) is asked for again after this long, then after 2.5 and 10 s: most of these pass at once, and until
// then its patch is drawn blurred. The relay's own Retry-After (1, 3 and 10 s for a photo lost on its way, 10 s for
// a refused one, longer when the provider asks for it) always counts more.
export const PHOTO_RETRY_MS = 1000;

export function tileUrl(layer, extension) {
  // Old responses may contain a day-long cached transparent service error.
  return `/api/visualization/vworld/tiles/${layer}/{z}/{y}/{x}.${extension}?v=2`;
}

export function createProvider(C, layer, extension) {
  return new C.UrlTemplateImageryProvider({
    url: tileUrl(layer, extension),
    minimumLevel: TILE_LEVELS.minimum, maximumLevel: TILE_LEVELS.maximum,
    rectangle: C.Rectangle.fromDegrees(KOREA.west, KOREA.south, KOREA.east, KOREA.north),
    tilingScheme: new C.WebMercatorTilingScheme(),
    credit: new C.Credit(CREDIT), hasAlphaChannel: true,
  });
}

// Cesium 1.143 chooses imagery texel spacing when it attaches an imagery
// layer to a terrain tile. Its public layer limits would cut off the world
// fallback everywhere, including outside Korea. Scope this adjustment to the
// base layer and to ground already covered by a decoded national photograph.
function nationalPhotoCovers(tile,layer) {
  const area=tile.rectangle;
  if(!area||!layer||layer.show===false||(layer.alpha!==undefined&&layer.alpha!==1))return false;
  const contains=rect=>rect&&rect.west<=area.west&&rect.east>=area.east&&rect.south<=area.south&&rect.north>=area.north;
  if(layer.imageryProvider?.rectangle&&!contains(layer.imageryProvider.rectangle))return false;
  for(let parent=tile.parent;parent&&parent.level>=6;parent=parent.parent){
    for(const entry of parent.data?.imagery??[]){
      const image=entry.readyImagery;
      if(image?.imageryLayer!==layer)continue;
      const rect=image.rectangle,texture=image.textureWebMercator??image.texture;
      if(texture&&contains(rect))return texture.width>1;
    }
  }
  return false;
}

// The opening satellite source has square, flat blue infill along the
// Incheon coast even in completely downloaded z9-z12 tiles, and every one of
// its small scales has a veil and a season of its own: up to z14 it is another
// picture, soft and green, and beside z15 it ended along a straight line
// across the city wherever the eye was 4 to 6 km up. The underlying
// World Imagery already covers the same Web Mercator tiles. Use it only
// when it can supply at least the detail on the visible terrain. Never
// hide a real image behind an error pixel or an offline relief layer.
// The change is made where the national one is seen in its sharp scales only.
// Returns null where no tile has a national photograph to compare with.
// local: below, the national one alone; global: above, the world's alone. From fine on up the world's is asked for as fine
// as the national one over it. Above away the national one is not asked for at all: half the pictures to load for the first
// view of the map. A phone is given coarser pictures for its small screen, reads no z15 up there, and has the national
// ones by one step finer round the middle of the screen (showForeground).
export const PHOTO_HEIGHTS=Object.freeze({
  screen:Object.freeze({local:2700,global:4300,fine:2550,away:7500}),
  phone:Object.freeze({local:5200,global:6900,fine:5100,away:9000}),
});
const {local:LOCAL_PHOTO_M,global:GLOBAL_PHOTO_M,fine:WORLD_FINE_M,away:NATIONAL_M}=PHOTO_HEIGHTS[handheld()?'phone':'screen'];
function sharpWorldPhoto(tiles,base,photo){
  if(!tiles?.length)return null;
  let covered=false;
  for(const tile of tiles){
    let world=Infinity,national=-1;
    for(const e of tile.data?.imagery??[]){
      const image=e.readyImagery,layer=image?.imageryLayer??e.loadingImagery?.imageryLayer;
      if(layer!==base&&layer!==photo)continue;
      const texture=image?.textureWebMercator??image?.texture;
      const level=texture?.width>1&&Number.isFinite(image.level)?image.level:-1;
      if(layer===base)world=Math.min(level,world);
      else national=Math.max(level,national);
    }
    if(national<0)continue;
    if(!Number.isFinite(world)||world<national)return false;
    covered=true;
  }
  return covered||null;
}

function reduceWorldUnderPhoto(layer,nationalLayer) {
  const create=layer._createTileImagerySkeletons;
  if(typeof create!=='function')return null;
  const own=Object.hasOwn(layer,'_createTileImagerySkeletons'),spacings=new WeakMap(),reduced=new Map();
  let used=false,fine=false;
  layer._createTileImagerySkeletons=function(tile,terrain,index){
    reduced.delete(tile);
    if(fine||tile.level<10||typeof terrain?.getLevelMaximumGeometricError!=='function'||!nationalPhotoCovers(tile,nationalLayer()))
      return create.call(this,tile,terrain,index);
    let spacing=spacings.get(terrain);
    if(!spacing){
      // Only this imagery lookup sees the coarser error. The terrain
      // quadtree and the visible satellite layer read the original provider.
      spacing=Object.create(terrain,{getLevelMaximumGeometricError:{value:level=>terrain.getLevelMaximumGeometricError(level-2)}});
      spacings.set(terrain,spacing);
    }
    used=true;
    reduced.set(tile,terrain);
    return create.call(this,tile,spacing,index);
  };
  const stop=()=>{
    if(own)layer._createTileImagerySkeletons=create;
    else delete layer._createTileImagerySkeletons;
    reduced.clear();
    return used;
  };
  // Whether the world's photograph is wanted in full. On the way up the coarse pictures under the national photograph
  // are asked for again, sharp, a few tiles at a time and while that photograph still hides them.
  stop.want=(full,loading)=>{
    fine=full;
    if(!full){if(reduced.size>4000)reduced.clear();return;}
    let turns=6;
    for(const [tile,terrain] of reduced){
      const entries=tile.data?.imagery;
      if(entries){
        if(!turns--)return;
        const mine=[];
        entries.forEach((entry,i)=>{if((entry.readyImagery??entry.loadingImagery)?.imageryLayer===layer)mine.push(i);});
        for(const i of mine.toReversed())entries.splice(i,1)[0].freeResources();
        if(create.call(layer,tile,terrain,mine[0]??0))tile.state=loading;
      }
      reduced.delete(tile);
    }
  };
  return stop;
}

// A low-level photograph of the centre covers several kilometres. Four
// smaller samples then cover the ground a pilot/operator actually looks at.
const FOREGROUND_SAMPLES=[[.5,.55],[.39,.47],[.61,.47],[.39,.68],[.61,.68]];
const PHOTO_SCAN_MS=64,MAX_PHOTO_BINDINGS=16,MAX_PHOTO_ADMISSIONS=4;
function releasePhoto(image) {
  // Another terrain tile may have joined this request through the same
  // Cesium cache. Only cancel a request the preview still owns alone.
  if(image.referenceCount===1)image.request?.cancel?.();
  image.releaseReference();
}

function unbindPhoto({tile,entry}) {
  const entries=tile.data?.imagery,index=entries?.indexOf(entry)??-1;
  // Evicting a terrain tile or removing its imagery layer already frees the
  // entries that Cesium removes. Release only entries still attached to it.
  if(index>=0){entries.splice(index,1);entry.freeResources();}
}

// A Cesium 1.143 TileImagery samples the same real texture as the national
// layer. Its four UV limits restrict the photo to its own ground footprint.
function photoLimits(layer,tile,overlap,useWebMercatorT,result) {
  const scheme=layer.imageryProvider.tilingScheme;
  const ground=useWebMercatorT?scheme.rectangleToNativeRectangle(tile.rectangle):tile.rectangle;
  const area=useWebMercatorT?scheme.rectangleToNativeRectangle(overlap):overlap;
  const width=ground.east-ground.west,height=ground.north-ground.south;
  result.x=(area.west-ground.west)/width;result.y=(area.south-ground.south)/height;
  result.z=(area.east-ground.west)/width;result.w=(area.north-ground.south)/height;
  return result;
}
function coversPhoto(entry,image,area,uv,projected) {
  const ready=entry.readyImagery,r=ready?.rectangle,t=entry.textureCoordinateRectangle;
  const texture=entry.useWebMercatorT?ready?.textureWebMercator:ready?.texture;
  if(ready?.imageryLayer!==image.imageryLayer||!(texture?.width>1)||ready.level<image.level||!r)return false;
  if(r.west>area.west||r.east<area.east||r.south>area.south||r.north<area.north)return false;
  return !t||entry.useWebMercatorT===projected&&
    t.x<=uv.x+1e-7&&t.y<=uv.y+1e-7&&t.z>=uv.z-1e-7&&t.w>=uv.w-1e-7;
}
function sharperOverlap(entry,image,area,uv,projected){
  const other=entry.readyImagery,r=other?.rectangle,t=entry.textureCoordinateRectangle;
  if(other?.imageryLayer!==image.imageryLayer||other.level<=image.level||!r||
    !((entry.useWebMercatorT?other.textureWebMercator:other.texture)?.width>1))return false;
  return r.west<area.east&&r.east>area.west&&r.south<area.north&&r.north>area.south&&
    (!t||projected!==entry.useWebMercatorT||t.x<uv.z&&t.z>uv.x&&t.y<uv.w&&t.w>uv.y);
}
function bindPhoto(C,tile,image,overlap,uv,slot,useWebMercatorT) {
  const layer=image.imageryLayer,rect=new C.Cartesian4(uv.x,uv.y,uv.z,uv.w);
  const entry=new C.TileImagery(image,rect,useWebMercatorT);
  entry.readyImagery=image;entry.loadingImagery=undefined;entry.aerodtForeground=true;
  entry.textureTranslationAndScale=layer._calculateTextureTranslationAndScale(tile,entry);
  image.addReference();
  tile.data.imagery.splice(slot,0,entry);
  return {entry,image,tile,area:{...overlap},uv:rect};
}

export class VWorldImagery {
  constructor(C, viewer, {style = () => {}, overlays = LOCAL_OVERLAYS} = {}) {
    Object.assign(this, {C, viewer, style, overlays});
    this.layers = []; this.source = BASE_SOURCE; this.turn = 0;
    this.unsubscribeRemoval=viewer.imageryLayers.layerRemoved?.addEventListener(layer=>{
      if(layer===this.layers[0])this.clearForeground();
    });
  }
  // Whether the base layer this sits on is there yet. Before it is, the choice
  // is only remembered; the base's own load applies it again. The base is found by
  // its role, not by being first: the place names can arrive before it, and the
  // space view puts its own layer underneath.
  get ready() {return this.baseIndex() >= 0;}
  baseIndex() {
    const layers = this.viewer.imageryLayers;
    for (let i = 0; i < layers.length; i++) if (layers.get(i)?.aerodtRole === BASE_SOURCE) return i;
    return -1;
  }
  apply(source, {force = false, overview = force && this.overview} = {}) {
    const wanted = VWORLD_SOURCES[source] ? source : BASE_SOURCE;
    if (!force && wanted === this.source) return false;
    this.source = wanted;
    this.remove();
    this.overview=Boolean(overview&&wanted==='vworld_satellite');
    this.lastOverview=this.nextOverview=this.worldSharpAt=undefined;
    this.overviewReady=false;
    const stack=this.viewer.imageryLayers,index=this.baseIndex(),base=index>=0?stack.get(index):null;
    if(this.worldLayer!==base)this.releaseWorld();
    if (!base) return true;
    const specs = VWORLD_SOURCES[wanted] ?? [];
    if(specs[0]?.[0]==='Satellite'){
      this.worldLayer=base;
      this.restoreWorld ??= reduceWorldUnderPhoto(base,()=>this.layers[0]);
    }else this.releaseWorld();
    for (const [layer, extension] of specs) this.place(createProvider(this.C, layer, extension), PHOTO_RETRY_MS, layer === 'Satellite');
    const overlay = this.overlays[wanted];
    if (overlay) void this.placeOverlay(overlay, this.turn);
    this.viewer.scene.requestRender();
    return true;
  }
  place(provider, fallbackDelayMs=0, photo=true) {
    const imagery = new this.C.ImageryLayer(provider);
    imagery.stopTileRecovery=recoverImageryTiles(provider,{fallbackDelayMs,requestRender:()=>this.viewer.scene.requestRender()});
    // The same role as the national layers: hidden from orbit with them (space_scene).
    imagery.aerodtRole = 'vworld';
    imagery.aerodtPhoto = photo;  // Hybrid lettering and line maps have their own inks.
    this.style(imagery);
    // Just above the base and any layer of ours already placed; below the
    // place names and the clouds.
    this.viewer.imageryLayers.add(imagery, Math.min(this.viewer.imageryLayers.length, this.baseIndex() + 1 + this.layers.length));
    this.layers.push(imagery);
  }
  // Called after a rendered frame during entry only. Leave terrain, the
  // worldwide base and local orthophotos in place. Cesium will now finish
  // refining the ground even if the national relay stays unavailable.
  deferStalledTiles() {
    const index=this.baseIndex();
    if(index<0||this.viewer.imageryLayers.get(index).show===false)return;
    for(const layer of this.layers){
      if(!layer.show||layer.recoveryProbe)continue;
      const probe=layer.stopTileRecovery.stalledProbe?.();
      if(!probe)continue;
      if(layer===this.layers[0])this.clearForeground();
      layer.show=false;
      layer.recoveryProbe={probe,next:performance.now()+10000};
      this.viewer.scene.requestRender();
    }
  }
  // Driven by the visible map, so a covered or closed workspace does not poll.
  checkRecovery(layer,now) {
    const state=layer.recoveryProbe;
    if(!state||now<state.next||state.busy||this.viewer.scene.globe?.tilesLoaded===false)return;
    state.next=now+1000;
    // A provider may reject before it hands Cesium a promise. Never let
    // that optional request interrupt the render loop.
    let result;
    try {result=state.probe(()=>new this.C.Request({throttle:true,throttleByServer:true}));}
    catch {state.next=now+30000;return;}
    if(!result)return;
    state.busy=true;
    Promise.resolve(result).then(ready=>{
      state.busy=false;
      if(!ready||layer.recoveryProbe!==state)return;
      layer.recoveryProbe=null;
      layer.show=true;
      this.viewer.scene.requestRender();
    });
  }
  // The local layer arrives after the server has said what it holds; a choice made
  // meanwhile wins and the late provider is dropped.
  async placeOverlay(load, turn) {
    let provider = null;
    try {provider = await load(this.C);} catch {provider = null;}
    if (!provider || turn !== this.turn) return;
    this.place(provider);
    this.viewer.scene.requestRender();
  }
  // The world layer and photo already have the same terrain, attribution
  // and camera. Change only the blend weight, never rebuild the stack.
  updateOverview(height,now,arrival){
    for(const layer of this.layers)if(layer.recoveryProbe)this.checkRecovery(layer,now);
    if(!this.overview)return;
    const layer=this.layers[0],base=this.worldLayer;
    if(this.away(layer,base,Number.isFinite(arrival)?Math.min(height,arrival):height,now))return;
    if(!layer||layer.show===false||layer.isDestroyed?.())return;
    if(!base?.aerodtGlobalPhoto||base.show===false||base.alpha!==1||base.isDestroyed?.()){
      layer.alpha=1;this.overviewReady=layer.aerodtComing=false;return;
    }
    // The world's photograph is whole without this one, so a tile whose program with both is still being linked is drawn
    // without it (globe_tile_retention.js), and it is seen once every tile is ready for it.
    layer.aerodtComing=true;
    const elapsed=Math.max(0,Math.min(80,now-(this.lastOverview??now)));
    this.lastOverview=now;
    const range=Number.isFinite(height)?height:0;
    if(range<=LOCAL_PHOTO_M&&layer.alpha===1)return;
    if(now>=(this.nextOverview??0)){
      this.nextOverview=now+95;
      const tiles=this.viewer.scene.globe?._surface?._tilesToRender;
      const sharp=sharpWorldPhoto(tiles,base,layer);
      if(sharp||sharp===null&&this.overviewReady)this.worldSharpAt=now;
      this.overviewReady=now-(this.worldSharpAt??-Infinity)<480;
    }
    const alpha=layer.alpha??1;
    // On the way up it stays until the world's is sharp; on the way down it has no part above the change.
    const t=this.overviewReady||alpha<.05&&range>=GLOBAL_PHOTO_M?Math.min(1,Math.max(0,(range-LOCAL_PHOTO_M)/(GLOBAL_PHOTO_M-LOCAL_PHOTO_M))):0;
    let wanted=1-t*t*(3-2*t);
    if(wanted>alpha&&alpha<.5&&this.leaning())wanted=Math.min(wanted,.02);
    if(wanted===alpha)return;
    const delta=elapsed/(wanted>alpha?240:410);
    layer.alpha=Math.max(alpha-delta,Math.min(alpha+delta,wanted));
    this.viewer.scene.requestRender();
  }
  leaning(){return Boolean(this.viewer.scene.globe?._surface?._tileProvider?.aerodtGlobeTileRetention?.leaning());}
  // High above, where the world's photograph is seen alone, the national one is put away and asks for nothing. It is
  // back, unseen at first, before the way down needs it.
  away(layer,base,height,now){
    if(!layer||layer.isDestroyed?.())return true;
    const high=Number.isFinite(height)?height:0,worldly=Boolean(base?.aerodtGlobalPhoto&&base.show!==false&&base.alpha===1&&!base.isDestroyed?.());
    this.restoreWorld?.want?.(worldly&&high>WORLD_FINE_M,this.C.QuadtreeTileLoadState?.LOADING??1);
    if(layer.recoveryProbe)return false;
    const first=this.lastOverview===undefined;
    if(worldly&&high>NATIONAL_M*(layer.aerodtAway?.92:1)&&(first||layer.aerodtAway||layer.alpha===0&&!this.leaning())){
      if(!layer.aerodtAway){layer.aerodtAway=true;layer.alpha=0;layer.show=false;this.lastOverview=now;this.viewer.scene.requestRender();}
      return true;
    }
    if(layer.aerodtAway){
      layer.aerodtAway=false;layer.show=true;
      this.worldSharpAt=now;this.overviewReady=true;
      this.viewer.scene.requestRender();
    }
    return false;
  }
  // Cesium 1.143's TileImagery can substitute a ready parent immediately,
  // but does not start loading one until a terrain tile asks for its level.
  // Prepare a few actual parents at the visible (or arriving) centre using
  // the same reference-counted cache. Terrain still selects its own detail.
  prepareForeground(camera,now,moving) {
    const C=this.C,layer=this.layers[0],scheme=layer?.imageryProvider?.tilingScheme;
    const frame=this.viewer.scene.frameState,height=camera?.positionCartographic?.height,states=C.ImageryState;
    if(!Number.isFinite(height)||VWORLD_SOURCES[this.source]?.[0][0]!=='Satellite'||
        layer?.show===false||layer?.isDestroyed?.()||!scheme||this.viewer.imageryLayers.contains?.(layer)===false||
        !states||!frame?.context||!layer.getImageryFromCache||!camera.pickEllipsoid){
      if(this.foreground||this.photoBindings?.size)this.clearForeground();
      return;
    }
    if(moving&&height<=10000)this.foregroundUntil=now+1100;
    if(height>10000||!(now<this.foregroundUntil)){
      this.groundLead=null;
      if(this.foreground){for(const image of this.foreground.values())releasePhoto(image);this.foreground=null;}
      if(this.photoBindings?.size)this.showForeground(now);
      return;
    }
    if(!this.foreground||now>=this.nextForeground){
      this.nextForeground=now+220;
      const canvas=this.viewer.canvas,previous=this.foreground??new Map(),next=new Map();
      const detail=height<2000?15:height<5000?14:13;
      this.foregroundPixel??=new C.Cartesian2();
      const rad=Math.PI/180,lead=this.groundLead??=new GroundLead();
      let ahead=null;
      // The predicted parent comes last. It shares the single request and upload slots below.
      for(let i=0;i<=FOREGROUND_SAMPLES.length;i++){
        let point;
        if(i===FOREGROUND_SAMPLES.length){
          if(!ahead)break;
          point={longitude:ahead.longitude*rad,latitude:ahead.latitude*rad,height:0};
        }else{
          const [x,y]=FOREGROUND_SAMPLES[i],pixel=this.foregroundPixel;
          pixel.x=x*canvas.clientWidth;pixel.y=y*canvas.clientHeight;
          const world=camera.pickEllipsoid(pixel,C.Ellipsoid.WGS84);
          point=world&&C.Cartographic.fromCartesian(world);
          if(i===0)ahead=lead.next(moving&&point&&!this.leaning()?{longitude:point.longitude/rad,latitude:point.latitude/rad}:null,now);
        }
        if(!point||!C.Rectangle.contains(layer.imageryProvider.rectangle,point))continue;
        const level=i===0?Math.min(11,detail-2):detail,tile=scheme.positionToTileXY(point,level);
        if(!tile)continue;
        const key=level+'/'+tile.x+'/'+tile.y;
        if(!next.has(key))next.set(key,previous.get(key)??layer.getImageryFromCache(tile.x,tile.y,level));
      }
      for(const [key,image] of previous)if(!next.has(key))releasePhoto(image);
      this.foreground=next;
    }
    // One extra request at a time on the same relay as meshes, and at most
    // one decode/upload step per picture. Yield to Cesium on failure.
    let busy=false;
    for(const image of this.foreground.values())if(image.request){busy=true;break;}
    for(const image of this.foreground.values()){
      if(image.textureWebMercator||image.texture||image.request||
          image.state===states.INVALID||image.state===states.FAILED)continue;
      if(busy&&!image.image)continue;
      image.processStateMachine(frame,false,busy);
      break;
    }
    this.showForeground(now);
  }
  showForeground(now) {
    if(now<(this.nextPhotoScan??0))return;
    this.nextPhotoScan=now+PHOTO_SCAN_MS;
    const C=this.C,layer=this.layers[0],surface=this.viewer.scene.globe?._surface,shown=surface?._tilesToRender;
    const bindings=this.photoBindings??=new Set();
    const ready=new Set(),retired=[];
    const canBind=shown&&C.TileImagery&&layer?._calculateTextureTranslationAndScale&&layer.alpha===1;
    if(canBind)for(const sample of this.foreground?.values()??[]){
      // A blurrier photograph may already be decoded while its child is in
      // transit. Borrow that native ancestor without starting another request.
      for(let image=sample;image&&image.level>=TILE_LEVELS.minimum;image=image.parent){
        if(image.state!==C.ImageryState.READY||!((image.textureWebMercator??image.texture)?.width>1))continue;
        ready.add(image);break;
      }
    }
    const retention=surface?._tileProvider?.aerodtGlobeTileRetention;
    for(const b of bindings){
      const entries=b.tile.data?.imagery;
      // The quadtree can replace this terrain tile before its children have
      // their own photo. Lend the resident texture across that frame boundary.
      if(canBind&&entries?.includes(b.entry))ready.add(b.image);
      if(layer?.alpha===1&&(shown?.includes(b.tile)||retention?.isDrawingFallback?.(b.tile))&&entries?.includes(b.entry)&&
          !entries.some(e=>e!==b.entry&&coversPhoto(e,b.image,b.area,b.uv,b.entry.useWebMercatorT))){
        const at=entries.indexOf(b.entry);
        const sharper=entries.findIndex((e,i)=>i<at&&sharperOverlap(e,b.image,b.area,b.uv,b.entry.useWebMercatorT));
        if(sharper>=0){entries.splice(at,1);entries.splice(sharper,0,b.entry);}
        continue;
      }
      retired.push(b);bindings.delete(b);
    }
    if(ready.size){
      // Avoid an extra globe sampler when a finer prepared photograph covers
      // the same ground. Native ready detail always takes precedence.
      const photos=[...ready].sort((a,b)=>b.level-a.level);
      const overlap=this.photoOverlap??={},uv=this.photoUv??=new C.Cartesian4();
      let admitted=0;
      for(const tile of shown){
        const entries=tile.data?.imagery;if(!entries?.length)continue;
        let native;
        for(const e of entries){
          if(!e.aerodtForeground&&(e.readyImagery??e.loadingImagery)?.imageryLayer===layer){
            native=e;break;
          }
        }
        if(!native)continue;
        for(const image of photos){
          const projected=native.useWebMercatorT,texture=projected?image.textureWebMercator:image.texture;
          if(!(texture?.width>1)||!C.Rectangle.intersection(image.rectangle,tile.rectangle,overlap))continue;
          if(entries.some(e=>e.aerodtForeground&&e.readyImagery===image))continue;
          let limits=false;
          let slot=-1,ceiling=entries.length,covered=false;
          for(let i=0;i<entries.length;i++){
            const e=entries[i],from=e.readyImagery??e.loadingImagery;
            if(from?.imageryLayer!==layer)continue;
            if(e.readyImagery?.level>=image.level){
              if(!limits){photoLimits(layer,tile,overlap,projected,uv);limits=true;}
              if(coversPhoto(e,image,overlap,uv,projected)){covered=true;break;}
              if(sharperOverlap(e,image,overlap,uv,projected))ceiling=Math.min(ceiling,i);
            }
            if(slot<0)slot=i;
            if(!e.readyImagery||e.readyImagery.level<=image.level)slot=i+1;
          }
          if(covered||slot<0)continue;
          if(admitted<MAX_PHOTO_ADMISSIONS&&bindings.size<MAX_PHOTO_BINDINGS){
            if(!limits)photoLimits(layer,tile,overlap,projected,uv);
            bindings.add(bindPhoto(C,tile,image,overlap,uv,Math.min(slot,ceiling),projected));admitted++;
          }
        }
      }
    }
    for(const b of retired)unbindPhoto(b);
  }
  clearForeground() {
    if(this.photoBindings){for(const item of this.photoBindings)unbindPhoto(item);this.photoBindings.clear();}
    if(this.foreground)for(const image of this.foreground.values())releasePhoto(image);
    this.foreground=null;this.groundLead=null;this.foregroundUntil=0;this.nextPhotoScan=0;
  }
  remove() {
    this.clearForeground();
    this.turn++;
    for (const layer of this.layers) {
      layer.recoveryProbe=null;
      layer.stopTileRecovery();this.viewer.imageryLayers.remove(layer, true);
    }
    this.layers = [];
  }
  releaseWorld() {
    const base=this.worldLayer,used=this.restoreWorld?.();
    this.restoreWorld=null;this.worldLayer=null;
    if(!used)return;
    // Reattach the same world layer (including its provider, credit and
    // styling) so already resident terrain can refine to full world detail.
    const layers=this.viewer.imageryLayers,index=this.baseIndex();
    if(index>=0&&layers.get(index)===base){
      layers.remove(base,false);layers.add(base,index);
    }
  }
  destroy() {this.remove();this.releaseWorld();this.unsubscribeRemoval?.();}
}
