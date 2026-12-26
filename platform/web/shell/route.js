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
  ['flight_lab',page('flight_lab','tunnel')],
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
export function requiresSharedGlobe({domain,solution,item}){
  // Obsolete and unknown bookmarks fall back to the picker even without terrain access.
  // 비행 조건 and 비행 기록 are pages without the map, and the address of the flight leads to the first of them.
  if(domain==='uam'&&solution==='flight_map')return false;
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
// Writes the address without adding a history step for every switch.
export function writeRoute(route,{location=globalThis.location,history=globalThis.history}={}){
  const hash=formatRoute(route);
  if(location?.hash===hash)return hash;
  try{history?.replaceState?.(null,'',hash);}catch{if(location)location.hash=hash;}
  return hash;
}
