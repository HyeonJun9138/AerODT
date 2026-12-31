import {leavePage} from './leave_guard.js';

// Address of a screen: #/<domain>/<solution>, or #/<domain>/<solution>/<mode> for a mode of a solution. An address naming a solution is
// an explicit choice, so a reload returns to the same workspace. Nothing in
// browser storage ever chooses for the user.
const SEGMENT=/^[a-z][a-z0-9_]{0,40}$/;

// pagehide releases the globe, studios, dialogs and control connections. A
// browser history restore can bring their old DOM back without rerunning boot.
// Arm recovery only after teardown, never on an ordinary hide/show of a tab.
export function recoverPageOnReturn(win){
  win.addEventListener('pagehide',()=>{
    const resume=()=>{
      win.removeEventListener('pageshow',resume);
      win.document.removeEventListener('visibilitychange',visible);
      win.location.reload();
    };
    const visible=()=>{if(!win.document.hidden)resume();};
    win.addEventListener('pageshow',resume);
    win.document.addEventListener('visibilitychange',visible);
  },{once:true});
}

// A panel is an explicit navigation target. It cannot execute a command.
const panels={'design_analysis/operations':['multi','analysis'],'flight_test_twin/vdt':['together']};
const panelAllowed=({domain,solution,item},panel)=>domain==='uam'&&Boolean(panels[solution+'/'+item]?.includes(panel));

// Addresses that moved when AAM became three parts (docs/adr/20261226_aam_frame.md, 설계, 비행 시뮬레이션, 운용). An old
// bookmark leads to the screen that took its place, and the address bar then says the new one. `aircraft` is the
// aircraft that screen begins with.
const page=(solution,item)=>({view:'workspace',domain:'uam',solution,item});
const moved=new Map([
  ['aircraft',{view:'home',domain:'aam'}],
  ['drone/flight_sim/vdt',page('flight_test_twin','vdt')],
  ['uam/flight_test_twin/vdt/tests',{...page('flight_design','check'),aircraft:'KP2A'}],
  ['uam/design_analysis/operations/single',{view:'home',domain:'drone'}],
  ['uam/design_analysis/operations/records',page('flight_map','records')],
  // 설계 and 연구실 were also opened without the field before their name.
  ['flight_lab',page('flight_lab')],
  ...['tunnel','thrust'].map(item=>['flight_lab/'+item,page('flight_lab',item)]),
  ['flight_design',page('flight_design','shape')],
  ...['shape','model','control','check'].map(item=>['flight_design/'+item,page('flight_design',item)]),
]);

export function parseRoute(hash){
  const parts=String(hash??'').replace(/^#\/?/,'').split('/').filter(Boolean);
  if(!parts.length||parts[0]==='home')return {view:'home'};
  const [domain,solution,item]=parts;
  if(!SEGMENT.test(domain)||(solution!==undefined&&!SEGMENT.test(solution)))return {view:'home'};
  const now=moved.get(parts.join('/'));
  if(now)return {...now};
  if(!solution)return {view:'home',domain};
  const result={view:'workspace',domain,solution};
  if(item&&SEGMENT.test(item))result.item=item;
  if(parts.length===4&&panelAllowed(result,parts[3]))result.panel=parts[3];
  return result;
}

// The map is made for the screens that lie on it. 설계, the flight rooms, 연구실 and the pages before and after a
// planned flight stand without it, so an address naming one of them never loads the map.
const withoutMap=new Set(['flight_test_twin','flight_lab','flight_design']);
const designPages=new Set(['vertiport','routes','infrastructure','psu']);
const spaceStudios=new Set(['orbit_sim','satellite_twin','satellite']);
// These maps have their own readiness check after the fleet and the sidebar
// are in place. Waiting for the empty camera before that only loads it twice.
export function opensOperationsMap({domain,solution,item}){
  return domain==='uam'&&solution==='design_analysis'&&(item==='operations'||item==='operations_watch');
}
export function requiresSharedGlobe({domain,solution,item}){
  // Obsolete and unknown bookmarks fall back to the picker even without terrain access.
  // 비행 조건 and 비행 기록 are pages without the map, and the address of the flight leads to the first of them.
  if(domain==='uam'&&solution==='flight_map')return false;
  // A deck or route drawing and the satellite studios own their scenes.
  // The same tab still has the shared map for a later live operation.
  if(domain==='uam'&&solution==='design_analysis'&&designPages.has(item))return false;
  if(domain==='satellite'&&item&&spaceStudios.has(solution))return false;
  return domain==='satellite'||(domain==='uam'&&!withoutMap.has(solution));
}

export function formatRoute({view='home',domain,solution,item,panel}={}){
  if(view==='workspace'&&domain&&solution){
    // The first step of 설계 stands at the address of 설계 itself.
    if(domain==='uam'&&solution==='flight_design'&&item==='shape')item=undefined;
    const path=item?`#/${domain}/${solution}/${item}`:`#/${domain}/${solution}`;
    return panelAllowed({domain,solution,item},panel)?path+'/'+panel:path;
  }
  return domain?`#/${domain}`:'#/home';
}
// Going to another page adds one history step, so the browser's back is the page before; everything else that writes the
// address (a step inside a page, a correction, an old address that says the new one) replaces it. The step is taken by the
// first write after beginStep(): a page that was refused or did not open leaves no trace.
let step=false,at=null,last=null;
export function beginStep(on=true){step=on;}
export function writeRoute(route,{location=globalThis.location,history=globalThis.history}={}){
  const hash=formatRoute(route);
  last=hash;
  if(location?.hash===hash){step=false;return hash;}
  at??=history?.state?.at??0;
  if(step)at++;
  try{history?.[step&&history.pushState?'pushState':'replaceState']?.({at},'',hash);}catch{if(location)location.hash=hash;}
  step=false;
  return hash;
}

// Going somewhere from any page: go('#/uam/flight_map/plan',{…}). `handed` reaches the page as its initialModel. The
// program says how a page is opened (setNavigator, app.js); a page that runs without it loads the program at that address.
let navigator=null;
export function setNavigator(open){navigator=open;}
export function go(address,handed){
  const route=parseRoute(address);
  return leavePage(()=>{
    if(navigator){beginStep();return navigator(route,handed);}
    globalThis.history?.pushState?.(null,'',formatRoute(route));
    globalThis.location?.reload();
    return undefined;
  });
}
// The browser's back and forward: the address has changed already, the page follows. Where the page may not be left, the
// address goes back to it.
export function followHistory(open,{window=globalThis.window}={}){
  const {history,location}=window;let returning=false;
  let revision=0;
  const follow=async()=>{
    const request=++revision;
    if(returning){returning=false;return undefined;}
    // Fragment changes can dispatch popstate synchronously. Starting an intermediate
    // solution here would reload the page before the final destination gets its turn.
    const hash=location.hash;
    await Promise.resolve();
    if(request!==revision||location.hash!==hash)return undefined;
    const now=history.state?.at??0,before=at??now;
    // A flight that was left stands in the history as the page it went back to: twice the same page is one step.
    if(now!==before&&last&&location.hash===last){at=now;history.go(now<before?-1:1);return undefined;}
    beginStep(false);
    return leavePage(()=>{at=now;last=location.hash;return open(parseRoute(location.hash));},
      {document:window.document,refused:()=>{if(before!==now){returning=true;history.go(before-now);}}});
  };
  window.addEventListener('popstate',follow);
  return ()=>{revision++;window.removeEventListener('popstate',follow);};
}
