// The first seconds of an open map. All of it is loaded while a cover stands over it (globe.js stageOpening); then the
// cover dissolves over a finished picture, the camera comes to rest over the last few per cent of its way, the routes run
// out from the vertiports, the vertiports light up and their names follow. Nothing waits for any of it: the map can be
// used from its first visible frame on, and a hand on it ends the show softly.
export const SETTLE_MS=1600;
// How far back the camera begins, as a share of the way to what it looks at.
export const SETTLE_SHARE=.04;
// When each part of the network begins after the cover has started to go, and how long it takes (ms).
export const UNVEIL={routes:[0,900],ports:[250,900],names:[700,900]};
// Cut short by a hand: what is not there yet comes within this.
export const SOFT_END_MS=280;
// A frame the browser held up does not carry the show over what nobody saw.
const LONGEST_STEP_MS=50;

const share=x=>Math.max(0,Math.min(1,x));
const eased=x=>x*x*(3-2*x);
// Fast at first and ever slower: it comes to rest, it does not stop.
export const settled=x=>1-(1-share(x))**3;

export class MapOpening {
  constructor(C,viewer) {this.C=C;this.viewer=viewer;this.phase='idle';}
  // The camera is on its way: nobody's hand, and no reason to draw less.
  get settling() {return this.phase==='playing'&&this.rest!==null;}
  get staged() {return this.phase==='staged';}
  // A few per cent back from the view as it stands now: where the show begins, and what is loaded under the cover.
  back() {
    const {C}=this,{camera}=this.viewer,p=camera.positionWC,d=camera.directionWC;
    const height=camera.positionCartographic?.height??0,down=Math.max(.12,-(p.x*d.x+p.y*d.y+p.z*d.z)/Math.hypot(p.x,p.y,p.z));
    const back=Math.min(12*height,height/down)*SETTLE_SHARE;
    this.rest={position:C.Cartesian3.clone(p),direction:C.Cartesian3.clone(d),up:C.Cartesian3.clone(camera.upWC),back};
    this.cut=null;this.phase='back';
    this.stand(back);
  }
  // The picture the cover uncovers: from there, and without its network.
  stage() {
    if(this.phase!=='back')this.back();
    this.viewer.scene.aerodtUnveil={routes:0,ports:0,names:0};
    this.phase='staged';
    this.viewer.scene.requestRender?.();
  }
  play() {
    if(this.phase==='playing')return;
    if(this.phase!=='staged')return this.stop();
    this.phase='playing';this.at=0;this.last=undefined;
    this.viewer.scene.requestRender?.();
  }
  // One frame of it. Whoever else has moved the camera since the last one has taken it over.
  step(now) {
    if(this.phase!=='playing')return;
    const {scene,camera}=this.viewer;
    this.at+=Math.min(LONGEST_STEP_MS,Math.max(0,now-(this.last??now)));this.last=now;
    if(this.rest){
      if(!this.C.Cartesian3.equalsEpsilon(camera.positionWC,this.stood,1e-12,.01))this.letGo();
      else{
        this.stand(this.rest.back*(1-settled(this.at/SETTLE_MS)));
        if(this.at>=SETTLE_MS)this.rest=null;
      }
    }
    const shown=scene.aerodtUnveil;
    let whole=true;
    for(const [part,[from,long]] of Object.entries(UNVEIL)){
      const own=eased(share((this.at-from)/long));
      const hurried=this.cut?this.cut[part]+(1-this.cut[part])*eased(share((this.at-this.cut.at)/SOFT_END_MS)):0;
      shown[part]=Math.max(own,hurried);
      whole&&=shown[part]>=1;
    }
    if(whole)delete scene.aerodtUnveil;
    if(whole&&!this.rest)this.phase='idle';
    scene.requestRender?.();
  }
  // A press, a wheel or a key: the camera is theirs from where it is.
  letGo() {
    if(this.phase!=='playing')return;
    this.rest=null;
    const shown=this.viewer.scene.aerodtUnveil;
    if(shown&&!this.cut)this.cut={...shown,at:this.at};
  }
  // Another view altogether, or a map that is going away: everything is there at once.
  stop() {
    if(this.phase==='idle')return;
    this.phase='idle';this.rest=this.cut=null;
    delete this.viewer.scene.aerodtUnveil;
    this.viewer.scene.requestRender?.();
  }
  stand(back) {
    const {C}=this,{camera}=this.viewer,{position,direction,up}=this.rest;
    const to=C.Cartesian3.add(position,C.Cartesian3.multiplyByScalar(direction,-back,new C.Cartesian3()),new C.Cartesian3());
    camera.setView({destination:to,orientation:{direction,up}});
    this.stood=C.Cartesian3.clone(camera.positionWC);
  }
}
