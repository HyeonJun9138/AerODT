// Depth is sampled after rendering. The label itself is rendered as one overlay,
// never per-glyph depth-clipped; an obstruction hides the whole label.
// At city overview scale, terrain/building depth for a tiny aircraft changes
// between tiles and LODs. Keep those names stable and reserve depth checks for
// the close view where an obstruction has a useful visual meaning.
export const LABEL_DEPTH_OVERVIEW_ENTER_M=8000;
export const LABEL_DEPTH_OVERVIEW_EXIT_M=6000;
// While the camera follows an aircraft the whole view moves a little every
// frame and the depth behind a name changes slowly, yet each sweep is a depth
// readback that waits for the GPU (6-23 ms near a deck, 2026-11-23). So while
// following, a name already checked is checked again after FOLLOW_RECHECK_MS at
// the soonest, and once a sweep finds no name due the next one waits
// FOLLOW_SWEEP_MS with no task queued in between. While names are due, sweeps
// keep the ordinary pace: a sweep reads about one name near a deck, and at
// FOLLOW_SWEEP_MS a screen of ten names would take five seconds to come round
// (a name floating through a building that long). A name that has never been
// checked is not held back either: until every name has been checked once,
// sweeps keep the ordinary pace.
export const FOLLOW_SWEEP_MS=500,FOLLOW_RECHECK_MS=1000;
export class WholeLabelOcclusion {
 constructor(C,viewer,items,labels=()=>null){Object.assign(this,{C,viewer,items,labels});this.cursor=null;this.suspended=false;this.pending=null;this.clock=()=>performance.now();
  this.defer=(fn,delay=0)=>globalThis.setTimeout(fn,delay);this.deferred=null;this.deferGeneration=0;this.disposed=false;this.overview=false;
  this.following=false;this.added=0;this.settled=0;this.checked=new WeakSet();this.now=()=>performance.now();this.idle=false;}
 // Asked from the map's postRender, but the sweep itself runs in the next
 // task. A depth read waits for the GPU to finish what has been submitted,
 // and inside postRender that is the whole frame just drawn: measured on an
 // RTX 3080 at 9-13 ms per frame and up to 80 ms for one read, the single
 // largest cost of the map (data/workspace/performance, 2026-09-19). In the
 // next task the frame has been handed to the compositor, the wait overlaps
 // time the main thread would have spent idle before the next display
 // interval, and most of what it waits for has already happened. The scene
 // read is the same one: positions move in the render loop, and the depth
 // is of the frame just drawn. Operator motion is still answered at once,
 // by dropping partial evidence exactly as before.
 schedule({moving=false}={}){
  if(this.disposed||this.depthChecks===false)return;
  const isMoving=()=>Boolean(typeof moving==='function'?moving():moving);
  if(isMoving()){this.cancelSweep();this.update(undefined,{moving:true});return;}
  // A fence from the previous frame cannot certify the new depth buffer.
  if(this.fence)this.cancelSweep();
  if(this.deferred!=null)return;
  // Following, between sweeps: nothing is due unless a scan is unfinished or a new name waits.
  if(this.quiet()&&!this.pending&&this.now()-(this.lastSweep??-Infinity)<FOLLOW_SWEEP_MS)return;
  const {scene,camera}=this.viewer,gl=scene.context?._gl;
  const height=camera?.positionCartographic?.height;
  if(gl?.fenceSync&&gl.clientWaitSync&&gl.deleteSync&&scene.pickPositionSupported&&
     this.labels?.()?.show!==false&&!(height>=LABEL_DEPTH_OVERVIEW_ENTER_M)){
   if(!this.pending&&this.now()-(this.lastSweep??-Infinity)<100)return;
   const sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
   if(sync)this.fence={gl,sync};
  }
  const generation=++this.deferGeneration;let ran=false,polls=0;
  const sweep=()=>{
   ran=true;if(generation!==this.deferGeneration||this.disposed)return;
   const motion=isMoving();
   if(!motion&&this.fence){
    // Defer a busy GPU without a synchronous readback or a spin loop.
    const status=gl.clientWaitSync(this.fence.sync,0,0);
    if(status===gl.TIMEOUT_EXPIRED&&++polls<16){
     this.deferred=this.defer(sweep,3)??true;return;
    }
    if(status===gl.TIMEOUT_EXPIRED||status===gl.WAIT_FAILED){
     this.cancelSweep();scene.requestRender?.();return;
    }
   }
   this.cancelSweep();this.update(undefined,{moving:motion});
  };
  const token=this.defer(sweep);
  if(!ran)this.deferred=token??true;
 }
 cancelSweep(){
  this.deferGeneration++;this.deferred=null;
  if(this.fence){this.fence.gl.deleteSync(this.fence.sync);this.fence=null;}
 }
 dispose(){this.disposed=true;this.cancelSweep();this.pending=null;}
 // Told by the map whether its camera follows an aircraft (EntityScene.cameraFollowing).
 setCameraFollowing(value){this.following=Boolean(value);}
 // A depth read waits for the GPU to finish what has been submitted. On a phone's tile-based GPU that wait is a
 // large share of a frame, however little is drawn (an iPhone held 12 frames a second in multi flight at 340
 // draw commands as at 650, 2026-12-17), so a handheld page shows every name and never asks.
 setDepthChecks(enabled){
  const next=enabled!==false;if(next===(this.depthChecks!==false))return;
  this.depthChecks=next;if(!next){this.cancelSweep();this.release();}
 }
 // A name was put on an aircraft (EntityScene.updateLod): it waits for its first check.
 labelAdded(){this.added++;}
 // Following, no name waiting for its first check, and the last sweep found no name due.
 quiet(){return this.following&&this.added===this.settled&&this.idle;}
 // The quiet pace resumes once every name that can be checked has been checked once.
 settle(){
  for(const item of this.items.values()){
   const label=item.label;
   if(label&&label.text&&item.entity.kind==='uam'&&item.lod!=='hidden'&&item.labelRect&&!item.selected&&!this.checked.has(label))return;
  }
  this.settled=this.added;
 }
 // Give every name back and forget what was hidden. Used wherever this check
 // stops running, so nothing is left hidden by a test that is no longer made.
 release(){
  this.pending=null;
  for(const item of this.items.values()){
   item.labelBlockedCount=0;item.labelClearCount=0;
   if(item.labelOccluded){item.labelOccluded=false;if(item.label)item.label.show=Boolean(item.label.text);}
  }
 }
 update(now=this.now?.()??performance.now(),{moving=false}={}){
  const {C,viewer}=this,scene=viewer.scene;
  // The cockpit puts the whole nameplate collection away rather than each
  // name (cockpit_view.js hideNameplates), and this check only ever looked at
  // the individual labels. So it went on asking the depth buffer where names
  // were that nobody was drawing -- and each question is a readPixels that
  // waits for the pipeline to drain, in the one view that was already slowest.
  const collection=this.labels?.();
  if(collection&&collection.show===false){
   if(!this.suspended){this.suspended=true;this.release();}
   return;
  }
  this.suspended=false;
  const height=viewer.camera?.positionCartographic?.height;
  if(Number.isFinite(height)){
   if(height>=LABEL_DEPTH_OVERVIEW_ENTER_M || (this.overview&&height>LABEL_DEPTH_OVERVIEW_EXIT_M)){
    if(!this.overview){this.overview=true;this.release();}
    return;
   }
   this.overview=false;
  }
  if(!scene.pickPositionSupported||!scene.pickPosition||!C.SceneTransforms?.worldToWindowCoordinates||(C.SceneMode&&scene.mode===C.SceneMode.SCENE2D)){
   this.release();
   return;
  }
  // Reading depth synchronizes GPU and CPU. Do not add those stalls to zoom
  // or orbit frames. Preserve last visibility, but discard partial evidence
  // from the old view; normal following translation is not operator motion.
  if(moving){this.pending=null;this.lastSweep=-Infinity;return;}
  // A large overview otherwise probes a different pair of names every frame.
  // Pace new batches at 10 Hz; unfinished budget-limited work still resumes
  // next frame so a slow read does not multiply visibility latency by six.
  if(!this.pending&&now-(this.lastSweep??-Infinity)<(this.quiet()?FOLLOW_SWEEP_MS:100))return;
  if(!this.pending){this.lastSweep=now;if(this.following&&this.added!==this.settled)this.settle();}
  const started=this.clock();let checked=0,visited=0,reads=0,screened=0;
  this.cursor??=this.items.entries();
  // A depth read cannot be interrupted once submitted. Check the budget before
  // EACH read, and resume unfinished labels next frame instead of treating an
  // untested corner as clear. Six cheap reads or one slow read, not six stalls.
  while(checked<2&&reads<6&&this.clock()-started<2){
   let work=this.pending;
   if(work&&(this.items.get(work.key)!==work.item||work.item.label!==work.label))this.pending=work=null;
   if(!work){
    if(visited++>=this.items.size)break;
    let next=this.cursor.next();if(next.done){this.cursor=this.items.entries();next=this.cursor.next();if(next.done)break;}
    const [key,item]=next.value,label=item.label;
    if(!label||!label.text||item.entity.kind!=='uam'||item.lod==='hidden'||!item.labelRect||
      now-(item.occlusionAt??-Infinity)<(this.following&&this.checked.has(label)?FOLLOW_RECHECK_MS:150))continue;
    if(item.selected){
     item.labelBlockedCount=0;item.labelClearCount=0;item.labelOccluded=false;label.show=true;
     continue;
    }
    work=this.pending={key,item,label,index:0,clear:0,view:null};
   }
   const {item,label}=work;
   if(item.lod==='hidden'||!label.text||!item.labelRect){this.pending=null;continue;}
   checked++;
   // Off screen or behind the camera: looked at, with nothing to read.
   const screen=C.SceneTransforms.worldToWindowCoordinates(scene,item.position);if(!screen){this.pending=null;this.checked.add(label);continue;}
   const camera=viewer.camera,origin=camera.positionWC,direction=camera.directionWC;
   const depth=p=>(p.x-origin.x)*direction.x+(p.y-origin.y)*direction.y+(p.z-origin.z)*direction.z;
   const targetDepth=depth(item.position);if(targetDepth<=0){this.pending=null;this.checked.add(label);continue;}
   screened++;
   const {width,height}=item.labelRect,offset=label.pixelOffset??{x:0,y:0};
   let left=screen.x+offset.x-6,right=left+width+12,bottom=screen.y+offset.y+3,top=bottom-height-6;
   // Public Cesium bounds include glyph metrics, background padding and scale.
   if(C.Label?.getScreenSpaceBoundingBox&&label.computeScreenSpacePosition){
    const at=label.computeScreenSpacePosition(scene);
    const rect=at&&C.Label.getScreenSpaceBoundingBox(label,at);
    if(rect&&Number.isFinite(rect.x)&&rect.width>0){left=rect.x;right=rect.x+rect.width;top=rect.y;bottom=rect.y+rect.height;}
   }
   // Account for the model's own skin, not for nearby buildings. Its small
   // picture from afar stands in front of its place (far_aircraft.js).
   const margin=Math.max(.75,item.billboard?.show&&item.billboard.ahead||0,Math.min(6,(item.model?.ready?item.model.boundingSphere?.radius:1)??1));
   // Invalidate partial evidence after a large view jump or resize, not normal
   // flight/follow motion: that would keep a previously hidden aircraft hidden
   // forever when six samples span several frames. Like the existing 150 ms
   // cadence, a split scan is a temporally sampled visibility approximation.
   const view=[left,right,top,bottom,screen.x,screen.y,targetDepth,margin,
    origin.x,origin.y,origin.z,direction.x,direction.y,direction.z,
    viewer.canvas.clientWidth,viewer.canvas.clientHeight];
   const tolerance=[64,64,64,64,64,64,250,0,250,250,250,.05,.05,.05,0,0];
   if(!work.view||view.some((value,index)=>Math.abs(value-work.view[index])>tolerance[index])){
    work.clear=0;work.view=view;
   }
   const points=[[(left+right)/2,(top+bottom)/2],[left,top],[right,top],[left,bottom],[right,bottom],[screen.x,screen.y]];
   let blocked=false;
   while(work.index<points.length&&reads<6&&this.clock()-started<2){
    const [x,y]=points[work.index++];
    if(x<0||y<0||x>=viewer.canvas.clientWidth||y>=viewer.canvas.clientHeight){work.clear++;continue;}
    reads++;
    let hit;try{hit=scene.pickPosition(new C.Cartesian2(x,y));}catch{work.clear=0;continue;}
    if(hit&&Number.isFinite(hit.x)&&depth(hit)<targetDepth-margin){blocked=true;break;}
    work.clear++;
   }
   if(!blocked&&work.index<points.length)break;
   this.pending=null;item.occlusionAt=now;this.checked.add(label);
   if(blocked){
    item.labelBlockedCount=(item.labelBlockedCount??0)+1;item.labelClearCount=0;
    // An initially obstructed name must not float through a building. After
    // it has been seen clear, require a second obstruction observation so a
    // single unstable depth pixel cannot make a readable name blink away.
    if(!item.labelEverClear||item.labelBlockedCount>=2)item.labelOccluded=true;
   }
   else if(work.clear===points.length){
    item.labelEverClear=true;item.labelBlockedCount=0;item.labelClearCount=(item.labelClearCount??0)+1;
    if(item.labelClearCount>=2||!item.labelOccluded)item.labelOccluded=false;
   }
   else {item.labelBlockedCount=0;item.labelClearCount=0;}
   label.show=Boolean(label.text)&&!item.labelOccluded;
  }
  // No name on screen was due in a whole sweep: following, the next one can wait (quiet). A name that is
  // off screen or behind the camera is looked at on every sweep without a read, so it does not count.
  this.idle=screened===0&&!this.pending;
 }
}
