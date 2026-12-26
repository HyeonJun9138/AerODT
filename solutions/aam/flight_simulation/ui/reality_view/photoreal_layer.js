// 실사화: the operator's reconstruction repainted as a photograph by the photoreal student on the server
// (POST /api/v1/drone/urban/photoreal, platform/server/web_dashboard/photoreal_process.py). The picture painted
// is the one drawn from the aircraft's recognition messages alone (urban_flight.js operatorPicture): where each road
// user, building and the lake stand is that picture's, and the student only changes how they look. Two pictures are in
// hand at a time: while one is painted the next is taken and sent, and a photograph older than the one shown is
// dropped. A picture is taken in the shape of the place it fills, with as many pixels as the student's learned
// picture has (pictureSize). The pictures are encoded, sent and their photographs decoded by a worker of their own
// (photoreal_worker.js), off the page's thread.
import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';
const ENDPOINT='/api/v1/drone/urban/photoreal';
const IN_HAND=2;

// The [width, height] of the picture for a place of this shape (width over height). `student` is what the server
// says of its student (photorealStudent): the learned `size`, and the `sides` a picture may have. The picture has
// the place's shape and the learned picture's pixels, so a tall pane is painted as finely as a wide one; each side
// is a multiple of 16, within `sides` and no more than `most` (the framebuffer the picture is drawn in). A server
// that says no `sides` paints at the learned height only, in `widths`.
export function pictureSize(aspect,{size,widths=[256,1280],sides=null},most=[Infinity,Infinity]){
  const shape=Number.isFinite(aspect)&&aspect>0?aspect:size[0]/size[1];
  const side=(value,[least,greatest],limit)=>Math.max(least,Math.min(16*Math.floor(Math.min(greatest,limit)/16),16*Math.round(value/16)));
  if(!sides)return [side(size[1]*shape,widths,most[0]),size[1]];
  const height=Math.sqrt(size[0]*size[1]/shape);
  return [side(height*shape,sides,most[0]),side(height,sides,most[1])];
}

export async function photorealStudent(fetcher=(...request)=>globalThis.fetch(...request)){
  try{
    const response=await fetcher(ENDPOINT,{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(!response.ok)return null;
    const described=await response.json();
    return described.ready&&Array.isArray(described.size)?described:null;
  }catch{return null;}
}

// One picture (an ImageBitmap, closed here) to its photograph: scaled to width x height
// and encoded as a JPEG on the encoder canvas, sent, and the answer decoded. {busy: true} when the student was busy
// with another page's pictures past its wait.
export async function sendPicture(picture,{encoder,fetcher,width,height}){
  try{
    if(encoder.width!==width||encoder.height!==height){encoder.width=width;encoder.height=height;}
    const context=encoder.getContext('2d',{alpha:false});
    context.imageSmoothingQuality='medium';
    context.drawImage(picture,0,0,width,height);
  }finally{picture.close();}
  const body=await encoder.convertToBlob({type:'image/jpeg',quality:.86});
  const response=await fetcher(ENDPOINT,{method:'POST',headers:{'Content-Type':'image/jpeg'},body,
    signal:AbortSignal.timeout(10000)});
  if(response.status===429){await response.arrayBuffer();return {busy:true};}
  if(!response.ok)throw Error('HTTP '+response.status);
  return {painted:await createImageBitmap(await response.blob()),ms:Number(response.headers.get('X-Photoreal-Ms'))};
}

// Where a viewpoint (StreetScene viewpoint(): eye and point looked at, east, up and south of the launch point, the
// vertical field in degrees and the picture's shape) sees things: its axes as three.js's lookAt makes them.
const minus=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const length=Math.hypot(...v);return length>0?v.map(x=>x/length):v;};
function axes(view){
  const z=unit(minus(view.position,view.target));
  let x=cross([0,1,0],z);
  x=Math.hypot(...x)>1e-9?unit(x):[1,0,0];
  return {eye:view.position,x,y:cross(z,x),z,tan:Math.tan(view.fov_deg*Math.PI/360),aspect:view.aspect};
}
// The point of the ground (height 0) at (u, v) of the picture, 0 to 1 from the top left; null above the horizon.
function groundAt(seen,u,v){
  const across=(2*u-1)*seen.tan*seen.aspect,up=(1-2*v)*seen.tan;
  const way=[0,1,2].map(i=>-seen.z[i]+across*seen.x[i]+up*seen.y[i]);
  if(way[1]>-1e-6)return null;
  const s=-seen.eye[1]/way[1];
  return [seen.eye[0]+s*way[0],0,seen.eye[2]+s*way[2]];
}
function pictureAt(seen,point){
  const d=minus(point,seen.eye),depth=-dot(d,seen.z);
  if(depth<1e-3)return null;
  return [(dot(d,seen.x)/depth/(seen.tan*seen.aspect)+1)/2,(1-dot(d,seen.y)/depth/seen.tan)/2];
}
// How to move a photograph taken from `shown` so that the ground in it lies where it is seen from `current`: an
// affine map of the picture (canvas setTransform's a, b, c, d, e, f, in parts of the picture's width and height),
// fitted at three points of the ground. Buildings and what moved since are only near; the next photograph puts them
// right. Null when there is no ground to fit to or the views are too far apart for it.
export function groundWarp(shown,current){
  if(!shown||!current)return null;
  const from=axes(shown),to=axes(current),pairs=[];
  for(const [u,v] of [[.18,.88],[.82,.88],[.5,.5]]){
    const ground=groundAt(to,u,v),seen=ground&&pictureAt(from,ground);
    if(!seen)return null;
    pairs.push([seen,[u,v]]);
  }
  const [[p1,c1],[p2,c2],[p3,c3]]=pairs;
  const det=(p2[0]-p1[0])*(p3[1]-p1[1])-(p3[0]-p1[0])*(p2[1]-p1[1]);
  if(Math.abs(det)<1e-9)return null;
  const solve=k=>{
    const d1=c2[k]-c1[k],d2=c3[k]-c1[k];
    const m0=(d1*(p3[1]-p1[1])-d2*(p2[1]-p1[1]))/det,m1=(d2*(p2[0]-p1[0])-d1*(p3[0]-p1[0]))/det;
    return [m0,m1,c1[k]-m0*p1[0]-m1*p1[1]];
  };
  const [a,c,e]=solve(0),[b,d,f]=solve(1);
  if(Math.abs(a-1)>.35||Math.abs(d-1)>.35||Math.abs(b)>.35||Math.abs(c)>.35||Math.abs(e)>.3||Math.abs(f)>.3)return null;
  return [a,b,c,d,e,f];
}

function startWorker(){
  if(typeof Worker!=='function')return null;
  try{return new Worker(workspaceUrl(new URL('./photoreal_worker.js',import.meta.url)),{type:'module'});}
  catch{return null;}
}

export class PhotorealLayer{
  // take(width, height): the picture to paint, an ImageBitmap of that size, once there is one worth painting.
  // aspect(): the shape (width over height) of the place the photograph fills. place(canvas): puts the photograph's
  // canvas there. student: what the server says of its student (its learned size and the sizes it paints);
  // most: the largest [width, height] a picture can be taken at. onRate(hz, ms): how often a photograph comes back
  // and how long the student took. onShown(): the first photograph since it was turned on is on its canvas.
  // onError(message): it stopped. fetcher: sends the pictures from this thread instead of the worker (tests).
  // A picture may say the viewpoint it was drawn from (picture.view; else viewNow() when it is taken); warp(view)
  // then says how to move its photograph to where the map now looks (groundWarp), at every present(). A new
  // photograph comes in over the last one in `fadeMs` (0: at once, as with reduced motion). No more than `mostHz`
  // pictures are taken a second: each is the whole reconstruction drawn once more on the page's graphics card. When
  // the map itself is slow (the time between its pictures, as drawn() is called for each), fewer are taken: `mostHz`
  // while the map's pictures come `mostUntilMs` apart or closer, `leastHz` from `leastFromMs` apart: the photographs
  // give way to the map, not the map to them (2026-12-13, the stutter with the photoreal view on).
  constructor({doc,take,aspect,place,student,most=[Infinity,Infinity],onRate=()=>{},onShown=()=>{},onError=()=>{},fetcher=null,
    viewNow=null,warp=null,fadeMs=0,mostHz=Infinity,leastHz=mostHz,mostUntilMs=25,leastFromMs=50}){
    Object.assign(this,{take,aspect,student,most,onRate,onShown,onError,viewNow,warp,fadeMs,mostHz,leastHz,mostUntilMs,leastFromMs});
    this.lastTake=-Infinity;this.lastPresent=null;this.frameMs=null;
    this.views=new Map();this.photo=null;this.photoView=null;this.previous=null;this.previousView=null;this.photoAt=0;
    const canvas=this.canvas=doc.createElement('canvas');
    canvas.className='photoreal-layer';[canvas.width,canvas.height]=student.size;canvas.hidden=true;
    canvas.setAttribute('aria-hidden','true');
    place(canvas);
    this.context=canvas.getContext('2d',{alpha:false});
    this.fetcher=fetcher??((...request)=>globalThis.fetch(...request));
    this.worker=fetcher?null:startWorker();
    this.pending=new Map();this.encoders=[];
    if(this.worker){
      this.worker.onmessage=({data})=>this.answer(data.sequence,data);
      this.worker.onerror=event=>{
        event.preventDefault?.();
        // A worker that cannot run leaves the pictures to this thread.
        this.worker?.terminate();this.worker=null;
        for(const sequence of [...this.pending.keys()])this.answer(sequence,{error:event.message||'Photoreal worker failed'});
      };
    }
    this.on=false;this.epoch=0;this.sequence=0;this.shown=0;this.arrivals=[];
  }
  answer(sequence,data){
    const done=this.pending.get(sequence);
    this.pending.delete(sequence);
    done?.(data);
  }
  set(on){
    if(on===this.on)return;
    this.on=on;this.epoch++;
    if(!on){this.canvas.hidden=true;this.arrivals=[];this.letGo();return;}
    // Photographs of pictures taken before this are older than any taken from now on.
    this.shown=this.sequence;
    void this.loop(this.epoch);
  }
  stop(error){
    this.set(false);
    this.onError(String(error?.message??error));
  }
  async loop(epoch){
    const live=()=>this.on&&epoch===this.epoch,inHand=new Set();
    while(live()){
      if(inHand.size>=IN_HAND){await Promise.race(inHand);continue;}
      const wait=this.lastTake+1000/this.rateNow()-performance.now();
      if(wait>0){await new Promise(resolve=>setTimeout(resolve,wait));continue;}
      this.lastTake=performance.now();
      let picture;
      const [width,height]=pictureSize(this.aspect(),this.student,this.most);
      try{
        picture=await this.take(width,height);
      }catch(error){
        if(live())this.stop(error);
        break;
      }
      if(!live()){picture.close();break;}
      const sequence=++this.sequence;
      this.views.set(sequence,picture.view??this.viewNow?.()??null);
      // The picture is encoded and sent while the next one is taken.
      const job=this.send(picture,width,height,sequence,live).finally(()=>{inHand.delete(job);this.views.delete(sequence);});
      inHand.add(job);
    }
  }
  paint(picture,width,height,sequence){
    if(!this.worker){
      const encoder=this.encoders.pop()??new OffscreenCanvas(width,height);
      return sendPicture(picture,{encoder,fetcher:this.fetcher,width,height}).finally(()=>this.encoders.push(encoder));
    }
    return new Promise((resolve,reject)=>{
      this.pending.set(sequence,data=>data.error?reject(Error(data.error)):resolve(data));
      try{this.worker.postMessage({sequence,picture,width,height},[picture]);}
      catch(error){picture.close();this.pending.delete(sequence);reject(error);}
    });
  }
  async send(picture,width,height,sequence,live){
    try{
      const answer=await this.paint(picture,width,height,sequence);
      // The student was busy with another page's pictures past its wait: the next picture is sent instead.
      if(answer.busy)return;
      const {painted}=answer;
      if(!live()||sequence<this.shown){painted.close();return;}
      this.shown=sequence;
      if(this.canvas.width!==painted.width||this.canvas.height!==painted.height){
        this.canvas.width=painted.width;this.canvas.height=painted.height;
      }
      // The last photograph stays under the new one while it comes in.
      this.previous?.close?.();this.previous=this.canvas.hidden?null:this.photo;this.previousView=this.photoView;
      if(!this.previous)this.photo?.close?.();
      this.photo=painted;this.photoView=this.views.get(sequence)??null;this.photoAt=performance.now();
      this.present();
      if(this.canvas.hidden){this.canvas.hidden=false;this.onShown();}
      const now=performance.now();
      this.arrivals.push(now);
      while(this.arrivals.length>2&&this.arrivals[0]<now-2000)this.arrivals.shift();
      // A rate is said once a few photographs have come over half a second: two can come back together.
      if(this.arrivals.length>2&&now-this.arrivals[0]>=500)
        this.onRate(1000*(this.arrivals.length-1)/(now-this.arrivals[0]),answer.ms);
    }catch(error){
      if(live())this.stop(error);
    }
  }
  // How many pictures to take a second now: `mostHz` while the map's pictures come `mostUntilMs` apart or closer,
  // `leastHz` from `leastFromMs`, in between in proportion.
  rateNow(){
    const ms=this.frameMs,from=this.mostUntilMs,span=Math.max(1,this.leastFromMs-from);
    if(!(this.leastHz<this.mostHz)||!(ms>from))return this.mostHz;
    return Math.max(this.leastHz,this.mostHz-(this.mostHz-this.leastHz)*Math.min(1,(ms-from)/span));
  }
  // The map has drawn a picture: the time between its pictures is kept, smoothed (a pause of over 200 ms is the page
  // standing still, not drawing slowly), and the photograph is moved to where the map now looks.
  drawn(now=performance.now()){
    const gap=this.lastPresent===null?null:now-this.lastPresent;
    this.lastPresent=now;
    if(gap!==null&&gap>0&&gap<=200)this.frameMs=this.frameMs===null?gap:this.frameMs*.9+gap*.1;
    this.present(now);
  }
  // The last photograph, moved to where the map now looks: the map's viewpoint goes on moving between photographs
  // (it follows the aircraft, it is dragged), and the photograph goes with it instead of standing still until the
  // next one. Under it the photograph as it came, for the edge the move uncovers.
  present(now=performance.now()){
    const photo=this.photo,context=this.context;
    if(!photo||!this.on)return;
    const {width,height}=this.canvas;
    const fade=this.previous&&this.fadeMs>0?Math.min(1,Math.max(0,(now-this.photoAt)/this.fadeMs)):1;
    const layers=fade<1?[[this.previous,this.previousView,1],[photo,this.photoView,fade]]:[[photo,this.photoView,1]];
    context.setTransform?.(1,0,0,1,0,0);
    context.globalAlpha=1;
    context.drawImage(layers[0][0],0,0,width,height);
    for(const [picture,view,alpha] of layers){
      const m=context.setTransform?this.warp?.(view):null;
      if(!m&&alpha>=1&&layers.length===1)break;
      context.globalAlpha=alpha;
      if(m)context.setTransform(m[0],m[1]*height/width,m[2]*width/height,m[3],m[4]*width,m[5]*height);
      else context.setTransform?.(1,0,0,1,0,0);
      context.drawImage(picture,0,0,width,height);
    }
    context.globalAlpha=1;context.setTransform?.(1,0,0,1,0,0);
    if(fade<1){
      // Coming in: drawn again at the next frame, whether or not the map draws then.
      if(!this.fading&&globalThis.requestAnimationFrame){
        this.fading=true;
        globalThis.requestAnimationFrame(()=>{this.fading=false;this.present();});
      }
    }else if(this.previous){this.previous.close?.();this.previous=null;}
  }
  letGo(){
    this.photo?.close?.();this.photo=null;this.previous?.close?.();this.previous=null;
  }
  dispose(){
    this.letGo();
    this.on=false;this.epoch++;
    this.worker?.terminate();this.worker=null;
    for(const sequence of [...this.pending.keys()])this.answer(sequence,{error:'Photoreal closed'});
    this.canvas.remove();
  }
}
