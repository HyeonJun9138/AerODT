// Adaptive terrain detail: uniform quality over peak sharpness.
//
// Cesium draws every tile at whatever level has finished loading, so a view
// whose tiles arrive slower than the camera reveals them is a patchwork of
// sharp and blurred blocks that keeps changing. A high oblique view over an
// aircraft needs hundreds of tiles across many levels; a moving camera renews
// that demand every second. When the load queue stays long, the allowed
// screen-space error rises half a step, which turns the whole view one notch
// coarser at once, uniformly, and lets the queue drain; once it has stayed
// drained for a while, detail returns half a step at a time. High views also
// start from a coarser floor: at that distance a finer level cannot be told
// apart on screen and would only multiply the tiles. Display only.
//
// A view at rest gets all of its detail back at once, eased over a second: half steps two seconds apart left a place
// somebody had stopped to look at coarser than its line allowed for 4 to 16 s. The way back asks for many tiles, and
// their queue is not taken for another backlog: the coarse ground is there, the fine tiles fill in, and until the view
// moves on it is not coarsened again. So a view at rest never swings between sharp and coarse.
export class TerrainDetail {
  constructor({base=2,maximum=6,step=.5,backlog=80,drained=12,raiseAfterMs=600,lowerAfterMs=2000,
    quietMs=300,returnMs=700,lateReturnMs=2500}={}) {
    Object.assign(this,{base,maximum,step,backlog,drained,raiseAfterMs,lowerAfterMs,quietMs,returnMs,lateReturnMs});
    this.reset();
  }
  // 2 up to 3 km above the ground, one level coarser by 10 km.
  static floor(height,base=2) {
    return base+Math.max(0,Math.min(1,(height-3000)/7000));
  }
  reset() {
    this.error=this.base;this.congestedSince=null;this.idleSince=null;this.lastNavigation=null;
    this.returning=null;    // {from,since,overMs}: the way back of a view at rest, kept until the view moves
    this.flown=this.landed=false;
    return this.error;
  }
  // Keep the coarse parents through a pause between wheel events, then spread
  // the next levels of ground imagery across a second instead of one frame.
  navigationWeight(moving,now) {
    if(moving&&!this.landed)this.lastNavigation=now;
    if(this.lastNavigation==null)return 0;
    const progress=Math.min(1,Math.max(0,(now-this.lastNavigation-150)/1000));
    return 1-progress*progress*(3-2*progress);
  }
  // Under the still of a cut nobody has seen the view move: it is given the detail of a view at rest at once.
  stand() {this.lastNavigation=null;this.flown=this.landed=false;}
  // Every picture. Where a flight has landed no further turn of a wheel is waited for, and what counts as movement for
  // another 0.3 s is the flight itself. So that second begins with the landing and not 0.45 s after it: the ground
  // round the middle had its finest photos 0.7 s after the landing (mean of four vertiports) instead of 1.05 (of four
  // others). `still`: the view stands where it was a picture ago; once it does not, a hand has it back and the pause
  // counts again.
  flight(flying,still,now) {
    if(flying){this.flown=true;this.landed=false;}
    else if(this.flown){this.flown=false;this.landed=true;this.lastNavigation=now-150;}
    else if(!still)this.landed=false;
  }
  // pending: tiles still to load for the current view; height: view altitude; resting: the eye stands still over the
  // ground; onTime: pictures come when they are due (where they are late already, the way back takes longer).
  observe(pending,height,now,{resting=false,onTime=false}={}) {
    const floor=TerrainDetail.floor(height,this.base);
    if(!resting)this.returning=null;
    if(this.returning){
      const {from,since,overMs}=this.returning,t=Math.min(1,(now-since)/overMs);
      return this.error=Math.max(floor,Math.min(this.error,floor+(from-floor)*(1-t*t*(3-2*t))));
    }
    if(pending>this.backlog){
      this.idleSince=null;this.congestedSince ??= now;
      if(now-this.congestedSince>=this.raiseAfterMs && this.error<this.maximum){
        this.error=Math.min(this.maximum,this.error+this.step);this.congestedSince=now;
      }
    } else if(pending<this.drained){
      this.congestedSince=null;this.idleSince ??= now;
      if(this.error>floor && now-this.idleSince>=(resting?this.quietMs:this.lowerAfterMs)){
        if(resting)this.returning={from:this.error,since:now,overMs:onTime?this.returnMs:this.lateReturnMs};
        else this.error=Math.max(floor,this.error-this.step);
        this.idleSince=now;
      }
    } else {this.congestedSince=null;this.idleSince=null;}
    if(this.error<floor)this.error=floor;
    return this.error;
  }
  get value() {return this.error;}
}

// What a view that moves keeps of its ground.
//
// A hand that sweeps over the city must not ask for hundreds of fine pieces it has left behind a moment later. So a view
// that moves asks for coarser ground (detail_grades.js `turning`, and more haze over the horizon). Applied to what was
// there already, the first touch gave every mountain on the horizon another outline and other rocks, and the second
// after the hand let go gave its own back (2026-12-31). Now only what would have to be fetched waits: a piece goes on
// being drawn as its four finer ones where it was so a picture ago, or where all four are loaded.
//
// Fine ground costs the main thread: 364 pieces instead of 138 low over the city are 3 to 5 ms. Where pictures come late
// while the view moves, the near ground gives up first and the horizon after it. Both are tried again once the view rests,
// later every time, and soon again after they have held for `provenMs` of movement.
//
// Pictures that come late because a place is arriving say nothing about the ground (`arriving`, and `settleMs` after it).
// Counted as well, the first jump to another place gave the ground up for minutes, on a computer with time to spare.
export const KEPT_GROUND=Object.freeze({farM:4000,lateMs:800,againMs:8000,patienceMs:480000,provenMs:15000,settleMs:2000});
const LOADED=2,REFINED=3;   // Cesium's QuadtreeTileLoadState.DONE and TileSelectionResult.REFINED
export class KeptGround {
  constructor(scene) {
    const surface=scene.globe?._surface,provider=surface?.tileProvider,may=provider?.canRefine;
    Object.assign(this,{scene,surface,provider,level:2,lateMs:0,heldMs:0,waitMs:KEPT_GROUND.againMs,since:0,at:null,arrivedAt:null,
      active:false,error:0,haze:0});
    // An engine that chooses its tiles another way keeps the plain rule: everything coarser while the view moves.
    this.usable=typeof may==='function'&&typeof provider.getLevelMaximumGeometricError==='function';
    if(this.usable)provider.canRefine=tile=>may.call(provider,tile)&&(!this.active||this.fine(tile));
  }
  // Every picture, before the ground is chosen. `error`: what a view that moves asks for, in pixels; `rest`: what one at
  // rest does; `haze`: how much more the horizon counts as hidden; `late`: pictures come late; `arriving`: a place is being
  // loaded. Gives whether the ground is to be asked for as at rest.
  update(now,{error=0,rest=2,haze=0,moving=false,late=false,arriving=false}={}) {
    const passed=Math.min(100,Math.max(0,now-(this.at??now)));this.at=now;
    if(arriving)this.arrivedAt=now;
    const excused=late&&this.arrivedAt!==null&&now-this.arrivedAt<KEPT_GROUND.settleMs;
    if(!moving){
      this.lateMs=0;
      if(this.level<2&&now-this.since>=this.waitMs){this.level=2;this.waitMs=Math.min(KEPT_GROUND.patienceMs,this.waitMs*2);}
    }else if(late){if(!excused)this.lateMs+=passed;}
    else {
      this.lateMs=Math.max(0,this.lateMs-passed);
      if(this.level===2&&(this.heldMs+=passed)>=KEPT_GROUND.provenMs)this.waitMs=KEPT_GROUND.againMs;
    }
    if(this.level&&this.lateMs>=KEPT_GROUND.lateMs){this.level--;this.lateMs=this.heldMs=0;this.since=now;}
    this.error=error;this.haze=haze;
    return this.active=this.usable&&this.level>0&&error>rest;
  }
  // Whether this piece, too coarse for a view at rest, is drawn as its four finer ones.
  fine(tile) {
    const {scene,surface,provider}=this,{frustum}=scene.camera,{fog}=scene,far=tile._distance;
    let error=provider.getLevelMaximumGeometricError(tile.level)*scene.drawingBufferHeight/(far*frustum.sseDenominator);
    if(fog?.enabled)error-=(1-Math.exp(-((far*fog.density)**2)))*(fog.screenSpaceErrorFactor+this.haze);
    if(!(error/(scene.pixelRatio||1)<this.error))return true;    // a view that moves asks for them as well
    if(this.level<2&&far<KEPT_GROUND.farM)return false;
    if(tile._lastSelectionResultFrame===surface._lastSelectionFrameNumber&&(tile._lastSelectionResult&3)===REFINED)return true;
    for(const part of [tile._southwestChild,tile._southeastChild,tile._northwestChild,tile._northeastChild])if(part?.state!==LOADED)return false;
    return true;
  }
}
