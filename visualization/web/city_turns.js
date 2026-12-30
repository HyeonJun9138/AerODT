// The photo city is walked through every second picture while the pictures take most of the time there is.
//
// For every picture Cesium walks the city's tree and asks each block whether it is seen, how far it is and how fine it
// has to be: some 500 blocks for the 200 that are drawn. Over a dense district on a slower processor that was a seventh
// of the picture (2026-12-30: 8 of 43 ms, following an aircraft at 고화질), and from one picture to the next the answer
// hardly changes. So a walk serves two pictures: the second draws the blocks of the first.
//
// Nothing may be missing at the edge for it. A walk that is to serve twice looks a little past the edges of the
// picture, by what the view has just been turning and moving, and the second picture asks whether that was enough: how
// far the view has turned and how far it has moved towards what lies outside (flying ahead, the edges only let go). If
// not, or if anything else has changed, it walks for itself. The blocks' fades, what is loading and what is kept in
// memory go on as if the walk had just been made.
//
// Display only; Cesium 1.143's own names. Another version is left alone.
const READY=(tile)=>tile.contentReady===true;
export const CITY_TURNS=Object.freeze({from:.55,until:.4,least:.004,most:.05,ahead:1.6,near:25});

export class CityTurns {
  constructor(C,tileset){
    this.C=C;this.tileset=tileset;this.on=false;this.share=0;this.kept=false;this.walks=0;this.served=0;this.unasked=0;
    this.render=C?.Cesium3DTilePass?.RENDER;
    const walk=tileset?.getTraversal,cache=tileset?._cache;
    this.usable=/^1\.143(?:\.0)?$/.test(C?.VERSION??'')&&this.render!==undefined&&typeof walk==='function'&&
      typeof C.CullingVolume==='function'&&typeof C.Cartesian4==='function'&&Array.isArray(tileset._selectedTiles)&&
      Array.isArray(tileset._requestedTiles)&&Array.isArray(tileset._requestedTilesInFlight)&&
      Number.isFinite(tileset._updatedVisibilityFrame)&&typeof cache?.unloadTiles==='function'&&Boolean(tileset._statistics);
    if(!this.usable)return;
    tileset.aerodtTurns=this;tileset.aerodtKept=0;
    this.last={frame:-1,margin:0,near:Infinity};this.eye=new Float64Array(9);this.before=new Float64Array(9);this.seen=false;
    this.volume=new C.CullingVolume(Array.from({length:6},()=>new C.Cartesian4()));
    const turns=this;
    const choose={selectTiles(set,frame){return turns.choose(turns.own,set,frame);}};
    // Asked once a pass, and the answer is used at once.
    tileset.getTraversal=function(options){
      turns.own=walk.call(this,options);turns.drawn=options?.isRender===true&&this._pass===turns.render;
      return choose;
    };
    // The memory's list of what was seen starts again with every picture. One without a walk has seen nothing, and
    // everything would be free to go.
    cache.unloadTiles=function(...args){
      return turns.kept?undefined:Object.getPrototypeOf(this).unloadTiles.apply(this,args);
    };
  }
  // Before a picture: how much of the work that can wait for a picture (tiles that have arrived, the fades of names and
  // of far houses) belongs into it. Two in turns: none beside the walk, all of it in the one without. A city that is
  // hidden is not walked at all, and nothing waits for it.
  get room(){return !this.on||this.unasked>1?1:this.kept?0:this.last.frame>=0?2:1;}
  // Once a picture: the main thread's time for the last one against the time between pictures.
  load(cpuMs,paceMs=1000/30){
    this.unasked++;
    if(!(cpuMs>=0)||!(paceMs>0))return;
    this.share+=(Math.min(2,cpuMs/paceMs)-this.share)*.08;
    this.on=this.share>(this.on?CITY_TURNS.until:CITY_TURNS.from);
  }
  choose(own,set,frame){
    this.kept=false;
    // A pick or a look ahead leaves another choice behind than the picture's.
    if(!this.drawn){this.last.frame=-1;return own.selectTiles(set,frame);}
    this.unasked=0;
    const {last}=this,moved=this.look(frame);
    if(this.on&&this.holds(set,frame)){this.keep(set,frame);return undefined;}
    const margin=moved*CITY_TURNS.ahead+CITY_TURNS.least,wide=this.on&&margin<=CITY_TURNS.most,edges=frame.cullingVolume;
    last.margin=wide?margin:0;last.edges=edges;
    if(wide)frame.cullingVolume=this.widened(edges,frame.camera,margin);
    try{own.selectTiles(set,frame);}finally{frame.cullingVolume=edges;}
    last.frame=wide?frame.frameNumber:-1;last.error=set.memoryAdjustedScreenSpaceError;last.root=set.root;
    last.lens=frame.camera.frustum?.sseDenominator;last.mode=frame.mode;last.camera=frame.camera;
    last.width=frame.context?.drawingBufferWidth;last.height=frame.context?.drawingBufferHeight;
    last.eye??=new Float64Array(9);last.eye.set(this.eye);
    if(this.on){let near=Infinity;for(const {_distanceToCamera:d} of set._selectedTiles)if(d<near)near=d;last.near=Math.max(CITY_TURNS.near,near);}
    this.walks++;
    return undefined;
  }
  // Where the view is, and by how much of an angle it has gone past its edges since the picture before.
  look(frame){
    const {positionWC:p,directionWC:d,upWC:u}=frame.camera,{eye,before}=this;
    before.set(eye);
    eye[0]=p.x;eye[1]=p.y;eye[2]=p.z;eye[3]=d.x;eye[4]=d.y;eye[5]=d.z;eye[6]=u.x;eye[7]=u.y;eye[8]=u.z;
    const first=!this.seen;this.seen=true;
    return first?Infinity:this.past(before,frame,this.last.near);
  }
  past(from,frame,near){
    const {eye}=this,x=eye[0]-from[0],y=eye[1]-from[1],z=eye[2]-from[2];
    const turned=Math.hypot(eye[3]-from[3],eye[4]-from[4],eye[5]-from[5])+.6*Math.hypot(eye[6]-from[6],eye[7]-from[7],eye[8]-from[8]);
    let out=0;
    const {planes}=frame.cullingVolume;
    for(let i=0;i<4;i++){const n=planes[i];out=Math.max(out,-(x*n.x+y*n.y+z*n.z));}
    return turned+out/(near<Infinity?near:CITY_TURNS.near);
  }
  holds(set,frame){
    const {last}=this;
    return last.frame>=0&&frame.frameNumber===last.frame+1&&frame.camera===last.camera&&frame.mode===last.mode&&
      set.root===last.root&&!set._modelMatrixChanged&&set.memoryAdjustedScreenSpaceError===last.error&&
      frame.camera.frustum?.sseDenominator===last.lens&&frame.context?.drawingBufferWidth===last.width&&
      frame.context?.drawingBufferHeight===last.height&&this.past(last.eye,frame,last.near)<=last.margin&&
      set._selectedTiles.every(READY);
  }
  keep(set,frame){
    const now=frame.frameNumber,{last}=this,stats=set._statistics,was=set._statisticsLast;
    this.kept=true;this.served++;set.aerodtKept++;
    // The pass was counted already: it is still the one the blocks were chosen in.
    set._updatedVisibilityFrame--;
    set._requestedTiles.length=0;set._selectedTilesToStyle.length=0;
    for(const tile of set._selectedTiles){tile._selectedFrame=now;tile._touchedFrame=now;}
    // Still wanted; Cesium calls back what a picture has not asked for.
    for(const tile of set._requestedTilesInFlight)if(tile._touchedFrame===last.frame)tile._touchedFrame=now;
    if(was){stats.visited=was.visited;stats.numberOfAttemptedRequests=was.numberOfAttemptedRequests;}
    last.frame=-1;
  }
  // The four sides of the picture, each turned outwards by `angle` round the eye. Near and far stay.
  widened({planes},camera,angle){
    const {volume}=this,d=camera.directionWC,p=camera.positionWC,lean=Math.tan(angle);
    for(let i=0;i<6;i++){
      const from=planes[i],to=volume.planes[i];
      if(!from){volume.planes.length=i;break;}
      if(i>3){to.x=from.x;to.y=from.y;to.z=from.z;to.w=from.w;continue;}
      const x=from.x+d.x*lean,y=from.y+d.y*lean,z=from.z+d.z*lean,size=Math.hypot(x,y,z);
      to.x=x/size;to.y=y/size;to.z=z/size;to.w=-(to.x*p.x+to.y*p.y+to.z*p.z);
    }
    return volume;
  }
}
