// How a mode's loading screen is entered from its card on home, and how long it then stays.
//
// The card's mark and the loading screen's mark are one drawing. The page around the card
// fades while the mark stays where it is; the loading screen then opens with its own mark
// drawn exactly over it, wings in place, and that mark travels to its place on the screen.
// From there the screen stays up for one whole loop of the mark, so that a map which was
// already prepared still shows it, and the loop ends with the mark whole again.
// A browser that asks for reduced motion gets none of this: the screen opens at once and
// closes as soon as the map is ready.

const FADE_MS=160;
const TRAVEL_MS=560;
// The words and the bar lie on the mark's way: they come in once it has all but passed.
const WORDS_AFTER_MS=440;
// The same curve the picker and the studios morph with.
const TRAVEL_EASING='cubic-bezier(.41,.06,.32,1)';
// One loop of the mark, when the page does not say (operations-mark-flight, workspace_tools.css).
export const MARK_LOOP_MS=2000;
// The part of that loop after which every wing rests in its place, and stays there
// for longer than the mark takes to travel.
const WINGS_IN_PLACE=.38;
// The mark's own drawing square (shell/branding/*.svg), which is all a card shows of it.
const MARK_CANVAS=48;

// Where that square falls on screen. The loading mark is drawn in a wider view than the
// card's, with room around it for the wings to fly in and out.
function canvasBox(mark){
  const matrix=mark?.getScreenCTM?.();
  if(!matrix||!(matrix.a>0)||!(matrix.d>0))return null;
  return {left:matrix.e,top:matrix.f,width:matrix.a*MARK_CANVAS,height:matrix.d*MARK_CANVAS};
}

export class ModeLoadingEntry{
  constructor({document=globalThis.document,window=document?.defaultView,directory,loading,mark='.operations-loading-mark',
    now=()=>globalThis.performance.now(),setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    Object.assign(this,{document,window,directory,loading,mark,now,setTimer,clearTimer});
    this.pending=null;this.heldUntil=0;this.release=null;this.holdTimer=null;
  }
  get moves(){return !(this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false);}
  card(item){
    return Array.from(this.directory?.querySelectorAll?.('[data-mode]')??[]).find(card=>card.dataset.mode===item?.id);
  }
  // `open` closes home and opens the mode, which shows its loading screen before it returns.
  enterFrom(item,open){
    if(this.pending)return;
    this.heldUntil=0;
    const drawn=this.card(item)?.querySelector?.('.studio-brand__mark');
    const from=drawn?.getBoundingClientRect?.();
    if(!this.moves||!(from?.width>0)||!drawn.animate){open();return;}
    // The mark stands still, in a copy outside what fades.
    const stand=drawn.cloneNode(false);
    stand.setAttribute('data-carried-mark','');stand.setAttribute('aria-hidden','true');
    Object.assign(stand.style,{position:'fixed',left:`${from.left}px`,top:`${from.top}px`,
      width:`${from.width}px`,height:`${from.height}px`,margin:'0',pointerEvents:'none'});
    const around=Array.from(this.directory.children);
    this.directory.append(stand);
    const fades=around.map(element=>{
      // Nothing else can be chosen in the moment before the screen changes.
      element.inert=true;
      return element.animate([{opacity:0}],{duration:FADE_MS,easing:'ease-out',fill:'forwards'});
    });
    const pending=this.pending={timer:null,restore:()=>{
      for(const fade of fades)fade.cancel();
      for(const element of around)element.inert=false;
      stand.remove();
    }};
    pending.timer=this.setTimer(()=>{
      this.pending=null;
      // Home is closed by now, so putting it back as it was is not seen.
      try{open();}finally{pending.restore();}
      // A choice that was overtaken, or a mode that asked something first, opens no loading screen.
      if(this.loading.open)this.arrive(from);
    },FADE_MS);
  }
  arrive(from){
    const mark=this.loading.querySelector?.(this.mark);
    if(!mark?.animate){return;}
    const to=canvasBox(mark),box=mark.getBoundingClientRect?.();
    if(to&&box){
      // The mark turns about its own middle; the square within it has to land on the card's.
      const scale=from.width/to.width;
      const middleX=box.left+box.width/2,middleY=box.top+box.height/2;
      const dx=from.left+from.width/2-middleX-scale*(to.left+to.width/2-middleX);
      const dy=from.top+from.height/2-middleY-scale*(to.top+to.height/2-middleY);
      mark.animate([{transform:`translate(${dx}px,${dy}px) scale(${scale})`},{transform:'none'}],
        {duration:TRAVEL_MS,easing:TRAVEL_EASING,fill:'backwards'});
      for(const other of Array.from(this.loading.children))if(other!==mark&&other.animate)
        other.animate([{opacity:0},{opacity:1}],{duration:300,delay:WORDS_AFTER_MS,easing:'ease-out',fill:'backwards'});
    }
    this.heldUntil=this.now()+this.restWings(mark);
  }
  // The wings begin in their places, as the card showed them, rather than flying in.
  // Answers how long one loop of them is.
  restWings(mark){
    let loop=0;
    for(const animation of this.loading.getAnimations?.({subtree:true})??[]){
      const target=animation.effect?.target;
      if(!target||target===mark||!mark.contains?.(target))continue;
      const duration=Number(animation.effect.getComputedTiming?.().duration);
      if(!(duration>0))continue;
      animation.currentTime=WINGS_IN_PLACE*duration;loop=Math.max(loop,duration);
    }
    return loop||MARK_LOOP_MS;
  }
  // Resolves when the loading screen may close: at once, unless it was entered from a card.
  held(){
    const left=this.heldUntil-this.now();this.heldUntil=0;
    if(!(left>0))return Promise.resolve();
    return new Promise(resolve=>{
      this.release=()=>{this.release=null;this.holdTimer=null;resolve();};
      this.holdTimer=this.setTimer(this.release,left);
    });
  }
  destroy(){
    if(this.pending){this.clearTimer(this.pending.timer);this.pending.restore();this.pending=null;}
    if(this.release){this.clearTimer(this.holdTimer);this.release();}
    this.heldUntil=0;
  }
}
