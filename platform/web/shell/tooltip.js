// One tooltip for the whole app (2026-11-27, user request: polish). Explanations live in `title` (DESIGN.md 글), so the
// bubble that shows them is part of the design: quick, small, in the app's type, never the browser's slow yellow box.
//
// Nothing is rewritten: an element keeps its `title`. While the pointer rests on it (or the keyboard focuses it) the
// title is held aside so the browser's own bubble stays away, and it is given back the moment the pointer leaves.
// Elements the pointer cannot reach (a disabled button in some browsers) simply keep the browser's bubble.
export const TIP_DELAY_MS=350;
// How long a finger rests on a control before its name shows (touch screens).
export const LONG_PRESS_MS=450;
// How long a control that cannot be used now says why, once it has been pressed.
export const REASON_MS=2000;
const GAP=8,EDGE=8;

// Where the bubble goes: under its element, centred; above when there is no room; beside the pointer for a wide or
// tall element (a row, a card), so it is never far from where the eye is. Pure, for the tests.
export function tipPlacement(rect,size,viewport,pointer=null){
  const wide=rect.width>320||rect.height>80;
  let x=wide&&pointer?pointer.x-size.width/2:rect.left+rect.width/2-size.width/2;
  let y=wide&&pointer?pointer.y+18:rect.bottom+GAP;
  let side='below';
  if(y+size.height>viewport.height-EDGE){y=(wide&&pointer?pointer.y-14:rect.top-GAP)-size.height;side='above';}
  x=Math.max(EDGE,Math.min(viewport.width-size.width-EDGE,x));
  y=Math.max(EDGE,Math.min(viewport.height-size.height-EDGE,y));
  return {x:Math.round(x),y:Math.round(y),side};
}
// A title that only repeats what the element already shows in full says nothing new.
export function tipWorthShowing(title,element){
  const text=String(title??'').trim();
  if(!text)return false;
  const shown=String(element?.textContent??'').trim();
  if(shown!==text)return true;
  return (element.scrollWidth??0)>(element.clientWidth??0)+1||[...(element.querySelectorAll?.('*')??[])].some(node=>node.scrollWidth>node.clientWidth+1||
    (node.getClientRects?.().length??1)===0);
}

export function installTooltips({document=globalThis.document,window=globalThis.window,delay=TIP_DELAY_MS}={}){
  if(!document?.body||document.documentElement.dataset.adtTips==='on')return ()=>{};
  document.documentElement.dataset.adtTips='on';
  const bubble=document.createElement('div');
  bubble.className='adt-tip';bubble.setAttribute('role','tooltip');bubble.id='adt-tip';bubble.hidden=true;
  document.body.append(bubble);
  let host=null,timer=null,pointer=null,watch=null,warm=0,telling=null;
  const held=new WeakMap();
  const hold=element=>{
    const title=element.getAttribute('title');
    if(title!==null){held.set(element,title);element.removeAttribute('title');}
    return held.get(element)??'';
  };
  const giveBack=element=>{
    if(!element||!held.has(element))return;
    if(!element.hasAttribute('title')&&held.get(element))element.setAttribute('title',held.get(element));
    held.delete(element);
  };
  const place=()=>{
    if(!host||bubble.hidden)return;
    const rect=host.getBoundingClientRect(),size={width:bubble.offsetWidth,height:bubble.offsetHeight};
    const at=tipPlacement(rect,size,{width:window.innerWidth,height:window.innerHeight},pointer);
    // Over the strip of a flight stands a word the pilot reads (flight_strip.js): the bubble goes above it, not onto it.
    const word=at.side==='above'?host.closest?.('.adt-strip')?.querySelector('.flight-strip__word:not([hidden])')?.getBoundingClientRect():null;
    if(word?.height&&at.x<word.right&&at.x+size.width>word.left&&at.y<word.bottom&&at.y+size.height>word.top)at.y=Math.max(EDGE,Math.round(word.top-GAP-size.height));
    bubble.style.left=`${at.x}px`;bubble.style.top=`${at.y}px`;bubble.dataset.side=at.side;
  };
  const show=()=>{
    timer=null;
    // A button whose menu stands open has said its name: the bubble would only stick out from under the menu.
    if(!host||!host.isConnected||host.getAttribute('aria-expanded')==='true')return;
    const text=held.get(host)??'';
    if(!tipWorthShowing(text,host))return;
    bubble.textContent=text;bubble.hidden=false;delete bubble.dataset.show;
    place();
    // The next frame, so the bubble eases in from where it was placed.
    window.requestAnimationFrame?.(()=>{if(!bubble.hidden)bubble.dataset.show='';})??(bubble.dataset.show='');
  };
  const leave=()=>{
    if(telling!==null){window.clearTimeout(telling);telling=null;}
    if(timer!==null){window.clearTimeout(timer);timer=null;}
    watch?.disconnect();watch=null;
    if(!bubble.hidden){warm=Date.now();bubble.hidden=true;delete bubble.dataset.show;}
    giveBack(host);host=null;
  };
  const enter=(element,from)=>{
    if(element===host||telling!==null)return;
    leave();
    host=element;pointer=from;
    hold(element);
    // Code that writes the title again while the pointer rests there (a clock, a status) is followed, not fought.
    if(window.MutationObserver){
      watch=new window.MutationObserver(()=>{
        if(!host||!host.hasAttribute('title'))return;
        hold(host);
        if(!bubble.hidden){const text=held.get(host)??'';if(text){bubble.textContent=text;place();}else leave();}
      });
      watch.observe(element,{attributes:true,attributeFilter:['title']});
    }
    // Moving from one tip to the next within a moment shows the next at once, as a menu bar does.
    timer=window.setTimeout(show,Date.now()-warm<600?60:delay);
  };
  const titled=event=>{
    for(const node of event.composedPath?.()??[]){
      if(node===document||node===window)break;
      if(node.nodeType===1&&(node.hasAttribute?.('title')||held.has(node))){
        // An empty title is how a page says "no tip here": it also stops an outer one.
        return (node.getAttribute('title')??held.get(node))?node:null;
      }
    }
    return null;
  };
  // A press on something switched off is a question too: its reason (the title) stands beside it for a moment, whether or
  // not the pointer stays. A press on it does nothing else (parts.js enable).
  const off=event=>(event.composedPath?.()??[]).find(node=>node.nodeType===1&&
    (node.getAttribute?.('aria-disabled')==='true'||node.disabled===true||node.dataset?.off!==undefined)&&(node.getAttribute('title')||held.get(node)));
  const tell=event=>{
    if(event.type==='click'&&event.detail!==0||press?.shown)return;
    const element=off(event);
    if(!element)return;
    leave();
    host=element;pointer=null;
    const text=hold(element);
    bubble.textContent=text;bubble.hidden=false;place();bubble.dataset.show='';
    telling=window.setTimeout(leave,REASON_MS);
  };
  const noHover=window.matchMedia?.('(any-hover: none)');
  let touchFocus=false;
  const over=event=>{
    if(event.pointerType==='touch'||(noHover?.matches&&event.pointerType==='mouse'))return;
    const element=titled(event);
    pointer={x:event.clientX,y:event.clientY};
    if(element)enter(element,pointer);else if(host&&telling===null)leave();
  };
  const focus=event=>{
    // A dialog can return focus to a touched icon with :focus-visible.
    // Leave help to the long press until the next keyboard or mouse action.
    if(touchFocus)return;
    const element=titled(event);
    let visible=false;try{visible=event.target?.matches?.(':focus-visible')??false;}catch{}
    if(element&&visible)enter(element,null);
  };
  const out=event=>{if(host&&telling===null&&event.relatedTarget===null)leave();};
  // A touch screen has no pointer resting on a button: a finger held still on it shows its name, the way a phone names
  // an icon, and that hold does not also press it. A finger that moves is scrolling, not asking (2026-12-16, phones).
  let press=null;
  const cancelPress=()=>{if(press){window.clearTimeout(press.timer);press=null;}};
  const touchDown=event=>{
    cancelPress();
    touchFocus=event.pointerType==='touch';
    if(!touchFocus)return;
    const element=titled(event);
    if(!element)return;
    const at={x:event.clientX,y:event.clientY};
    press={element,at,shown:false,timer:window.setTimeout(()=>{
      if(press?.element!==element)return;
      press.shown=true;host=element;pointer=at;hold(element);show();
    },LONG_PRESS_MS)};
  };
  const touchMove=event=>{
    if(press&&!press.shown&&event.pointerType==='touch'&&Math.hypot(event.clientX-press.at.x,event.clientY-press.at.y)>10)cancelPress();
  };
  const swallow=event=>{event.preventDefault();event.stopPropagation();};
  const touchUp=event=>{
    if(!press||event.pointerType!=='touch')return;
    const shown=press.shown;cancelPress();
    if(!shown)return;
    // The hold was a question: the click it ends in is not passed on, and the name stays a moment to be read.
    document.addEventListener('click',swallow,{capture:true,once:true});
    window.setTimeout(()=>document.removeEventListener('click',swallow,{capture:true}),600);
    window.setTimeout(()=>{if(!press)leave();},1400);
  };
  const holdMenu=event=>{if(press)event.preventDefault();};
  const options={capture:true,passive:true};
  document.addEventListener('pointerover',over,options);
  document.addEventListener('pointerout',out,options);
  document.addEventListener('focusin',focus,options);
  document.addEventListener('focusout',leave,options);
  document.addEventListener('pointerdown',leave,options);
  document.addEventListener('pointerdown',touchDown,options);
  document.addEventListener('pointermove',touchMove,options);
  document.addEventListener('pointerup',tell,options);
  document.addEventListener('click',tell,options);
  document.addEventListener('pointerup',touchUp,options);
  document.addEventListener('pointercancel',cancelPress,options);
  document.addEventListener('contextmenu',holdMenu,{capture:true});
  const keyDown=()=>{touchFocus=false;leave();};
  document.addEventListener('keydown',keyDown,options);
  document.addEventListener('scroll',leave,options);
  window.addEventListener('blur',leave);
  return ()=>{
    leave();cancelPress();
    document.removeEventListener('pointerover',over,options);document.removeEventListener('pointerout',out,options);
    document.removeEventListener('focusin',focus,options);document.removeEventListener('focusout',leave,options);
    document.removeEventListener('pointerdown',leave,options);document.removeEventListener('keydown',keyDown,options);
    document.removeEventListener('pointerdown',touchDown,options);document.removeEventListener('pointermove',touchMove,options);
    document.removeEventListener('pointerup',tell,options);document.removeEventListener('click',tell,options);
    document.removeEventListener('pointerup',touchUp,options);document.removeEventListener('pointercancel',cancelPress,options);
    document.removeEventListener('contextmenu',holdMenu,{capture:true});
    document.removeEventListener('scroll',leave,options);window.removeEventListener('blur',leave);
    bubble.remove();delete document.documentElement.dataset.adtTips;
  };
}
