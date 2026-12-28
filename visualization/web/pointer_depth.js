// The depth under a pointer that rests on the map, fetched before it is asked for.
//
// A drag takes hold of what lies under the pointer, and the engine reads the depth buffer for that in the first frame
// of the drag. The read waits until the graphics card has drawn everything it was given, and built-in graphics is two
// or three pictures behind: 42 to 196 ms at the start of every drag, just when the hand begins to move (measured
// 2026-12-29). So while the pointer rests on a view that is still, that one pixel is fetched without waiting (a pixel
// pack buffer and a fence), and the engine's question is answered with it as long as nothing has changed: the same
// pixel, a picture of the same size, the same view, and no more than FRESH_MS of pictures drawn since (an aircraft may
// have passed under the pointer meanwhile). Anything else is read as it always was.
//
// A depth is packed between the near and the far plane of its picture, and the engine sets those anew in every picture
// from what is in it. It unpacks the answer with the planes of the last one, so a depth of an earlier picture is packed
// again for those: a far tile exchanged for finer ones would otherwise bring ground at 1,000 m to 875 m.
//
// The same view is one that has turned by less than about three pixels, or moved by as little as that at the distance
// of the ground. After a turn the picture glides to its stop for a second (camera_glide.js) and is that still halfway
// through it, when the hand already reaches for the next turn. The engine's own reading is no closer: it is of the
// picture last drawn, for a camera that has gone on.
//
// The engine's own parts used here (Cesium 1.143): scene.defaultView.pickDepths, one for each frustum, each with the
// `framebuffer` its depth was copied to and the `getDepth(context,x,y)` that reads it, defaultView.frustumCommandsList
// with the planes, scene.opaqueFrustumNearOffset, frameState.useLogDepth, and context.readPixelsToPBO.
const FRESH_MS=600,AGAIN_MS=100,LOST_MS=2000,STILL=.003;
const pose=camera=>{
  const p=camera.positionWC,d=camera.directionWC,u=camera.upWC;
  return {place:[p.x,p.y,p.z],turn:[d.x,d.y,d.z,u.x,u.y,u.z,camera.frustum?.fov??0],height:camera.positionCartographic?.height??0};
};
const near=(a,b,limit)=>a.every((value,i)=>Math.abs(value-b[i])<=limit);
const same=(a,b)=>near(a.turn,b.turn,STILL)&&near(a.place,b.place,STILL*Math.max(10,a.height));
// Depth as the engine packs it into the four bytes of a pixel (PickDepth.getDepth).
const unpacked=([r,g,b,a])=>r/255+g/255*(1/255)+b/255*(1/65025)+a/255*(1/16581375);
// The planes a frustum of the picture drawn last was packed with (Picking.pickPositionWorldCoordinates).
const planes=(scene,index)=>{
  const {near,far}=scene.defaultView.frustumCommandsList[index];
  return {near:near*(index?scene.opaqueFrustumNearOffset??1:1),far};
};
// A depth between the planes `from`, as it would be between the planes `to`: log2(distance-near+1)/log2(far-near+1).
// 0 and 1 stand for nothing drawn there. Undefined where it cannot be told, or lies outside.
function repacked(depth,from,to,logarithmic) {
  if(!(depth>0&&depth<1)||from.near===to.near&&from.far===to.far)return depth;
  if(!logarithmic)return undefined;
  const distance=2**(depth*Math.log2(from.far-from.near+1))-1+from.near;
  return distance>to.near&&distance<to.far?Math.log2(distance-to.near+1)/Math.log2(to.far-to.near+1):undefined;
}
export class PointerDepth {
  constructor(scene,{now=()=>performance.now()}={}) {
    this.scene=scene;this.now=now;this.pose=null;this.reading=null;this.known=null;this.sources=new Set();
    this.drawn=-Infinity; // when the last picture was drawn
  }
  // Where a frame begins, before the engine reads the mouse: takes a reading the card has finished.
  arrive() {
    const reading=this.reading;if(!reading)return;
    const {gl,sync,parts,asked}=reading;
    // The view has gone on, so nobody will ask for it: taking it out could wait for the card in a picture that moves.
    if(!same(asked.pose,pose(this.scene.camera))){this.drop();return;}
    const done=gl.getSyncParameter(sync,gl.SYNC_STATUS)===gl.SIGNALED;
    if(!done&&this.now()-asked.at<LOST_MS)return;
    if(done){
      const depths=new Map(),pixel=new Uint8Array(4);
      for(const {source,buffer,...part} of parts){buffer.getBufferData(pixel);depths.set(source,{...part,depth:unpacked(pixel)});}
      this.known={...asked,depths};
    }
    this.drop();
  }
  // After a frame is drawn, with the pointer's place in the page, undefined where it is not on the map.
  ask(clientX,clientY) {
    const {scene}=this,view=scene.defaultView,context=scene.context,gl=context?._gl,before=this.pose,at=this.now();
    this.pose=pose(scene.camera);this.drawn=at;
    if(!before||!same(before,this.pose)||this.reading||!Number.isFinite(clientX)||!Number.isFinite(clientY)||
      !scene.useDepthPicking||!scene.pickPositionSupported||!view?.pickDepths||typeof context.readPixelsToPBO!=='function')return;
    const {known}=this,{canvas,drawingBufferWidth:width,drawingBufferHeight:height}=scene;
    if(known&&known.clientX===clientX&&known.clientY===clientY&&known.width===width&&known.height===height&&
      at-known.at<AGAIN_MS&&same(known.pose,this.pose))return;
    // The pixel the engine will ask for (SceneTransforms.transformWindowToDrawingBuffer).
    const box=canvas.getBoundingClientRect();
    const x=(clientX-box.left)*width/canvas.clientWidth,y=height-(clientY-box.top)*height/canvas.clientHeight;
    if(!(x>=0&&y>=0&&x<width&&y<height))return;
    const parts=[],count=view.frustumCommandsList?.length??0,logarithmic=scene.frameState?.useLogDepth===true;
    for(let index=0;index<count;index++){
      const source=view.pickDepths[index];if(!source?.framebuffer)continue;
      this.stand(source);
      parts.push({source,index,planes:planes(scene,index),buffer:context.readPixelsToPBO({x,y,width:1,height:1,framebuffer:source.framebuffer})});
    }
    if(parts.length)this.reading={gl,sync:gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0),parts,
      asked:{at,x,y,width,height,clientX,clientY,count,logarithmic,pose:this.pose}};
  }
  // Puts itself before the engine's own reading of this depth.
  stand(source) {
    if(this.sources.has(source))return;
    const known=this,read=source.getDepth;this.sources.add(source);
    source.getDepth=function(context,x,y){return known.depth(source,x,y)??read.call(this,context,x,y);};
  }
  depth(source,x,y) {
    const {known,scene}=this;
    if(!known||Math.abs(x-known.x)>1||Math.abs(y-known.y)>1||known.width!==scene.drawingBufferWidth||known.height!==scene.drawingBufferHeight||
      this.drawn-known.at>FRESH_MS||scene.defaultView.frustumCommandsList.length!==known.count||
      (scene.frameState?.useLogDepth===true)!==known.logarithmic||!same(known.pose,pose(scene.camera)))return undefined;
    const part=known.depths.get(source);
    return part&&repacked(part.depth,part.planes,planes(scene,part.index),known.logarithmic);
  }
  drop() {
    if(!this.reading)return;
    const {gl,sync,parts}=this.reading;this.reading=null;
    gl.deleteSync(sync);for(const {buffer} of parts)buffer.destroy();
  }
  destroy() {
    this.drop();this.known=null;
    for(const source of this.sources)delete source.getDepth;
    this.sources.clear();
  }
}
