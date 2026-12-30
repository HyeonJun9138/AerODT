import {iconNode} from '../../../../platform/web/shell/icons.js';

// No operations source is attached to a flight room. Enter the installed concourse on
// the flight viewer, while leaving the aircraft and any connected peers with their owner.
export function flightTerminalTools(studio,menus) {
  const p=studio.panel,caption=studio.text('실내 보기','Enter terminal');
  const nearest=studio.tool('building',()=>void enter(studio));
  studio.setTool(nearest,caption,studio.text('가까운 버티포트 실내 보기','Enter the nearest terminal'));
  nearest.setAttribute('aria-haspopup','dialog');
  menus.view.body.append(menus.action(nearest));
  p.terminalMenu=nearest;
  const offer=p.terminalOffer=studio.el('div','drs-terminal-offer');
  offer.hidden=true;
  const open=studio.tool('building',()=>void enter(studio,offer.dataset.port));
  open.setAttribute('aria-haspopup','dialog');
  const close=studio.iconButton('close',studio.text('닫기','Close'),()=>{offer.hidden=true;});
  offer.append(open,close);
  p.terminalOpen=open;
  p.stage.append(offer);
}

export function bindFlightTerminal(studio,signal) {
  const {scene,panel:p}=studio,layer=scene.vertiports?.layers[0],canvas=scene.map?.canvas;
  const offer=p.terminalOffer;
  offer.hidden=true;
  p.terminalMenu.hidden=!layer;
  if(!layer||!canvas)return;
  let down=null;
  canvas.addEventListener('pointerdown',event=>{
    down=event.button===0&&event.isPrimary?event:null;
    offer.hidden=true;
  },{signal});
  canvas.addEventListener('pointercancel',()=>{down=null;},{signal});
  canvas.addEventListener('pointerup',event=>{
    const start=down;down=null;
    if(!start||start.pointerId!==event.pointerId||studio.terminalWalk?.active||studio.view==='pilot'||
        studio.view==='fpv'||Math.hypot(start.clientX-event.clientX,start.clientY-event.clientY)>5)return;
    const box=canvas.getBoundingClientRect();
    const p2=new scene.C.Cartesian2(event.clientX-box.left,event.clientY-box.top);
    const deck=layer.floorUnder(scene.map.camera.getPickRay(p2))??layer.pick(scene.map.scene.pick(p2));
    const record=layer.records.get(deck?.id);
    if(!record?.layout?.terminal?.plan)return;
    offer.dataset.port=record.id;
    studio.setTool(p.terminalOpen,studio.label(record)+' '+studio.text('실내 보기','Enter terminal'));
    offer.hidden=false;
  },{signal});
}

// A pause is a toggle on the flight socket. Send it just once, wait for an acknowledged
// state and leave resuming to the pilot. An unanswered request must not hide the controls.
function pauseFlight(studio,signal) {
  if(!studio.running||studio.state.paused)return Promise.resolve(true);
  return new Promise(resolve=>{
    const finish=ok=>{
      studio.window.clearTimeout(timer);
      signal.removeEventListener('abort',end);
      studio.terminalPaused=null;
      resolve(ok);
    };
    const end=()=>finish(false);
    const timer=studio.window.setTimeout(end,3500);
    signal.addEventListener('abort',end,{once:true});
    studio.terminalPaused=()=>finish(true);
    studio.action('pause');
  });
}

async function enter(studio,selected) {
  if(studio.enteringTerminal||studio.terminalWalk?.active||!studio.active)return;
  const {scene,events:{signal}}=studio;
  const viewer=scene.map,ports=scene.vertiports,layer=ports?.layers[0];
  const id=selected??ports?.nearest(viewer.camera.positionWC)?.id??scene.site.deck?.vertiport;
  const record=layer?.records.get(id);
  studio.flightMenus.close();
  studio.panel.terminalOffer.hidden=true;
  const unavailable=()=>studio.say(studio.text('이 위치에 준비된 버티포트 실내가 없습니다.','No terminal is available here.'));
  if(!record?.layout?.terminal?.plan||!Number.isFinite(layer.deckTop(id)))return unavailable();
  if(studio.media.recorder||studio.sight.recorder||studio.automaticTest||studio.socket&&!studio.running){
    studio.say(studio.text('녹화, 자동 시험 또는 비행 연결이 끝난 뒤 실내를 열어 주세요.',
      'Finish recording, automated testing or connecting before entering.'));
    return;
  }
  studio.enteringTerminal=true;
  try {
    const {openTerminal}=await import('/visualization/terminal_walk/visit.js');
    if(signal.aborted)return;
    studio.releaseKeys();
    if(!await pauseFlight(studio,signal)||studio.running&&!studio.state.paused){
      if(studio.active)studio.say(studio.text('비행 일시정지 응답을 확인하지 못했습니다.','Flight pause was not confirmed.'),true);
      return;
    }
    if(signal.aborted)return;
    const visit=await openTerminal({C:scene.C,viewer,layer,id,icon:iconNode,language:studio.language,signal,
      translate:name=>name===record.name?studio.label(record):name,
      drawFrame:()=>{ports.drawFacilities(0,studio.window.performance.now());viewer.resize();viewer.render();},
      onClose:()=>{
        studio.terminalWalk=null;
        if(!studio.active)return;
        studio.lastViewInput=studio.window.performance.now();
        if(studio.running&&studio.state.paused)studio.say(studio.text('비행 일시정지 중, P로 재개','Flight paused. Press P to resume'));
      }});
    if(visit?.active)studio.terminalWalk=visit;
    else if(!signal.aborted)unavailable();
  } catch(error) {
    if(!signal.aborted)studio.fail(error,studio.text('터미널을 열 수 없습니다.','Could not open the terminal.'));
  } finally {studio.enteringTerminal=false;}
}
