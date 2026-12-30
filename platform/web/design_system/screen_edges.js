// The strip an iPhone Duo keeps beside a page for its clock and battery.
//
// Opened from its home-screen icon the app gets a window that is about 84 px narrower than the screen, and the strip shows the
// page's ground and nothing else. `viewport-fit=cover` gives the page that strip as well. It is asked for only where the strip
// stands at the right: a page that began under a clock at its top or left would have to move everything it places.
//
// The page itself stays as wide as before: the body keeps clear of the strip (base.css, `data-edge`), so no control, panel or
// window can come to lie under the clock. Only the pictures reach on to the edge of the screen: the maps and the scenes.
//
// A phone that does not give the strip leaves everything as it is, and the strip has the colour of the frame. Every other
// device never gets past the first question.
const EDGE='--adt-edge-right';
// The clock's strip, and nothing thinner (a rounded corner) or wider (a second window beside this one).
const LEAST=24,MOST=160;
// How long a phone may take to lay the page out again after it was asked, in milliseconds.
const ASKED=[0,60,200,500,1200];

// Nearly square and small: a folding phone, open, or its outer screen. A tablet is larger, any other phone is longer.
export function folds(width,height){
  const short=Math.min(width,height),long=Math.max(width,height);
  return short>0&&short<700&&long/short<1.6;
}
// What to do with the insets a covering page reads: `right`, the strip to keep clear of, or null where covering is of no use.
export function stripOf({top=0,right=0,left=0},grown=0){
  if(left>=LEAST||top>=LEAST)return null;
  const strip=right||grown;
  return strip>=LEAST&&strip<=MOST?Math.round(strip):0;
}

export function installScreenEdges({window=globalThis.window}={}){
  const {document}=window,root=document.documentElement,meta=document.querySelector('meta[name="viewport"]');
  if(window.navigator?.standalone!==true||!meta)return null;
  // What a page places against its body counts as its width: without a least scale a part that stands out beyond the edge, such
  // as the switches of a cockpit, would have the whole page drawn smaller to fit.
  const plain=meta.getAttribute('content'),wide=`${plain},viewport-fit=cover,minimum-scale=1`;
  const probe=document.createElement('div');
  probe.setAttribute('aria-hidden','true');
  probe.style.cssText='position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;'+
    'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  root.append(probe);
  const insets=()=>{const s=window.getComputedStyle(probe);return {top:parseFloat(s.paddingTop)||0,right:parseFloat(s.paddingRight)||0,left:parseFloat(s.paddingLeft)||0};};
  // Which way the phone is held and which of its screens is lit. It does not change with what the page is given.
  const held=()=>[window.screen?.orientation?.angle??window.orientation??0,window.innerWidth>window.innerHeight,Math.max(window.innerWidth,window.innerHeight)>800].join();
  let covering=false,refused=null,asked=null,before=0,strip=0,timers=[];

  const give=px=>{
    if(px===strip)return;
    strip=px;
    if(px){root.style.setProperty(EDGE,`${px}px`);root.dataset.edge='right';}
    else{root.style.removeProperty(EDGE);delete root.dataset.edge;}
    window.dispatchEvent(new window.Event('resize'));
  };
  const cover=on=>{covering=on;meta.setAttribute('content',on?wide:plain);};
  const later=()=>{for(const timer of timers)window.clearTimeout(timer);timers=ASKED.map(wait=>window.setTimeout(look,wait));};
  function look(){
    const now=held(),{screen}=window;
    if(!folds(window.innerWidth,window.innerHeight)&&!folds(screen?.width??0,screen?.height??0)){
      if(covering)cover(false);
      give(0);return;
    }
    if(!covering){
      if(refused===now)return;
      refused=null;asked=now;before=window.innerWidth;cover(true);later();return;
    }
    const grown=asked===now?window.innerWidth-before:0,found=stripOf(insets(),grown>=LEAST?grown:0);
    if(found===null){refused=now;cover(false);give(0);return;}
    give(found);
  }
  // Turned or opened: the phone settles over several frames, and the insets may come after the size.
  const turned=()=>{look();if(covering&&held()!==asked){asked=null;later();}};
  window.addEventListener('resize',turned);
  window.addEventListener('orientationchange',()=>{look();later();});
  look();
  return {look,get strip(){return strip;}};
}

// How wide the page may place things: the window without that strip. What is laid out against the body needs no such question.
export const pageWidth=window=>(window?.document?.documentElement?.dataset?.edge?window.document.body.clientWidth:0)||window?.innerWidth;
// How much of a picture that reaches on to the edge lies in the strip: what is fitted into the picture keeps clear of it too.
export const edgeRight=window=>{
  const root=window?.document?.documentElement;
  return root?.dataset?.edge?Math.max(0,root.clientWidth-window.document.body.clientWidth):0;
};
