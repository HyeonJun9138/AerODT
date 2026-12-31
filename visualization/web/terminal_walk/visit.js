import {floorOf,Inspector,terminalAvailable} from './floor.js';
import {VisitorScene} from './scene.js';
import {WalkHud} from './hud.js';
import {FramePace} from '../frame_pace.js';

let styles;
function loadStyles() {
  if(!styles)styles=new Promise((resolve,reject)=>{
    const link=document.createElement('link');
    link.rel='stylesheet';link.href=new URL('./walk.css',import.meta.url).href;
    link.onload=resolve;
    link.onerror=()=>{styles=null;link.remove();reject(new Error('Terminal styles unavailable'));};
    document.head.append(link);
  });
  return styles;
}

function controls(hud,user,signal) {
  const pressed=new Set(),joy={x:0,y:0};
  let eye=null,thumb=null;
  const held=code=>Number(pressed.has(code));
  const stop=()=>{
    pressed.clear();eye=thumb=null;
    joy.x=joy.y=0;hud.stick.style.transform='';
  };
  const listen=(node,type,handler,capture=false)=>node.addEventListener(type,handler,{capture,signal});
  const action={KeyB:()=>hud.toggle('board'),KeyM:()=>hud.toggle('map'),Escape:()=>hud.escape(),KeyE:hud.act};
  const walking=new Set(['KeyW','KeyS','KeyA','KeyD','ArrowRight','ArrowLeft','ArrowUp','ArrowDown','ShiftLeft','ShiftRight']);
  const key=e=>{
    // A menu or shortcut may have taken the keyboard since this direction was pressed.
    const down=e.type==='keydown';
    if(!down)pressed.delete(e.code);
    if(e.ctrlKey||e.altKey||e.metaKey||document.querySelector('.adt-menu:not([data-leaving])'))return;
    e.stopImmediatePropagation();
    if(e.target?.tagName==='SELECT'&&(e.code.startsWith('Arrow')||e.code==='Escape'))return;
    if(!walking.has(e.code)&&!Object.hasOwn(action,e.code))return;
    e.preventDefault();
    if(!down||e.repeat)return;
    if(action[e.code])action[e.code]();
    else if(!hud.overlay){pressed.add(e.code);hud.walked();}
  };
  listen(window,'keydown',key,true);listen(window,'keyup',key,true);
  listen(window,'blur',stop);listen(document,'visibilitychange',stop);
  listen(hud.look,'pointerdown',e=>{
    if(hud.overlay){hud.escape();return;}
    if(eye||e.button!==0)return;
    hud.look.setPointerCapture(e.pointerId);
    eye={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  listen(hud.look,'pointermove',e=>{
    if(eye?.id!==e.pointerId)return;
    const gain=e.pointerType==='touch'?.005:.0034;
    user.look((e.clientX-eye.x)*gain,(eye.y-e.clientY)*gain);
    eye.x=e.clientX;eye.y=e.clientY;
  });
  const steer=e=>{
    if(thumb!==e.pointerId)return;
    const box=hud.joy.getBoundingClientRect();
    const dx=e.clientX-box.left-box.width/2,dy=e.clientY-box.top-box.height/2;
    const r=box.width*.35,d=Math.max(r,Math.hypot(dx,dy));
    joy.x=dx/d;joy.y=-dy/d;
    hud.stick.style.transform='translate('+r*joy.x+'px,'+(-r*joy.y)+'px)';
  };
  listen(hud.joy,'pointerdown',e=>{
    if(thumb!=null||hud.overlay)return;
    hud.joy.setPointerCapture(e.pointerId);
    thumb=e.pointerId;steer(e);
  });
  listen(hud.joy,'pointermove',steer);
  for(const type of ['pointerup','pointercancel','lostpointercapture']){
    listen(hud.look,type,e=>{if(e.pointerId===eye?.id)eye=null;});
    listen(hud.joy,type,e=>{
      if(e.pointerId!==thumb)return;
      thumb=null;joy.x=joy.y=0;hud.stick.style.transform='';
    });
  }
  return ()=>{
    if(hud.overlay){stop();return {};}
    return {x:held('KeyD')-held('KeyA')+joy.x,y:held('KeyW')-held('KeyS')+joy.y,
      turn:held('ArrowRight')-held('ArrowLeft'),pitch:held('ArrowUp')-held('ArrowDown'),
      run:held('ShiftLeft')||held('ShiftRight')};
  };
}

/** Walk in the installed room. The owner's render loop and flight clock stay authoritative. `parts`: hud.js. */
export async function openTerminal({C,viewer,layer,id,createFeed,parts,language=document.documentElement.lang,
  translate=x=>x,drawFrame,onClose,signal}) {
  const port=layer?.records?.get(id);
  if(!terminalAvailable(port)||!viewer?.canvas||viewer.isDestroyed?.())return null;
  await loadStyles();
  if(signal?.aborted||viewer.isDestroyed?.()||document.body.hasAttribute('data-terminal-visit'))return null;
  const floor=floorOf(port),user=new Inspector(floor);
  const scene=new VisitorScene({C,viewer,layer,floor,staffed:!!createFeed});
  const host=viewer.container??viewer.canvas.closest('.cesium-widget')??viewer.canvas.parentElement;
  const controller=new AbortController(),events={signal:controller.signal};
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const touch=matchMedia('(pointer: coarse)').matches;
  // Only a flight room lends the walk its drawing loop. The operations map keeps its own.
  const pace=drawFrame?new FramePace():null;
  const previous=document.activeElement;
  let hud,feed,handle,read,frameTime=-Infinity,last=performance.now(),reading,observed,tracks;
  let active=false,at,yaw,pitch,width,height,slot,actorCount;
  const close=()=>{
    if(!active)return;
    active=false;
    controller.abort();cancelAnimationFrame(handle);
    hud?.destroy();feed?.destroy();
    document.body.removeAttribute('data-terminal-visit');
    host.removeAttribute('data-terminal-host');
    if(slot?.parentNode)slot.replaceWith(host);
    if(!viewer.isDestroyed?.())viewer.canvas?.removeAttribute('data-terminal-canvas');
    if(!viewer.isDestroyed?.())viewer.resize?.();
    scene.close();
    if(previous?.isConnected)previous.focus?.({preventScroll:true});
    onClose?.();
  };
  const visitor={user,scene,close,get active(){return active;},get feed(){return feed;}};
  function act(){
    if(!hud.overlay&&scene.status!=='loading')user.start();
  }
  function animate(now) {
    if(!active)return;
    if(viewer.isDestroyed?.()||!host.isConnected){close();return;}
    try {
      const dt=Math.min(.14,Math.max(0,(now-last)*.001));last=now;
      if(scene.status!=='loading')user.advance(dt,read(),reduced.matches);
      const resized=width!==viewer.canvas.clientWidth||height!==viewer.canvas.clientHeight;
      const moved=at!==user.at||yaw!==user.yaw||pitch!==user.pitch||resized;
      const due=now>=frameTime;
      if(moved||due&&scene.status!=='ready'||scene.height!==layer.deckTop(id)){
        if(!scene.move(user)){close();return;}
        at=user.at;yaw=user.yaw;pitch=user.pitch;
        width=viewer.canvas.clientWidth;height=viewer.canvas.clientHeight;
      }
      let dirty=moved||Boolean(user.ride)||scene.status==='loading';
      if(due) {
        frameTime=now+(touch?50:33);
        feed?.tick(now);
        const changed=feed&&(observed!==feed.time||tracks!==feed.result);
        if(changed){
          reading=feed.snapshot();observed=feed.time;tracks=feed.result;
        }
        const actors=layer.terminalPeople;
        if(dirty||changed||feed&&actorCount!==actors?.ready||scene.height!==visitor.top){
          actorCount=actors?.ready;
          scene.update(user,feed,reading);
          visitor.top=scene.height;
          dirty=true;
        }
        hud.update(user,reading,scene,now);
      }
      if(dirty)viewer.scene.requestRender();
      if(pace?.due(now))drawFrame();
      handle=requestAnimationFrame(animate);
    } catch(error){close();throw error;}
  }
  if(!scene.enter())return null;
  active=true;
  try {
    document.body.dataset.terminalVisit=id;host.dataset.terminalHost='';viewer.canvas.dataset.terminalCanvas='';
    // In the flight room a contained workspace establishes its own fixed-position
    // viewport. Escape it only for the visit, keeping the same canvas and WebGL context.
    // walk.css sets the picture under the walk's bar.
    const rect=host.getBoundingClientRect(),top=parseFloat(getComputedStyle(host).top)||0;
    if(Math.abs(rect.left)>.5||Math.abs(rect.top-top)>.5||Math.abs(rect.width-innerWidth)>1){
      slot=document.createComment('terminal viewer');
      host.before(slot);document.body.append(host);
    }
    viewer.resize?.();
    feed=createFeed?.(floor);
    hud=new WalkHud({floor,user,feed,parts,language:language.startsWith('en')?'en':'ko',translate,close,act});
    hud.root.classList.toggle('tw-touch',touch);
    read=controls(hud,user,controller.signal);
    hud.show();
    window.addEventListener('hashchange',close,events);
    window.addEventListener('pagehide',close,events);
    signal?.addEventListener('abort',close,events);
    animate(last);
    return visitor;
  } catch(error){close();throw error;}
}
